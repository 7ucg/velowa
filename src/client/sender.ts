// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AuthCreds } from '../auth/creds.js'
import type { BinaryNode } from '../codec/index.js'
import type { SignalCipher, SignalStorage } from '../crypto/signal.js'
import { jidDecode, signalAddress, signalAddressString } from '../jid.js'
import type { ProtocolLogger } from '../logging/protocol-logger.js'
import {
	isKeyIndexValid,
	validateAdvDeviceIdentity,
	verifyKeyIndexList,
	type DecodedKeyIndex,
} from './adv.js'
import { encodeProto } from './proto.js'
import { computeCsToken, type TcTokens } from './features/contact/tctoken.js'
import { eventKind, unwrapForSend } from './features/message/content-type.js'
import type { LidMap } from './lid-map.js'
import type { Receiver } from './receiver.js'
import { reportingNode } from './reporting.js'

const S_WHATSAPP_NET = 's.whatsapp.net'
const SENT_CACHE_SIZE = 500
const MAX_RESEND_COUNT = 5
// WhatsApp's anti-abuse penalizes the aggregate rate of resends to one chat, not any single message or
// device's depth: during a mass PN<->LID migration hundreds of devices can retry the same messages at
// once, so the per-message/per-device cap above never engages while the aggregate rate alone climbs into
// an account lock. One token bucket per chat bounds that; a throttled resend is dropped, not queued or
// retried, since the requester gets a fresh sender key distributed on the next ordinary send regardless.
const RESEND_BUCKET_BURST = 20
const RESEND_BUCKET_REFILL_PER_MIN = 10
const RESEND_BUCKET_CACHE_SIZE = 500

const children = (n: BinaryNode, tag?: string): BinaryNode[] =>
	Array.isArray(n.content) ? n.content.filter((c) => tag === undefined || c.tag === tag) : []

/** Random 1-16 byte padding (each pad byte equals the pad length), as every Signal plaintext carries. */
export function padRandomMax16(data: Uint8Array): Uint8Array {
	const n = (randomBytes(1)[0]! & 0x0f) + 1
	return Buffer.concat([data, Buffer.alloc(n, n)])
}

/** Message id in WhatsApp Web's v2 shape: `3EB0` + 18 hex chars of a hash over time, our user and randomness. */
export function generateMessageId(meId: string): string {
	const data = Buffer.alloc(8 + 20 + 16)
	data.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)))
	const user = jidDecode(meId).user
	data.write(user, 8)
	data.write('@c.us', 8 + user.length)
	randomBytes(16).copy(data, 28)
	return '3EB0' + createHash('sha256').update(data).digest('hex').toUpperCase().slice(0, 18)
}

/** Which kind of client a message id's own shape (length and prefix) says generated it. */
export type MessageIdDevice = 'ios' | 'web' | 'android' | 'desktop' | 'api'

/**
 * Guess which client sent a message from its id's shape alone: iOS (`3A` + 18 = 20 chars), Web (`3E` + 20 =
 * 22 chars, what `generateMessageId` itself produces), Android (21 or 32 chars, any prefix), Desktop
 * (starts `3F`, or exactly 18 chars), else an API/bot client (Baileys, velowa itself when not using the
 * `3EB0` shape, business API, ...). Checked in this order, so a 21-char id starting `3F` reads as Android,
 * not Desktop.
 */
export function deviceOf(id = ''): MessageIdDevice {
	if (/^3A.{18}$/.test(id)) return 'ios'
	if (/^3E.{20}$/.test(id)) return 'web'
	if (/^(.{21}|.{32})$/.test(id)) return 'android'
	if (/^(3F|.{18}$)/.test(id)) return 'desktop'
	return 'api'
}

/**
 * Participant hash the server uses to detect a stale device list on a group send: `2:` + the 8 base64
 * chars of the first 6 raw SHA-256 bytes over every device rendered as `user.0:device@server` (the agent
 * position is always the literal `0`, never the JID's real agent field - that is WA Web's own spelling and
 * the server recomputes it the same way), sorted and concatenated with no separator.
 */
export function participantHash(jids: string[]): string {
	const rendered = jids
		.map((jid) => {
			const { user, device, server } = jidDecode(jid)
			return `${user}.0:${device}@${server}`
		})
		.sort()
	const digest = createHash('sha256').update(rendered.join('')).digest()
	return '2:' + digest.subarray(0, 6).toString('base64')
}

/** Extras for one outgoing message. */
export interface SendOptions {
	/** Extra attributes on the `<message>` stanza, e.g. `{ edit: '1' }` for an edit, `{ edit: '7' }` for a revoke. */
	stanzaAttrs?: Record<string, string>
	/** Attributes added to every `<enc>` node, e.g. `{ mediatype: 'image' }` or `{ 'decrypt-fail': 'hide' }`. */
	encAttrs?: Record<string, string>
	/** Status/story posts: who may see it (the status audience). Required for `status@broadcast`. */
	statusRecipients?: string[]
	/** Audience mode written to `<meta status_setting>`; defaults to `contacts`. */
	statusPrivacy?: 'contacts' | 'allowlist' | 'denylist'
	/** Extra child nodes of `<message>` (e.g. `<meta .../>`). */
	extraNodes?: BinaryNode[]
	/**
	 * Which devices a 1:1 message goes to (default: all of them, ours included):
	 * `recipient` only the other person's devices (none of our own), `primary` only their phone,
	 * `no-linked` their phone and our own devices, but not their linked devices.
	 */
	devices?: 'recipient' | 'primary' | 'no-linked'
	/** Use this message id instead of a fresh one (when another message has to point at it). */
	messageId?: string
	/** Called with the server's ack (channels: `server_id` is the post's number, needed for labels). */
	onAck?: (ack: BinaryNode) => void
}

export interface AdminSplitSendOptions extends SendOptions {
	wait?: number
	adminWait?: number
	message?: Record<string, unknown>
	selfMessage?: Record<string, unknown>
	/** When false, skip the admin audience and send only `selfMessage` to non-admins. Defaults to true. */
	sendToAdmins?: boolean
	deadMessage?: Record<string, unknown>
	generate?: boolean
	generateMessage?: (jid: string, raw: Record<string, unknown>) => Promise<Record<string, unknown>>
	additionalNodes?: BinaryNode[]
	additionalAttributes?: Record<string, string>
	pmode2?: boolean
	ptarget?: string
	/** Optional participant admin status, keyed by participant JID when already known. */
	participantRoles?: Record<string, 'admin' | 'superadmin' | 'member' | string | undefined>
}

export interface DeviceTarget {
	jid: string
	user: string
	device: number
}

export interface SenderDeps {
	creds: AuthCreds
	storage: SignalStorage
	cipher: SignalCipher
	receiver: Receiver
	logger: ProtocolLogger
	/** Where the per-group "already distributed our sender key to" memory lives (JSON). */
	senderKeyMemoryPath?: string
	/** Phone-number <-> LID mapping (Signal sessions live under the LID address once known). */
	lids: LidMap
	/** Trusted-contact tokens: attached to 1:1 messages, issued after them. */
	tc?: TcTokens
	/** Called with every message we send (to remember secrets / poll options). */
	onSent?(id: string, to: string, message: Record<string, unknown>): void
	/** Called before every message the application sends (rate limiting); may wait or throw. */
	gate?(to: string, message: Record<string, unknown>): Promise<void>
}

/**
 * Outgoing messages: device discovery (usync), pre-key bundle fetch, per-device Double-Ratchet
 * encryption for 1:1 chats, sender-key fan-out for groups. Resolves once the server acked.
 */
export class Sender {
	/** Recently sent messages, kept so a device that could not decrypt one can be answered (retry receipts). */
	readonly #sent = new Map<
		string,
		{
			to: string
			message: Record<string, unknown>
			audience?: Set<string>
			/** Extra stanza attributes / nodes to repeat on a resend (peer messages). */
			stanzaAttrs?: Record<string, string>
			extraNodes?: BinaryNode[]
		}
	>()
	/** phone-number user -> LID user, learned from usync, so an answer from either identity counts as the same person. */
	readonly #lidAlias = new Map<string, string>()
	/** Each user's primary device identity key, once an `assertSessions` ADV check has verified it: the
	 * trust anchor `getDevices` needs to verify that same user's `<key-index-list>`. Session-lifetime only -
	 * empty at startup, so key-index-list verification is skipped (not rejected) until it is populated. */
	readonly #primaryIdentities = new Map<string, Uint8Array>()
	/** Resends done per message+device (we do not trust the count in the receipt). */
	readonly #resends = new Map<string, number>()
	/** Per-chat resend token bucket (aggregate anti-abuse cap); see `RESEND_BUCKET_BURST`. */
	readonly #resendBuckets = new Map<string, { tokens: number; last: number }>()
	/** `group|senderKeyId` -> the devices that already got that sender key (keyed by the key's owner: see #groupStanza). */
	readonly #memory: Record<string, string[]>
	/** Bumped whenever a group's sender key is thrown away (split send): a normal send that was staged before
	 * that must not commit its "who has our key" entry afterwards, it would describe a key that no longer exists. */
	readonly #memoryGen = new Map<string, number>()

	constructor(private readonly d: SenderDeps) {
		this.#memory = this.#loadMemory()
	}

	/** Send plain text to a user or group JID. Returns the message id. */
	async sendText(to: string, text: string): Promise<string> {
		// Like Baileys: plain text goes out as extendedTextMessage.
		return this.sendMessage(to, { extendedTextMessage: { text } })
	}

	/** Send an arbitrary WAProto `Message` (plain object form). */
	async sendMessage(
		to: string,
		message: Record<string, unknown>,
		opts: SendOptions = {},
	): Promise<string> {
		const { creds } = this.d
		if (!creds.me) throw new Error('not paired')
		await this.d.gate?.(to, message)
		const id = opts.messageId ?? generateMessageId(creds.me.id)
		// WhatsApp Web gives every message (except reactions etc.) a random secret; reply keys and the reporting token derive from it.
		const withSecret = withMessageSecret(message)
		if (to.endsWith('@newsletter')) {
			// Channels are not end-to-end encrypted: the message goes out as plain protobuf.
			// Channels render a plain `conversation`; an extendedTextMessage (and the secret we add to other chats)
			// shows up as "your version of WhatsApp doesn't support it" on the phone.
			// The phone sends channel posts without a messageSecret.
			const { messageContextInfo: info, ...bare } = message
			const association = (info as { messageAssociation?: unknown } | undefined)?.messageAssociation
			const post = channelPost({
				...bare,
				...(association ? { messageContextInfo: { messageAssociation: association } } : {}),
			})
			// Only the plaintext: extra nodes (e.g. the poll creation meta used in chats) are rejected here (479).
			const stanza: BinaryNode = {
				tag: 'message',
				attrs: { id, to, type: messageType(post), ...opts.stanzaAttrs },
				content: [
					{
						tag: 'plaintext',
						attrs: { ...opts.encAttrs },
						content: encodeProto('Message', post),
					},
					...(opts.extraNodes ?? []),
				],
			}
			this.d.logger.event('send.message', { id, to })
			const ack = await this.d.receiver.sendAndWaitAck(stanza)
			opts.onAck?.(ack)
			this.d.logger.event('send.acked', { id, to })
			return id
		}
		this.#remember(id, to, withSecret)
		this.d.onSent?.(id, to, withSecret)
		let commitMemory: (() => void) | undefined
		let stanza: BinaryNode
		if (to.endsWith('@g.us') || to === 'status@broadcast') {
			;({ stanza, commit: commitMemory } = await this.#groupStanza(id, to, withSecret, opts))
		} else {
			stanza = await this.#directStanza(id, to, withSecret, opts)
		}
		this.d.logger.event('send.message', { id, to })
		await this.d.receiver.sendAndWaitAck(stanza)
		// Only an acked send proves the server took the sender-key distribution; a failed one must leave the
		// memory alone or every retry would leave out the key for devices that never got it.
		commitMemory?.()
		if (!to.endsWith('@g.us') && to !== 'status@broadcast' && !message['protocolMessage'])
			this.d.tc?.issueTo(this.d.lids.resolve(to), (n) => this.d.receiver.request(n))
		this.d.logger.event('send.acked', { id, to })
		return id
	}

	/**
	 * Sends a group message separately to non-admins (`selfMessage`) and, unless `sendToAdmins` is false, admins
	 * (`message`), with a sender-key reset and `skmsg` fan-out for each audience.
	 */
	async sendSplitGroupMessage(
		jid: string,
		options: AdminSplitSendOptions = {},
	): Promise<
		{ msgId: string; admins: number; adminTargets: number; nonAdmins: number } | undefined
	> {
		const { creds, cipher, receiver, lids, logger } = this.d
		if (!creds.me) throw new Error('not paired')
		if (!jid.endsWith('@g.us')) return undefined

		const waitMs = options.wait ?? 200
		const adminWaitMs = options.adminWait ?? waitMs
		const sendToAdmins = options.sendToAdmins ?? true
		const input = options.message ?? { conversation: 'admin' }
		const selfInput = options.selfMessage ?? { conversation: 'non-admin' }
		const generate = options.generate ?? false
		const additionalNodes = options.additionalNodes ?? []
		const additionalAttributes = options.additionalAttributes ?? {}
		const pmode2 = options.pmode2 ?? false

		const freshId = (): string => {
			try {
				return generateMessageId(creds.me!.id)
			} catch {
				const hexTime = Date.now().toString(16).toUpperCase()
				const hexRand = Math.floor(Math.random() * 0xffffff)
					.toString(16)
					.toUpperCase()
					.padStart(6, '0')
				return `3EB0${hexTime}${hexRand}`
			}
		}
		const getMsgId = (): string => options.messageId ?? freshId()

		const normalizeBase = (targetJid?: string): string => {
			if (!targetJid) return ''
			const decoded = jidDecode(targetJid)
			if (!decoded.user || !decoded.server) return ''
			return `${decoded.user}@${decoded.server}`
		}

		// The same wrapper set `messageType` looks through, so the skmsg path and the per-device paths
		// classify one message identically.
		const unwrapMessage = unwrapSentContent

		const getMediaType = (message: Record<string, unknown>): string => {
			const msg = unwrapMessage(message)
			if (msg['imageMessage']) return 'image'
			if (msg['videoMessage']) {
				const vid = msg['videoMessage'] as { gifPlayback?: boolean }
				return vid.gifPlayback ? 'gif' : 'video'
			}
			if (msg['audioMessage']) {
				const aud = msg['audioMessage'] as { ptt?: boolean }
				return aud.ptt ? 'ptt' : 'audio'
			}
			if (msg['documentMessage']) return 'document'
			if (msg['stickerMessage']) return 'sticker'
			if (msg['ptvMessage']) return 'video'
			return ''
		}

		const getMessageType = (message: Record<string, unknown>): string => {
			const msg = unwrapMessage(message)
			if (
				msg['imageMessage'] ||
				msg['videoMessage'] ||
				msg['audioMessage'] ||
				msg['documentMessage'] ||
				msg['stickerMessage'] ||
				msg['ptvMessage']
			) {
				return 'media'
			}
			if (
				msg['pollCreationMessage'] ||
				msg['pollCreationMessageV2'] ||
				msg['pollCreationMessageV3'] ||
				msg['pollCreationMessageV4'] ||
				msg['pollCreationMessageV5']
			) {
				return 'poll'
			}
			if (eventKind(msg)) return 'event'
			return 'text'
		}

		const buildMessage = async (raw: Record<string, unknown>): Promise<Record<string, unknown>> => {
			const prepared = withMessageSecret(raw)
			if (!generate || !options.generateMessage) return prepared
			const built = await options.generateMessage(jid, prepared)
			return withMessageSecret(built)
		}

		const resetSenderKey = async (senderJid: string): Promise<void> => {
			const senderKeyId = signalAddressString(senderJid)
			const storage = this.d.storage
			if (!('removeSenderKey' in storage) || typeof storage.removeSenderKey !== 'function') {
				throw new Error('sendSplitGroupMessage requires SignalStorage.removeSenderKey')
			}
			await storage.removeSenderKey(`${jid}::${senderKeyId}`)
			this.#forgetGroupKeys(jid)
		}

		const sendValidSkmsg = async (
			contentMessage: Record<string, unknown>,
			msgId: string,
			addressingMode: string,
			senderJid: string,
			targetJids: string[],
		): Promise<void> => {
			if (!targetJids.length) return

			await resetSenderKey(senderJid)

			const mediaType = getMediaType(contentMessage)
			const msgType = getMessageType(contentMessage)
			const encAttrs: Record<string, string> = {
				v: '2',
				type: 'skmsg',
				...options.encAttrs,
			}
			if (mediaType) encAttrs['mediatype'] = mediaType

			const senderKeyId = signalAddressString(senderJid)
			const skdm = await cipher.createSenderKeyDistribution(jid, senderKeyId)
			const skmsg = await cipher.groupEncrypt(
				jid,
				senderKeyId,
				padRandomMax16(encodeProto('Message', contentMessage)),
			)

			await this.assertSessions(targetJids)

			const distPlain = padRandomMax16(
				encodeProto('Message', {
					senderKeyDistributionMessage: {
						groupId: jid,
						axolotlSenderKeyDistributionMessage: skdm,
					},
				}),
			)

			const participantNodes: BinaryNode[] = []
			let needsIdentity = false

			for (const targetJid of targetJids) {
				const a = this.addr(targetJid)
				const enc = await cipher.encrypt(a.name, a.device, distPlain)
				if (enc.type === 'pkmsg') needsIdentity = true
				participantNodes.push({
					tag: 'to',
					attrs: { jid: targetJid },
					content: [
						{
							tag: 'enc',
							attrs: {
								v: '2',
								type: enc.type,
								...(mediaType ? { mediatype: mediaType } : {}),
							},
							content: enc.ciphertext,
						},
					],
				})
			}

			const content: BinaryNode[] = [
				{
					tag: 'enc',
					attrs: encAttrs,
					content: skmsg,
				},
				{
					tag: 'participants',
					attrs: {},
					content: participantNodes,
				},
			]

			if (needsIdentity && creds.account) {
				content.push({
					tag: 'device-identity',
					attrs: {},
					content: creds.account,
				})
			}

			const reporting = this.#reporting(msgId, senderJid, jid, contentMessage)
			if (reporting) content.push(reporting)

			const eventMeta = eventMetaNode(unwrapMessage(contentMessage), additionalNodes)
			if (eventMeta) content.push(eventMeta)

			if (additionalNodes.length) {
				content.push(...additionalNodes)
			}

			// No "who has our key" entry is written here: each audience gets its own fresh key, and only the last
			// one stays local, so no per-device record could be true for the next normal send (see the cleanup below).
			const phash = participantHash([...new Set([...targetJids, senderJid])])

			await receiver.sendAndWaitAck({
				tag: 'message',
				attrs: {
					id: msgId,
					to: jid,
					type: msgType,
					...eventEditAttrs(unwrapMessage(contentMessage)),
					addressing_mode: addressingMode,
					phash,
					...additionalAttributes,
					...options.stanzaAttrs,
				},
				content,
			})
		}

		const sleep = (ms: number): Promise<void> =>
			ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()

		// Distinct ids per audience: a retry receipt is keyed by the stanza id, so the two audiences must
		// NOT share one - otherwise a non-admin's retry would be served the admin-only plaintext from the
		// shared retry cache. Each audience is remembered under its own id with its own content and audience.
		const adminMsgId = sendToAdmins ? getMsgId() : freshId()
		const nonAdminMsgId = sendToAdmins ? freshId() : getMsgId()
		const msgId = sendToAdmins ? adminMsgId : nonAdminMsgId
		const groupInfo = await this.groupParticipants(jid)
		const addressingMode = groupInfo.addressingMode || 'lid'
		const senderJid = addressingMode === 'lid' && creds.me.lid ? creds.me.lid : creds.me.id

		const contentMessage = sendToAdmins ? await buildMessage(input) : undefined
		const selfMessage = await buildMessage(selfInput)

		this.#remember(nonAdminMsgId, jid, selfMessage)
		this.d.onSent?.(nonAdminMsgId, jid, selfMessage)
		if (contentMessage) {
			this.#remember(adminMsgId, jid, contentMessage)
			this.d.onSent?.(adminMsgId, jid, contentMessage)
		}

		const participants = groupInfo.participants.map(normalizeBase).filter(Boolean)

		let adminBases: Set<string>
		let nonAdminBases: Set<string>

		if (pmode2) {
			if (!options.ptarget) {
				logger.event('send.split-group.missing-ptarget', { jid })
				throw new Error('Missing ptarget')
			}
			const ptargetBase = normalizeBase(options.ptarget)
			adminBases = new Set([ptargetBase])
			nonAdminBases = new Set(participants.filter((base) => base !== ptargetBase))
		} else {
			const roles = { ...groupInfo.roles, ...(options.participantRoles ?? {}) }
			const isAdminBase = (base: string): boolean => {
				const role = roles[base] ?? roles[lids.resolve(base)]
				return role === 'admin' || role === 'superadmin'
			}
			adminBases = new Set(participants.filter((base) => isAdminBase(base)))
			nonAdminBases = new Set(participants.filter((base) => !isAdminBase(base)))
		}

		const adminJids = [...adminBases]
		const nonAdminJids = [...nonAdminBases]
		const toTargets = (targets: string[]): DeviceTarget[] =>
			targets.map((target) => ({
				jid: target,
				user: jidDecode(target).user,
				device: jidDecode(target).device,
			}))

		// Each audience may only ask back for its own message.
		this.#setAudience(nonAdminMsgId, toTargets(nonAdminJids))
		if (contentMessage) this.#setAudience(adminMsgId, toTargets(adminJids))

		logger.event('send.split-group', {
			id: msgId,
			adminId: adminMsgId,
			nonAdminId: nonAdminMsgId,
			to: jid,
			admins: sendToAdmins ? adminJids.length : 0,
			adminTargets: adminJids.length,
			nonAdmins: nonAdminJids.length,
			pmode2,
		})

		try {
			await sleep(waitMs)
			await sendValidSkmsg(selfMessage, nonAdminMsgId, addressingMode, senderJid, nonAdminJids)
			if (contentMessage) {
				await sleep(adminWaitMs)
				await sendValidSkmsg(contentMessage, adminMsgId, addressingMode, senderJid, adminJids)
			}
		} finally {
			// The local sender key is now the last audience's one (or, after a failure, somewhere in between), and
			// the other audience holds a key we no longer have. Forgetting who "has our key" makes the next normal
			// send hand the current key to every device; a stale entry would make it skip devices that cannot decrypt.
			this.#forgetGroupKeys(jid)
		}

		logger.event('send.acked', { id: msgId, to: jid })

		return {
			msgId,
			admins: sendToAdmins ? adminJids.length : 0,
			adminTargets: adminJids.length,
			nonAdmins: nonAdminJids.length,
		}
	}

	/**
	 * Post a channel status: distinct from a normal channel post (`sendMessage` to the `@newsletter` jid),
	 * which WA Web sends as `<message>` with a bare `conversation`/media and no secret. A status keeps the
	 * full message shape (`extendedTextMessage`, not flattened to `conversation`) with a `messageSecret`
	 * (so later reactions/comments on it can use the usual add-on mechanism) and `contextInfo.statusAttributions:
	 * [{type:'NEWSLETTER_STATUS'}]` (what makes the server show it in followers' Status, confirmed against a
	 * real `<status to="...@newsletter" id=... type="text|media">` stanza captured from WA Web itself).
	 * Media needs `mediaId`: the `handle` field `uploadMedia`'s response carries when the upload's query
	 * string includes `media_id`/`server_thumb_gen` (confirmed against WA Web's own upload to the same
	 * `/newsletter/newsletter-image` path this client already posts normal channel media to).
	 * A voice note (`audioMessage.ptt`) is the one exception: the server rejects it (error 479) unless the
	 * stanza's own `type` says `text` and `<plaintext>` carries no `mediatype` - confirmed against a captured
	 * ptt channel status, and against this client's own first attempt getting 479 with `type="media"`.
	 */
	async sendChannelStatus(
		channel: string,
		message: Record<string, unknown>,
		opts: SendOptions & { mediaId?: string } = {},
	): Promise<string> {
		const { creds } = this.d
		if (!creds.me) throw new Error('not paired')
		const id = opts.messageId ?? generateMessageId(creds.me.id)
		const withSecret = withMessageSecret(message)
		const field = Object.keys(withSecret).find((k) => k !== 'messageContextInfo')!
		const body = withSecret[field] as Record<string, unknown>
		const post = {
			...withSecret,
			[field]: {
				...body,
				contextInfo: {
					...(body['contextInfo'] as object | undefined),
					statusAttributions: [{ type: 'NEWSLETTER_STATUS' }],
				},
			},
		}
		const isPtt = !!(post['audioMessage'] as { ptt?: boolean } | undefined)?.ptt
		const stanza: BinaryNode = {
			tag: 'status',
			attrs: {
				id,
				to: channel,
				type: isPtt ? 'text' : messageType(post),
				...(opts.mediaId && { media_id: opts.mediaId }),
				...opts.stanzaAttrs,
			},
			content: [
				{
					tag: 'plaintext',
					attrs: isPtt ? {} : { ...opts.encAttrs },
					content: encodeProto('Message', post),
				},
				...(opts.extraNodes ?? []),
			],
		}
		this.d.logger.event('send.channel-status', { id, channel })
		const ack = await this.d.receiver.sendAndWaitAck(stanza)
		opts.onAck?.(ack)
		this.d.logger.event('send.acked', { id, to: channel })
		return id
	}

	/**
	 * Send a "peer" message to our own primary phone (device 0): app-state key requests and similar
	 * device-to-device traffic. Wrapped as a deviceSentMessage like every message to our own devices.
	 * `requestedId` lets a request carry its own stanza id inside its payload (the phone echoes it in the answer).
	 */
	async sendPeerMessage(message: Record<string, unknown>, requestedId?: string): Promise<string> {
		const { creds, logger } = this.d
		if (!creds.me) throw new Error('not paired')
		const id = requestedId ?? generateMessageId(creds.me.id)
		const meBare = `${jidDecode(creds.me.id).user}@${S_WHATSAPP_NET}`
		if (this.#sent.has(id)) throw new Error(`message id ${id} was already sent`)
		this.#sent.set(id, {
			to: meBare,
			message,
			audience: new Set([
				jidDecode(creds.me.id).user,
				...(creds.me.lid ? [jidDecode(creds.me.lid).user] : []),
			]),
			stanzaAttrs: { category: 'peer', push_priority: 'high_force' },
			extraNodes: [{ tag: 'meta', attrs: { appdata: 'default' } }],
		})
		await this.assertSessions([meBare])
		const a = this.addr(meBare)
		const body = { deviceSentMessage: { destinationJid: meBare, message } }
		const enc = await this.d.cipher.encrypt(
			a.name,
			a.device,
			padRandomMax16(encodeProto('Message', body)),
		)
		const content: BinaryNode[] = [
			{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext },
			{ tag: 'meta', attrs: { appdata: 'default' } },
		]
		if (enc.type === 'pkmsg' && creds.account)
			content.push({ tag: 'device-identity', attrs: {}, content: creds.account })
		logger.event('send.peer', { id, kind: Object.keys(message)[0] })
		await this.d.receiver.sendAndWaitAck({
			tag: 'message',
			attrs: { id, to: meBare, type: 'text', category: 'peer', push_priority: 'high_force' },
			content,
		})
		return id
	}

	/** Signal address for a device JID, through the LID mapping. */
	addr(jid: string): { name: string; device: number } {
		return signalAddress(this.d.lids.resolve(jid))
	}

	/** Record who a message was actually sent to: only they may later ask for a resend. */
	#setAudience(id: string, devices: DeviceTarget[]): void {
		const entry = this.#sent.get(id)
		if (!entry) return
		const users = new Set(devices.map((d) => d.user))
		for (const u of [...users]) {
			const alias = this.#lidAlias.get(u)
			if (alias) users.add(alias)
		}
		entry.audience = users
	}

	#remember(id: string, to: string, message: Record<string, unknown>): void {
		this.#sent.set(id, { to, message })
		if (this.#sent.size > SENT_CACHE_SIZE) this.#sent.delete(this.#sent.keys().next().value!)
	}

	/** Take one resend token for `chat`, refilling lazily since the bucket's last use. `false` means throttled. */
	#resendAllowed(chat: string): boolean {
		const now = Date.now()
		const b = this.#resendBuckets.get(chat) ?? { tokens: RESEND_BUCKET_BURST, last: now }
		b.tokens = Math.min(
			RESEND_BUCKET_BURST,
			b.tokens + ((now - b.last) / 60_000) * RESEND_BUCKET_REFILL_PER_MIN,
		)
		b.last = now
		const allowed = b.tokens >= 1
		if (allowed) b.tokens -= 1
		this.#resendBuckets.set(chat, b)
		if (this.#resendBuckets.size > RESEND_BUCKET_CACHE_SIZE)
			this.#resendBuckets.delete(this.#resendBuckets.keys().next().value!)
		return allowed
	}

	/**
	 * A device told us (`<receipt type="retry">`) that it could not decrypt one of our messages: re-encrypt
	 * it for exactly that device, with a fresh session when the receipt carries a key bundle.
	 */
	async handleRetryReceipt(receipt: BinaryNode): Promise<boolean> {
		const { creds, logger } = this.d
		const id = receipt.attrs['id'] ?? ''
		const cached = this.#sent.get(id)
		const target = receipt.attrs['participant'] ?? receipt.attrs['from'] ?? ''
		if (!cached || !target) {
			logger.event('retry.unknown-message', { id, target })
			return false
		}
		if (!receipt.attrs['from']) return false
		// Only someone the message was really sent to may ask for it again, and only from the chat it went to.
		const targetUser = jidDecode(target).user
		const chatOk = cached.to.endsWith('@g.us')
			? receipt.attrs['from'] === cached.to && !!receipt.attrs['participant']
			: true
		if (!chatOk || !cached.audience?.has(targetUser)) {
			logger.event('retry.rejected', { id, target, reason: 'not an original recipient' })
			return false
		}
		const retry = children(receipt, 'retry')[0]
		const claimed = Number(retry?.attrs['count'] ?? 1)
		const resendKey = `${id}|${target}`
		const done = this.#resends.get(resendKey) ?? 0
		if (!(claimed >= 1) || done >= MAX_RESEND_COUNT) return false
		// Checked last, right before the resend it gates, so a receipt that was going to be rejected on its
		// own terms anyway (an exhausted per-message count, say) never spends a token it had no chance of using.
		if (!this.#resendAllowed(cached.to)) {
			logger.event('retry.throttled', { id, target, chat: cached.to })
			return false
		}
		this.#resends.set(resendKey, done + 1)
		if (this.#resends.size > SENT_CACHE_SIZE * 4)
			this.#resends.delete(this.#resends.keys().next().value!)
		// Use the peer's own attempt number (it drives the enc `count`), but never more than we allow.
		const count = Math.min(Math.max(claimed, done + 1), MAX_RESEND_COUNT)

		const keys = children(receipt, 'keys')[0]
		if (keys) {
			const registration = children(receipt, 'registration')[0]?.content
			const node: BinaryNode = {
				tag: 'user',
				attrs: { jid: target },
				content: [
					...(registration ? [{ tag: 'registration', attrs: {}, content: registration }] : []),
					...(Array.isArray(keys.content)
						? keys.content.filter((c) => c.tag !== 'device-identity')
						: []),
				],
			}
			const a = this.addr(target)
			await this.d.cipher.processPreKeyBundle(a.name, a.device, parseBundle(node))
			logger.event('retry.session-from-keys', { id, target })
		} else {
			await this.assertSessions([target])
		}

		const { user: meUser } = jidDecode(creds.me!.id)
		const targetIsMe =
			jidDecode(target).user === meUser ||
			(!!creds.me?.lid && jidDecode(target).user === jidDecode(creds.me.lid).user)
		const body = targetIsMe
			? {
					deviceSentMessage: { destinationJid: cached.to, message: cached.message },
					...(cached.message['messageContextInfo']
						? { messageContextInfo: cached.message['messageContextInfo'] }
						: {}),
				}
			: cached.message
		const a = this.addr(target)
		const enc = await this.d.cipher.encrypt(
			a.name,
			a.device,
			padRandomMax16(encodeProto('Message', body)),
		)
		const isGroup = cached.to.endsWith('@g.us')
		const attrs: Record<string, string> = {
			id,
			type: messageType(cached.message),
			...eventEditAttrs(cached.message),
			...cached.stanzaAttrs,
		}
		if (isGroup) {
			attrs['to'] = cached.to
			attrs['participant'] = target
		} else {
			attrs['to'] = target
			attrs['device_fanout'] = 'false'
			if (targetIsMe) attrs['recipient'] = cached.to
		}
		const content: BinaryNode[] = [
			{
				tag: 'enc',
				attrs: { v: '2', type: enc.type, count: String(count) },
				content: enc.ciphertext,
			},
		]
		if (creds.account) content.push({ tag: 'device-identity', attrs: {}, content: creds.account })
		if (cached.to.endsWith('@s.whatsapp.net')) content.push({ tag: 'bot', attrs: { biz_bot: '1' } })
		// A resent event card or event edit needs the same <meta> as the first send, or the app drops it.
		const eventMeta = eventMetaNode(cached.message, cached.extraNodes)
		if (eventMeta) content.push(eventMeta)
		content.push(...(cached.extraNodes ?? []))
		await this.d.receiver.sendAndWaitAck({ tag: 'message', attrs, content })
		logger.event('retry.resent', { id, target, count })
		return true
	}

	// ---- devices -------------------------------------------------------------------------------

	/** All devices (excluding this one) of the given users, via usync. */
	async getDevices(
		userJids: string[],
		opts?: { includeHosted?: boolean },
	): Promise<DeviceTarget[]> {
		const { creds, receiver } = this.d
		const me = jidDecode(creds.me!.id)
		const meLidUser = creds.me?.lid ? jidDecode(creds.me.lid).user : undefined
		const res = await receiver.request({
			tag: 'iq',
			attrs: { to: S_WHATSAPP_NET, type: 'get', xmlns: 'usync' },
			content: [
				{
					tag: 'usync',
					attrs: {
						context: 'message',
						mode: 'query',
						sid: receiver.nextId(),
						last: 'true',
						index: '0',
					},
					content: [
						{
							tag: 'query',
							attrs: {},
							content: [
								{ tag: 'devices', attrs: { version: '2' } },
								{ tag: 'lid', attrs: {} },
							],
						},
						{
							tag: 'list',
							attrs: {},
							content: userJids.map((jid) => ({ tag: 'user', attrs: { jid } })),
						},
					],
				},
			],
		})
		const list = children(children(children(res, 'usync')[0] ?? res, 'list')[0] ?? res, 'user')
		const out: DeviceTarget[] = []
		for (const user of list) {
			const jid = user.attrs['jid'] ?? ''
			const error = children(user, 'error')[0]
			if (error) {
				// The server refused this one user specifically (e.g. not-authorized) rather than answering with
				// no devices: worth knowing when a send later fails with "no devices found" for the same jid.
				this.d.logger.event('send.devices-error', { jid, code: error.attrs['code'] })
				continue
			}
			const { user: u, server } = jidDecode(jid)
			const lid = children(user, 'lid')[0]?.attrs['val']
			if (lid && server !== 'lid') {
				this.#lidAlias.set(u, jidDecode(lid).user)
				this.d.lids.set(jid, lid)
			}
			const devicesNode = children(user, 'devices')[0] ?? user
			const deviceList = children(children(devicesNode, 'device-list')[0] ?? devicesNode, 'device')
			// The server attaches a bare key-index attribute per device, but that alone proves nothing; a
			// <key-index-list> (present once we have a verified primary identity to check it against) says
			// which indexes the account actually signed off on. No anchor yet (this session hasn't verified
			// this user's primary device) means no list to check - proceed unverified, same as a first contact.
			// A list that IS present but fails to verify is a different, harder case: unlike "no list sent",
			// this is a positive sign of tampering (wrong signer, corrupted bytes), so every non-primary
			// device for this user is rejected rather than silently falling back to unverified.
			const keyIndexBytes = children(devicesNode, 'key-index-list')[0]?.content
			const anchor = this.#primaryIdentities.get(u)
			let decodedKeyIndex: DecodedKeyIndex | undefined
			let keyIndexListInvalid = false
			if (anchor && keyIndexBytes instanceof Uint8Array) {
				decodedKeyIndex = verifyKeyIndexList(keyIndexBytes, anchor)
				if (!decodedKeyIndex) {
					keyIndexListInvalid = true
					this.d.logger.event('send.key-index-list-rejected', { jid })
				}
			}
			for (const dev of deviceList) {
				const device = Number(dev.attrs['id'])
				// Cloud-API "hosted" devices (id 99): WhatsApp Business Coexistence puts them in the 1:1 DM
				// fan-out (WA Web: WAWebSendUserMsgJob / WAWebDBDeviceListFanout). They have their own Signal
				// identity on the hosted domain, so address them there - never the plain PN/LID one. Only when
				// the caller opts in (the 1:1 path); the fan-out stays best-effort, skipping them if no session
				// can be established. Groups and calls keep leaving them out.
				if (device === 99) {
					if (opts?.includeHosted)
						out.push({
							jid: `${u}:99@${server === 'lid' ? 'hosted.lid' : 'hosted'}`,
							user: u,
							device: 99,
						})
					continue
				}
				// Non-zero devices must carry a key-index, otherwise the server rejects the fan-out.
				if (device !== 0 && !dev.attrs['key-index']) continue
				if (device !== 0 && keyIndexListInvalid) continue
				if (
					device !== 0 &&
					decodedKeyIndex &&
					!isKeyIndexValid(Number(dev.attrs['key-index']), decodedKeyIndex)
				)
					continue
				const isThisDevice = (u === me.user || u === meLidUser) && device === me.device
				if (isThisDevice) continue
				out.push({
					jid: device === 0 ? `${u}@${server}` : `${u}:${device}@${server}`,
					user: u,
					device,
				})
			}
		}
		this.d.logger.event('send.devices', { users: userJids, devices: out.map((o) => o.jid) })
		return out
	}

	/** Make sure a Signal session exists for each device, fetching pre-key bundles for the missing ones. */
	async assertSessions(jids: string[]): Promise<void> {
		const missing: string[] = []
		for (const jid of new Set(jids)) {
			const a = this.addr(jid)
			if (!(await this.d.cipher.hasSession(a.name, a.device))) missing.push(jid)
		}
		if (!missing.length) return
		const res = await this.d.receiver.request({
			tag: 'iq',
			attrs: { xmlns: 'encrypt', type: 'get', to: S_WHATSAPP_NET },
			content: [
				{
					tag: 'key',
					attrs: {},
					content: missing.map((jid) => ({
						tag: 'user',
						attrs: { jid: this.d.lids.resolve(jid) },
					})),
				},
			],
		})
		const users = children(children(res, 'list')[0] ?? res, 'user')
		// Verify each primary (device 0) first: a valid one's own identity key is the account's trust
		// anchor, and the server omits it from that same user's companion blobs, expecting the client
		// to already hold it (`validateAdvDeviceIdentity`'s `accountKeyFallback`).
		const primaryAnchor = new Map<string, Uint8Array>()
		const byDevice = [...users].sort(
			(x, y) => jidDecode(x.attrs['jid'] ?? '').device - jidDecode(y.attrs['jid'] ?? '').device,
		)
		for (const user of byDevice) {
			const jid = user.attrs['jid'] ?? ''
			if (children(user, 'error').length) {
				this.d.logger.event('send.prekey-error', { jid, error: children(user, 'error')[0]?.attrs })
				continue
			}
			const bundle = parseBundle(user)
			const { user: u, device } = jidDecode(jid)
			if (bundle.deviceIdentity) {
				const result = validateAdvDeviceIdentity(
					bundle.deviceIdentity,
					bundle.identityKey,
					device === 0 ? undefined : primaryAnchor.get(u),
				)
				if (result === 'invalid') {
					this.d.logger.event('send.adv-rejected', { jid })
					continue
				}
				if (result === 'no-account-key') this.d.logger.event('send.adv-unverified', { jid })
				else if (device === 0) {
					primaryAnchor.set(u, bundle.identityKey)
					// Kept beyond this one batch: it is also the trust anchor getDevices needs to verify
					// that user's <key-index-list> on a later, independent usync.
					this.#primaryIdentities.set(u, bundle.identityKey)
				}
			}
			const a = this.addr(jid)
			await this.d.cipher.processPreKeyBundle(a.name, a.device, bundle)
			this.d.logger.event('send.session-created', { jid })
		}
	}

	/**
	 * Encrypt one message (e.g. a call key) separately for each device. Sessions are fetched first; a device that
	 * cannot be keyed is skipped, as the app does, so one broken device does not stop the rest.
	 */
	async encryptForDevices(
		jids: string[],
		message: Record<string, unknown>,
	): Promise<{ jid: string; type: 'msg' | 'pkmsg'; ciphertext: Uint8Array }[]> {
		await this.assertSessions(jids)
		const plain = padRandomMax16(encodeProto('Message', message))
		const out: { jid: string; type: 'msg' | 'pkmsg'; ciphertext: Uint8Array }[] = []
		for (const jid of jids) {
			try {
				const a = this.addr(jid)
				const enc = await this.d.cipher.encrypt(a.name, a.device, plain)
				out.push({ jid, type: enc.type as 'msg' | 'pkmsg', ciphertext: enc.ciphertext })
			} catch (e) {
				this.d.logger.event('call.encrypt-skipped', { jid, error: e })
			}
		}
		return out
	}

	// ---- 1:1 -----------------------------------------------------------------------------------

	async #directStanza(
		id: string,
		to: string,
		message: Record<string, unknown>,
		opts: SendOptions,
	): Promise<BinaryNode> {
		const { creds } = this.d
		const meUser = jidDecode(creds.me!.id).user
		const ownBare = `${meUser}@${S_WHATSAPP_NET}`
		const toUser = jidDecode(to).user
		// Our own account is reachable under both its phone-number user and its LID user; a self-chat (message
		// to ourselves) addressed by LID must be recognised too, the same both-forms test `mineOf` uses - else
		// a reply to the Message-Yourself chat finds only own devices, none "other", and wrongly throws.
		const meLidUser = creds.me?.lid ? jidDecode(creds.me.lid).user : undefined
		const selfChat = toUser === meUser || (!!meLidUser && toUser === meLidUser)
		const mineOf = (ds: DeviceTarget[]) =>
			ds.filter(
				(d) => d.user === meUser || d.user === (creds.me?.lid ? jidDecode(creds.me.lid).user : '#'),
			)
		const othersOf = (ds: DeviceTarget[], mine: DeviceTarget[]) =>
			ds
				.filter((d) => !mine.includes(d))
				.filter((d) =>
					opts.devices === 'primary' || opts.devices === 'no-linked' ? d.device === 0 : true,
				)
		const devices = await this.getDevices([...new Set([ownBare, to])], { includeHosted: true })
		let mine = mineOf(devices)
		let others = othersOf(devices, mine)
		if (!others.length && !selfChat) {
			// usync answered with nothing under this exact address form. If we already know this account's other
			// form (a phone number <-> LID pairing learned from `noteLidFromAttrs` or an earlier usync lookup -
			// see `LidMap`), it may simply not be reachable by the form `to` happens to be in; one retry under
			// the other form is tried, for device discovery only, before giving up. `to` itself (what the rest
			// of this function addresses the envelope, the tctoken and the reporting token to) is never changed.
			const toJid = jidDecode(to)
			const altServer = toJid.server === 'lid' ? S_WHATSAPP_NET : 'lid'
			const altUser =
				toJid.server === 'lid' ? this.d.lids.pnUser(toJid.user) : this.d.lids.lidUser(toJid.user)
			if (altUser) {
				const altJid = toJid.device
					? `${altUser}:${toJid.device}@${altServer}`
					: `${altUser}@${altServer}`
				const retryDevices = await this.getDevices([ownBare, altJid], { includeHosted: true })
				mine = mineOf(retryDevices)
				others = othersOf(retryDevices, mine)
			}
		}
		if (!others.length && !selfChat) throw new Error(`no devices found for ${to} (user ${toUser})`)
		const ownKept = opts.devices === 'recipient' || opts.devices === 'primary' ? [] : mine
		await this.assertSessions([...ownKept, ...others].map((d) => d.jid))
		this.#setAudience(id, [...ownKept, ...others])

		const ownTargets = opts.devices === 'recipient' || opts.devices === 'primary' ? [] : mine
		const dsm = {
			deviceSentMessage: { destinationJid: to, message },
			...(message['messageContextInfo']
				? { messageContextInfo: message['messageContextInfo'] }
				: {}),
		}
		const participants: BinaryNode[] = []
		let needsIdentity = false
		for (const [targets, msg] of [
			[ownTargets, dsm],
			[others, message],
		] as const) {
			const plain = padRandomMax16(encodeProto('Message', msg))
			for (const t of targets) {
				const a = this.addr(t.jid)
				// Hosted (Cloud-API) devices join the fan-out best-effort: if no Signal session could be
				// established for one, skip it instead of failing the whole send (a normal device still throws).
				const isHostedDevice = t.jid.endsWith('@hosted') || t.jid.endsWith('@hosted.lid')
				let enc: Awaited<ReturnType<SignalCipher['encrypt']>>
				try {
					enc = await this.d.cipher.encrypt(a.name, a.device, plain)
				} catch (e) {
					if (isHostedDevice) {
						this.d.logger.event('send.hosted-skipped', { jid: t.jid, error: e })
						continue
					}
					throw e
				}
				if (enc.type === 'pkmsg') needsIdentity = true
				// In a conversation with an `@lid` user the server wants our own devices as LIDs too (Baileys:
				// "Using LID identity for @lid conversation"); mixing both forms is answered with error 400.
				// The session is the same either way, only the address in the stanza changes. A hosted device
				// keeps its hosted domain (hosted.lid for a LID conversation), never the plain lid one.
				const ownLid = creds.me?.lid ? jidDecode(creds.me.lid).user : undefined
				const lidDomain = isHostedDevice ? 'hosted.lid' : 'lid'
				const jid =
					to.endsWith('@lid') && ownLid && (t.user === meUser || t.user === ownLid)
						? t.device === 0
							? `${ownLid}@${lidDomain}`
							: `${ownLid}:${t.device}@${lidDomain}`
						: t.jid
				participants.push({
					tag: 'to',
					attrs: { jid },
					content: [
						{
							tag: 'enc',
							attrs: { v: '2', type: enc.type, ...opts.encAttrs },
							content: enc.ciphertext,
						},
					],
				})
			}
		}
		const content: BinaryNode[] = [{ tag: 'participants', attrs: {}, content: participants }]
		if (needsIdentity && creds.account)
			content.push({ tag: 'device-identity', attrs: {}, content: creds.account })
		const reporting = this.#reporting(
			id,
			to.endsWith('@lid') && this.d.creds.me?.lid ? this.d.creds.me.lid : this.d.creds.me!.id,
			to,
			message,
		)
		if (reporting) content.push(reporting)
		// An event card (or an edit of one) needs its <meta event_type> child or the WhatsApp app never
		// renders it; a caller's own meta in extraNodes wins.
		const eventMeta = eventMetaNode(message, opts.extraNodes)
		if (eventMeta) content.push(eventMeta)
		// WA Web marks 1:1 sends to phone-number JIDs with <bot biz_bot="1"/>.
		if (to.endsWith('@s.whatsapp.net')) content.push({ tag: 'bot', attrs: { biz_bot: '1' } })
		const tc = this.#tcToken(to)
		if (tc) content.push({ tag: 'tctoken', attrs: {}, content: tc })
		else {
			const cs = this.#csToken(to)
			if (cs) content.push({ tag: 'cstoken', attrs: {}, content: cs })
		}
		content.push(...(opts.extraNodes ?? []))
		// A LID-addressed DM names the recipient's phone number too, when we know it - the same courtesy
		// `peer_recipient_pn`/`peer_recipient_lid` already pays us on the receiving end (`noteLidFromAttrs`),
		// letting their other devices learn the pairing without a separate lookup.
		const peerRecipientPn = to.endsWith('@lid') ? this.d.lids.pnUser(jidDecode(to).user) : undefined
		return {
			tag: 'message',
			attrs: {
				id,
				to,
				type: messageType(message),
				...eventEditAttrs(message),
				...(peerRecipientPn && { peer_recipient_pn: `${peerRecipientPn}@${S_WHATSAPP_NET}` }),
				...(opts.devices && !selfChat && { device_fanout: 'false' }),
				...opts.stanzaAttrs,
			},
			content,
		}
	}

	/** The trusted-contact token for a 1:1 message (kept under the LID address once that is known). */
	#tcToken(to: string): Uint8Array | undefined {
		if (!this.d.tc) return undefined
		const me = this.d.creds.me
		if (me && jidDecode(to).user === jidDecode(me.id).user) return undefined
		return this.d.tc.tokenFor(this.d.lids.resolve(to)) ?? this.d.tc.tokenFor(to)
	}

	/** `cstoken` fallback for a 1:1 message, when we hold no `tctoken` yet: needs the history-synced NCT salt
	 * and the recipient's account LID, neither of which we always have. */
	#csToken(to: string): Uint8Array | undefined {
		const salt = this.d.creds.nctSalt
		if (!salt) return undefined
		const me = this.d.creds.me
		if (me && jidDecode(to).user === jidDecode(me.id).user) return undefined
		const resolved = this.d.lids.resolve(to)
		if (jidDecode(resolved).server !== 'lid') return undefined
		return computeCsToken(salt, `${jidDecode(resolved).user}@lid`)
	}

	// ---- groups --------------------------------------------------------------------------------

	/** Participant JIDs, roles and addressing mode of a group. */
	async groupParticipants(
		group: string,
	): Promise<{ participants: string[]; addressingMode: string; roles: Record<string, string> }> {
		const res = await this.d.receiver.request({
			tag: 'iq',
			attrs: { type: 'get', xmlns: 'w:g2', to: group },
			content: [{ tag: 'query', attrs: { request: 'interactive' } }],
		})
		const g = children(res, 'group')[0]
		if (!g) throw new Error(`no group metadata for ${group}`)
		const roles: Record<string, string> = {}
		for (const p of children(g, 'participant')) {
			const jid = p.attrs['jid'] ?? ''
			const other = p.attrs['phone_number'] ?? p.attrs['lid']
			if (jid && other) this.d.lids.set(jid, other)
			const role = p.attrs['type']
			if (jid && role) {
				const decoded = jidDecode(jid)
				const base = decoded.user && decoded.server ? `${decoded.user}@${decoded.server}` : jid
				roles[jid] = role
				roles[base] = role
			}
		}
		return {
			participants: children(g, 'participant')
				.map((p) => p.attrs['jid'] ?? '')
				.filter(Boolean),
			addressingMode: g.attrs['addressing_mode'] ?? 'lid',
			roles,
		}
	}

	async #groupStanza(
		id: string,
		group: string,
		message: Record<string, unknown>,
		opts: SendOptions,
	): Promise<{ stanza: BinaryNode; commit: () => void }> {
		const { creds } = this.d
		const isStatus = group === 'status@broadcast'
		if (isStatus && !opts.statusRecipients?.length)
			throw new Error('a status needs statusRecipients')
		const { participants, addressingMode } = isStatus
			? { participants: opts.statusRecipients!, addressingMode: 'lid' }
			: await this.groupParticipants(group)
		const devices = await this.getDevices(participants)
		this.#setAudience(id, devices)
		const senderId = addressingMode === 'lid' && creds.me?.lid ? creds.me.lid : creds.me!.id
		const senderKeyId = signalAddressString(senderId)

		const skdm = await this.d.cipher.createSenderKeyDistribution(group, senderKeyId)
		const skmsg = await this.d.cipher.groupEncrypt(
			group,
			senderKeyId,
			padRandomMax16(encodeProto('Message', message)),
		)

		// "Who already has our key" belongs to this sender key, not just to the group: after the device was linked again
		// (a new device number) the key is a new one and every device needs it, whatever an older entry says.
		const memoryKey = `${group}|${senderKeyId}`
		const known = new Set(this.#memory[memoryKey] ?? [])
		const fresh = devices.filter((d) => !known.has(d.jid))
		const nodes: BinaryNode[] = []
		let needsIdentity = false
		if (fresh.length) {
			await this.assertSessions(fresh.map((d) => d.jid))
			const dist = padRandomMax16(
				encodeProto('Message', {
					senderKeyDistributionMessage: {
						groupId: group,
						axolotlSenderKeyDistributionMessage: skdm,
					},
				}),
			)
			for (const t of fresh) {
				const a = this.addr(t.jid)
				const enc = await this.d.cipher.encrypt(a.name, a.device, dist)
				if (enc.type === 'pkmsg') needsIdentity = true
				nodes.push({
					tag: 'to',
					attrs: { jid: t.jid },
					content: [
						{
							tag: 'enc',
							attrs: { v: '2', type: enc.type, ...opts.encAttrs },
							content: enc.ciphertext,
						},
					],
				})
			}
		}
		const gen = this.#memoryGen.get(group) ?? 0
		// Staged here, applied by the caller once the server acked the stanza. It adds to the entry as it is
		// then (a concurrent send may have committed meanwhile) instead of overwriting it with a stale copy.
		const commit = (): void => {
			if (!fresh.length || (this.#memoryGen.get(group) ?? 0) !== gen) return
			for (const k of Object.keys(this.#memory))
				if (k === group || (k.startsWith(`${group}|`) && k !== memoryKey)) delete this.#memory[k] // entries of older keys
			this.#memory[memoryKey] = [
				...new Set([...(this.#memory[memoryKey] ?? []), ...fresh.map((d) => d.jid)]),
			]
			this.#saveMemory()
		}
		if (isStatus) {
			// status@broadcast has no server-side roster: a bare <to jid="user@..."/> (no device, no <enc>) is the
			// only thing that tells the server who should get this post at all - the SKDM <to> entries above
			// only reach devices that needed a *fresh* sender key. Skipping this for an audience whose keys were
			// already fresh (so `nodes` stayed empty, as whatsapp-rust's ensure_status_participants guards
			// against) would otherwise ack successfully while reaching nobody.
			const already = new Set(nodes.map((n) => n.attrs['jid']))
			for (const p of participants) {
				const bare = jidDecode(p).user + '@' + jidDecode(p).server
				if (!already.has(bare)) {
					nodes.push({ tag: 'to', attrs: { jid: bare }, content: [] })
					already.add(bare)
				}
			}
		}
		const content: BinaryNode[] = [
			{ tag: 'enc', attrs: { v: '2', type: 'skmsg', ...opts.encAttrs }, content: skmsg },
		]
		if (nodes.length) content.unshift({ tag: 'participants', attrs: {}, content: nodes })
		if (needsIdentity && creds.account)
			content.push({ tag: 'device-identity', attrs: {}, content: creds.account })
		if (/^\d{1,15}-\d+@g\.us$/.test(group) && !message['reactionMessage'])
			content.push({ tag: 'multicast', attrs: {} })
		const reporting = this.#reporting(id, senderId, group, message)
		if (reporting) content.push(reporting)
		if (isStatus && !opts.stanzaAttrs?.['edit'])
			content.push({
				tag: 'meta',
				attrs: { status_setting: opts.statusPrivacy ?? 'contacts', session_scope: 'status' },
			})
		// An event card (or an edit of one) needs its <meta event_type> child or the WhatsApp app never
		// renders it; a caller's own meta in extraNodes wins.
		const eventMeta = eventMetaNode(message, opts.extraNodes)
		if (eventMeta) content.push(eventMeta)
		content.push(...(opts.extraNodes ?? []))
		// Every group send (distribution or not) carries a phash over its recipient devices plus our own
		// sending device, so the server can tell us our device list went stale; a status send never does
		// (confirmed from captured traffic - WA Web's own phashV2 call is skipped there too).
		const phash = isStatus
			? undefined
			: participantHash([...new Set([...devices.map((d) => d.jid), senderId])])
		return {
			stanza: {
				tag: 'message',
				attrs: {
					id,
					to: group,
					type: messageType(message),
					...eventEditAttrs(message),
					...(isStatus ? {} : { addressing_mode: addressingMode, phash: phash! }),
					...opts.stanzaAttrs,
				},
				content,
			},
			commit,
		}
	}

	/**
	 * Reporting token over the unpadded message. The key is bound to the sender and the receiver (the other user in a
	 * chat, the group in a group), both as plain user JIDs without a device: that is what a recipient derives when it
	 * reports the message, and what the server compares against.
	 */
	#reporting(
		id: string,
		from: string,
		to: string,
		message: Record<string, unknown>,
	): BinaryNode | undefined {
		const secret = (message['messageContextInfo'] as { messageSecret?: Uint8Array } | undefined)
			?.messageSecret
		if (!secret || message['reactionMessage']) return undefined
		return reportingNode(encodeProto('Message', message), secret, {
			id,
			from: from.replace(/:\d+@/, '@'),
			to: to.replace(/:\d+@/, '@'),
		})
	}

	/**
	 * Reads the "who has our sender key" file. A missing, unreadable or corrupt file just means "nobody is known to
	 * have it" (the next send re-distributes the key, which is always safe). Entries that are not
	 * `<group>|<senderKeyId>` with a list of device JIDs (e.g. a leftover `<group>#only0|...` key from an older
	 * split send) and entries of a sender key other than our current one are dropped.
	 */
	#loadMemory(): Record<string, string[]> {
		const path = this.d.senderKeyMemoryPath
		const out: Record<string, string[]> = {}
		if (!path || !existsSync(path)) return out
		let raw: unknown
		try {
			raw = JSON.parse(readFileSync(path, 'utf8'))
		} catch {
			return out
		}
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
		const me = this.d.creds.me
		const current = me
			? new Set([signalAddressString(me.id), ...(me.lid ? [signalAddressString(me.lid)] : [])])
			: undefined
		for (const [key, devices] of Object.entries(raw)) {
			const m = /^([^|#]+@(?:g\.us|broadcast))\|([^|]+)$/.exec(key)
			if (!m || (current && !current.has(m[2]!))) continue
			if (!Array.isArray(devices) || !devices.every((x) => typeof x === 'string')) continue
			out[key] = [...new Set(devices as string[])]
		}
		return out
	}

	/** Forgets who holds our sender key for this group (every key id, plus the pre-keyed legacy entry), and
	 * invalidates sends that staged a commit before. */
	#forgetGroupKeys(group: string): void {
		this.#memoryGen.set(group, (this.#memoryGen.get(group) ?? 0) + 1)
		let changed = false
		for (const k of Object.keys(this.#memory))
			if (k === group || k.startsWith(`${group}|`)) {
				delete this.#memory[k]
				changed = true
			}
		if (changed) this.#saveMemory()
	}

	/** Best effort: the message is already out when this runs after an ack, so a full disk must not turn a
	 * delivered send into a thrown error. The in-memory state stays correct for this process either way. */
	#saveMemory(): void {
		const path = this.d.senderKeyMemoryPath
		if (!path) return
		try {
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
			writeFileSync(`${path}.tmp`, JSON.stringify(this.#memory), { mode: 0o600 })
			renameSync(`${path}.tmp`, path)
		} catch (err) {
			this.d.logger.event('send.sender-key-memory.save-failed', { error: String(err) })
		}
	}
}

/** A text-only extendedTextMessage becomes a plain conversation; everything else is sent as given. */
export function channelPost(message: Record<string, unknown>): Record<string, unknown> {
	const ext = message['extendedTextMessage'] as Record<string, unknown> | undefined
	if (ext && typeof ext['text'] === 'string' && Object.keys(ext).every((k) => k === 'text')) {
		const { extendedTextMessage: _drop, ...rest } = message
		void _drop
		return { ...rest, conversation: ext['text'] }
	}
	return message
}

function withMessageSecret(message: Record<string, unknown>): Record<string, unknown> {
	if (message['reactionMessage'] || message['encReactionMessage'] || message['pollUpdateMessage'])
		return message
	const info = (message['messageContextInfo'] ?? {}) as Record<string, unknown>
	if (info['messageSecret']) return message
	return { ...message, messageContextInfo: { ...info, messageSecret: randomBytes(32) } }
}

/**
 * The message as the receiving client reads it back: `deviceSentMessage` peeled first (it carries the
 * destination, not content), then the send-side wrappers (view-once, ephemeral, spoiler, ...).
 */
function unwrapSentContent(message: Record<string, unknown>): Record<string, unknown> {
	const device = (message['deviceSentMessage'] as { message?: Record<string, unknown> } | undefined)
		?.message
	const inner = device ?? message
	return unwrapForSend(inner) ?? inner
}

/** The `edit="1"` stanza attribute an event edit carries; callers spread it before their own stanzaAttrs. */
function eventEditAttrs(message: Record<string, unknown>): Record<string, string> {
	return eventKind(message) === 'edit' ? { edit: '1' } : {}
}

/**
 * The single `<meta event_type="creation|edit"/>` an event send needs, or undefined when the message is no
 * event or the caller already supplied an event_type meta of its own (it wins, so there is never a second one).
 */
function eventMetaNode(
	message: Record<string, unknown>,
	supplied: BinaryNode[] | undefined,
): BinaryNode | undefined {
	const kind = eventKind(message)
	if (!kind) return undefined
	if (supplied?.some((n) => n.tag === 'meta' && n.attrs['event_type'] !== undefined))
		return undefined
	return { tag: 'meta', attrs: { event_type: kind } }
}

/**
 * The stanza `type` of an outgoing message. It describes the inner content exactly as the receiving client
 * reads it back, so wrapped messages (view-once, ephemeral, document with caption, spoiler, ...) are
 * classified by what they wrap. Buttons, lists and templates stay "text": only the <biz> node and the
 * caller's own opts.extraNodes make those interactive.
 */
function messageType(message: Record<string, unknown>): string {
	if (eventKind(message)) return 'event'
	const m = unwrapForSend(message) ?? message
	if (m['reactionMessage']) return 'reaction'
	if (
		m['pollCreationMessage'] ||
		m['pollCreationMessageV2'] ||
		m['pollCreationMessageV3'] ||
		m['pollCreationMessageV5']
	)
		return 'poll'
	// Not in the send wrapper list on purpose (see SEND_TYPE_WRAPPERS), so it is checked on both levels.
	if (message['pollCreationOptionImageMessage'] || m['pollCreationOptionImageMessage'])
		return 'media'
	if (
		[
			'imageMessage',
			'videoMessage',
			'audioMessage',
			'documentMessage',
			'stickerMessage',
			'ptvMessage',
		].some((k) => m[k])
	)
		return 'media'
	return 'text'
}

function parseBundle(user: BinaryNode) {
	const bytes = (n: BinaryNode | undefined, tag: string): Uint8Array | undefined => {
		const c = n && children(n, tag)[0]?.content
		return c instanceof Uint8Array ? c : undefined
	}
	const uint = (b: Uint8Array | undefined): number =>
		b ? b.reduce((acc, x) => acc * 256 + x, 0) : NaN
	const skey = children(user, 'skey')[0]
	const key = children(user, 'key')[0]
	const identityKey = bytes(user, 'identity')
	const signedPreKeyPublic = bytes(skey, 'value')
	const signedPreKeySignature = bytes(skey, 'signature')
	if (!identityKey || !signedPreKeyPublic || !signedPreKeySignature)
		throw new Error('incomplete pre-key bundle')
	const { device } = jidDecode(user.attrs['jid'] ?? '')
	return {
		registrationId: uint(bytes(user, 'registration')),
		deviceId: device,
		...(key && { preKeyId: uint(bytes(key, 'id')), preKeyPublic: bytes(key, 'value')! }),
		signedPreKeyId: uint(bytes(skey, 'id')),
		signedPreKeyPublic,
		signedPreKeySignature,
		identityKey,
		deviceIdentity: bytes(user, 'device-identity'),
	}
}
