import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { BinaryNode } from '../../src/codec/index.js'
import { newIdentityKeyPair } from '../../src/crypto/signal.js'
import { unpadRandomMax16 } from '../../src/client/receiver.js'
import { secretEncryptedMessage } from '../../src/client/features/message/comment.js'
import {
	deviceOf,
	generateMessageId,
	padRandomMax16,
	participantHash,
} from '../../src/client/sender.js'
import { decodeMsg, kids, signedDeviceIdentity, world } from '../helpers/world.testkit.js'

describe('Sender: 1:1', () => {
	it('fans out to every device, wrapping our own devices in deviceSentMessage', async () => {
		const { sender, stanzas, phone, bob0, bob1 } = await world()
		const id = await sender.sendText('4915611111111@s.whatsapp.net', 'hello bob')
		expect(id).toMatch(/^3EB0[0-9A-F]{18}$/)
		const st = stanzas[0]!
		expect(st.attrs['to']).toBe('4915611111111@s.whatsapp.net')
		expect(st.attrs['type']).toBe('text')
		expect(st.attrs['id']).toBe(id)
		const parts = kids(kids(st, 'participants')[0]!, 'to')
		expect(parts.map((p) => p.attrs['jid']).sort()).toEqual(
			[
				'4915600000000@s.whatsapp.net',
				'4915611111111:1@s.whatsapp.net',
				'4915611111111@s.whatsapp.net',
			].sort(),
		)
		expect(st.attrs['phash']).toBeUndefined() // Baileys does not put phash on the stanza
		expect(kids(st, 'reporting')).toHaveLength(1)
		expect(kids(kids(st, 'reporting')[0]!, 'reporting_token')[0]!.attrs['v']).toBe('2')
		expect(kids(st, 'bot')[0]!.attrs).toEqual({ biz_bot: '1' })
		expect(kids(st, 'device-identity')).toHaveLength(1) // first contact => pkmsg => identity attached

		for (const dev of [bob0, bob1]) {
			const enc = kids(
				parts.find((p) => p.attrs['jid'] === dev.jid)!,
				'enc',
			)[0]!
			expect(enc.attrs['type']).toBe('pkmsg')
			const res = await dev.cipher.decrypt('4915600000000', 23, 'pkmsg', enc.content as Uint8Array)
			expect(decodeMsg(res.plaintext)['extendedTextMessage'].text).toBe('hello bob')
		}
		const phoneEnc = kids(
			parts.find((p) => p.attrs['jid'] === phone.jid)!,
			'enc',
		)[0]!
		const own = decodeMsg(
			(await phone.cipher.decrypt('4915600000000', 23, 'pkmsg', phoneEnc.content as Uint8Array))
				.plaintext,
		)
		expect(own['deviceSentMessage'].destinationJid).toBe('4915611111111@s.whatsapp.net')
		expect(own['deviceSentMessage'].message.extendedTextMessage.text).toBe('hello bob')
		expect(own['messageContextInfo'].messageSecret).toHaveLength(32)
	})

	it('can leave out our own devices, or the recipient linked devices', async () => {
		const to = '4915611111111@s.whatsapp.net'
		const jids = async (devices: 'recipient' | 'primary' | 'no-linked') => {
			const { sender, stanzas } = await world()
			await sender.sendMessage(to, { extendedTextMessage: { text: 'x' } }, { devices })
			const st = stanzas[0]!
			return {
				fanout: st.attrs['device_fanout'],
				jids: kids(kids(st, 'participants')[0]!, 'to')
					.map((p) => p.attrs['jid'])
					.sort(),
			}
		}
		expect(await jids('recipient')).toEqual({
			fanout: 'false',
			jids: ['4915611111111:1@s.whatsapp.net', '4915611111111@s.whatsapp.net'],
		})
		expect(await jids('primary')).toEqual({ fanout: 'false', jids: [to] })
		expect(await jids('no-linked')).toEqual({
			fanout: 'false',
			jids: ['4915600000000@s.whatsapp.net', to],
		})
	})

	it('keeps sending pkmsg until the peer answers, and every message decrypts in order', async () => {
		const { sender, stanzas, bob0 } = await world()
		await sender.sendText('4915611111111@s.whatsapp.net', 'one')
		await sender.sendText('4915611111111@s.whatsapp.net', 'two')
		const texts: string[] = []
		for (const st of stanzas) {
			const to = kids(kids(st, 'participants')[0]!, 'to').find((p) => p.attrs['jid'] === bob0.jid)!
			const enc = kids(to, 'enc')[0]!
			expect(enc.attrs['type']).toBe('pkmsg') // no reply from bob yet => still the pre-key form
			const res = await bob0.cipher.decrypt('4915600000000', 23, 'pkmsg', enc.content as Uint8Array)
			texts.push(decodeMsg(res.plaintext)['extendedTextMessage'].text)
		}
		expect(texts).toEqual(['one', 'two'])
	})

	it('sends to our own number: only our other devices, wrapped as deviceSentMessage', async () => {
		const { sender, stanzas, phone } = await world()
		await sender.sendText('4915600000000@s.whatsapp.net', 'note to self')
		const parts = kids(kids(stanzas[0]!, 'participants')[0]!, 'to')
		expect(parts.map((p) => p.attrs['jid'])).toEqual(['4915600000000@s.whatsapp.net'])
		const enc = kids(parts[0]!, 'enc')[0]!
		const msg = decodeMsg(
			(await phone.cipher.decrypt('4915600000000', 23, 'pkmsg', enc.content as Uint8Array))
				.plaintext,
		)
		expect(msg['deviceSentMessage'].message.extendedTextMessage.text).toBe('note to self')
	})

	it('rejects when the server answers with an ack error', async () => {
		const { sender } = await world({ ackError: '479' })
		await expect(sender.sendText('4915611111111@s.whatsapp.net', 'x')).rejects.toThrow(/479/)
	})
})

describe('Sender: groups', () => {
	it('distributes the sender key once, then sends only the skmsg', async () => {
		const { sender, stanzas, bob0, creds } = await world()
		const group = '120363000000000001@g.us'
		await sender.sendText(group, 'first')
		await sender.sendText(group, 'second')
		const [s1, s2] = stanzas
		expect(s1!.attrs['addressing_mode']).toBe('pn')
		expect(kids(s1!, 'participants')).toHaveLength(1)
		expect(kids(s2!, 'participants')).toHaveLength(0)
		// phash covers the recipient devices plus our own sending device, so it is stable across both sends.
		expect(s1!.attrs['phash']).toMatch(/^2:.{8}$/)
		expect(s2!.attrs['phash']).toBe(s1!.attrs['phash'])
		// bob installs the distribution from the pkmsg, then decrypts both skmsgs
		const to = kids(kids(s1!, 'participants')[0]!, 'to').find((p) => p.attrs['jid'] === bob0.jid)!
		const enc = kids(to, 'enc')[0]!
		const dist = await bob0.cipher.decrypt(
			'4915600000000',
			23,
			enc.attrs['type'] as 'pkmsg',
			enc.content as Uint8Array,
		)
		const skdm = decodeMsg(dist.plaintext)['senderKeyDistributionMessage']
		expect(skdm.groupId).toBe(group)
		await bob0.cipher.processSenderKeyDistribution(
			group,
			'4915600000000.23',
			new Uint8Array(skdm.axolotlSenderKeyDistributionMessage),
		)
		for (const [st, text] of [
			[s1!, 'first'],
			[s2!, 'second'],
		] as const) {
			const sk = kids(st, 'enc')[0]!
			expect(sk.attrs['type']).toBe('skmsg')
			const plain = await bob0.cipher.groupDecrypt(
				group,
				'4915600000000.23',
				sk.content as Uint8Array,
			)
			expect(decodeMsg(plain)['extendedTextMessage'].text).toBe(text)
		}
		void creds
	})

	it('can skip admins and send only to non-admins', async () => {
		const group = '120363000000000001@g.us'
		const adminJid = '4915622222222@s.whatsapp.net'
		const { sender, stanzas, bob0, extra } = await world({
			extraRemote: { jid: adminJid, regId: 4 },
			groupAdmin: adminJid,
		})
		await sender.sendText(group, 'shared before split')
		const initial = stanzas[0]!
		const adminDistribution = kids(kids(initial, 'participants')[0]!, 'to').find(
			(p) => p.attrs['jid'] === adminJid,
		)!
		const adminEnc = kids(adminDistribution, 'enc')[0]!
		const adminPlaintext = await extra!.cipher.decrypt(
			'4915600000000',
			23,
			'pkmsg',
			adminEnc.content as Uint8Array,
		)
		const adminSkdm = decodeMsg(adminPlaintext.plaintext)['senderKeyDistributionMessage']
		await extra!.cipher.processSenderKeyDistribution(
			group,
			'4915600000000.23',
			new Uint8Array(adminSkdm.axolotlSenderKeyDistributionMessage),
		)
		const result = await sender.sendSplitGroupMessage(group, {
			message: { conversation: 'must not reach admins' },
			selfMessage: { conversation: 'members only' },
			sendToAdmins: false,
			wait: 0,
			adminWait: 0,
		})

		expect(result).toMatchObject({ admins: 0, adminTargets: 1, nonAdmins: 1 })
		expect(stanzas).toHaveLength(2)
		const splitStanza = stanzas[1]!
		const splitParticipants = kids(kids(splitStanza, 'participants')[0]!, 'to')
		expect(splitParticipants.map((p) => p.attrs['jid'])).toEqual([bob0.jid])
		const participant = splitParticipants.find((p) => p.attrs['jid'] === bob0.jid)!
		const distribution = kids(participant, 'enc')[0]!
		const decrypted = await bob0.cipher.decrypt(
			'4915600000000',
			23,
			'pkmsg',
			distribution.content as Uint8Array,
		)
		await bob0.cipher.processSenderKeyDistribution(
			group,
			'4915600000000.23',
			new Uint8Array(
				decodeMsg(decrypted.plaintext)['senderKeyDistributionMessage']
					.axolotlSenderKeyDistributionMessage,
			),
		)
		const skmsg = kids(splitStanza, 'enc')[0]!
		const plaintext = await bob0.cipher.groupDecrypt(
			group,
			'4915600000000.23',
			skmsg.content as Uint8Array,
		)
		expect(decodeMsg(plaintext)['conversation']).toBe('members only')
		await expect(
			extra!.cipher.groupDecrypt(group, '4915600000000.23', skmsg.content as Uint8Array),
		).rejects.toThrow()

		const allAdmins = await world()
		const adminResult = await allAdmins.sender.sendSplitGroupMessage(group, {
			selfMessage: { conversation: 'nobody should receive this' },
			sendToAdmins: false,
			participantRoles: { '4915611111111@s.whatsapp.net': 'admin' },
			wait: 0,
		})
		expect(adminResult).toMatchObject({ admins: 0, adminTargets: 1, nonAdmins: 0 })
		expect(allAdmins.stanzas).toHaveLength(0)
	})

	it('uses a distinct id per audience so a non-admin can never retry the admin-only message', async () => {
		const group = '120363000000000001@g.us'
		const adminJid = '4915622222222@s.whatsapp.net'
		const { sender, stanzas, bob0 } = await world({
			extraRemote: { jid: adminJid, regId: 4 },
			groupAdmin: adminJid,
		})
		const result = await sender.sendSplitGroupMessage(group, {
			message: { conversation: 'admins only' },
			selfMessage: { conversation: 'members' },
			wait: 0,
			adminWait: 0,
		})
		expect(result).toMatchObject({ adminTargets: 1, nonAdmins: 1 })
		// Two sends, each with its own stanza id.
		const ids = stanzas.map((s) => s.attrs['id']!)
		expect(new Set(ids).size).toBe(2)
		const adminMsgId = result!.msgId // the returned id is the admin (primary) one
		expect(ids).toContain(adminMsgId)
		// bob0 is a non-admin: a retry it sends against the ADMIN id is refused - it was never in that
		// audience, so the admin-only plaintext is never re-served to it.
		const retryOnAdmin: BinaryNode = {
			tag: 'receipt',
			attrs: { from: group, participant: bob0.jid, id: adminMsgId, type: 'retry' },
			content: [{ tag: 'retry', attrs: { count: '1', id: adminMsgId, v: '1' } }],
		}
		expect(await sender.handleRetryReceipt(retryOnAdmin)).toBe(false)
	})

	it('distributes the sender key again after the device was linked again (new device number)', async () => {
		const { sender, stanzas, bob0, creds } = await world()
		const group = '120363000000000001@g.us'
		await sender.sendText(group, 'first')
		await sender.sendText(group, 'second')
		expect(kids(stanzas[1]!, 'participants')).toHaveLength(0) // same key, nobody new: skmsg only

		// the account is linked again and gets a new device number: its sender key is a new one
		creds.me = { id: '4915600000000:30@s.whatsapp.net', lid: '111111111111:30@lid' }
		await sender.sendText(group, 'third')
		const parts = kids(kids(stanzas[2]!, 'participants')[0] ?? { tag: 'x', attrs: {} }, 'to')
		expect(parts.map((p) => p.attrs['jid'])).toContain(bob0.jid)
	})
})

describe('Sender: sender-key memory', () => {
	const group = '120363000000000001@g.us'
	const adminJid = '4915622222222@s.whatsapp.net'
	const toJids = (st: BinaryNode): string[] =>
		kids(kids(st, 'participants')[0] ?? { tag: 'x', attrs: {} }, 'to').map((p) => p.attrs['jid']!)
	const readMemory = (path: string): Record<string, string[]> =>
		existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
	const failNextAck = (sender: object): void => {
		const { receiver } = (sender as { d: { receiver: { sendAndWaitAck: () => Promise<unknown> } } })
			.d
		vi.spyOn(receiver, 'sendAndWaitAck').mockRejectedValueOnce(new Error('ack timeout'))
	}

	it('hands the current key to every device on a normal send after a split send', async () => {
		const { sender, stanzas, bob0, bob1, memoryPath } = await world({
			extraRemote: { jid: adminJid, regId: 4 },
			groupAdmin: adminJid,
		})
		await sender.sendText(group, 'before')
		expect(Object.keys(readMemory(memoryPath))).toHaveLength(1)

		await sender.sendSplitGroupMessage(group, {
			message: { conversation: 'admins' },
			selfMessage: { conversation: 'members' },
			wait: 0,
			adminWait: 0,
		})
		// the split path never records anything: neither audience holds a key we still have
		expect(readMemory(memoryPath)).toEqual({})

		const before = stanzas.length
		await sender.sendText(group, 'after')
		const normal = stanzas[before]!
		expect(toJids(normal).sort()).toEqual([bob0.jid, bob1.jid, adminJid].sort())
		// the member really can decrypt the new skmsg with the key from that distribution
		const mine = kids(kids(normal, 'participants')[0]!, 'to').find(
			(p) => p.attrs['jid'] === bob0.jid,
		)!
		const enc = kids(mine, 'enc')[0]!
		const dist = await bob0.cipher.decrypt(
			'4915600000000',
			23,
			enc.attrs['type'] as 'pkmsg' | 'msg',
			enc.content as Uint8Array,
		)
		await bob0.cipher.processSenderKeyDistribution(
			group,
			'4915600000000.23',
			new Uint8Array(
				decodeMsg(dist.plaintext)['senderKeyDistributionMessage']
					.axolotlSenderKeyDistributionMessage,
			),
		)
		const plain = await bob0.cipher.groupDecrypt(
			group,
			'4915600000000.23',
			kids(normal, 'enc').find((e) => e.attrs['type'] === 'skmsg')!.content as Uint8Array,
		)
		expect(decodeMsg(plain)['extendedTextMessage'].text).toBe('after')
		// and the memory describes the key that is really in use again
		expect(Object.values(readMemory(memoryPath))[0]!.sort()).toEqual(
			[bob0.jid, bob1.jid, adminJid].sort(),
		)
	})

	it('re-sends the key to admins after a members-only split send', async () => {
		const { sender, stanzas } = await world({
			extraRemote: { jid: adminJid, regId: 4 },
			groupAdmin: adminJid,
		})
		await sender.sendText(group, 'first')
		await sender.sendSplitGroupMessage(group, {
			selfMessage: { conversation: 'members only' },
			sendToAdmins: false,
			wait: 0,
		})
		const before = stanzas.length
		await sender.sendText(group, 'again')
		expect(toJids(stanzas[before]!)).toContain(adminJid)
	})

	it('forgets the group even when a split send fails half-way', async () => {
		const { sender, memoryPath } = await world({
			extraRemote: { jid: adminJid, regId: 4 },
			groupAdmin: adminJid,
		})
		await sender.sendText(group, 'first')
		expect(Object.keys(readMemory(memoryPath))).toHaveLength(1)
		failNextAck(sender)
		await expect(
			sender.sendSplitGroupMessage(group, { selfMessage: { conversation: 'm' }, wait: 0 }),
		).rejects.toThrow(/ack timeout/)
		expect(readMemory(memoryPath)).toEqual({})
	})

	it('does not record a distribution the server never acked', async () => {
		const { sender, memoryPath } = await world({ ackError: '479' })
		await expect(sender.sendText(group, 'lost')).rejects.toThrow(/479/)
		expect(existsSync(memoryPath)).toBe(false)

		const flaky = await world()
		failNextAck(flaky.sender)
		await expect(flaky.sender.sendText(group, 'timeout')).rejects.toThrow(/ack timeout/)
		expect(existsSync(flaky.memoryPath)).toBe(false)
		// the retry therefore still carries the key for everyone
		await flaky.sender.sendText(group, 'retry')
		expect(toJids(flaky.stanzas[0]!).sort()).toEqual([flaky.bob0.jid, flaky.bob1.jid].sort())
		expect(Object.values(readMemory(flaky.memoryPath))[0]!.sort()).toEqual(
			[flaky.bob0.jid, flaky.bob1.jid].sort(),
		)
	})

	it('survives a corrupt or unexpected memory file', async () => {
		for (const raw of ['{not json', '[]', 'null', '"x"']) {
			const { sender, stanzas, bob0, bob1 } = await world({ senderKeyMemoryFile: raw })
			await sender.sendText(group, 'hi')
			expect(toJids(stanzas[0]!).sort()).toEqual([bob0.jid, bob1.jid].sort())
		}
	})

	it('drops malformed, legacy and foreign-key entries but keeps a valid one', async () => {
		const mine = '4915600000000.23'
		const bob0Jid = '4915611111111@s.whatsapp.net'
		const bob1Jid = '4915611111111:1@s.whatsapp.net'
		const { sender, stanzas, memoryPath } = await world({
			extraRemote: { jid: adminJid, regId: 4 },
			groupAdmin: adminJid,
			senderKeyMemoryFile: JSON.stringify({
				[`${group}|${mine}`]: [bob0Jid, bob1Jid],
				[`${group}#only0|${mine}`]: [adminJid],
				[`${group}|4915699999999.5`]: [adminJid],
				'no-separator': [adminJid],
				[`120363000000000002@g.us|${mine}`]: 'not-a-list',
			}),
		})
		await sender.sendText(group, 'hi')
		// the valid entry is honoured: only the admin, who is not listed, gets the key
		expect(toJids(stanzas[0]!)).toEqual([adminJid])
		expect(readMemory(memoryPath)).toEqual({
			[`${group}|${mine}`]: [bob0Jid, bob1Jid, adminJid],
		})
	})
})

describe('Sender: channel polls and rich posts', () => {
	it('keeps rich text as is and passes the poll meta node through on polls', async () => {
		const { sender, stanzas } = await world()
		await sender.sendMessage('1203630000@newsletter', {
			extendedTextMessage: { text: 'link', matchedText: 'https://x' },
		})
		expect(
			decodeMsg(
				Uint8Array.from([...(kids(stanzas[0]!, 'plaintext')[0]!.content as Uint8Array), 1]),
			)['extendedTextMessage'].matchedText,
		).toBe('https://x')
		await sender.sendMessage(
			'1203630000@newsletter',
			{
				pollCreationMessageV3: {
					name: 'q',
					options: [{ optionName: 'a' }, { optionName: 'b' }],
					selectableOptionsCount: 1,
				},
			},
			{ extraNodes: [{ tag: 'meta', attrs: { polltype: 'creation' } }] },
		)
		expect(stanzas[1]!.attrs['type']).toBe('poll')
		expect(kids(stanzas[1]!, 'meta')[0]!.attrs).toEqual({ polltype: 'creation' }) // the server answers 479 without it
	})
})

describe('Sender: hosted-device fan-out (Business Coexistence)', () => {
	it('includes a hosted (id 99) device only when asked, addressed on the hosted domain', async () => {
		const { sender } = await world({ hostedDevice: true })
		const peer = '4915611111111@s.whatsapp.net'

		const without = await sender.getDevices([peer])
		expect(without.some((d) => d.device === 99)).toBe(false)

		const withHosted = await sender.getDevices([peer], { includeHosted: true })
		const hosted = withHosted.find((d) => d.device === 99)
		expect(hosted).toBeDefined()
		expect(hosted!.jid).toBe('4915611111111:99@hosted')
	})

	it('addresses a hosted device of a LID user on the hosted.lid domain', async () => {
		const { sender } = await world({ hostedDevice: true })
		const devices = await sender.getDevices(['4915611111111@lid'], { includeHosted: true })
		const hosted = devices.find((d) => d.device === 99)
		expect(hosted?.jid).toBe('4915611111111:99@hosted.lid')
	})
})

describe('Sender: sticker-wrapper classification', () => {
	// A message wrapped in audioStickerMessage / lottieStickerMessage carries an inner stickerMessage.
	// The classifier must unwrap it so the stanza goes out as `media`, not `text` (which the server drops).
	for (const wrapper of ['audioStickerMessage', 'lottieStickerMessage'] as const) {
		it(`sends a ${wrapper} as type=media on the 1:1 path`, async () => {
			const { sender, stanzas } = await world()
			await sender.sendMessage('4915611111111@s.whatsapp.net', {
				[wrapper]: { message: { stickerMessage: { url: 'https://x', fileLength: 1 } } },
			})
			expect(stanzas[0]!.attrs['type']).toBe('media')
		})
		it(`sends a ${wrapper} as type=media on the group path`, async () => {
			const { sender, stanzas } = await world()
			await sender.sendMessage('120363000000000001@g.us', {
				[wrapper]: { message: { stickerMessage: { url: 'https://x', fileLength: 1 } } },
			})
			expect(stanzas[0]!.attrs['type']).toBe('media')
		})
	}
})

describe('Sender: retry receipts', () => {
	it('re-encrypts a sent message for exactly the device that asked, using its fresh key bundle', async () => {
		const { sender, stanzas, bob1 } = await world()
		const id = await sender.sendText('4915611111111@s.whatsapp.net', 'please resend')
		// bob1 lost its session: it answers with a retry receipt carrying a new bundle
		const bundle = bob1.userNode.content as BinaryNode[]
		const retry: BinaryNode = {
			tag: 'receipt',
			attrs: { from: bob1.jid, id, type: 'retry' },
			content: [
				{ tag: 'retry', attrs: { count: '2', id, v: '1', error: '1' } },
				bundle.find((c) => c.tag === 'registration')!,
				{
					tag: 'keys',
					attrs: {},
					content: [
						{ tag: 'type', attrs: {}, content: Buffer.from([5]) },
						...bundle.filter((c) => c.tag !== 'registration'),
						{ tag: 'device-identity', attrs: {}, content: new Uint8Array([1]) },
					],
				},
			],
		}
		expect(await sender.handleRetryReceipt(retry)).toBe(true)
		const st = stanzas.at(-1)!
		expect(st.attrs).toMatchObject({ id, to: bob1.jid, device_fanout: 'false', type: 'text' })
		const enc = kids(st, 'enc')[0]!
		expect(enc.attrs).toMatchObject({ v: '2', type: 'pkmsg', count: '2' })
		expect(kids(st, 'device-identity')).toHaveLength(1)
		const out = decodeMsg(
			(await bob1.cipher.decrypt('4915600000000', 23, 'pkmsg', enc.content as Uint8Array))
				.plaintext,
		)
		expect(out['extendedTextMessage'].text).toBe('please resend')
	})

	it('refuses retries from someone the message was never sent to (no plaintext leak)', async () => {
		const { sender, stanzas, bob0 } = await world()
		const id = await sender.sendText('4915611111111@s.whatsapp.net', 'secret for bob only')
		const before = stanzas.length
		const mallory = '4915699999999:1@s.whatsapp.net'
		const bundle = bob0.userNode.content as BinaryNode[]
		const ok = await sender.handleRetryReceipt({
			tag: 'receipt',
			attrs: { from: mallory, id, type: 'retry' },
			content: [
				{ tag: 'retry', attrs: { count: '1' } },
				bundle.find((c) => c.tag === 'registration')!,
				{ tag: 'keys', attrs: {}, content: bundle.filter((c) => c.tag !== 'registration') },
			],
		})
		expect(ok).toBe(false)
		expect(stanzas).toHaveLength(before)
	})

	it('throttles the aggregate resend rate per chat, independent of the per-message cap', async () => {
		const { sender, bob1 } = await world()
		const ids: string[] = []
		for (let i = 0; i < 21; i++)
			ids.push(await sender.sendText('4915611111111@s.whatsapp.net', `m${i}`))
		const retryFor = (id: string): BinaryNode => ({
			tag: 'receipt',
			attrs: { from: bob1.jid, id, type: 'retry' },
			content: [{ tag: 'retry', attrs: { count: '1' } }],
		})
		const results: boolean[] = []
		for (const id of ids) results.push(await sender.handleRetryReceipt(retryFor(id)))
		expect(results.filter(Boolean)).toHaveLength(20) // the burst
		expect(results.at(-1)).toBe(false) // the 21st, same chat, is throttled
	})

	it('does not let one chat throttle another', async () => {
		const { sender, bob1, phone } = await world()
		const ids: string[] = []
		for (let i = 0; i < 21; i++)
			ids.push(await sender.sendText('4915611111111@s.whatsapp.net', `m${i}`))
		const otherId = await sender.sendText('4915600000000@s.whatsapp.net', 'to myself')
		for (const id of ids)
			await sender.handleRetryReceipt({
				tag: 'receipt',
				attrs: { from: bob1.jid, id, type: 'retry' },
				content: [{ tag: 'retry', attrs: { count: '1' } }],
			})
		expect(
			await sender.handleRetryReceipt({
				tag: 'receipt',
				attrs: { from: phone.jid, id: otherId, type: 'retry' },
				content: [{ tag: 'retry', attrs: { count: '1' } }],
			}),
		).toBe(true)
	})

	it('requires a group retry to come from that group and name a participant', async () => {
		const { sender, stanzas, bob0 } = await world()
		const group = '120363000000000001@g.us'
		const id = await sender.sendText(group, 'g')
		const n = stanzas.length
		expect(
			await sender.handleRetryReceipt({
				tag: 'receipt',
				attrs: { from: '120363999@g.us', participant: bob0.jid, id, type: 'retry' },
				content: [{ tag: 'retry', attrs: { count: '1' } }],
			}),
		).toBe(false)
		expect(
			await sender.handleRetryReceipt({
				tag: 'receipt',
				attrs: { from: group, id, type: 'retry' },
				content: [{ tag: 'retry', attrs: { count: '1' } }],
			}),
		).toBe(false)
		expect(stanzas).toHaveLength(n)
	})

	it('counts resends itself instead of trusting the receipt', async () => {
		const { sender, bob0 } = await world()
		const id = await sender.sendText('4915611111111@s.whatsapp.net', 'x')
		const r = (): BinaryNode => ({
			tag: 'receipt',
			attrs: { from: bob0.jid, id, type: 'retry' },
			content: [{ tag: 'retry', attrs: { count: '1' } }],
		})
		const results: boolean[] = []
		for (let i = 0; i < 7; i++) results.push(await sender.handleRetryReceipt(r()))
		expect(results.filter(Boolean)).toHaveLength(5)
		expect(results.slice(5)).toEqual([false, false])
	})

	it('ignores retries for messages it never sent and absurd counts', async () => {
		const { sender, bob0 } = await world()
		expect(
			await sender.handleRetryReceipt({
				tag: 'receipt',
				attrs: { from: bob0.jid, id: 'nope', type: 'retry' },
				content: [{ tag: 'retry', attrs: { count: '1' } }],
			}),
		).toBe(false)
		const id = await sender.sendText('4915611111111@s.whatsapp.net', 'x')
		expect(
			await sender.handleRetryReceipt({
				tag: 'receipt',
				attrs: { from: bob0.jid, id, type: 'retry' },
				content: [{ tag: 'retry', attrs: { count: '99' } }],
			}),
		).toBe(true) // the claimed count is only a hint; we cap resends ourselves (see the counting test)
	})

	it('addresses a group member by participant', async () => {
		const { sender, stanzas, bob0 } = await world()
		const group = '120363000000000001@g.us'
		const id = await sender.sendText(group, 'hi group')
		const bundle = bob0.userNode.content as BinaryNode[]
		await sender.handleRetryReceipt({
			tag: 'receipt',
			attrs: { from: group, participant: bob0.jid, id, type: 'retry' },
			content: [
				{ tag: 'retry', attrs: { count: '2' } },
				bundle.find((c) => c.tag === 'registration')!,
				{ tag: 'keys', attrs: {}, content: bundle.filter((c) => c.tag !== 'registration') },
			],
		})
		expect(stanzas.at(-1)!.attrs).toMatchObject({ id, to: group, participant: bob0.jid })
	})
})

describe('Sender: group stanza details and statuses', () => {
	it('adds the reporting token to group messages and multicast to legacy group ids', async () => {
		const { sender, stanzas } = await world()
		await sender.sendText('120363000000000001@g.us', 'x')
		await sender.sendText('4915600000000-1600000000@g.us', 'y')
		expect(kids(stanzas[0]!, 'reporting')).toHaveLength(1)
		expect(kids(stanzas[0]!, 'multicast')).toHaveLength(0)
		expect(kids(stanzas[1]!, 'multicast')).toHaveLength(1)
	})

	it('posts a status to the given audience with status_setting and no addressing_mode', async () => {
		const { sender, stanzas, bob0 } = await world()
		await sender.sendMessage(
			'status@broadcast',
			{ extendedTextMessage: { text: 'story' } },
			{ statusRecipients: ['4915611111111@s.whatsapp.net'], statusPrivacy: 'allowlist' },
		)
		const st = stanzas[0]!
		expect(st.attrs['to']).toBe('status@broadcast')
		expect(st.attrs['addressing_mode']).toBeUndefined()
		expect(st.attrs['phash']).toBeUndefined() // a status send never carries one, per captured WA Web traffic
		expect(kids(st, 'meta')[0]!.attrs).toEqual({
			status_setting: 'allowlist',
			session_scope: 'status',
		})
		expect(kids(st, 'enc')[0]!.attrs['type']).toBe('skmsg')
		expect(
			kids(kids(st, 'participants')[0]!, 'to')
				.map((t) => t.attrs['jid'])
				.sort(),
		).toEqual(['4915611111111:1@s.whatsapp.net', bob0.jid].sort())
	})

	it('still names the audience in <participants> on a second status, even once every device has a fresh key', async () => {
		const { sender, stanzas } = await world()
		const opts = {
			statusRecipients: ['4915611111111@s.whatsapp.net'],
			statusPrivacy: 'allowlist' as const,
		}
		await sender.sendMessage('status@broadcast', { extendedTextMessage: { text: 'one' } }, opts)
		await sender.sendMessage('status@broadcast', { extendedTextMessage: { text: 'two' } }, opts)
		const second = stanzas[1]!
		// No device needed a fresh sender key this time, so the SKDM <to> loop contributes nothing - but
		// status@broadcast has no server-side roster, so the bare user jid must still be named, or the post
		// acks successfully while reaching nobody.
		expect(kids(second, 'participants')[0]).toBeDefined()
		expect(kids(kids(second, 'participants')[0]!, 'to').map((t) => t.attrs['jid'])).toContain(
			'4915611111111@s.whatsapp.net',
		)
	})

	it('refuses a status without an audience', async () => {
		const { sender } = await world()
		await expect(
			sender.sendMessage('status@broadcast', { extendedTextMessage: { text: 's' } }),
		).rejects.toThrow(/statusRecipients/)
	})
})

describe('Sender: LID addressing', () => {
	it('fetches keys for the LID of a known account but keeps the phone-number JIDs in the stanza', async () => {
		const { sender, stanzas, phone, lids, creds } = await world()
		lids.set(creds.me!.id, creds.me!.lid!)
		await sender.sendText('4915600000000@s.whatsapp.net', 'note to self')
		const to = kids(kids(stanzas[0]!, 'participants')[0]!, 'to')[0]!
		expect(to.attrs['jid']).toBe('4915600000000@s.whatsapp.net') // stanza keeps the JID the server gave us
		const enc = kids(to, 'enc')[0]!
		const out = decodeMsg(
			(await phone.cipher.decrypt('whoever', 1, 'pkmsg', enc.content as Uint8Array)).plaintext,
		)
		expect(out['deviceSentMessage'].message.extendedTextMessage.text).toBe('note to self')
		// the session is stored under the LID address
		expect(sender.addr('4915600000000@s.whatsapp.net')).toEqual({
			name: '111111111111_1',
			device: 0,
		})
		expect(sender.addr('4915600000000:5@s.whatsapp.net')).toEqual({
			name: '111111111111_1',
			device: 5,
		})
		expect(sender.addr('4915611111111@s.whatsapp.net')).toEqual({
			name: '4915611111111',
			device: 0,
		})
	})

	it('retries by phone number when usync answers nothing for a known LID, and still addresses the LID', async () => {
		const bobLid = '222222222222@lid'
		const { sender, stanzas, lids } = await world({ emptyUsyncFor: [bobLid] })
		// Learned earlier (a usync lookup, or an incoming stanza's participant_pn - see noteLidFromAttrs).
		lids.set('4915611111111@s.whatsapp.net', bobLid)
		const id = await sender.sendText(bobLid, 'hi')
		expect(id).toMatch(/^3EB0[0-9A-F]{18}$/)
		const st = stanzas[0]!
		expect(st.attrs['to']).toBe(bobLid) // the envelope still addresses the JID the caller gave
		const to = kids(kids(st, 'participants')[0]!, 'to')
			.map((t) => t.attrs['jid'])
			.sort()
		// bob's devices: discovered under the fallback (phone number) form, despite the LID usync being empty.
		// Our own device: re-addressed as LID, same as any other LID-addressed conversation (not a fallback thing).
		expect(to).toEqual(
			['111111111111@lid', '4915611111111:1@s.whatsapp.net', '4915611111111@s.whatsapp.net'].sort(),
		)
	})

	it('still fails when usync answers nothing and no other form of the address is known', async () => {
		const unknownLid = '333333333333@lid'
		const { sender } = await world({ emptyUsyncFor: [unknownLid] })
		await expect(sender.sendText(unknownLid, 'hi')).rejects.toThrow(/no devices found/)
	})

	it('treats a message to our own LID as a self-chat, not "no devices found"', async () => {
		// world: own account is PN 4915600000000 / LID 111111111111. The Message-Yourself chat addressed by
		// LID must be recognised as self (both-forms test), else only own devices match, none are "other", and
		// the send wrongly throws "no devices found" - exactly what a reply to `.p` typed from the own phone
		// hit. The send now proceeds to session setup (which this minimal world lacks for the LID device), so
		// the surviving error is about the missing session, NOT the old false device rejection.
		const { sender } = await world()
		await expect(sender.sendText('111111111111@lid', 'note to self')).rejects.toThrow(
			/session with 111111111111/,
		)
	})

	it("names the recipient's phone number (peer_recipient_pn) on a LID-addressed DM, when known", async () => {
		const bobLid = '222222222222@lid'
		const { sender, stanzas, lids } = await world()
		lids.set('4915611111111@s.whatsapp.net', bobLid)
		await sender.sendText(bobLid, 'hi')
		expect(stanzas[0]!.attrs['peer_recipient_pn']).toBe('4915611111111@s.whatsapp.net')
	})

	it('omits peer_recipient_pn for a phone-number-addressed DM', async () => {
		const { sender, stanzas } = await world()
		await sender.sendText('4915611111111@s.whatsapp.net', 'hi')
		expect(stanzas[0]!.attrs['peer_recipient_pn']).toBeUndefined()
	})
})

describe('Sender: cstoken fallback', () => {
	it('attaches a cstoken when no tctoken exists but the NCT salt and recipient LID are both known', async () => {
		const { sender, stanzas, creds, lids } = await world()
		creds.nctSalt = new Uint8Array(32).fill(3)
		lids.set('4915611111111@s.whatsapp.net', '222222222222@lid')
		await sender.sendText('4915611111111@s.whatsapp.net', 'hi')
		const cs = kids(stanzas[0]!, 'cstoken')[0]
		expect(cs).toBeDefined()
		expect(Buffer.from(cs!.content as Uint8Array)).toEqual(
			createHmac('sha256', creds.nctSalt).update('222222222222@lid').digest(),
		)
		expect(kids(stanzas[0]!, 'tctoken')).toHaveLength(0)
	})

	it('omits cstoken with no NCT salt yet, or with no known LID for the recipient', async () => {
		const { sender, stanzas, creds, lids } = await world()
		await sender.sendText('4915611111111@s.whatsapp.net', 'no salt, no LID')
		expect(kids(stanzas[0]!, 'cstoken')).toHaveLength(0)
		creds.nctSalt = new Uint8Array(32).fill(3)
		await sender.sendText('4915611111111@s.whatsapp.net', 'salt, still no LID')
		expect(kids(stanzas[1]!, 'cstoken')).toHaveLength(0)
		lids.set('4915611111111@s.whatsapp.net', '222222222222@lid')
		await sender.sendText('4915611111111@s.whatsapp.net', 'now both')
		expect(kids(stanzas[2]!, 'cstoken')).toHaveLength(1)
	})
})

describe('Sender: device-identity verification', () => {
	it('sends normally to a device with a validly-signed device-identity', async () => {
		const account = newIdentityKeyPair()
		const { sender, stanzas, extra } = await world({
			extraRemote: {
				jid: 'mallory@s.whatsapp.net',
				regId: 42,
				deviceIdentity: (identity) => signedDeviceIdentity(account, identity),
			},
		})
		await sender.sendText('mallory@s.whatsapp.net', 'hi')
		const to = kids(kids(stanzas[0]!, 'participants')[0]!, 'to')
		expect(to.map((t) => t.attrs['jid'])).toContain(extra!.jid)
	})

	it('refuses to establish a session over a tampered device-identity', async () => {
		const account = newIdentityKeyPair()
		const { sender } = await world({
			extraRemote: {
				jid: 'mallory@s.whatsapp.net',
				regId: 42,
				deviceIdentity: (identity) => signedDeviceIdentity(account, identity, true),
			},
		})
		await expect(sender.sendText('mallory@s.whatsapp.net', 'hi')).rejects.toThrow()
	})
})

describe('Sender: key-index-list verification', () => {
	const bobBare = '4915611111111@s.whatsapp.net'

	it('filters out a companion device whose key-index the verified list no longer accepts', async () => {
		const { sender } = await world({
			bob0DeviceIdentity: (identity) => signedDeviceIdentity(identity, identity),
			// bob1's hardcoded key-index ('1') is neither in validIndexes nor newer than currentIndex.
			keyIndexListForBob: { currentIndex: 5, validIndexes: [] },
		})
		// First send establishes sessions, verifying bob0's device-identity and anchoring bob's trust.
		await sender.sendText(bobBare, 'first')
		const devices = await sender.getDevices([bobBare])
		expect(devices.map((d) => d.jid)).toEqual([bobBare]) // bob0 (id 0) kept, bob1 (id 1) filtered out
	})

	it('keeps a companion device whose key-index the verified list still accepts', async () => {
		const { sender, bob1 } = await world({
			bob0DeviceIdentity: (identity) => signedDeviceIdentity(identity, identity),
			keyIndexListForBob: { currentIndex: 1, validIndexes: [1] },
		})
		await sender.sendText(bobBare, 'first')
		const devices = await sender.getDevices([bobBare])
		expect(devices.map((d) => d.jid).sort()).toEqual([bobBare, bob1.jid].sort())
	})

	it('fails closed (rejects every companion device) when a list is sent but does not verify', async () => {
		const { sender, bob1 } = await world({
			bob0DeviceIdentity: (identity) => signedDeviceIdentity(identity, identity),
			// Would otherwise accept bob1's key-index ('1') - but the signature is tampered.
			keyIndexListForBob: { currentIndex: 1, validIndexes: [1], invalid: true },
		})
		await sender.sendText(bobBare, 'first')
		const devices = await sender.getDevices([bobBare])
		expect(devices.map((d) => d.jid)).toEqual([bobBare]) // bob0 kept, bob1 rejected - not silently let through
		expect(devices.map((d) => d.jid)).not.toContain(bob1.jid)
	})

	it('does not filter at all before any trust anchor has been established', async () => {
		const { sender, bob1 } = await world({
			keyIndexListForBob: { currentIndex: 5, validIndexes: [] },
		})
		// No bob0DeviceIdentity this time: assertSessions never verifies an anchor for bob, so getDevices
		// has nothing to check the list against and must not reject bob1 on that basis alone.
		const devices = await sender.getDevices([bobBare])
		expect(devices.map((d) => d.jid)).toContain(bob1.jid)
	})
})

describe('Sender: peer messages', () => {
	it('sends a flat enc to our own phone (device 0) as category=peer, wrapped as deviceSentMessage', async () => {
		const { sender, stanzas, phone } = await world()
		await sender.sendPeerMessage({
			protocolMessage: {
				type: 'APP_STATE_SYNC_KEY_REQUEST',
				appStateSyncKeyRequest: { keyIds: [{ keyId: Buffer.from([1, 2]) }] },
			},
		})
		const st = stanzas[0]!
		expect(st.attrs).toMatchObject({
			to: '4915600000000@s.whatsapp.net',
			category: 'peer',
			push_priority: 'high_force',
			type: 'text',
		})
		expect(kids(st, 'participants')).toHaveLength(0)
		expect(kids(st, 'meta')[0]!.attrs).toEqual({ appdata: 'default' })
		const enc = kids(st, 'enc')[0]!
		const out = decodeMsg(
			(await phone.cipher.decrypt('4915600000000', 23, 'pkmsg', enc.content as Uint8Array))
				.plaintext,
		)
		expect(out['deviceSentMessage'].message.protocolMessage.type).toBe(7)
	})

	it('uses a caller-supplied id as the stanza id and refuses to reuse one', async () => {
		const { sender, stanzas, phone } = await world()
		const body = {
			protocolMessage: {
				type: 'PEER_DATA_OPERATION_REQUEST_MESSAGE',
				peerDataOperationRequestMessage: {
					peerDataOperationRequestType: 'FULL_HISTORY_SYNC_ON_DEMAND',
					fullHistorySyncOnDemandRequest: { requestMetadata: { requestId: 'CALLER1' } },
				},
			},
		}
		expect(await sender.sendPeerMessage(body, 'CALLER1')).toBe('CALLER1')
		expect(stanzas[0]!.attrs['id']).toBe('CALLER1')
		const enc = kids(stanzas[0]!, 'enc')[0]!
		const out = decodeMsg(
			(await phone.cipher.decrypt('4915600000000', 23, 'pkmsg', enc.content as Uint8Array))
				.plaintext,
		)
		expect(
			out['deviceSentMessage'].message.protocolMessage.peerDataOperationRequestMessage
				.fullHistorySyncOnDemandRequest.requestMetadata.requestId,
		).toBe('CALLER1')
		// The id keys the retry cache: a second request under it would overwrite what a retry must resend.
		await expect(sender.sendPeerMessage(body, 'CALLER1')).rejects.toThrow(/already sent/)
		expect(stanzas).toHaveLength(1)
		// Without an id one is generated, as before.
		expect(await sender.sendPeerMessage(body)).toMatch(/^3EB0/)
	})
})

describe('Sender: peer message retries', () => {
	it('resends a peer message to the phone that asked, keeping category=peer and the meta node', async () => {
		const { sender, stanzas, phone } = await world()
		const id = await sender.sendPeerMessage({
			protocolMessage: {
				type: 'APP_STATE_SYNC_KEY_REQUEST',
				appStateSyncKeyRequest: { keyIds: [{ keyId: Buffer.from([1]) }] },
			},
		})
		const ok = await sender.handleRetryReceipt({
			tag: 'receipt',
			attrs: { from: phone.jid, id, type: 'retry', category: 'peer' },
			content: [{ tag: 'retry', attrs: { count: '1' } }],
		})
		expect(ok).toBe(true)
		const st = stanzas.at(-1)!
		expect(st.attrs).toMatchObject({
			id,
			category: 'peer',
			push_priority: 'high_force',
			to: phone.jid,
			recipient: '4915600000000@s.whatsapp.net',
		})
		expect(kids(st, 'meta')[0]!.attrs).toEqual({ appdata: 'default' })
		expect(kids(st, 'enc')[0]!.attrs['count']).toBe('1')
	})
})

describe('Sender: channels', () => {
	it('posts plain protobuf in a <plaintext> node and waits for the ack', async () => {
		const { sender, stanzas } = await world()
		await sender.sendText('1203630000@newsletter', 'hello channel')
		const st = stanzas[0]!
		expect(st.attrs['to']).toBe('1203630000@newsletter')
		expect(st.attrs['type']).toBe('text')
		const body = kids(st, 'plaintext')[0]!.content as Uint8Array
		const post = decodeMsg(Uint8Array.from([...body, 1]))
		expect(post['conversation']).toBe('hello channel') // not extendedTextMessage: the phone would call it unsupported
		expect(post['extendedTextMessage']).toBeUndefined()
		expect(post['messageContextInfo']).toBeUndefined()
		expect(kids(st, 'participants')).toHaveLength(0)
	})
})

describe('helpers', () => {
	it('pads to 1-16 bytes and the receiver unpads it', () => {
		for (let i = 0; i < 50; i++) {
			const padded = padRandomMax16(Uint8Array.from([1, 2, 3]))
			expect(padded.length).toBeGreaterThan(3)
			expect(padded.length).toBeLessThanOrEqual(19)
			expect(Array.from(unpadRandomMax16(padded))).toEqual([1, 2, 3])
		}
	})

	it('builds message ids and participant hashes', () => {
		expect(generateMessageId('4915600000000:23@s.whatsapp.net')).toMatch(/^3EB0[0-9A-F]{18}$/)
		expect(participantHash(['b@x', 'a@x'])).toBe(participantHash(['a@x', 'b@x']))
		expect(participantHash(['a@x'])).toMatch(/^2:.{8}$/)
	})

	it("guesses the sending client from a message id's shape", () => {
		expect(deviceOf(generateMessageId('4915600000000:23@s.whatsapp.net'))).toBe('web') // 3E + 20 = 22
		expect(deviceOf('3A' + 'x'.repeat(18))).toBe('ios') // 3A + 18 = 20
		expect(deviceOf('3E' + 'x'.repeat(20))).toBe('web') // 3E + 20 = 22
		expect(deviceOf('x'.repeat(21))).toBe('android')
		expect(deviceOf('x'.repeat(32))).toBe('android')
		expect(deviceOf('3Fxxxxxxxxxxxxxxxxxxxxxxxx')).toBe('desktop') // starts 3F, any length
		expect(deviceOf('x'.repeat(18))).toBe('desktop') // exactly 18, any prefix
		expect(deviceOf('3F' + 'x'.repeat(19))).toBe('android') // 21 chars wins over the 3F prefix
		expect(deviceOf('tooShort')).toBe('api')
		expect(deviceOf()).toBe('api')
	})
})

describe('Sender: event cards', () => {
	const eventCard = {
		viewOnceMessage: {
			message: { eventMessage: { name: 'Party', isCanceled: false, isScheduleCall: false } },
		},
	}

	it('marks a 1:1 event send type="event" with a <meta event_type="creation"/> child', async () => {
		const { sender, stanzas } = await world()
		await sender.sendMessage('4915611111111@s.whatsapp.net', eventCard)
		expect(stanzas[0]!.attrs['type']).toBe('event')
		expect(kids(stanzas[0]!, 'meta')[0]!.attrs).toEqual({ event_type: 'creation' })
	})

	it('does the same for a group event send', async () => {
		const { sender, stanzas } = await world()
		await sender.sendMessage('120363000000000000@g.us', eventCard)
		expect(stanzas[0]!.attrs['type']).toBe('event')
		expect(kids(stanzas[0]!, 'meta')[0]!.attrs).toEqual({ event_type: 'creation' })
	})

	it('leaves an ordinary text send as type="text" with no event meta', async () => {
		const { sender, stanzas } = await world()
		await sender.sendText('4915611111111@s.whatsapp.net', 'hi')
		expect(stanzas[0]!.attrs['type']).toBe('text')
		expect(kids(stanzas[0]!, 'meta')).toHaveLength(0)
	})

	// What Client.sendEvent hands the sender: a bare top-level eventMessage, no view-once wrapper.
	const bareCard = { eventMessage: { name: 'Party', isCanceled: false, isScheduleCall: false } }
	const group = '120363000000000001@g.us'

	for (const [label, to] of [
		['1:1', '4915611111111@s.whatsapp.net'],
		['group', group],
	] as const) {
		it(`classifies a bare top-level eventMessage as an event on the ${label} path`, async () => {
			const { sender, stanzas } = await world()
			await sender.sendMessage(to, bareCard)
			expect(stanzas[0]!.attrs['type']).toBe('event')
			expect(stanzas[0]!.attrs['edit']).toBeUndefined()
			expect(kids(stanzas[0]!, 'meta').map((m) => m.attrs)).toEqual([{ event_type: 'creation' }])
		})

		it(`classifies view-once v2 and v2-extension event cards as events on the ${label} path`, async () => {
			for (const wrapper of ['viewOnceMessageV2', 'viewOnceMessageV2Extension'] as const) {
				const { sender, stanzas } = await world()
				await sender.sendMessage(to, { [wrapper]: { message: bareCard } })
				expect(stanzas[0]!.attrs['type']).toBe('event')
				expect(kids(stanzas[0]!, 'meta').map((m) => m.attrs)).toEqual([{ event_type: 'creation' }])
			}
		})
	}

	it('sends the card as an event on the skmsg path of a split group send', async () => {
		const { sender, stanzas } = await world()
		await sender.sendSplitGroupMessage(group, {
			message: bareCard,
			selfMessage: bareCard,
			wait: 0,
			adminWait: 0,
		})
		const split = stanzas.at(-1)!
		expect(split.attrs['type']).toBe('event')
		expect(kids(split, 'meta').map((m) => m.attrs)).toEqual([{ event_type: 'creation' }])
	})

	// What Client.editEvent hands the sender: an EVENT_EDIT envelope and no stanza options at all.
	const editEnvelope = (kind: 'EVENT_EDIT' | 'MESSAGE_EDIT' | 'POLL_EDIT' = 'EVENT_EDIT') =>
		secretEncryptedMessage(
			kind,
			{ remoteJid: group, id: 'PARENT1' },
			{ eventMessage: { name: 'Party 2' } },
			{
				parentSenderJid: '4915600000000@s.whatsapp.net',
				modifierJid: '4915600000000@s.whatsapp.net',
				secret: randomBytes(32),
			},
		)

	for (const [label, to] of [
		['1:1', '4915611111111@s.whatsapp.net'],
		['group', group],
	] as const) {
		it(`derives type, edit="1" and a single edit meta from an EVENT_EDIT envelope (${label})`, async () => {
			const { sender, stanzas } = await world()
			await sender.sendMessage(to, editEnvelope())
			const st = stanzas[0]!
			expect(st.attrs['type']).toBe('event')
			expect(st.attrs['edit']).toBe('1')
			expect(kids(st, 'meta').map((m) => m.attrs)).toEqual([{ event_type: 'edit' }])
		})

		it(`keeps other secret-encrypted kinds as plain text without event metadata (${label})`, async () => {
			for (const kind of ['MESSAGE_EDIT', 'POLL_EDIT'] as const) {
				const { sender, stanzas } = await world()
				await sender.sendMessage(to, editEnvelope(kind))
				const st = stanzas[0]!
				expect(st.attrs['type']).toBe('text')
				expect(st.attrs['edit']).toBeUndefined()
				expect(kids(st, 'meta')).toHaveLength(0)
			}
		})
	}

	it('lets a caller override the derived attrs and never doubles a caller-supplied event meta', async () => {
		const { sender, stanzas } = await world()
		await sender.sendMessage('4915611111111@s.whatsapp.net', editEnvelope(), {
			stanzaAttrs: { type: 'event', edit: '1' },
			extraNodes: [{ tag: 'meta', attrs: { event_type: 'edit' } }],
		})
		const st = stanzas[0]!
		expect(st.attrs['type']).toBe('event')
		expect(st.attrs['edit']).toBe('1')
		expect(kids(st, 'meta').map((m) => m.attrs)).toEqual([{ event_type: 'edit' }])
	})

	describe('retry resend', () => {
		const retryFor = (bob1: { jid: string; userNode: BinaryNode }, id: string): BinaryNode => {
			const bundle = bob1.userNode.content as BinaryNode[]
			return {
				tag: 'receipt',
				attrs: { from: bob1.jid, id, type: 'retry' },
				content: [
					{ tag: 'retry', attrs: { count: '2', id, v: '1', error: '1' } },
					bundle.find((c) => c.tag === 'registration')!,
					{
						tag: 'keys',
						attrs: {},
						content: [
							{ tag: 'type', attrs: {}, content: Buffer.from([5]) },
							...bundle.filter((c) => c.tag !== 'registration'),
							{ tag: 'device-identity', attrs: {}, content: new Uint8Array([1]) },
						],
					},
				],
			}
		}

		it('re-sends an event card with type="event" and the creation meta', async () => {
			const { sender, stanzas, bob1 } = await world()
			const id = await sender.sendMessage('4915611111111@s.whatsapp.net', bareCard)
			expect(await sender.handleRetryReceipt(retryFor(bob1, id))).toBe(true)
			const st = stanzas.at(-1)!
			expect(st.attrs['type']).toBe('event')
			expect(kids(st, 'meta').map((m) => m.attrs)).toEqual([{ event_type: 'creation' }])
		})

		it('re-sends an event edit with edit="1" and a single edit meta', async () => {
			const { sender, stanzas, bob1 } = await world()
			const id = await sender.sendMessage('4915611111111@s.whatsapp.net', editEnvelope())
			expect(await sender.handleRetryReceipt(retryFor(bob1, id))).toBe(true)
			const st = stanzas.at(-1)!
			expect(st.attrs['type']).toBe('event')
			expect(st.attrs['edit']).toBe('1')
			expect(kids(st, 'meta').map((m) => m.attrs)).toEqual([{ event_type: 'edit' }])
		})

		it('does not double a meta the original send already carried in extraNodes', async () => {
			const { sender, stanzas, bob1 } = await world()
			const id = await sender.sendMessage('4915611111111@s.whatsapp.net', editEnvelope(), {
				extraNodes: [{ tag: 'meta', attrs: { event_type: 'edit' } }],
			})
			expect(await sender.handleRetryReceipt(retryFor(bob1, id))).toBe(true)
			expect(kids(stanzas.at(-1)!, 'meta')).toHaveLength(1)
		})
	})
})

describe('Sender: type attribute of wrapped content', () => {
	const image = { imageMessage: { url: 'https://x', mimetype: 'image/jpeg' } }
	const video = { videoMessage: { url: 'https://x', mimetype: 'video/mp4' } }
	const doc = { documentMessage: { url: 'https://x', mimetype: 'application/pdf' } }
	const sticker = { stickerMessage: { url: 'https://x', fileLength: 1 } }
	const wrapped: [string, Record<string, unknown>][] = [
		['viewOnceMessage', { viewOnceMessage: { message: image } }],
		['viewOnceMessageV2', { viewOnceMessageV2: { message: image } }],
		['viewOnceMessageV2Extension', { viewOnceMessageV2Extension: { message: video } }],
		['ephemeralMessage', { ephemeralMessage: { message: doc } }],
		['documentWithCaptionMessage', { documentWithCaptionMessage: { message: doc } }],
		['spoilerMessage', { spoilerMessage: { message: image } }],
		['groupMentionedMessage', { groupMentionedMessage: { message: video } }],
		['editedMessage', { editedMessage: { message: image } }],
		[
			'ephemeral > viewOnceV2 > image',
			{ ephemeralMessage: { message: { viewOnceMessageV2: { message: image } } } },
		],
		['lottieStickerMessage', { lottieStickerMessage: { message: sticker } }],
		['audioStickerMessage', { audioStickerMessage: { message: sticker } }],
		['questionMessage', { questionMessage: { message: image } }],
	]

	for (const [label, to] of [
		['1:1', '4915611111111@s.whatsapp.net'],
		['group', '120363000000000001@g.us'],
	] as const) {
		it.each(wrapped)(`sends %s as type=media on the ${label} path`, async (_name, message) => {
			const { sender, stanzas } = await world()
			await sender.sendMessage(to, message)
			expect(stanzas[0]!.attrs['type']).toBe('media')
		})

		it(`leaves wrapped text and group-status wrappers as type=text on the ${label} path`, async () => {
			// A group status is posted as type="text" on purpose, so its wrappers are not looked through.
			for (const message of [
				{ viewOnceMessage: { message: { conversation: 'hi' } } },
				{ groupStatusMessageV2: { message: image } },
				{ editedMessage: { message: { protocolMessage: { type: 'MESSAGE_EDIT' } } } },
			]) {
				const { sender, stanzas } = await world()
				await sender.sendMessage(to, message)
				expect(stanzas[0]!.attrs['type']).toBe('text')
			}
		})
	}

	it('classifies a wrapped image the same way on the skmsg path of a split group send', async () => {
		const { sender, stanzas } = await world()
		const message = { spoilerMessage: { message: image } }
		await sender.sendSplitGroupMessage('120363000000000001@g.us', {
			message,
			selfMessage: message,
			wait: 0,
			adminWait: 0,
		})
		const split = stanzas.at(-1)!
		expect(split.attrs['type']).toBe('media')
		expect(kids(split, 'enc')[0]!.attrs['mediatype']).toBe('image')
	})

	it('classifies a view-once video note (ptv) as media', async () => {
		const { sender, stanzas } = await world()
		await sender.sendMessage('4915611111111@s.whatsapp.net', {
			viewOnceMessageV2: { message: { ptvMessage: { url: 'https://x' } } },
		})
		expect(stanzas[0]!.attrs['type']).toBe('media')
	})
})
