import { createCipheriv, createHash, createHmac, hkdfSync } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { initAuthCreds } from '../../src/auth/creds.js'
import { FileSignalStorage } from '../../src/auth/file-signal-storage.js'
import type { BinaryNode } from '../../src/codec/index.js'
import {
	MemorySignalStorage,
	createSignalCipher,
	newIdentityKeyPair,
	newPreKeys,
} from '../../src/crypto/signal.js'
import { LidMap } from '../../src/client/lid-map.js'
import { ProtocolLogger } from '../../src/logging/protocol-logger.js'
import { encryptAddon } from '../../src/client/features/message/comment.js'
import { encodeProto } from '../../src/client/proto.js'
import {
	ConnectionClosedError,
	Receiver,
	buildAck,
	noteLidFromAttrs,
	unpadRandomMax16,
} from '../../src/client/receiver.js'
import type { DecodedMessage } from '../../src/client/receiver.js'

const pad = (b: Uint8Array) => {
	const n = 7
	return Uint8Array.from([...b, ...new Array(n).fill(n)])
}

async function setup() {
	const creds = initAuthCreds()
	creds.me = { id: '4915600000000:23@s.whatsapp.net', lid: '48699911223344:23@lid' }
	creds.account = new Uint8Array([1, 2, 3])
	const storage = new FileSignalStorage(
		mkdtempSync(join(tmpdir(), 'velowa-sig-')),
		creds.signedIdentityKey,
		creds.registrationId,
	)
	await storage.storeSignedPreKey(creds.signedPreKey.keyId, creds.signedPreKey.record)
	const [pre] = newPreKeys(creds.nextPreKeyId, 1)
	await storage.storePreKey(pre!.id, pre!.record)
	creds.nextPreKeyId += 1
	const sent: BinaryNode[] = []
	const messages: DecodedMessage[] = []
	const undecryptable: { remoteJid: string; id: string; participant?: string }[] = []
	const unavailable: { id: string; from: string; reason: string; kind?: string }[] = []
	const receiver = new Receiver({
		creds,
		saveCreds() {},
		lids: new LidMap(),
		storage,
		cipher: createSignalCipher(storage),
		logger: new ProtocolLogger({ enabled: false }),
		send: (n) => sent.push(n),
		onMessage: (m) => messages.push(m),
		onUndecryptable: (k) => undecryptable.push(k),
		onUnavailable: (u) => unavailable.push(u),
	})
	// Alice: an independent device that builds a session to us from our bundle.
	const aliceId = newIdentityKeyPair()
	const aliceStorage = new MemorySignalStorage(aliceId, 777)
	const alice = createSignalCipher(aliceStorage)
	await alice.processPreKeyBundle('bob', 1, {
		registrationId: creds.registrationId,
		deviceId: 1,
		preKeyId: pre!.id,
		preKeyPublic: pre!.publicKey,
		signedPreKeyId: creds.signedPreKey.keyId,
		signedPreKeyPublic: creds.signedPreKey.publicKey,
		signedPreKeySignature: creds.signedPreKey.signature,
		identityKey: creds.signedIdentityKey.publicKey,
	})
	return {
		creds,
		storage,
		receiver,
		sent,
		messages,
		undecryptable,
		unavailable,
		alice,
		preId: pre!.id,
	}
}

const text = (conversation: string, extra: object = {}) =>
	encodeProto('Message', { conversation, ...extra })

describe('Receiver: 1:1 messages', () => {
	it('decrypts a pkmsg, removes the used pre-key, sends receipt and ack', async () => {
		const { receiver, sent, messages, alice, storage, preId, creds } = await setup()
		const enc = await alice.encrypt('bob', 1, pad(text('hello')))
		expect(enc.type).toBe('pkmsg')
		receiver.handle({
			tag: 'message',
			attrs: {
				from: 'alice:2@s.whatsapp.net',
				id: 'M1',
				type: 'text',
				t: '1700000000',
				notify: 'Alice',
			},
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await receiver.idle()
		expect(messages).toHaveLength(1)
		expect(messages[0]!.message['conversation']).toBe('hello')
		expect(messages[0]!.pushName).toBe('Alice')
		expect(await storage.loadPreKey(preId)).toBeUndefined()
		expect(sent.map((n) => n.tag)).toEqual(['receipt', 'ack'])
		expect(sent[0]!.attrs).toEqual({ id: 'M1', to: 'alice:2@s.whatsapp.net' })
		expect(sent[1]!.attrs).toEqual({
			id: 'M1',
			to: 'alice:2@s.whatsapp.net',
			class: 'message',
			type: 'text',
			from: creds.me!.id,
		})
	})

	it('decrypts follow-up messages on the established session', async () => {
		const { receiver, messages, alice } = await setup()
		for (const [i, body] of ['one', 'two'].entries()) {
			const enc = await alice.encrypt('bob', 1, pad(text(body)))
			receiver.handle({
				tag: 'message',
				attrs: { from: 'alice:2@s.whatsapp.net', id: `M${i}`, type: 'text' },
				content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
			})
		}
		await receiver.idle()
		expect(messages.map((m) => m.message['conversation'])).toEqual(['one', 'two'])
	})

	it('fires onOwnDeviceSent for a deviceSentMessage from our own account, so its id joins the fake-chat store', async () => {
		const { storage, creds, alice } = await setup()
		const lids = new LidMap()
		const sentIds: string[] = []
		const withCallback = new Receiver({
			creds,
			saveCreds() {},
			lids,
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
			onOwnDeviceSent: (id) => sentIds.push(id),
		})
		const enc = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					deviceSentMessage: {
						destinationJid: 'carol@s.whatsapp.net',
						message: { conversation: 'hi carol' },
					},
				}),
			),
		)
		withCallback.handle({
			tag: 'message',
			attrs: { from: creds.me!.id, id: 'FANOUT1', type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await withCallback.idle()
		expect(sentIds).toEqual(['FANOUT1'])
	})

	it('never fires onOwnDeviceSent for a deviceSentMessage claimed by anyone but our own account', async () => {
		const { storage, creds, alice } = await setup()
		const lids = new LidMap()
		const sentIds: string[] = []
		const withCallback = new Receiver({
			creds,
			saveCreds() {},
			lids,
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
			onOwnDeviceSent: (id) => sentIds.push(id),
		})
		const enc = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					deviceSentMessage: {
						destinationJid: 'carol@s.whatsapp.net',
						message: { conversation: 'hi carol' },
					},
				}),
			),
		)
		withCallback.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'FANOUT2', type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await withCallback.idle()
		expect(sentIds).toEqual([])
	})
})

describe('Receiver: group messages', () => {
	it('installs the sender key from the pkmsg even when the skmsg is listed first', async () => {
		const { receiver, sent, messages, alice } = await setup()
		const group = '120363000000000000@g.us'
		const author = 'alice:2@s.whatsapp.net'
		const skdm = await alice.createSenderKeyDistribution(group, 'alice.2')
		const pk = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					senderKeyDistributionMessage: {
						groupId: group,
						axolotlSenderKeyDistributionMessage: skdm,
					},
				}),
			),
		)
		const sk = await alice.groupEncrypt(group, 'alice.2', pad(text('group hi')))
		receiver.handle({
			tag: 'message',
			attrs: { from: group, participant: author, id: 'G1', type: 'text' },
			content: [
				{ tag: 'enc', attrs: { v: '2', type: 'skmsg' }, content: sk },
				{ tag: 'enc', attrs: { v: '2', type: pk.type }, content: pk.ciphertext },
			],
		})
		await receiver.idle()
		expect(messages.map((m) => m.message['conversation'])).toEqual(['', 'group hi'])
		expect(sent.find((n) => n.tag === 'receipt')!.attrs).toEqual({
			id: 'G1',
			to: group,
			participant: author,
		})
		expect(sent.at(-1)!.attrs['participant']).toBe(author)
	})
})

describe('Receiver: failures', () => {
	it('sends a retry receipt (keys from the 2nd attempt) and still acks', async () => {
		const { receiver, sent, messages } = await setup()
		const stanza: BinaryNode = {
			tag: 'message',
			attrs: { from: 'carol:1@s.whatsapp.net', id: 'X1', type: 'text', t: '1700000001' },
			content: [
				{ tag: 'enc', attrs: { v: '2', type: 'msg' }, content: new Uint8Array(40).fill(9) },
			],
		}
		receiver.handle(stanza)
		receiver.handle(stanza)
		await receiver.idle()
		expect(messages).toHaveLength(0)
		const retries = sent.filter((n) => n.tag === 'receipt')
		expect(retries).toHaveLength(2)
		expect(retries[0]!.attrs['type']).toBe('retry')
		const first = (retries[0]!.content as BinaryNode[]).map((c) => c.tag)
		const second = (retries[1]!.content as BinaryNode[]).map((c) => c.tag)
		expect(first).toEqual(['retry', 'registration'])
		expect(second).toEqual(['retry', 'registration', 'keys'])
		expect(sent.filter((n) => n.tag === 'ack')).toHaveLength(2)
		expect(sent.some((n) => n.tag === 'receipt' && n.attrs['type'] === undefined)).toBe(false)
	})
})

describe('Receiver: giving up', () => {
	it('reports a view-once message the phone keeps to itself, and acks it without a retry', async () => {
		const { receiver, sent, messages, unavailable } = await setup()
		receiver.handle({
			tag: 'message',
			attrs: { from: '2557@lid', id: 'VO1', type: 'media', t: '1700000002', notify: 'Rami' },
			content: [{ tag: 'unavailable', attrs: { type: 'view_once' } }],
		})
		await receiver.idle()
		expect(messages).toHaveLength(0)
		expect(unavailable).toEqual([
			{
				id: 'VO1',
				from: '2557@lid',
				timestamp: 1700000002,
				pushName: 'Rami',
				reason: 'view_once',
				kind: 'media',
			},
		])
		expect(sent.some((n) => n.tag === 'ack')).toBe(true)
		expect(sent.some((n) => n.attrs['type'] === 'retry')).toBe(false)
	})

	it('reports a message once the sender retries ran out, so it can be asked for from the phone', async () => {
		const { receiver, undecryptable } = await setup()
		const stanza: BinaryNode = {
			tag: 'message',
			attrs: {
				from: '120363000000000001@g.us',
				participant: 'carol:1@s.whatsapp.net',
				id: 'GIVEUP1',
				type: 'text',
				t: '1700000001',
			},
			content: [
				{ tag: 'enc', attrs: { v: '2', type: 'msg' }, content: new Uint8Array(40).fill(9) },
			],
		}
		for (let i = 0; i < 5; i++) receiver.handle(stanza)
		await receiver.idle()
		expect(undecryptable).toHaveLength(0) // the retries are still being sent
		receiver.handle(stanza)
		await receiver.idle()
		expect(undecryptable).toEqual([
			{
				remoteJid: '120363000000000001@g.us',
				id: 'GIVEUP1',
				fromMe: false,
				participant: 'carol:1@s.whatsapp.net',
			},
		])
	})
})

describe('Receiver: Meta AI msmsg', () => {
	function encryptMsmsg(
		secret: Buffer,
		botJid: string,
		ctx: { id: string; target: string },
		plain: Uint8Array,
	) {
		const k1 = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'Bot Message', 32))
		const id = Buffer.from(ctx.id)
		const bot = Buffer.from(botJid)
		const key = Buffer.from(
			hkdfSync(
				'sha256',
				k1,
				Buffer.alloc(0),
				Buffer.concat([id, Buffer.from(ctx.target), bot]),
				32,
			),
		)
		const iv = Buffer.alloc(12, 3)
		const c = createCipheriv('aes-256-gcm', key, iv)
		c.setAAD(Buffer.concat([id, Buffer.from([0]), bot]))
		const payload = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()])
		return encodeProto('MessageSecretMessage', { version: 2, encIv: iv, encPayload: payload })
	}

	it('decrypts a bot reply using the secret of the message it answers (1:1 chat: bot is `from`)', async () => {
		const { receiver, sent, messages, alice, creds } = await setup()
		const secret = Buffer.alloc(32, 5)
		// 1) the original message (carrying messageContextInfo.messageSecret) arrives and is remembered
		const orig = await alice.encrypt(
			'bob',
			1,
			pad(text('@meta ai hi', { messageContextInfo: { messageSecret: secret } })),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'ORIG1', type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: orig.type }, content: orig.ciphertext }],
		})
		// 2) the bot answers
		const bot = '867051314767696@bot'
		const target = creds.me!.lid!
		const answer = encryptMsmsg(
			secret,
			bot,
			{ id: 'BOTMSG1', target: target.replace(/:\d+@/, '@') },
			text('42'),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: bot, id: 'BOTMSG1', type: 'text' },
			content: [
				{ tag: 'meta', attrs: { target_id: 'ORIG1' } },
				{ tag: 'bot', attrs: { edit: 'full', edit_target_id: '' } },
				{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: answer },
			],
		})
		await receiver.idle()
		expect(messages.map((m) => m.message['conversation'])).toEqual(['@meta ai hi', '42'])
		expect(messages[1]!.message['metaAiText']).toBe('42')
		expect(sent.filter((n) => n.tag === 'receipt' && n.attrs['type'] === 'retry')).toHaveLength(0)
	})

	it('nacks an msmsg whose original secret is unknown (495), without a retry, and reports it as unavailable', async () => {
		const { receiver, sent, messages, unavailable, undecryptable } = await setup()
		receiver.handle({
			tag: 'message',
			attrs: { from: 'g@g.us', participant: 'bot@bot', id: 'B1', type: 'reaction' },
			content: [{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: new Uint8Array(20) }],
		})
		await receiver.idle()
		expect(messages).toHaveLength(0)
		expect(sent.map((n) => n.tag)).toEqual(['ack'])
		expect(sent[0]!.attrs['error']).toBe('495')
		expect(undecryptable).toHaveLength(0)
		expect(unavailable).toHaveLength(1)
		expect(unavailable[0]).toMatchObject({
			id: 'B1',
			from: 'g@g.us',
			participant: 'bot@bot',
			reason: 'bot',
			kind: 'reaction',
		})
	})

	it('reports a bad authentication tag (known secret) as one unavailable bot reply', async () => {
		const { receiver, sent, messages, unavailable, alice, creds } = await setup()
		const secret = Buffer.alloc(32, 5)
		const orig = await alice.encrypt(
			'bob',
			1,
			pad(text('@meta ai hi', { messageContextInfo: { messageSecret: secret } })),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'ORIG2', type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: orig.type }, content: orig.ciphertext }],
		})
		const bot = '867051314767696@bot'
		const answer = encryptMsmsg(
			Buffer.alloc(32, 6), // a different secret: the tag cannot verify
			bot,
			{ id: 'BOTMSG2', target: creds.me!.lid!.replace(/:\d+@/, '@') },
			text('42'),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: bot, id: 'BOTMSG2', type: 'text' },
			content: [
				{ tag: 'meta', attrs: { target_id: 'ORIG2' } },
				{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: answer },
			],
		})
		await receiver.idle()
		expect(messages.map((m) => m.message['conversation'])).toEqual(['@meta ai hi'])
		expect(unavailable).toHaveLength(1)
		expect(unavailable[0]).toMatchObject({ id: 'BOTMSG2', from: bot, reason: 'bot' })
		expect(sent.filter((n) => n.tag === 'receipt' && n.attrs['type'] === 'retry')).toHaveLength(0)
		const acks = sent.filter((n) => n.tag === 'ack')
		expect(acks.find((n) => n.attrs['id'] === 'BOTMSG2')!.attrs['error']).toBe('495')
		expect(acks.find((n) => n.attrs['id'] === 'ORIG2')!.attrs['error']).toBeUndefined()
	})

	it('emits one unavailable event for a stanza with two failing msmsg children', async () => {
		const { receiver, sent, unavailable } = await setup()
		receiver.handle({
			tag: 'message',
			attrs: { from: '867051314767696@bot', id: 'B2', type: 'text' },
			content: [
				{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: new Uint8Array(20) },
				{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: new Uint8Array(24) },
			],
		})
		await receiver.idle()
		expect(unavailable).toHaveLength(1)
		expect(unavailable[0]!.reason).toBe('bot')
		expect(sent.filter((n) => n.tag === 'ack')).toHaveLength(1)
	})

	it('does not report a bot reply that opened', async () => {
		const { receiver, unavailable, alice, creds } = await setup()
		const secret = Buffer.alloc(32, 5)
		const orig = await alice.encrypt(
			'bob',
			1,
			pad(text('hi', { messageContextInfo: { messageSecret: secret } })),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'ORIG3', type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: orig.type }, content: orig.ciphertext }],
		})
		const bot = '867051314767696@bot'
		const answer = encryptMsmsg(
			secret,
			bot,
			{ id: 'BOTMSG3', target: creds.me!.lid!.replace(/:\d+@/, '@') },
			text('42'),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: bot, id: 'BOTMSG3', type: 'text' },
			content: [
				{ tag: 'meta', attrs: { target_id: 'ORIG3' } },
				{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: answer },
			],
		})
		await receiver.idle()
		expect(unavailable).toHaveLength(0)
	})

	it('nacks an undecryptable msmsg of the Meta AI side chat (495) and surfaces nothing', async () => {
		const { receiver, sent, messages, unavailable, undecryptable } = await setup()
		receiver.handle({
			tag: 'message',
			attrs: { from: '2942131436135992@bot', id: 'S1', type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: new Uint8Array(20) }],
		})
		await receiver.idle()
		expect(messages).toHaveLength(0)
		expect(unavailable).toHaveLength(0)
		expect(undecryptable).toHaveLength(0)
		expect(sent.filter((n) => n.tag === 'receipt')).toHaveLength(0)
		expect(sent).toHaveLength(1)
		expect(sent[0]).toMatchObject({ tag: 'ack', attrs: { id: 'S1', error: '495' } })
	})

	it('does not treat the side-chat bot as the chat when it is only a group participant', async () => {
		const { receiver, unavailable } = await setup()
		receiver.handle({
			tag: 'message',
			attrs: {
				from: '120363000000000001@g.us',
				participant: '2942131436135992@bot',
				id: 'S2',
				type: 'text',
			},
			content: [{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: new Uint8Array(20) }],
		})
		await receiver.idle()
		expect(unavailable).toHaveLength(1)
		expect(unavailable[0]!.reason).toBe('bot')
	})

	it('still retries a failed Signal envelope that sits next to an msmsg child', async () => {
		const { receiver, sent, unavailable } = await setup()
		receiver.handle({
			tag: 'message',
			attrs: { from: 'carol:1@s.whatsapp.net', id: 'M9', type: 'text', t: '1' },
			content: [
				{ tag: 'enc', attrs: { v: '2', type: 'msmsg' }, content: new Uint8Array(20) },
				{ tag: 'enc', attrs: { v: '2', type: 'msg' }, content: new Uint8Array(40).fill(9) },
			],
		})
		await receiver.idle()
		expect(sent.some((n) => n.tag === 'receipt' && n.attrs['type'] === 'retry')).toBe(true)
		// The Signal sibling stands for the message: no bot event, and the ack is a plain one (no 495).
		expect(unavailable).toHaveLength(0)
		expect(sent.find((n) => n.tag === 'ack')!.attrs['error']).toBeUndefined()
	})
})

describe('Receiver: pre-keys', () => {
	it('uploads a batch when the server count is low and persists the id counter', async () => {
		const creds = initAuthCreds()
		const storage = new FileSignalStorage(
			mkdtempSync(join(tmpdir(), 'velowa-sig-')),
			creds.signedIdentityKey,
			creds.registrationId,
		)
		const sent: BinaryNode[] = []
		const receiver: Receiver = new Receiver({
			creds,
			saveCreds() {},
			lids: new LidMap(),
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: (n) => {
				sent.push(n)
				const content =
					n.attrs['type'] === 'get' ? [{ tag: 'count', attrs: { value: '0' } }] : undefined
				queueMicrotask(() =>
					receiver.handle({
						tag: 'iq',
						attrs: { id: n.attrs['id']!, type: 'result', from: 's.whatsapp.net' },
						...(content && { content }),
					}),
				)
			},
		})
		await receiver.ensurePreKeys()
		const upload = sent.find((n) => n.attrs['type'] === 'set')!
		expect(upload.attrs['xmlns']).toBe('encrypt')
		const parts = upload.content as BinaryNode[]
		expect(parts.map((p) => p.tag)).toEqual(['registration', 'type', 'identity', 'list', 'skey'])
		const list = parts[3]!.content as BinaryNode[]
		expect(list).toHaveLength(30)
		expect(Array.from((list[0]!.content as BinaryNode[])[0]!.content as Uint8Array)).toEqual([
			0, 0, 1,
		])
		expect(creds.nextPreKeyId).toBe(31)
		expect(await storage.loadPreKey(30)).toBeDefined()
	})

	it('does not upload when the server still has enough', async () => {
		const creds = initAuthCreds()
		const storage = new FileSignalStorage(
			mkdtempSync(join(tmpdir(), 'velowa-sig-')),
			creds.signedIdentityKey,
			creds.registrationId,
		)
		const sent: BinaryNode[] = []
		const receiver: Receiver = new Receiver({
			creds,
			saveCreds() {},
			lids: new LidMap(),
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: (n) => {
				sent.push(n)
				queueMicrotask(() =>
					receiver.handle({
						tag: 'iq',
						attrs: { id: n.attrs['id']!, type: 'result' },
						content: [{ tag: 'count', attrs: { value: '50' } }],
					}),
				)
			},
		})
		await receiver.ensurePreKeys()
		expect(sent).toHaveLength(1)
		expect(creds.nextPreKeyId).toBe(1)
	})
})

describe('Receiver: digest key validation', () => {
	function setupDigest(reply: (n: BinaryNode) => BinaryNode) {
		const creds = initAuthCreds()
		const storage = new FileSignalStorage(
			mkdtempSync(join(tmpdir(), 'velowa-sig-')),
			creds.signedIdentityKey,
			creds.registrationId,
		)
		const sent: BinaryNode[] = []
		const receiver: Receiver = new Receiver({
			creds,
			saveCreds() {},
			lids: new LidMap(),
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			// Only the first request (the <digest> query) gets `reply`; a follow-up upload always succeeds
			// plainly, same as the real server would once it has accepted a fresh key bundle.
			send: (n) => {
				sent.push(n)
				const isDigestQuery = n.attrs['type'] === 'get'
				queueMicrotask(() =>
					receiver.handle(
						isDigestQuery ? reply(n) : { tag: 'iq', attrs: { id: n.attrs['id']!, type: 'result' } },
					),
				)
			},
		})
		return { receiver, sent, creds }
	}

	it('re-uploads the key bundle when the server has no digest record (404)', async () => {
		const { receiver, sent, creds } = setupDigest((n) => ({
			tag: 'iq',
			attrs: { id: n.attrs['id']!, type: 'error' },
			content: [{ tag: 'error', attrs: { code: '404', text: 'item-not-found' } }],
		}))
		await receiver.validateDigestKey()
		expect(sent[0]!.content).toEqual([{ tag: 'digest', attrs: {} }])
		const upload = sent.find((n) => n.attrs['type'] === 'set')
		expect(upload?.attrs['xmlns']).toBe('encrypt')
		expect(creds.nextPreKeyId).toBe(31)
	})

	it('does not re-upload on an unrelated server error', async () => {
		const { receiver, sent, creds } = setupDigest((n) => ({
			tag: 'iq',
			attrs: { id: n.attrs['id']!, type: 'error' },
			content: [{ tag: 'error', attrs: { code: '503' } }],
		}))
		await receiver.validateDigestKey()
		expect(sent).toHaveLength(1)
		expect(creds.nextPreKeyId).toBe(1)
	})

	it('does not re-upload on a successful response, even with a mismatched registration id', async () => {
		const { receiver, sent, creds } = setupDigest((n) => ({
			tag: 'iq',
			attrs: { id: n.attrs['id']!, type: 'result' },
			content: [
				{
					tag: 'digest',
					attrs: {},
					content: [{ tag: 'registration', attrs: {}, content: Uint8Array.from([0, 0, 0, 99]) }],
				},
			],
		}))
		await receiver.validateDigestKey()
		expect(sent).toHaveLength(1)
		expect(creds.nextPreKeyId).toBe(1)
	})
})

describe('helpers', () => {
	it('unpads and rejects bad padding', () => {
		expect(Array.from(unpadRandomMax16(Uint8Array.from([1, 2, 3, 2, 2])))).toEqual([1, 2, 3])
		expect(() => unpadRandomMax16(Uint8Array.from([1, 2, 0]))).toThrow()
		expect(() => unpadRandomMax16(Uint8Array.from([1, 99]))).toThrow()
		expect(() => unpadRandomMax16(new Uint8Array())).toThrow()
	})

	it('builds acks like WA Web', () => {
		const ack = buildAck({
			tag: 'receipt',
			attrs: { id: 'r', from: 'g@g.us', participant: 'p@lid', type: 'read' },
		})
		expect(ack).toEqual({
			tag: 'ack',
			attrs: { id: 'r', to: 'g@g.us', class: 'receipt', participant: 'p@lid', type: 'read' },
		})
	})

	it('never echoes type on a <notification type="encrypt"> ack, even though every other type is echoed', () => {
		const ack = buildAck({
			tag: 'notification',
			attrs: { id: 'n1', from: 'a@s.whatsapp.net', type: 'encrypt' },
		})
		expect(ack).toEqual({
			tag: 'ack',
			attrs: { id: 'n1', to: 'a@s.whatsapp.net', class: 'notification' },
		})
		// a different notification type still gets its type echoed
		expect(
			buildAck({
				tag: 'notification',
				attrs: { id: 'n2', from: 'a@s.whatsapp.net', type: 'picture' },
			}),
		).toMatchObject({ attrs: { type: 'picture' } })
	})

	it('adds an error attribute to an ack only when one is given (nack)', () => {
		const node = { tag: 'message', attrs: { id: 'm1', from: '4915600000000@s.whatsapp.net' } }
		expect(buildAck(node).attrs['error']).toBeUndefined()
		expect(buildAck(node, undefined, 495).attrs['error']).toBe('495')
	})

	it('omits participant on a receipt ack when it only duplicates from, but keeps it otherwise', () => {
		const same = buildAck({
			tag: 'receipt',
			attrs: { id: 'r1', from: 'a@s.whatsapp.net', participant: 'a@s.whatsapp.net' },
		})
		expect(same.attrs['participant']).toBeUndefined()
		const different = buildAck({
			tag: 'receipt',
			attrs: { id: 'r2', from: 'g@g.us', participant: 'p@lid' },
		})
		expect(different.attrs['participant']).toBe('p@lid')
	})

	it('learns the PN from a LID-addressed stanza carrying a *_pn cross-reference', () => {
		const lids = new LidMap()
		noteLidFromAttrs(
			{
				from: '34111111111111@lid',
				addressing_mode: 'lid',
				sender_pn: '34600000000@s.whatsapp.net',
			},
			lids,
		)
		expect(lids.pnUser('34111111111111')).toBe('34600000000')
	})

	it('learns the LID from a legacy PN-addressed stanza carrying a *_lid cross-reference', () => {
		const lids = new LidMap()
		noteLidFromAttrs(
			{ participant: '34600000000@s.whatsapp.net', participant_lid: '34111111111111@lid' },
			lids,
		)
		expect(lids.lidUser('34600000000')).toBe('34111111111111')
	})

	it('prefers participant over from, and is a no-op without either', () => {
		const lids = new LidMap()
		noteLidFromAttrs(
			{
				from: 'g@g.us',
				participant: '34111111111111@lid',
				participant_pn: '34600000000@s.whatsapp.net',
			},
			lids,
		)
		expect(lids.pnUser('34111111111111')).toBe('34600000000')

		const empty = new LidMap()
		noteLidFromAttrs({ id: 'x' }, empty)
		expect(empty.pnUser('34111111111111')).toBeUndefined()
	})

	it('is a no-op when no alt cross-reference attribute is present', () => {
		const lids = new LidMap()
		noteLidFromAttrs({ from: '34111111111111@lid', addressing_mode: 'lid' }, lids)
		expect(lids.pnUser('34111111111111')).toBeUndefined()
	})
})

describe('Receiver: identity change', () => {
	async function sendIdentityChange(from: string) {
		const { receiver, storage } = await setup()
		await storage.storeSession('mallory', 0, Buffer.from([1]))
		await storage.storeSession('mallory', 1, Buffer.from([1]))
		receiver.handle({
			tag: 'notification',
			attrs: { from, type: 'encrypt', id: 'IC1' },
			content: [{ tag: 'identity', attrs: {}, content: [] }],
		})
		await receiver.idle()
		return storage
	}

	it('drops the primary session so the next send rebuilds it', async () => {
		const storage = await sendIdentityChange('mallory@s.whatsapp.net')
		expect(await storage.loadSession('mallory', 0)).toBeUndefined()
	})

	it('leaves a companion device alone (only the primary identity matters)', async () => {
		const storage = await sendIdentityChange('mallory:1@s.whatsapp.net')
		expect(await storage.loadSession('mallory', 0)).toBeDefined()
		expect(await storage.loadSession('mallory', 1)).toBeDefined()
	})

	it('ignores our own account (clearing it would break our own devices)', async () => {
		const storage = await sendIdentityChange('4915600000000@s.whatsapp.net')
		expect(await storage.loadSession('mallory', 0)).toBeDefined()
	})

	it('removes the session under the LID form too, when the pairing is known', async () => {
		const { storage, creds } = await setup()
		const lids = new LidMap()
		lids.set('mallory@s.whatsapp.net', '222222222222@lid')
		const withLids = new Receiver({
			creds,
			saveCreds() {},
			lids,
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
		})
		await storage.storeSession('222222222222', 0, Buffer.from([1]))
		withLids.handle({
			tag: 'notification',
			attrs: { from: '222222222222@lid', type: 'encrypt', id: 'IC2' },
			content: [{ tag: 'identity', attrs: {}, content: [] }],
		})
		await withLids.idle()
		expect(await storage.loadSession('222222222222', 0)).toBeUndefined()
	})

	it('refuses to delete our own session via a poisoned LID pairing for the stanza address', async () => {
		const { storage, creds } = await setup()
		const lids = new LidMap()
		// A forged/stale pairing (e.g. from `noteLidFromAttrs` on an untrusted stanza) claims evil@lid's PN
		// is our own number - the notification's own address ("evil") is not ours, only the resolved target is.
		lids.set('evil@lid', `${creds.me!.id.split(':')[0]}@s.whatsapp.net`)
		const withLids = new Receiver({
			creds,
			saveCreds() {},
			lids,
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
		})
		await storage.storeSession(creds.me!.id.split(':')[0]!, 0, Buffer.from([1]))
		withLids.handle({
			tag: 'notification',
			attrs: { from: 'evil@lid', type: 'encrypt', id: 'IC3' },
			content: [{ tag: 'identity', attrs: {}, content: [] }],
		})
		await withLids.idle()
		expect(await storage.loadSession(creds.me!.id.split(':')[0]!, 0)).toBeDefined()
	})

	it("fires onIdentityChange for a peer's changed identity, so the app can show a security-code notice", async () => {
		const { storage, creds } = await setup()
		const lids = new LidMap()
		const changed: string[] = []
		const withCallback = new Receiver({
			creds,
			saveCreds() {},
			lids,
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
			onIdentityChange: (jid) => changed.push(jid),
		})
		withCallback.handle({
			tag: 'notification',
			attrs: { from: 'mallory@s.whatsapp.net', type: 'encrypt', id: 'IC4' },
			content: [{ tag: 'identity', attrs: {}, content: [] }],
		})
		await withCallback.idle()
		expect(changed).toEqual(['mallory@s.whatsapp.net'])
	})

	it('never fires onIdentityChange for our own account', async () => {
		const { storage, creds } = await setup()
		const lids = new LidMap()
		const changed: string[] = []
		const withCallback = new Receiver({
			creds,
			saveCreds() {},
			lids,
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
			onIdentityChange: (jid) => changed.push(jid),
		})
		withCallback.handle({
			tag: 'notification',
			attrs: { from: creds.me!.id, type: 'encrypt', id: 'IC5' },
			content: [{ tag: 'identity', attrs: {}, content: [] }],
		})
		await withCallback.idle()
		expect(changed).toEqual([])
	})
})

describe('Receiver: app-state key shares', () => {
	async function shareFrom(authorJid: string, category: string | undefined = 'peer') {
		const keys: { keyId: Uint8Array; keyData: Uint8Array }[][] = []
		const w = await setup()
		const share = text('', {
			protocolMessage: {
				type: 'APP_STATE_SYNC_KEY_SHARE',
				appStateSyncKeyShare: {
					keys: [{ keyId: { keyId: Buffer.from([1]) }, keyData: { keyData: Buffer.alloc(32, 5) } }],
				},
			},
		})
		const enc = await w.alice.encrypt('bob', 1, pad(share))
		const withHook = new Receiver({
			creds: w.creds,
			saveCreds() {},
			lids: new LidMap(),
			storage: w.storage,
			cipher: createSignalCipher(w.storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
			onAppStateKeys: (k) => keys.push(k),
		})
		withHook.handle({
			tag: 'message',
			attrs: { from: authorJid, id: 'K1', type: 'text', ...(category && { category }) },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await withHook.idle()
		return keys
	}

	it('accepts keys from our own account (phone, by LID or number)', async () => {
		expect(await shareFrom('48699911223344@lid')).toHaveLength(1)
	})

	it('drops keys that do not arrive as a peer message, even from our own account', async () => {
		expect(await shareFrom('48699911223344@lid', '')).toHaveLength(0)
	})

	it('does not treat the same digits in another address family as ours', async () => {
		expect(await shareFrom('48699911223344@s.whatsapp.net')).toHaveLength(0)
	})

	it('drops keys shared by anyone else', async () => {
		expect(await shareFrom('4915699999999@s.whatsapp.net')).toHaveLength(0)
	})
})

describe('Receiver: LID migration mapping sync', () => {
	type Mapping = { pn: number; assignedLid: number; latestLid?: number }
	const payload = (mappings: Mapping[]) =>
		Buffer.from(encodeProto('LIDMigrationMappingSyncPayload', { pnToLidMappings: mappings }))

	async function pushFrom(
		authorJid: string,
		encoded: Buffer,
		category: string | undefined = 'peer',
	) {
		const lids = new LidMap()
		const w = await setup()
		const body = text('', {
			protocolMessage: {
				type: 'LID_MIGRATION_MAPPING_SYNC',
				lidMigrationMappingSyncMessage: { encodedMappingPayload: encoded },
			},
		})
		const enc = await w.alice.encrypt('bob', 1, pad(body))
		const r = new Receiver({
			creds: w.creds,
			saveCreds() {},
			lids,
			storage: w.storage,
			cipher: createSignalCipher(w.storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
		})
		r.handle({
			tag: 'message',
			attrs: { from: authorJid, id: 'L1', type: 'text', ...(category && { category }) },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await r.idle()
		return lids
	}

	const PRIMARY = '48699911223344@lid'

	it('learns the pairs the primary pushes', async () => {
		const lids = await pushFrom(
			PRIMARY,
			payload([{ pn: 4915600000000, assignedLid: 111111111111 }]),
		)
		expect(lids.lidUser('4915600000000')).toBe('111111111111')
		expect(lids.pnUser('111111111111')).toBe('4915600000000')
	})

	it('prefers latestLid, and falls back to assignedLid when it is 0 or absent', async () => {
		const lids = await pushFrom(
			PRIMARY,
			payload([
				{ pn: 4915600000001, assignedLid: 111111111111, latestLid: 222222222222 },
				{ pn: 4915600000002, assignedLid: 333333333333, latestLid: 0 },
				{ pn: 4915600000003, assignedLid: 444444444444 },
			]),
		)
		expect(lids.lidUser('4915600000001')).toBe('222222222222')
		expect(lids.lidUser('4915600000002')).toBe('333333333333')
		expect(lids.lidUser('4915600000003')).toBe('444444444444')
	})

	it('skips entries with a zero phone number or no usable LID', async () => {
		const lids = await pushFrom(
			PRIMARY,
			payload([
				{ pn: 0, assignedLid: 111111111111 },
				{ pn: 4915600000001, assignedLid: 0 },
				{ pn: 4915600000002, assignedLid: 333333333333 },
			]),
		)
		expect(lids.lidUser('4915600000001')).toBeUndefined()
		expect(lids.pnUser('111111111111')).toBeUndefined()
		expect(lids.lidUser('4915600000002')).toBe('333333333333')
	})

	it('ignores pushes from a linked device of ours, other accounts, or non-peer stanzas', async () => {
		const p = payload([{ pn: 4915600000000, assignedLid: 111111111111 }])
		expect((await pushFrom('48699911223344:2@lid', p)).lidUser('4915600000000')).toBeUndefined()
		expect(
			(await pushFrom('4915699999999@s.whatsapp.net', p)).lidUser('4915600000000'),
		).toBeUndefined()
		expect((await pushFrom(PRIMARY, p, '')).lidUser('4915600000000')).toBeUndefined()
	})

	it('hands the whole push to the map in one batch, so it is saved once', async () => {
		const setMany = vi.spyOn(LidMap.prototype, 'setMany')
		const set = vi.spyOn(LidMap.prototype, 'set')
		try {
			await pushFrom(
				PRIMARY,
				payload([
					{ pn: 4915600000001, assignedLid: 111111111111 },
					{ pn: 4915600000002, assignedLid: 222222222222 },
					{ pn: 4915600000003, assignedLid: 333333333333 },
				]),
			)
			expect(setMany).toHaveBeenCalledTimes(1)
			expect(setMany.mock.calls[0]![0]).toHaveLength(3)
			expect(set).not.toHaveBeenCalled()
		} finally {
			setMany.mockRestore()
			set.mockRestore()
		}
	})

	it('survives a payload that is not valid protobuf', async () => {
		const lids = await pushFrom(PRIMARY, Buffer.from([0xff, 0xff, 0xff]))
		expect(lids.lidUser('4915600000000')).toBeUndefined()
	})
})

describe('Receiver: peer-data answers', () => {
	type Answer = { requestId?: string; stanzaId?: string; responseCode?: string }
	const resendBytes = Buffer.from([7, 7, 7])
	const fullAnswer = (code: number, requestId = 'REQ1') => ({
		fullHistorySyncOnDemandRequestResponse: { requestMetadata: { requestId }, responseCode: code },
	})

	async function answerFrom(
		authorJid: string,
		response: Record<string, unknown>,
		{ category = 'peer', hooks = 'both' }: { category?: string; hooks?: 'both' | 'full' } = {},
	) {
		const full: Answer[] = []
		const resent: Uint8Array[] = []
		const w = await setup()
		const body = text('', {
			protocolMessage: {
				type: 'PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE',
				peerDataOperationRequestResponseMessage: { stanzaId: 'REQ1', ...response },
			},
		})
		const enc = await w.alice.encrypt('bob', 1, pad(body))
		const r = new Receiver({
			creds: w.creds,
			saveCreds() {},
			lids: new LidMap(),
			storage: w.storage,
			cipher: createSignalCipher(w.storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
			onFullHistorySyncResponse: (a) => full.push(a),
			...(hooks === 'both' && { onResentMessage: (b: Uint8Array) => resent.push(b) }),
		})
		r.handle({
			tag: 'message',
			attrs: { from: authorJid, id: 'P1', type: 'text', category },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await r.idle()
		return { full, resent }
	}

	it('routes a full-history answer to its own callback with the response code as a name', async () => {
		const { full, resent } = await answerFrom('48699911223344@lid', {
			peerDataOperationRequestType: 'FULL_HISTORY_SYNC_ON_DEMAND',
			peerDataOperationResult: [fullAnswer(2)],
		})
		expect(full).toEqual([
			{ requestId: 'REQ1', stanzaId: 'REQ1', responseCode: 'DECLINED_SHARING_HISTORY' },
		])
		expect(resent).toEqual([])
	})

	it('names every response code and survives a code it does not know', async () => {
		const names = [
			'REQUEST_SUCCESS',
			'REQUEST_TIME_EXPIRED',
			'DECLINED_SHARING_HISTORY',
			'GENERIC_ERROR',
			'ERROR_REQUEST_ON_NON_SMB_PRIMARY',
			'ERROR_HOSTED_DEVICE_NOT_CONNECTED',
			'ERROR_HOSTED_DEVICE_LOGIN_TIME_NOT_SET',
			'ERROR_MULTI_PROVIDER_NOT_CONFIGURED',
		]
		for (const [code, name] of names.entries()) {
			const { full } = await answerFrom('48699911223344@lid', {
				peerDataOperationRequestType: 'FULL_HISTORY_SYNC_ON_DEMAND',
				peerDataOperationResult: [fullAnswer(code)],
			})
			expect(full[0]!.responseCode).toBe(name)
		}
		const { full } = await answerFrom('48699911223344@lid', {
			peerDataOperationRequestType: 'FULL_HISTORY_SYNC_ON_DEMAND',
			peerDataOperationResult: [fullAnswer(99)],
		})
		expect(full[0]!.responseCode).toBe('UNKNOWN')
	})

	it('delivers the answer even when no resend callback is set', async () => {
		const { full } = await answerFrom(
			'48699911223344@lid',
			{
				peerDataOperationRequestType: 'FULL_HISTORY_SYNC_ON_DEMAND',
				peerDataOperationResult: [fullAnswer(0)],
			},
			{ hooks: 'full' },
		)
		expect(full).toHaveLength(1)
	})

	it('rejects an answer from a linked device of ours (not device 0), a stranger or a non-peer stanza', async () => {
		const response = {
			peerDataOperationRequestType: 'FULL_HISTORY_SYNC_ON_DEMAND',
			peerDataOperationResult: [fullAnswer(0)],
		}
		expect((await answerFrom('48699911223344:5@lid', response)).full).toEqual([])
		expect((await answerFrom('4915699999999@s.whatsapp.net', response)).full).toEqual([])
		expect((await answerFrom('48699911223344@lid', response, { category: '' })).full).toEqual([])
	})

	it('keeps the placeholder resend path: typed 4 and untyped answers resend, never emit a full-history answer', async () => {
		const resend = {
			peerDataOperationResult: [
				{ placeholderMessageResendResponse: { webMessageInfoBytes: resendBytes } },
			],
		}
		const typed = await answerFrom('48699911223344@lid', {
			peerDataOperationRequestType: 'PLACEHOLDER_MESSAGE_RESEND',
			...resend,
		})
		expect(typed.resent).toHaveLength(1)
		expect(typed.full).toEqual([])
		const untyped = await answerFrom('48699911223344@lid', resend)
		expect(untyped.resent).toHaveLength(1)
		expect(untyped.full).toEqual([])
	})

	it('does not hand a full-history answer to the resend path, nor a resend answer to the full-history one', async () => {
		const { resent, full } = await answerFrom('48699911223344@lid', {
			peerDataOperationRequestType: 'PLACEHOLDER_MESSAGE_RESEND',
			peerDataOperationResult: [fullAnswer(0)],
		})
		expect(full).toEqual([])
		expect(resent).toEqual([])
	})

	it('ignores answers typed as something else', async () => {
		const { full, resent } = await answerFrom('48699911223344@lid', {
			peerDataOperationRequestType: 'HISTORY_SYNC_ON_DEMAND',
			peerDataOperationResult: [
				fullAnswer(0),
				{ placeholderMessageResendResponse: { webMessageInfoBytes: resendBytes } },
			],
		})
		expect(full).toEqual([])
		expect(resent).toEqual([])
	})
})

describe('Receiver: channel posts', () => {
	it('decodes <plaintext> posts without padding and without a delivery receipt', async () => {
		const { receiver, sent, messages } = await setup()
		receiver.handle({
			tag: 'message',
			attrs: { from: '1203630000@newsletter', id: 'N1', type: 'text', server_id: '77' },
			content: [{ tag: 'plaintext', attrs: {}, content: text('post') }],
		})
		await receiver.idle()
		expect(messages[0]!.message['conversation']).toBe('post')
		expect(sent.map((n) => n.tag)).toEqual(['ack'])
	})

	it('does not ask for a retry when a plaintext post is malformed', async () => {
		const { receiver, sent } = await setup()
		receiver.handle({
			tag: 'message',
			attrs: { from: '1203630000@newsletter', id: 'N2', type: 'text' },
			content: [{ tag: 'plaintext', attrs: {}, content: new Uint8Array([0xff, 0xff, 0xff]) }],
		})
		await receiver.idle()
		expect(sent.some((n) => n.attrs['type'] === 'retry')).toBe(false)
	})
})

describe('Receiver: poll votes', () => {
	// Independent oracle: the HMAC form of the key derivation, written out as the reference does it.
	function encryptVote(
		secret: Buffer,
		pollId: string,
		creator: string,
		voter: string,
		hashes: Buffer[],
	) {
		const sign = Buffer.concat([
			Buffer.from(pollId),
			Buffer.from(creator),
			Buffer.from(voter),
			Buffer.from('Poll Vote'),
			Buffer.from([1]),
		])
		const key0 = createHmac('sha256', Buffer.alloc(32)).update(secret).digest()
		const key = createHmac('sha256', key0).update(sign).digest()
		const iv = Buffer.alloc(12, 4)
		const c = createCipheriv('aes-256-gcm', key, iv)
		c.setAAD(Buffer.from(`${pollId}\0${voter}`))
		const plain = Buffer.concat(
			hashes.map((h) => Buffer.concat([Buffer.from([0x0a, h.length]), h])),
		)
		return { encPayload: Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]), encIv: iv }
	}

	it('decrypts a vote on a poll we sent and maps hashes to option names', async () => {
		const { receiver, messages, alice } = await setup()
		const secret = Buffer.alloc(32, 8)
		const pollId = '3EB0POLL1'
		receiver.rememberOwn(pollId, 'alice:2@s.whatsapp.net', {
			messageContextInfo: { messageSecret: secret },
			pollCreationMessageV3: {
				name: 'Pizza?',
				options: [{ optionName: 'Ja' }, { optionName: 'Nein' }],
			},
		})
		const voter = 'alice:2@s.whatsapp.net'
		const vote = encryptVote(secret, pollId, '4915600000000:23@s.whatsapp.net', voter, [
			createHash('sha256').update('Nein').digest(),
		])
		const enc = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					pollUpdateMessage: {
						pollCreationMessageKey: { id: pollId, fromMe: true, remoteJid: voter },
						vote,
						senderTimestampMs: Date.now(),
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: voter, id: 'V1', type: 'poll' },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await receiver.idle()
		expect(messages[0]!.message['pollVote']).toEqual({
			pollId,
			selected: [createHash('sha256').update('Nein').digest('hex')],
			options: ['Nein'],
		})
	})

	it('reports a vote whose poll secret is unknown instead of failing the message', async () => {
		const { receiver, messages, alice } = await setup()
		const enc = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					pollUpdateMessage: {
						pollCreationMessageKey: { id: 'UNKNOWN', remoteJid: 'x' },
						vote: { encPayload: Buffer.alloc(40), encIv: Buffer.alloc(12) },
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'V2', type: 'poll' },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await receiver.idle()
		expect(messages[0]!.message['pollVote']).toMatchObject({
			pollId: 'UNKNOWN',
			error: expect.stringContaining('unknown'),
		})
	})

	it("decrypts a vote encrypted under the voter's LID when the stanza only names their phone number", async () => {
		const { storage, creds, messages, alice } = await setup()
		const lids = new LidMap()
		lids.set('alice@s.whatsapp.net', '999999999999@lid')
		const withLids = new Receiver({
			creds,
			saveCreds() {},
			lids,
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
			onMessage: (m) => messages.push(m),
		})
		const secret = Buffer.alloc(32, 8)
		const pollId = '3EB0POLLLID'
		withLids.rememberOwn(pollId, 'alice:2@s.whatsapp.net', {
			messageContextInfo: { messageSecret: secret },
			pollCreationMessageV3: {
				name: 'Pizza?',
				options: [{ optionName: 'Ja' }, { optionName: 'Nein' }],
			},
		})
		// The vote is HKDF-keyed over the voter's LID (no device, as `LidMap.swap` returns it) - the stanza
		// below still addresses the voter by phone number, as `#pollVote`'s only record of them.
		const vote = encryptVote(
			secret,
			pollId,
			'4915600000000:23@s.whatsapp.net',
			'999999999999@lid',
			[createHash('sha256').update('Ja').digest()],
		)
		const enc = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					pollUpdateMessage: {
						pollCreationMessageKey: {
							id: pollId,
							fromMe: true,
							remoteJid: 'alice:2@s.whatsapp.net',
						},
						vote,
						senderTimestampMs: Date.now(),
					},
				}),
			),
		)
		withLids.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'V3', type: 'poll' },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await withLids.idle()
		expect(messages[0]!.message['pollVote']).toMatchObject({ pollId, options: ['Ja'] })
	})
})

describe('Receiver: comments/reactions - LID/PN fallback', () => {
	it("decrypts a comment encrypted under the commenter's LID when the stanza only names their phone number", async () => {
		const { storage, creds, messages, alice } = await setup()
		const lids = new LidMap()
		lids.set('alice@s.whatsapp.net', '999999999999@lid')
		const withLids = new Receiver({
			creds,
			saveCreds() {},
			lids,
			storage,
			cipher: createSignalCipher(storage),
			logger: new ProtocolLogger({ enabled: false }),
			send: () => {},
			onMessage: (m) => messages.push(m),
		})
		const secret = Buffer.alloc(32, 9)
		withLids.rememberOwn('POST1', 'alice:2@s.whatsapp.net', {
			messageContextInfo: { messageSecret: secret },
		})
		// `#addon` strips the device suffix from both sides before hashing; the fallback must use the same
		// device-less forms `LidMap.swap` returns.
		const enc = encryptAddon(
			{ extendedTextMessage: { text: 'nice' } },
			{
				parentMsgId: 'POST1',
				parentSenderJid: creds.me!.id.split(':')[0]! + '@s.whatsapp.net',
				modifierJid: '999999999999@lid',
				secret,
				useCase: 'Enc Comment',
			},
		)
		const stanza = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					encCommentMessage: {
						targetMessageKey: { id: 'POST1', fromMe: true, remoteJid: 'alice:2@s.whatsapp.net' },
						...enc,
					},
				}),
			),
		)
		withLids.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'C1' },
			content: [{ tag: 'enc', attrs: { v: '2', type: stanza.type }, content: stanza.ciphertext }],
		})
		await withLids.idle()
		expect(messages[0]!.message['addon']).toMatchObject({
			kind: 'Enc Comment',
			targetId: 'POST1',
			message: { extendedTextMessage: { text: 'nice' } },
		})
	})
})

describe('Receiver: secretEncryptedMessage (event/message/poll edits, poll-add-option)', () => {
	it('decrypts a MESSAGE_EDIT envelope from its own author and surfaces it as secretEdit', async () => {
		const { receiver, messages, alice } = await setup()
		const secret = Buffer.alloc(32, 11)
		// The real original message M1 arrives from alice, carrying its own messageSecret, so
		// #secretEncrypted can later check the edit's claimed editor against the author *we* recorded for
		// it (never the wire) - see `#secretEncrypted`.
		const orig = await alice.encrypt(
			'bob',
			1,
			pad(text('original', { messageContextInfo: { messageSecret: secret } })),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'M1', type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: orig.type }, content: orig.ciphertext }],
		})
		const enc = encryptAddon(
			{ extendedTextMessage: { text: 'corrected' } },
			{
				parentMsgId: 'M1',
				parentSenderJid: 'alice@s.whatsapp.net',
				modifierJid: 'alice@s.whatsapp.net',
				secret,
				useCase: 'Message Edit',
			},
		)
		const stanza = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					secretEncryptedMessage: {
						targetMessageKey: { id: 'M1', fromMe: false, remoteJid: 'alice:2@s.whatsapp.net' },
						secretEncType: 'MESSAGE_EDIT',
						...enc,
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'E1' },
			content: [{ tag: 'enc', attrs: { v: '2', type: stanza.type }, content: stanza.ciphertext }],
		})
		await receiver.idle()
		expect(messages[1]!.message['secretEdit']).toMatchObject({
			kind: 'MESSAGE_EDIT',
			targetId: 'M1',
			message: { extendedTextMessage: { text: 'corrected' } },
		})
	})

	it("refuses an edit from anyone but M1's actual, locally-recorded author - whatever targetMessageKey claims", async () => {
		// alice is a legitimate recipient of a message WE sent (so she genuinely knows its secret, same as
		// for a real reaction/comment) and tries to forge an edit of it, claiming - via the wire-controlled
		// targetMessageKey - that she is simply "editing her own message". Trusting `who` alone (an earlier,
		// incomplete fix) would accept this, since both HKDF roles would equal `who` either way; only
		// checking the *recorded* author (us, from `rememberOwn`) against `who` (alice) catches it.
		const { receiver, messages, alice } = await setup()
		const secret = Buffer.alloc(32, 11)
		receiver.rememberOwn('M1', 'alice:2@s.whatsapp.net', {
			messageContextInfo: { messageSecret: secret },
		})
		const enc = encryptAddon(
			{ extendedTextMessage: { text: 'forged' } },
			{
				parentMsgId: 'M1',
				parentSenderJid: 'alice@s.whatsapp.net', // the forged "I am editing my own message" claim
				modifierJid: 'alice@s.whatsapp.net',
				secret,
				useCase: 'Message Edit',
			},
		)
		const stanza = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					secretEncryptedMessage: {
						targetMessageKey: { id: 'M1', fromMe: true, remoteJid: 'alice:2@s.whatsapp.net' },
						secretEncType: 'MESSAGE_EDIT',
						...enc,
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'E1B' },
			content: [{ tag: 'enc', attrs: { v: '2', type: stanza.type }, content: stanza.ciphertext }],
		})
		await receiver.idle()
		expect(messages[0]!.message['secretEdit']).toMatchObject({
			kind: 'MESSAGE_EDIT',
			error: 'editor is not the author',
		})
	})

	it('reports a parent secret we never learned instead of failing the whole message', async () => {
		const { receiver, messages, alice } = await setup()
		const enc = { encPayload: Buffer.alloc(40), encIv: Buffer.alloc(12) }
		const stanza = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					secretEncryptedMessage: {
						targetMessageKey: { id: 'UNKNOWN', remoteJid: 'x' },
						secretEncType: 'MESSAGE_EDIT',
						...enc,
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'E2' },
			content: [{ tag: 'enc', attrs: { v: '2', type: stanza.type }, content: stanza.ciphertext }],
		})
		await receiver.idle()
		expect(messages[0]!.message['secretEdit']).toMatchObject({
			kind: 'MESSAGE_EDIT',
			targetId: 'UNKNOWN',
			error: expect.stringContaining('unknown'),
		})
	})

	it('skips MESSAGE_SCHEDULE (a different mechanism) instead of misreading it', async () => {
		const { receiver, messages, alice } = await setup()
		const enc = { encPayload: Buffer.alloc(40), encIv: Buffer.alloc(12) }
		const stanza = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					secretEncryptedMessage: {
						targetMessageKey: { id: 'M2', remoteJid: 'x' },
						secretEncType: 'MESSAGE_SCHEDULE',
						...enc,
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'E3' },
			content: [{ tag: 'enc', attrs: { v: '2', type: stanza.type }, content: stanza.ciphertext }],
		})
		await receiver.idle()
		expect(messages[0]!.message['secretEdit']).toBeUndefined()
	})

	it('resolves POLL_ADD_OPTION against the remembered poll creator, since any voter (not just the creator) may add one', async () => {
		const { receiver, messages, alice } = await setup()
		const secret = Buffer.alloc(32, 12)
		const pollId = '3EB0POLLADD'
		// A poll we created: `#notePoll` remembers our own (device-qualified) id as its creator.
		receiver.rememberOwn(pollId, 'alice:2@s.whatsapp.net', {
			messageContextInfo: { messageSecret: secret },
			pollCreationMessageV3: {
				name: 'Pizza?',
				options: [{ optionName: 'Ja' }, { optionName: 'Nein' }],
			},
		})
		// alice (not the creator) adds an option - legitimate, unlike an edit: the HKDF's "original sender"
		// is the poll's creator (us), its "modifier" is alice, two different people.
		const enc = encryptAddon(
			{
				pollAddOptionMessage: {
					pollCreationMessageKey: { remoteJid: 'alice:2@s.whatsapp.net', fromMe: true, id: pollId },
					addOption: { optionName: 'Vielleicht' },
				},
			},
			{
				parentMsgId: pollId,
				parentSenderJid: '4915600000000@s.whatsapp.net', // our own creator jid, bare
				modifierJid: 'alice@s.whatsapp.net',
				secret,
				useCase: 'Poll Add Option',
			},
		)
		const stanza = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					secretEncryptedMessage: {
						targetMessageKey: { id: pollId, fromMe: true, remoteJid: 'alice:2@s.whatsapp.net' },
						secretEncType: 'POLL_ADD_OPTION',
						...enc,
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'E4' },
			content: [{ tag: 'enc', attrs: { v: '2', type: stanza.type }, content: stanza.ciphertext }],
		})
		await receiver.idle()
		expect(messages[0]!.message['secretEdit']).toMatchObject({
			kind: 'POLL_ADD_OPTION',
			targetId: pollId,
			message: { pollAddOptionMessage: { addOption: { optionName: 'Vielleicht' } } },
		})
	})

	it('rejects POLL_ADD_OPTION for a poll we never saw created, instead of trusting the wire-claimed creator', async () => {
		const { receiver, messages, alice } = await setup()
		const secret = Buffer.alloc(32, 13)
		// The secret is known (e.g. shared some other way), but we never saw this poll's creation message -
		// `rememberOwn` with no pollCreation* field records the secret without populating `#polls`, so
		// there is no locally-known creator to authorize against.
		receiver.rememberOwn('UNKNOWNPOLL', 'alice:2@s.whatsapp.net', {
			messageContextInfo: { messageSecret: secret },
		})
		const enc = encryptAddon(
			{
				pollAddOptionMessage: {
					pollCreationMessageKey: {
						remoteJid: 'alice:2@s.whatsapp.net',
						fromMe: true,
						id: 'UNKNOWNPOLL',
					},
					addOption: { optionName: 'Vielleicht' },
				},
			},
			{
				parentMsgId: 'UNKNOWNPOLL',
				parentSenderJid: '4915600000000@s.whatsapp.net',
				modifierJid: 'alice@s.whatsapp.net',
				secret,
				useCase: 'Poll Add Option',
			},
		)
		const stanza = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					secretEncryptedMessage: {
						targetMessageKey: {
							id: 'UNKNOWNPOLL',
							fromMe: true,
							remoteJid: 'alice:2@s.whatsapp.net',
						},
						secretEncType: 'POLL_ADD_OPTION',
						...enc,
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: 'E5' },
			content: [{ tag: 'enc', attrs: { v: '2', type: stanza.type }, content: stanza.ciphertext }],
		})
		await receiver.idle()
		expect(messages[0]!.message['secretEdit']).toMatchObject({
			kind: 'POLL_ADD_OPTION',
			error: 'poll unknown',
		})
	})

	it('rejects a MESSAGE_EDIT whose author matches but whose chat does not', async () => {
		// alice is the right person, but M1 was recorded in a different chat than this envelope arrives in -
		// an id collision (or a replay into the wrong chat) must not let the edit through just because the
		// author happens to line up. `participant` is set explicitly on both stanzas so `author` (alice) and
		// `chat` (the group/chat id) vary independently, same as a real group vs. 1:1 would.
		const { receiver, messages, alice } = await setup()
		const secret = Buffer.alloc(32, 14)
		const orig = await alice.encrypt(
			'bob',
			1,
			pad(text('original', { messageContextInfo: { messageSecret: secret } })),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'chatA@g.us', participant: 'alice:2@s.whatsapp.net', id: 'M1', type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: orig.type }, content: orig.ciphertext }],
		})
		const enc = encryptAddon(
			{ extendedTextMessage: { text: 'x' } },
			{
				parentMsgId: 'M1',
				parentSenderJid: 'alice@s.whatsapp.net',
				modifierJid: 'alice@s.whatsapp.net',
				secret,
				useCase: 'Message Edit',
			},
		)
		const stanza = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					secretEncryptedMessage: {
						targetMessageKey: { id: 'M1', fromMe: false, remoteJid: 'chatA@g.us' },
						secretEncType: 'MESSAGE_EDIT',
						...enc,
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'chatB@g.us', participant: 'alice:2@s.whatsapp.net', id: 'E6' },
			content: [{ tag: 'enc', attrs: { v: '2', type: stanza.type }, content: stanza.ciphertext }],
		})
		await receiver.idle()
		expect(messages[1]!.message['secretEdit']).toMatchObject({
			kind: 'MESSAGE_EDIT',
			error: 'parent unknown',
		})
	})
})

describe('Receiver: poll data cannot be poisoned by peers', () => {
	it('a peer reusing the id of our poll changes neither its secret nor its options', async () => {
		const { receiver, messages, alice } = await setup()
		const secret = Buffer.alloc(32, 8)
		const pollId = '3EB0POLLX'
		receiver.rememberOwn(pollId, 'alice:2@s.whatsapp.net', {
			messageContextInfo: { messageSecret: secret },
			pollCreationMessageV3: {
				name: 'Echt?',
				options: [{ optionName: 'Ja' }, { optionName: 'Nein' }],
			},
		})
		// Mallory sends a message that reuses our poll's id, with a different secret and fake options
		const fake = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					messageContextInfo: { messageSecret: Buffer.alloc(32, 1) },
					pollCreationMessage: {
						name: 'Fake',
						options: [{ optionName: 'X' }, { optionName: 'Y' }],
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: 'alice:2@s.whatsapp.net', id: pollId, type: 'text' },
			content: [{ tag: 'enc', attrs: { v: '2', type: fake.type }, content: fake.ciphertext }],
		})
		await receiver.idle()
		expect(messages).toHaveLength(1)

		const voter = 'alice:2@s.whatsapp.net'
		const sign = Buffer.concat([
			Buffer.from(pollId),
			Buffer.from('4915600000000:23@s.whatsapp.net'),
			Buffer.from(voter),
			Buffer.from('Poll Vote'),
			Buffer.from([1]),
		])
		const key = createHmac('sha256', createHmac('sha256', Buffer.alloc(32)).update(secret).digest())
			.update(sign)
			.digest()
		const iv = Buffer.alloc(12, 6)
		const c = createCipheriv('aes-256-gcm', key, iv)
		c.setAAD(Buffer.from(`${pollId}\0${voter}`))
		const h = createHash('sha256').update('Ja').digest()
		const encPayload = Buffer.concat([
			c.update(Buffer.concat([Buffer.from([0x0a, h.length]), h])),
			c.final(),
			c.getAuthTag(),
		])
		const enc = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					pollUpdateMessage: {
						pollCreationMessageKey: { id: pollId, fromMe: true, remoteJid: voter },
						vote: { encPayload, encIv: iv },
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: voter, id: 'V9', type: 'poll' },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await receiver.idle()
		expect(messages[1]!.message['pollVote']).toMatchObject({ pollId, options: ['Ja'] })
	})
})

describe('Receiver: two peers using the same poll id', () => {
	it("keeps each peer's poll separate and does not let the second overwrite the first", async () => {
		const { receiver, messages, alice } = await setup()
		const id = 'SAMEID'
		const send = async (from: string, name: string, secret: number, options: string[]) => {
			const enc = await alice.encrypt(
				'bob',
				1,
				pad(
					text('', {
						messageContextInfo: { messageSecret: Buffer.alloc(32, secret) },
						pollCreationMessageV3: { name, options: options.map((optionName) => ({ optionName })) },
					}),
				),
			)
			receiver.handle({
				tag: 'message',
				attrs: { from, id, type: 'poll' },
				content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
			})
		}
		await send('alice:2@s.whatsapp.net', 'A', 1, ['a1', 'a2'])
		await send('alice:2@s.whatsapp.net', 'M', 2, ['m1', 'm2']) // same sender, same id, different content: the first one stays
		await receiver.idle()
		expect(messages).toHaveLength(2)
		// the secret of the first message with that id stays; the second does not replace it
		const secret = Buffer.alloc(32, 1)
		const voter = 'alice:2@s.whatsapp.net' // the only sender with a session in this fixture
		const sign = Buffer.concat([
			Buffer.from(id),
			Buffer.from('alice:2@s.whatsapp.net'),
			Buffer.from(voter),
			Buffer.from('Poll Vote'),
			Buffer.from([1]),
		])
		const key = createHmac('sha256', createHmac('sha256', Buffer.alloc(32)).update(secret).digest())
			.update(sign)
			.digest()
		const iv = Buffer.alloc(12, 2)
		const c = createCipheriv('aes-256-gcm', key, iv)
		c.setAAD(Buffer.from(`${id}\0${voter}`))
		const h = createHash('sha256').update('a2').digest()
		const encPayload = Buffer.concat([
			c.update(Buffer.concat([Buffer.from([0x0a, h.length]), h])),
			c.final(),
			c.getAuthTag(),
		])
		const enc = await alice.encrypt(
			'bob',
			1,
			pad(
				text('', {
					pollUpdateMessage: {
						pollCreationMessageKey: {
							id,
							participant: 'alice:2@s.whatsapp.net',
							remoteJid: 'g@g.us',
						},
						vote: { encPayload, encIv: iv },
					},
				}),
			),
		)
		receiver.handle({
			tag: 'message',
			attrs: { from: voter, id: 'VV', type: 'poll' },
			content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
		})
		await receiver.idle()
		expect(messages[2]!.message['pollVote']).toMatchObject({ pollId: id, options: ['a2'] })
	})
})

describe('Receiver: connection closed with requests in flight', () => {
	it('failPending rejects iq, message-ack and call-ack waiters with the typed error', async () => {
		const { receiver, sent } = await setup()
		const iq = receiver.request({ tag: 'iq', attrs: { id: 'Q1', type: 'get' } })
		const ack = receiver.sendAndWaitAck({ tag: 'message', attrs: { id: 'M1' } })
		const call = receiver.sendCallAndWait({ tag: 'call', attrs: { id: 'C1' } })
		const outcomes = Promise.allSettled([iq, ack, call])
		expect(sent.map((n) => n.attrs['id'])).toEqual(['Q1', 'M1', 'C1'])
		receiver.failPending()
		for (const o of await outcomes) {
			expect(o.status).toBe('rejected')
			expect((o as PromiseRejectedResult).reason).toBeInstanceOf(ConnectionClosedError)
		}
	})

	it('clears the timers and forgets the ids: a late answer is not handled, a new request works', async () => {
		vi.useFakeTimers()
		try {
			const { receiver } = await setup()
			const first = receiver.request({ tag: 'iq', attrs: { id: 'Q2', type: 'get' } })
			const settled = first.catch((e: unknown) => e)
			receiver.failPending(new ConnectionClosedError('gone'))
			expect(await settled).toMatchObject({ name: 'ConnectionClosedError', message: 'gone' })
			// the 20s timeout must not fire a second rejection or leave a timer behind
			expect(vi.getTimerCount()).toBe(0)
			expect(receiver.handle({ tag: 'iq', attrs: { type: 'result', id: 'Q2' } })).toBe(false)
			const next = receiver.request({ tag: 'iq', attrs: { id: 'Q3', type: 'get' } })
			expect(receiver.handle({ tag: 'iq', attrs: { type: 'result', id: 'Q3' } })).toBe(true)
			await expect(next).resolves.toMatchObject({ attrs: { id: 'Q3' } })
		} finally {
			vi.useRealTimers()
		}
	})

	it('failPending with nothing pending is a no-op', async () => {
		const { receiver } = await setup()
		expect(() => receiver.failPending()).not.toThrow()
	})
})
