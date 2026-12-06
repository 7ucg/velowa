// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import type { AuthCreds } from '../auth/creds.js'
import type { BinaryNode } from '../codec/index.js'
import { newPreKeys } from '../crypto/signal.js'
import type { RemovableSignalStorage, SignalCipher } from '../crypto/signal.js'
import { jidDecode, jidNormalizedUser, signalAddress, signalAddressString } from '../jid.js'
import type { ProtocolLogger } from '../logging/protocol-logger.js'
import { callAck } from './features/call/call-events.js'
import {
	decryptAddon,
	decryptSecretEncrypted,
	type SecretEncType,
} from './features/message/comment.js'
import { decryptEventResponse } from './features/message/event-message.js'
import { decryptPollVote, pollOptionHash } from './features/message/extras.js'
import type { LidMap } from './lid-map.js'
import { MessageSecrets, decryptMsmsg, extractMetaAiText } from './meta-ai.js'
import { protoType } from './proto.js'

const S_WHATSAPP_NET = 's.whatsapp.net'
const MIN_PREKEY_COUNT = 5
const UPLOAD_PREKEY_COUNT = 30
const MAX_RETRIES = 5
const REQUEST_TIMEOUT_MS = 20_000

/** `PeerDataOperationRequestType` values an answer can echo (the receiver reads enums as numbers). */
const PDO_PLACEHOLDER_MESSAGE_RESEND = 4
const PDO_FULL_HISTORY_SYNC_ON_DEMAND = 6
// The primary's LID-migration push carries one entry per contact; bound it so a bad payload can't balloon the map.
const MAX_LID_MIGRATION_PAYLOAD_BYTES = 8 * 1024 * 1024
const MAX_LID_MIGRATION_MAPPINGS = 100_000

/** What the phone says about a full-history request (`FullHistorySyncOnDemandResponseCode`). */
const FULL_HISTORY_RESPONSE_CODES = [
	'REQUEST_SUCCESS',
	'REQUEST_TIME_EXPIRED',
	'DECLINED_SHARING_HISTORY',
	'GENERIC_ERROR',
	'ERROR_REQUEST_ON_NON_SMB_PRIMARY',
	'ERROR_HOSTED_DEVICE_NOT_CONNECTED',
	'ERROR_HOSTED_DEVICE_LOGIN_TIME_NOT_SET',
	'ERROR_MULTI_PROVIDER_NOT_CONFIGURED',
] as const
/** The phone's answer code to a full-history request; `UNKNOWN` for a code newer than this list. */
export type FullHistorySyncResponseCode = (typeof FULL_HISTORY_RESPONSE_CODES)[number] | 'UNKNOWN'

/** The phone's answer to `requestFullHistorySync`. */
export interface FullHistorySyncResponse {
	/** The id `requestFullHistorySync` returned (echoed from the request metadata). */
	requestId?: string
	/** Stanza id of the request this answers. */
	stanzaId?: string
	responseCode?: FullHistorySyncResponseCode
}

/** `Message.SecretEncryptedMessage.SecretEncType` wire numbers (proto enum), for the ones `comment.ts` names.
 * `0` (UNKNOWN) and `3` (MESSAGE_SCHEDULE) are deliberately absent - see `#secretEncrypted`. */
const SECRET_ENC_TYPE_BY_NUMBER: Record<number, SecretEncType> = {
	1: 'EVENT_EDIT',
	2: 'MESSAGE_EDIT',
	4: 'POLL_EDIT',
	5: 'POLL_ADD_OPTION',
}

/**
 * Try `attempt` with `(a, b)` as given, then - if either side has a known alternate LID/PN form - with each
 * distinct combination of swapping one or both sides, mirroring WA Web's own `decryptAddOn` LID-migration
 * resilience. A poll vote, comment, reaction or RSVP is keyed by the exact JID strings of its two parties
 * (the parent post's author and whoever's answering); as contacts migrate to LID, either one alone can arrive
 * addressed differently than the record we have of the other. Throws the primary attempt's error if every
 * combination (including any fallbacks) fails.
 */
function withAddressingFallback<T>(
	lids: LidMap,
	a: string,
	b: string,
	attempt: (a: string, b: string) => T,
): T {
	const altA = lids.swap(a)
	const altB = lids.swap(b)
	const tried = new Set<string>([`${a}\u0000${b}`])
	const combos: [string, string][] = [[a, b]]
	for (const [ca, cb] of [
		[altA, b],
		[a, altB],
		[altA, altB],
	] as const) {
		if (ca === undefined || cb === undefined) continue
		const key = `${ca}\u0000${cb}`
		if (tried.has(key)) continue
		tried.add(key)
		combos.push([ca, cb])
	}
	let lastError: unknown
	for (const [ca, cb] of combos) {
		try {
			return attempt(ca, cb)
		} catch (e) {
			lastError = e
		}
	}
	throw lastError
}

export interface ReceiverDeps {
	creds: AuthCreds
	saveCreds(): void
	storage: RemovableSignalStorage
	/** Phone-number <-> LID mapping: sessions are keyed by the LID address once it is known. */
	lids: LidMap
	cipher: SignalCipher
	logger: ProtocolLogger
	send(node: BinaryNode): void
	/** Called with every successfully decoded message (plain JSON-able object). */
	onMessage?(m: DecodedMessage): void
	/** Called with every notification (after it was acked). */
	onNotification?(n: BinaryNode): void
	/** Called with every incoming call stanza (after it was acked). */
	onCall?(n: BinaryNode): void
	/** Called with every channel `<status>` stanza (after it was acked). */
	onChannelStatus?(n: BinaryNode): void
	/** Called with every receipt (after it was acked). */
	onReceipt?(n: BinaryNode): void
	/** A message could not be read and the sender's retries ran out: it can be asked for again from the phone. */
	onUndecryptable?(key: {
		remoteJid: string
		id: string
		fromMe: false
		participant?: string
	}): void
	/**
	 * A message arrived with no content for this device: a view-once photo or video (`<unavailable type="view_once"/>`)
	 * is only ever shown on the phone, so there is nothing to decrypt and nothing to ask for again. Also a bot
	 * reply that cannot be opened (`reason: 'bot'`): its key is the secret of the message it answers, which this
	 * device does not know, and a retry can never supply it.
	 */
	onUnavailable?(m: {
		id: string
		from: string
		participant?: string
		timestamp?: number
		pushName?: string
		/** The stanza's `<unavailable type>`, e.g. `view_once`, or `bot` for an unopenable bot reply. */
		reason: string
		/** The stanza's own `type` (`media`, `text`, ...). */
		kind?: string
	}): void
	/** The phone answered a request for a message we could not read (a "placeholder"): the message, as WebMessageInfo bytes. */
	onResentMessage?(webMessageInfo: Uint8Array): void
	/** Our primary phone answered an on-demand full-history request (the history itself follows as ordinary chunks). */
	onFullHistorySyncResponse?(r: FullHistorySyncResponse): void
	/** The phone announced a history chunk (`historySyncNotification`). */
	onHistory?(n: {
		ref: {
			url?: string
			directPath?: string
			mediaKey: Uint8Array
			fileSha256?: Uint8Array
			fileEncSha256?: Uint8Array
			fileLength?: number
		}
		syncType?: string
		chunkOrder?: number
		progress?: number
		inline?: Uint8Array
	}): void
	/** Sync keys shared by the primary phone (`appStateSyncKeyShare`). */
	onAppStateKeys?(keys: { keyId: Uint8Array; keyData: Uint8Array }[]): void
	/** A contact's identity key changed (reinstalled WhatsApp, new device, ...): their security code is now
	 * different. Fired after the stale session was already dropped; never for our own account. */
	onIdentityChange?(jid: string): void
	/**
	 * An incoming message decrypted to a `deviceSentMessage` envelope: not something a peer sent us, but our
	 * own primary phone (or another linked device) fanning a message *it* sent out to its own other devices,
	 * exactly like `Sender`'s own `dsm` does when this device sends. The stanza's id is the same id the
	 * actual recipient will send receipts against.
	 */
	onOwnDeviceSent?(id: string): void
}

export interface DecodedMessage {
	id: string
	from: string
	participant?: string
	/** The sender in phone-number form (`<n>@s.whatsapp.net`), resolved via the LID map when known. */
	senderJid?: string
	/** The sender in LID form (`<n>@lid`), resolved via the LID map when known. */
	senderLid?: string
	timestamp?: number
	pushName?: string
	/** The server's `reporting_tag` and the sender's token (for reports); present on end-to-end encrypted messages. */
	reporting?: { tag?: Uint8Array; token?: Uint8Array; version?: number }
	message: Record<string, unknown>
}

/** Decoded protobuf JSON of unknown shape (poll votes, secrets, ...). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>

const children = (n: BinaryNode, tag?: string): BinaryNode[] =>
	Array.isArray(n.content) ? n.content.filter((c) => tag === undefined || c.tag === tag) : []

/**
 * Record the phone-number <-> LID pairing a stanza's own attributes name, if any: WhatsApp puts the acting
 * address's other form on most `<message>` / `<notification>` / `<receipt>` stanzas as an attribute - whichever
 * one it is not addressed by. A LID-addressed one (`addressing_mode="lid"`, or `participant`/`from` already end
 * in `@lid`) carries `participant_pn` / `sender_pn` / `peer_recipient_pn`; a legacy PN-addressed one carries
 * `participant_lid` / `sender_lid` / `peer_recipient_lid` instead. Exported standalone so it is testable without
 * a live `Receiver`.
 */
export function noteLidFromAttrs(attrs: Record<string, string>, lids: LidMap): void {
	const acting = attrs['participant'] ?? attrs['from']
	if (!acting) return
	const isLid = attrs['addressing_mode'] === 'lid' || acting.endsWith('@lid')
	const alt = isLid
		? (attrs['participant_pn'] ?? attrs['sender_pn'] ?? attrs['peer_recipient_pn'])
		: (attrs['participant_lid'] ?? attrs['sender_lid'] ?? attrs['peer_recipient_lid'])
	if (alt) lids.set(acting, alt)
}

const be = (n: number, len: number): Buffer => {
	const b = Buffer.alloc(len)
	b.writeUIntBE(n, 0, len)
	return b
}

/** Remove the random 1-16 byte padding WhatsApp appends to every Signal plaintext. */
export function unpadRandomMax16(data: Uint8Array): Uint8Array {
	if (data.length === 0) throw new Error('unpad given empty bytes')
	const pad = data[data.length - 1]!
	if (pad < 1 || pad > 16 || pad > data.length) throw new Error(`invalid padding length ${pad}`)
	return data.subarray(0, data.length - pad)
}

/** Ack error for a bot reply whose original message's secret is not known here: it can never be opened. */
const NACK_MISSING_MESSAGE_SECRET = 495
/** User part of Meta AI's hidden side-chat bot JID (`<user>@bot`). */
const META_AI_SIDE_CHAT_USER = '2942131436135992'

/**
 * Replies in Meta AI's side chat are keyed from the secret of a prompt that is never sent to linked devices,
 * so they can never be opened here. Compared on the decoded user/server, not as a raw string.
 */
function isMetaAiSideChat(jid: string): boolean {
	const d = jidDecode(jid)
	return d?.server === 'bot' && d.user === META_AI_SIDE_CHAT_USER
}

/**
 * `<ack>` for a received message / receipt / notification (WA Web's sendAck). With `error` the ack is a nack
 * (`error="<code>"`): the server then drops the stanza instead of waiting for a retry.
 */
export function buildAck(node: BinaryNode, meId?: string, error?: number): BinaryNode {
	const from = node.attrs['from'] ?? ''
	const participant = node.attrs['participant']
	// WA Web's own ack for <notification type="encrypt"> (prekey-low-count, digest-key, identity-change)
	// never carries a type, even though the notification itself has one - echoing it is a shape only this
	// client would send. A <receipt> whose participant duplicates its own from is likewise never repeated.
	const isEncryptNotification = node.tag === 'notification' && node.attrs['type'] === 'encrypt'
	const omitParticipant = node.tag === 'receipt' && participant === from
	const attrs: Record<string, string> = { id: node.attrs['id'] ?? '', to: from, class: node.tag }
	if (participant && !omitParticipant) attrs['participant'] = participant
	if (node.attrs['recipient']) attrs['recipient'] = node.attrs['recipient']
	if (node.attrs['type'] && !isEncryptNotification) attrs['type'] = node.attrs['type']
	if (node.tag === 'message' && meId) attrs['from'] = meId
	if (error !== undefined) attrs['error'] = String(error)
	return { tag: 'ack', attrs }
}

/** An `<iq type="error">` answer, with the server's own `<error code="...">` pulled out structurally
 * instead of leaving every caller to regex the stringified node out of a plain `Error`'s message. */
export class IqError extends Error {
	/** The `<error>` child's `code` attribute, e.g. `'404'` (item-not-found), `'401'`/`'403'` (forbidden). */
	readonly code: string | undefined
	constructor(readonly node: BinaryNode) {
		const err = Array.isArray(node.content)
			? node.content.find((c) => c.tag === 'error')
			: undefined
		super(`iq error: ${JSON.stringify(node.content)}`)
		this.name = 'IqError'
		this.code = err?.attrs['code']
	}
}

/**
 * Rejection of a request (iq, message ack, call ack) that was still waiting for the server when the socket
 * closed. The server may already have acted on the stanza (the answer is simply lost), so the outcome is
 * unknown: re-read the state (e.g. re-sync the app-state collection) before retrying a write.
 */
export class ConnectionClosedError extends Error {
	constructor(message = 'connection closed before the server answered') {
		super(message)
		this.name = 'ConnectionClosedError'
	}
}

/**
 * Handles everything the server pushes after login that needs an answer: acks, receipts,
 * pre-key upkeep, and decryption of incoming messages (1:1 and group). Stanzas are processed
 * strictly one after another, because Double-Ratchet state is order dependent.
 */
export class Receiver {
	readonly #pending = new Map<string, { resolve(n: BinaryNode): void; reject(e: Error): void }>()
	readonly #acks = new Map<string, { resolve(n: BinaryNode): void; reject(e: Error): void }>()
	/** Acks of our own `<call>` stanzas (class=call), by stanza id. */
	readonly #callAcks = new Map<string, { resolve(n: BinaryNode): void; reject(e: Error): void }>()
	readonly #retryCounts = new Map<string, number>()
	readonly #secrets = new MessageSecrets()
	/** poll id -> options and who created it (from our own state or the creation message's author). */
	readonly #polls = new Map<string, { options: string[]; creator: string }>()
	/** ids of messages we sent: nothing a peer sends may overwrite their secret or poll data. */
	readonly #ownIds = new Set<string>()
	#queue: Promise<void> = Promise.resolve()
	#idCounter = 0

	constructor(private readonly d: ReceiverDeps) {}

	/** Route an incoming stanza. Returns true when it was handled here. */
	handle(node: BinaryNode): boolean {
		if (node.tag === 'iq' && (node.attrs['type'] === 'result' || node.attrs['type'] === 'error')) {
			const p = this.#pending.get(node.attrs['id'] ?? '')
			if (p) {
				this.#pending.delete(node.attrs['id']!)
				if (node.attrs['type'] === 'error') p.reject(new IqError(node))
				else p.resolve(node)
				return true
			}
			return false
		}
		if (node.tag === 'ack' && node.attrs['class'] === 'call') {
			const p = this.#callAcks.get(node.attrs['id'] ?? '')
			if (p) {
				this.#callAcks.delete(node.attrs['id']!)
				// 207 = served, with some entries failing (a group offer where one person cannot be reached).
				const failed = node.attrs['error'] && node.attrs['error'] !== '207'
				if (failed) p.reject(new Error(`call rejected by server (error ${node.attrs['error']})`))
				else p.resolve(node)
				return true
			}
			return false
		}
		if (
			node.tag === 'ack' &&
			(node.attrs['class'] === 'message' || node.attrs['class'] === 'status')
		) {
			const p = this.#acks.get(node.attrs['id'] ?? '')
			if (p) {
				this.#acks.delete(node.attrs['id']!)
				if (node.attrs['error'])
					p.reject(new Error(`message rejected by server (error ${node.attrs['error']})`))
				else p.resolve(node)
				return true
			}
			return false
		}
		if (node.tag === 'status') {
			// Channel status: acked with class=status and the stanza's own type.
			const type = node.attrs['edit'] ? 'revoke' : (node.attrs['type'] ?? 'text')
			this.#sendSafe({
				tag: 'ack',
				attrs: { id: node.attrs['id'] ?? '', to: node.attrs['from'] ?? '', class: 'status', type },
			})
			this.d.onChannelStatus?.(node)
			return true
		}
		if (node.tag === 'call') {
			this.#sendSafe(callAck(node))
			this.d.onCall?.(node)
			return true
		}
		if (node.tag === 'message' || node.tag === 'receipt' || node.tag === 'notification') {
			this.#queue = this.#queue
				.then(() => this.#process(node))
				.catch((e) => this.d.logger.event('receiver.error', e))
			return true
		}
		return false
	}

	/** Remember what we sent: its secret (replies, votes) and, for polls, the option texts. */
	rememberOwn(id: string, chat: string, message: Loose): void {
		this.#ownIds.add(id)
		if (this.#ownIds.size > 2000) this.#ownIds.delete(this.#ownIds.values().next().value!)
		const secret = message['messageContextInfo']?.messageSecret
		if (secret) this.#secrets.set(id, secret, chat, this.d.creds.me?.id ?? '')
		this.#notePoll(id, message, this.d.creds.me?.id ?? '', true)
	}

	/** Polls are identified by who created them *and* the id: two different peers may use the same id. */
	#pollKey(creator: string, id: string): string {
		try {
			return `${jidDecode(creator).user}|${id}`
		} catch {
			return `${creator}|${id}`
		}
	}

	#notePoll(id: string, message: Loose, creator: string, own = false): void {
		if (!own && this.#ownIds.has(id)) return // a peer reusing the id of one of our messages must not rewrite it
		const pollKey = this.#pollKey(creator, id)
		if (this.#polls.has(pollKey)) return // first write wins
		const poll =
			message['pollCreationMessage'] ??
			message['pollCreationMessageV2'] ??
			message['pollCreationMessageV3']
		if (poll?.options) {
			this.#polls.set(pollKey, {
				options: poll.options.map((o: { optionName: string }) => o.optionName),
				creator,
			})
			if (this.#polls.size > 500) this.#polls.delete(this.#polls.keys().next().value!)
		}
	}

	/** Send a stanza as-is (fire and forget). */
	sendNode(node: BinaryNode): void {
		this.d.send(node)
	}

	/** Wait for everything queued so far (used by tests). */
	idle(): Promise<void> {
		return this.#queue
	}

	/**
	 * Reject every request still waiting for an answer (iqs, message acks, call acks) and forget it. Called when the
	 * socket closes: stanza ids belong to one connection, so nothing in flight can be answered any more, and
	 * waiting out the timeout would only delay the caller (or let it carry on against a reconnected socket).
	 */
	failPending(reason: Error = new ConnectionClosedError()): void {
		for (const map of [this.#pending, this.#acks, this.#callAcks]) {
			const waiting = [...map.values()]
			map.clear()
			for (const w of waiting) w.reject(reason)
		}
	}

	nextId(): string {
		return `velowa-${Date.now().toString(36)}-${this.#idCounter++}`
	}

	/** Send an iq and await its result/error. */
	request(node: BinaryNode): Promise<BinaryNode> {
		const id = node.attrs['id'] ?? this.nextId()
		const withId: BinaryNode = { ...node, attrs: { ...node.attrs, id } }
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id)
				reject(new Error(`request ${id} timed out`))
			}, REQUEST_TIMEOUT_MS)
			this.#pending.set(id, {
				resolve: (n) => (clearTimeout(timer), resolve(n)),
				reject: (e) => (clearTimeout(timer), reject(e)),
			})
			try {
				this.d.send(withId)
			} catch (e) {
				clearTimeout(timer)
				this.#pending.delete(id)
				reject(e as Error)
			}
		})
	}

	/** Send a message stanza and resolve with the server's `<ack class="message">`. */
	/** Send a `<call>` stanza and wait for the server's `<ack class=call>` to it (the offer's carries the relay). */
	sendCallAndWait(node: BinaryNode, timeoutMs = 20_000): Promise<BinaryNode> {
		const id = node.attrs['id'] ?? ''
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#callAcks.delete(id)
				reject(new Error(`no server ack for call stanza ${id}`))
			}, timeoutMs)
			this.#callAcks.set(id, {
				resolve: (n) => (clearTimeout(timer), resolve(n)),
				reject: (e) => (clearTimeout(timer), reject(e)),
			})
			try {
				this.d.send(node)
			} catch (e) {
				clearTimeout(timer)
				this.#callAcks.delete(id)
				reject(e as Error)
			}
		})
	}

	sendAndWaitAck(node: BinaryNode): Promise<BinaryNode> {
		const id = node.attrs['id'] ?? ''
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#acks.delete(id)
				reject(new Error(`no server ack for message ${id}`))
			}, REQUEST_TIMEOUT_MS)
			this.#acks.set(id, {
				resolve: (n) => (clearTimeout(timer), resolve(n)),
				reject: (e) => (clearTimeout(timer), reject(e)),
			})
			try {
				this.d.send(node)
			} catch (e) {
				clearTimeout(timer)
				this.#acks.delete(id)
				reject(e as Error)
			}
		})
	}

	// ---- pre-keys ----------------------------------------------------------------------------

	/** Ask the server how many one-time pre-keys it still holds; top up when low. */
	async ensurePreKeys(): Promise<void> {
		const res = await this.request({
			tag: 'iq',
			attrs: { xmlns: 'encrypt', type: 'get', to: S_WHATSAPP_NET },
			content: [{ tag: 'count', attrs: {} }],
		})
		const count = Number(children(res, 'count')[0]?.attrs['value'] ?? 0)
		this.d.logger.event('prekeys.server-count', { count })
		if (count < MIN_PREKEY_COUNT) await this.uploadPreKeys(UPLOAD_PREKEY_COUNT)
	}

	/**
	 * Ask the server for its own record of our uploaded key bundle (`<iq xmlns="encrypt"><digest/></iq>`,
	 * `WAWebHandleDigestKey`): a 404 means it has none at all (the record was lost server-side, or never
	 * made it through), so the bundle is re-uploaded. Any other outcome - a mismatched registration id, a
	 * malformed response, a transient server error - is only logged: WA Web itself never re-uploads for
	 * those, trusting the ordinary low-prekey-count path (`ensurePreKeys`) to refresh things eventually.
	 */
	async validateDigestKey(): Promise<void> {
		let res: BinaryNode
		try {
			res = await this.request({
				tag: 'iq',
				attrs: { xmlns: 'encrypt', type: 'get', to: S_WHATSAPP_NET },
				content: [{ tag: 'digest', attrs: {} }],
			})
		} catch (e) {
			if (e instanceof IqError && e.code === '404') {
				this.d.logger.event('prekeys.digest-missing', {})
				await this.uploadPreKeys(UPLOAD_PREKEY_COUNT)
			} else {
				this.d.logger.event('prekeys.digest-check-failed', e)
			}
			return
		}
		const digest = children(res, 'digest')[0]
		const regBytes = digest && children(digest, 'registration')[0]?.content
		const regId =
			regBytes instanceof Uint8Array ? regBytes.reduce((acc, b) => acc * 256 + b, 0) : undefined
		if (regId !== undefined && regId !== this.d.creds.registrationId)
			this.d.logger.event('prekeys.digest-reg-id-mismatch', {
				server: regId,
				local: this.d.creds.registrationId,
			})
	}

	async uploadPreKeys(count: number): Promise<void> {
		const keys = await this.#generatePreKeys(count)
		const { creds } = this.d
		const node: BinaryNode = {
			tag: 'iq',
			attrs: { xmlns: 'encrypt', type: 'set', to: S_WHATSAPP_NET },
			content: [
				{ tag: 'registration', attrs: {}, content: be(creds.registrationId, 4) },
				{ tag: 'type', attrs: {}, content: Buffer.from([5]) },
				{ tag: 'identity', attrs: {}, content: creds.signedIdentityKey.publicKey },
				{ tag: 'list', attrs: {}, content: keys.map(xmppPreKey) },
				xmppSignedPreKey(creds),
			],
		}
		await this.request(node)
		this.d.logger.event('prekeys.uploaded', { count, firstId: keys[0]?.id })
	}

	async #generatePreKeys(count: number) {
		const { creds, storage } = this.d
		const keys = newPreKeys(creds.nextPreKeyId, count)
		for (const k of keys) await storage.storePreKey(k.id, k.record)
		// Persist the counter only after the keys exist on disk: ids are never reused.
		creds.nextPreKeyId += count
		this.d.saveCreds()
		return keys
	}

	/**
	 * `<notification type="encrypt"><identity/></notification>`: the peer's primary device was re-registered
	 * (e.g. WhatsApp reinstalled) and got a new identity key. Drop our stored session for it (under the PN
	 * and LID forms, whichever we know) so the next send rebuilds it via a fresh, ADV-verified prekey fetch
	 * instead of silently encrypting to - or failing to decrypt from - the old identity. A companion device's
	 * own identity change does not affect this (only the primary's matters), and neither does our own (that
	 * would break our other devices' sessions with us).
	 */
	async #handleIdentityChange(node: BinaryNode): Promise<void> {
		const from = node.attrs['from']
		if (!from) return
		let decoded: { user: string; device: number; server: string }
		try {
			decoded = jidDecode(from)
		} catch {
			return
		}
		if (decoded.device !== 0) return
		const { creds, storage, lids, logger } = this.d
		const pnUser = decoded.server === 'lid' ? lids.pnUser(decoded.user) : decoded.user
		const lidUser = decoded.server === 'lid' ? decoded.user : lids.lidUser(decoded.user)
		const targets = new Set([decoded.user, pnUser, lidUser].filter((u): u is string => !!u))
		// Check every resolved target, not just the stanza's own address: the PN/LID pairing a target was
		// resolved through comes from `noteLidFromAttrs`, which trusts the server's own cross-reference
		// attributes but is not itself authenticated against this specific notification, so a forged or
		// stale pairing must never be able to make this delete our own session instead of a peer's.
		const isMe = [...targets].some(
			(u) =>
				(creds.me && jidDecode(creds.me.id).user === u) ||
				(creds.me?.lid && jidDecode(creds.me.lid).user === u),
		)
		if (isMe) return
		for (const user of targets) await storage.removeSession(user, 0)
		logger.event('identity.changed', { from })
		this.d.onIdentityChange?.(from)
	}

	// ---- incoming stanzas -----------------------------------------------------------------------

	async #process(node: BinaryNode): Promise<void> {
		const meId = this.d.creds.me?.id
		// Free: most message/notification/receipt stanzas carry the acting address's other form as an attribute
		// (`participant_pn` etc. on a LID-addressed one, `participant_lid` etc. on a legacy PN-addressed one) -
		// otherwise the only way this map ever grows is a usync lookup or a shared group's participant list, so a
		// 1:1 chat that has never gone through either (new, or itself still PN-addressed) stays unresolvable and a
		// later send to it by LID can find no devices at all. See `noteLidFromAttrs`.
		noteLidFromAttrs(node.attrs, this.d.lids)
		if (node.tag === 'notification') {
			if (node.attrs['type'] === 'encrypt') {
				const count = children(node, 'count')[0]
				if (count && Number(count.attrs['value']) < MIN_PREKEY_COUNT) {
					await this.uploadPreKeys(UPLOAD_PREKEY_COUNT).catch((e) =>
						this.d.logger.event('prekeys.upload-failed', e),
					)
				}
				if (children(node, 'identity')[0]) await this.#handleIdentityChange(node)
			}
			this.#sendSafe(buildAck(node, meId))
			this.d.onNotification?.(node)
			return
		}
		if (node.tag === 'receipt') {
			this.#sendSafe(buildAck(node, meId))
			this.d.onReceipt?.(node)
			return
		}
		await this.#processMessage(node)
	}

	async #processMessage(node: BinaryNode): Promise<void> {
		const { logger } = this.d
		const from = node.attrs['from'] ?? ''
		const id = node.attrs['id'] ?? ''
		const participant = node.attrs['participant']
		const author = participant ?? from
		// Channel posts (and a few server messages) arrive as <plaintext>, treated like a decrypted envelope.
		const plaintexts = children(node, 'plaintext').filter((e) => e.content instanceof Uint8Array)
		const encs = children(node, 'enc').filter((e) => e.content instanceof Uint8Array)
		const isGroupEnc = (e: BinaryNode) =>
			e.attrs['type'] === 'skmsg' || e.attrs['type'] === 'frskmsg'
		// Unicast first: a pkmsg may carry the sender-key distribution the skmsg needs.
		const ordered = [
			...plaintexts.map((p) => ({ ...p, attrs: { ...p.attrs, type: 'plaintext' } })),
			...encs.filter((e) => !isGroupEnc(e)),
			...encs.filter(isGroupEnc),
		]

		let decrypted = 0
		let retryable = 0
		const failures: string[] = []
		let msmsgFailed = false
		for (const enc of ordered) {
			const type = enc.attrs['type'] ?? ''
			// A retry can re-key Signal envelopes, but never a Meta AI msmsg (its key is the original message's secret).
			if (type !== 'msmsg' && type !== 'plaintext') retryable++
			try {
				const data = enc.content as Uint8Array
				const plain =
					type === 'plaintext'
						? data
						: type === 'msmsg'
							? this.#decryptMsmsg(node, author, data)
							: await this.#decryptEnc(from, author, type, data)
				const msg = await this.#decodeAndApply(node, plain, author, id, from, type === 'msmsg')
				decrypted++
				logger.event('message.decrypted', { id, from, participant, type, message: msg.json })
				// Only our own account may fan one of its own sends out to its other devices this way; a peer
				// has no legitimate reason to send us a deviceSentMessage, so this never trusts the content
				// shape alone.
				if (id && msg.json['deviceSentMessage'] && this.#isOwnAccount(author))
					this.d.onOwnDeviceSent?.(id)
				const decoded: DecodedMessage = { id, from, message: msg.json }
				if (participant) decoded.participant = participant
				// Attach the sender in BOTH forms (phone-number JID and LID), resolved via the LID map.
				const acting = participant ?? from
				if (acting.endsWith('@lid') || acting.endsWith('@s.whatsapp.net')) {
					const self = jidNormalizedUser(acting)
					const other = this.d.lids.swap(acting)
					if (acting.endsWith('@lid')) {
						decoded.senderLid = self
						if (other) decoded.senderJid = other
					} else {
						decoded.senderJid = self
						if (other) decoded.senderLid = other
					}
				}
				const ts = Number(node.attrs['t'])
				if (ts) decoded.timestamp = ts
				if (node.attrs['notify']) decoded.pushName = node.attrs['notify']
				const rep = children(node, 'reporting')[0]
				if (rep) {
					const tag = children(rep, 'reporting_tag')[0]?.content
					const tok = children(rep, 'reporting_token')[0]
					decoded.reporting = {
						...(tag instanceof Uint8Array && { tag }),
						...(tok?.content instanceof Uint8Array && { token: tok.content }),
						...(tok?.attrs['v'] && { version: Number(tok.attrs['v']) }),
					}
				}
				this.d.onMessage?.(decoded)
			} catch (error) {
				failures.push(`${type}: ${(error as Error).message}`)
				if (type === 'msmsg') msmsgFailed = true
				// Every side-chat reply fails by design, so it is not logged as an ordinary decrypt failure.
				const sideChat = type === 'msmsg' && isMetaAiSideChat(from)
				logger.event(sideChat ? 'message.side-chat-undecryptable' : 'message.decrypt-failed', {
					id,
					from,
					participant,
					type,
					error,
				})
			}
		}
		// A stanza made only of msmsg payloads, none of which opened: nothing else stands for the message.
		const botOnlyFailed =
			msmsgFailed && decrypted === 0 && ordered.every((e) => e.attrs['type'] === 'msmsg')

		const unavailable = children(node, 'unavailable')[0]
		const emitUnavailable = (reason: string) => {
			const ts = Number(node.attrs['t'])
			this.d.onUnavailable?.({
				id,
				from,
				...(participant && { participant }),
				...(ts && { timestamp: ts }),
				...(node.attrs['notify'] && { pushName: node.attrs['notify'] }),
				reason,
				...(node.attrs['type'] && { kind: node.attrs['type'] }),
			})
		}
		if (unavailable && ordered.length === 0 && id && from)
			emitUnavailable((unavailable.attrs['type'] ?? 'unknown').slice(0, 32))
		// Once per stanza, however many msmsg children failed. The side chat stays silent (hidden in the official
		// client), and this is never an `undecryptable` event: asking the phone cannot supply this device's secret.
		else if (botOnlyFailed && id && from && !isMetaAiSideChat(from)) emitUnavailable('bot')
		if (failures.length > 0 && decrypted === 0 && retryable > 0) await this.#sendRetry(node)
		else if (decrypted > 0 && node.attrs['type'] !== 'peer_msg' && !from.endsWith('@newsletter')) {
			const attrs: Record<string, string> = { id, to: from }
			if (participant) attrs['participant'] = participant
			this.#sendSafe({ tag: 'receipt', attrs })
		}
		// A bot reply that can never be opened is nacked (missing message secret) so the server stops redelivering it.
		this.#sendSafe(
			buildAck(node, this.d.creds.me?.id, botOnlyFailed ? NACK_MISSING_MESSAGE_SECRET : undefined),
		)
	}

	/**
	 * The call key from an offer's `<enc>` (a Signal message from the caller's device carrying `Message.call.callKey`).
	 * Returns undefined when the envelope holds no call key.
	 */
	async decryptCallKey(
		author: string,
		type: string,
		data: Uint8Array,
	): Promise<Uint8Array | undefined> {
		const plain = await this.#decryptEnc(author, author, type, data)
		const msg = protoType('Message').toObject(protoType('Message').decode(plain), {
			bytes: Buffer,
		}) as {
			call?: { callKey?: Uint8Array }
		}
		const key = msg.call?.callKey
		return key && key.length >= 32 ? key : undefined
	}

	async #decryptEnc(
		from: string,
		author: string,
		type: string,
		data: Uint8Array,
	): Promise<Uint8Array> {
		if (type === 'skmsg' || type === 'frskmsg') {
			return unpadRandomMax16(
				await this.d.cipher.groupDecrypt(from, signalAddressString(author), data),
			)
		}
		if (type !== 'pkmsg' && type !== 'msg') throw new Error(`unsupported enc type "${type}"`)
		const { name, device } = signalAddress(this.d.lids.resolve(author))
		const res = await this.d.cipher.decrypt(name, device, type, data)
		// The session is durable by now (decrypt awaited the store); only then drop the pre-key.
		if (res.preKeyId !== undefined) await this.d.storage.removePreKey(res.preKeyId)
		return unpadRandomMax16(res.plaintext)
	}

	#pollVote(raw: Loose, voter: string, chat: string) {
		const upd = raw['pollUpdateMessage']
		const key = upd?.pollCreationMessageKey
		const vote = upd?.vote
		if (!key?.id || !vote?.encPayload || !vote?.encIv) return undefined
		const claimedCreator = key.fromMe
			? (this.d.creds.me?.id ?? '')
			: (key.participant ?? key.remoteJid ?? chat)
		const poll = this.#polls.get(this.#pollKey(claimedCreator, key.id))
		// Exactly this poll's secret: the chat-wide "recent secrets" fallback is for Meta AI replies only.
		const exact = this.#secrets.byId(key.id)
		const secrets = exact ? [exact] : []
		if (!secrets.length) return { pollId: key.id, error: 'poll secret unknown' }
		// The creator comes from what we remembered about the poll, not from fields of the incoming vote.
		const creator = poll?.creator ?? claimedCreator
		let lastError = 'poll vote did not decrypt'
		for (const secret of secrets) {
			try {
				const hashes = withAddressingFallback(this.d.lids, creator, voter, (creatorJid, voterJid) =>
					decryptPollVote(
						{ encPayload: new Uint8Array(vote.encPayload), encIv: new Uint8Array(vote.encIv) },
						{
							pollCreatorJid: creatorJid,
							pollMsgId: key.id,
							pollSecret: secret,
							voterJid: voterJid,
						},
					),
				)
				const names = poll
					? hashes
							.map((h) => poll.options.find((n) => pollOptionHash(n) === h))
							.filter((n): n is string => !!n)
					: undefined
				return { pollId: key.id, selected: hashes, ...(names && { options: names }) }
			} catch (e) {
				lastError = (e as Error).message
			}
		}
		return { pollId: key.id, error: lastError }
	}

	/** The secret of a message we sent or received (events and polls are answered with it). */
	secretOf(id: string): Uint8Array | undefined {
		return this.#secrets.byId(id)
	}

	/** Comments and encrypted reactions: decrypted with the parent post's secret, or an error saying why not. */
	#addon(raw: Loose, who: string, chat: string) {
		for (const [field, useCase] of [
			['encCommentMessage', 'Enc Comment'],
			['encReactionMessage', 'Enc Reaction'],
		] as const) {
			const enc = raw[field]
			const key = enc?.targetMessageKey
			if (!key?.id || !enc?.encPayload || !enc?.encIv) continue
			const parentSender = key.fromMe
				? (this.d.creds.me?.id ?? '')
				: (key.participant ?? key.remoteJid ?? chat)
			const secret = this.#secrets.byId(key.id)
			if (!secret) return { kind: useCase, targetId: key.id, error: 'parent secret unknown' }
			const strip = (j: string) => j.replace(/:\d+@/, '@')
			try {
				const message = withAddressingFallback(
					this.d.lids,
					strip(parentSender),
					strip(who),
					(parentSenderJid, modifierJid) =>
						decryptAddon(
							{ encPayload: new Uint8Array(enc.encPayload), encIv: new Uint8Array(enc.encIv) },
							{ parentMsgId: key.id, parentSenderJid, modifierJid, secret, useCase },
						),
				)
				return { kind: useCase, targetId: key.id, message }
			} catch (e) {
				return { kind: useCase, targetId: key.id, error: (e as Error).message }
			}
		}
		return undefined
	}

	#eventResponse(raw: Loose, responder: string, chat: string) {
		const enc = raw['encEventResponseMessage']
		const key = enc?.eventCreationMessageKey
		if (!key?.id || !enc?.encPayload || !enc?.encIv) return undefined
		const creator = key.fromMe
			? (this.d.creds.me?.id ?? '')
			: (key.participant ?? key.remoteJid ?? chat)
		const secret = this.#secrets.byId(key.id)
		if (!secret) return { eventId: key.id, error: 'event secret unknown' }
		try {
			const r = withAddressingFallback(
				this.d.lids,
				creator,
				responder,
				(eventCreatorJid, responderJid) =>
					decryptEventResponse(
						{ encPayload: new Uint8Array(enc.encPayload), encIv: new Uint8Array(enc.encIv) },
						{ eventMsgId: key.id, eventCreatorJid, responderJid, secret },
					),
			)
			return { eventId: key.id, ...r }
		} catch (e) {
			return { eventId: key.id, error: (e as Error).message }
		}
	}

	/**
	 * `secretEncryptedMessage`: an event/message/poll edit, or a poll-add-option, via the same add-on
	 * mechanism as `#addon`. `MESSAGE_SCHEDULE` and anything else `comment.ts`'s `SecretEncType` doesn't name
	 * are not this client's concern yet (see `ConditionalRevealMessage` for the former) and are skipped.
	 */
	#secretEncrypted(raw: Loose, who: string, chat: string) {
		const enc = raw['secretEncryptedMessage']
		const key = enc?.targetMessageKey
		if (!key?.id || !enc?.encPayload || !enc?.encIv) return undefined
		const kind = SECRET_ENC_TYPE_BY_NUMBER[Number(enc.secretEncType)]
		if (!kind) return undefined
		const secret = this.#secrets.byId(key.id)
		if (!secret) return { kind, targetId: key.id, error: 'parent secret unknown' }
		const strip = (j: string) => j.replace(/:\d+@/, '@')
		// `targetMessageKey` is attacker-controlled wire metadata on the *incoming* envelope, written in
		// whichever frame the sender chose (its own `fromMe`/`participant` says nothing trustworthy about
		// who actually authored the message being edited) - never the authorization check itself.
		//
		// A message, event or poll can only be edited by its own author. Trusting `who` alone here isn't
		// enough either: anyone who merely knows the secret (every recipient does, by design) could still
		// self-attribute a forged edit of a message that was never theirs, by targeting any id+secret they
		// happen to know - cryptographically indistinguishable from a real self-edit, since both roles in
		// the HKDF would equal `who` either way. What actually anchors "the editor is the author" is the
		// origin *we* recorded when that id's secret first arrived - never the wire - so the three edit
		// kinds are rejected outright when we have no such record, or it names someone other than `who`.
		//
		// POLL_ADD_OPTION is the one exception: like a poll vote, any participant may add an option, not
		// only the poll's creator - so its "original sender" is the poll's creator, from what we locally
		// remembered about that poll (never the wire); an unknown poll is rejected rather than falling
		// back to a wire-claimed creator, since there would be nothing left to authorize against.
		let parentSender: string
		if (kind === 'POLL_ADD_OPTION') {
			const claimedCreator = key.fromMe
				? (this.d.creds.me?.id ?? '')
				: (key.participant ?? key.remoteJid ?? chat)
			const creator = this.#polls.get(this.#pollKey(claimedCreator, key.id))?.creator
			if (!creator) return { kind, targetId: key.id, error: 'poll unknown' }
			parentSender = creator
		} else {
			const origin = this.#secrets.originOf(key.id)
			if (!origin || origin.chat !== chat)
				return { kind, targetId: key.id, error: 'parent unknown' }
			try {
				if (jidDecode(strip(origin.author)).user !== jidDecode(strip(who)).user) {
					const swapped = this.d.lids.swap(strip(who))
					if (!swapped || jidDecode(swapped).user !== jidDecode(strip(origin.author)).user)
						return { kind, targetId: key.id, error: 'editor is not the author' }
				}
			} catch {
				return { kind, targetId: key.id, error: 'editor is not the author' }
			}
			parentSender = origin.author
		}
		try {
			const message = withAddressingFallback(
				this.d.lids,
				strip(parentSender),
				strip(who),
				(parentSenderJid, modifierJid) =>
					decryptSecretEncrypted(
						{ encPayload: new Uint8Array(enc.encPayload), encIv: new Uint8Array(enc.encIv) },
						kind,
						{ parentMsgId: key.id, parentSenderJid, modifierJid, secret },
					),
			)
			return { kind, targetId: key.id, message }
		} catch (e) {
			return { kind, targetId: key.id, error: (e as Error).message }
		}
	}

	/**
	 * The primary phone pushes its phone-number -> LID pairs for every contact once the account is LID-addressed.
	 * A forged pair would redirect our Signal sessions, so only the primary (device 0) of our own account counts.
	 */
	#applyLidMigrationMapping(node: BinaryNode, author: string, payload: Uint8Array): void {
		const { logger, lids } = this.d
		let primary = false
		try {
			primary = jidDecode(author).device === 0
		} catch {
			/* malformed author: rejected below */
		}
		if (!this.#isOwnPeer(node, author) || !primary) {
			logger.event('lid.migration-rejected', { author })
			return
		}
		if (payload.length > MAX_LID_MIGRATION_PAYLOAD_BYTES) {
			logger.event('lid.migration-rejected', { author, reason: 'too-large', bytes: payload.length })
			return
		}
		try {
			const T = protoType('LIDMigrationMappingSyncPayload')
			const obj = T.toObject(T.decode(payload), { longs: String }) as {
				pnToLidMappings?: { pn?: string; assignedLid?: string; latestLid?: string }[]
			}
			const all = obj.pnToLidMappings ?? []
			const pairs: [string, string][] = []
			for (const m of all.slice(0, MAX_LID_MIGRATION_MAPPINGS)) {
				// latestLid is only set when the account's LID changed after the first assignment; 0 means unset.
				const lid = m.latestLid && m.latestLid !== '0' ? m.latestLid : m.assignedLid
				if (!m.pn || m.pn === '0' || !lid || lid === '0') continue
				pairs.push([`${m.pn}@${S_WHATSAPP_NET}`, `${lid}@lid`])
			}
			// One save for the whole push: the map file is rewritten whole and this runs in the stanza queue.
			const learned = lids.setMany(pairs)
			logger.event('lid.migration-mapping', {
				count: all.length,
				learned,
				...(all.length > MAX_LID_MIGRATION_MAPPINGS && { truncated: true }),
			})
		} catch (e) {
			logger.event('lid.migration-invalid', { error: (e as Error).message })
		}
	}

	/** A peer-category stanza (the phone talking to its linked devices) from our own account. */
	#isOwnPeer(node: BinaryNode, author: string): boolean {
		return node.attrs['category'] === 'peer' && this.#isOwnAccount(author)
	}

	/** Is this JID (any device) one of our own account's, by phone number or LID? */
	#isOwnAccount(jid: string): boolean {
		const me = this.d.creds.me
		if (!me) return false
		try {
			const a = jidDecode(jid)
			const same = (other: string) => {
				const b = jidDecode(other)
				return a.user === b.user && a.domainType === b.domainType
			}
			return same(me.id) || (me.lid !== undefined && same(me.lid))
		} catch {
			return false
		}
	}

	/** Meta AI reply: decrypt with the secret of the message it answers (see meta-ai.ts). */
	#decryptMsmsg(node: BinaryNode, author: string, data: Uint8Array): Uint8Array {
		const { creds } = this.d
		const meta = children(node, 'meta')[0]?.attrs ?? {}
		const bot = children(node, 'bot')[0]?.attrs ?? {}
		const botEditTargetId = bot['edit_target_id'] || undefined
		const candidates = this.#secrets.candidates(
			[botEditTargetId, meta['target_id'], node.attrs['id']],
			node.attrs['from'] ?? '',
		)
		if (candidates.length === 0)
			throw new Error('msmsg: no messageSecret known for the original message')
		const m = protoType('MessageSecretMessage').toObject(
			protoType('MessageSecretMessage').decode(data),
			{
				bytes: Buffer,
			},
		) as { encIv?: Buffer; encPayload?: Buffer }
		if (!m.encIv || !m.encPayload) throw new Error('msmsg: missing encIv/encPayload')
		let last: unknown
		for (const secret of candidates) {
			try {
				return decryptMsmsg(
					secret,
					{
						// In a 1:1 chat with the bot the stanza has no participant: the bot is `from`.
						botJid: author,
						meId: creds.me?.id ?? '',
						meLid: creds.me?.lid,
						targetSenderJid: meta['target_sender_jid'],
						botEditTargetId,
						metaTargetId: meta['target_id'],
						stanzaId: node.attrs['id'],
					},
					m.encIv,
					m.encPayload,
				)
			} catch (e) {
				last = e
			}
		}
		throw last instanceof Error ? last : new Error('msmsg decryption failed')
	}

	async #decodeAndApply(
		node: BinaryNode,
		plain: Uint8Array,
		author: string,
		id: string,
		chat: string,
		lenient: boolean,
	) {
		const T = protoType('Message')
		let decoded = T.decode(plain)
		if (lenient) {
			// msmsg bodies may or may not carry Signal padding: prefer the padded reading if it has content.
			try {
				const unpadded = T.decode(unpadRandomMax16(plain))
				if (Object.keys(unpadded.toJSON()).some((k) => k !== 'messageContextInfo'))
					decoded = unpadded
			} catch {
				/* not padded */
			}
		}
		const asJson = T.toObject(decoded, { longs: String, bytes: String, enums: String }) as Record<
			string,
			unknown
		>
		const raw = T.toObject(decoded, { bytes: Buffer }) as {
			senderKeyDistributionMessage?: {
				groupId?: string
				axolotlSenderKeyDistributionMessage?: Buffer
			}
			messageContextInfo?: { messageSecret?: Buffer }
			protocolMessage?: {
				peerDataOperationRequestResponseMessage?: {
					// Enums are numeric here (no `enums: String` on this view).
					peerDataOperationRequestType?: number
					stanzaId?: string
					peerDataOperationResult?: {
						placeholderMessageResendResponse?: { webMessageInfoBytes?: Buffer }
						fullHistorySyncOnDemandRequestResponse?: {
							requestMetadata?: { requestId?: string }
							responseCode?: number
						}
					}[]
				}
				historySyncNotification?: Record<string, unknown>
				appStateSyncKeyShare?: {
					keys?: { keyId?: { keyId?: Buffer }; keyData?: { keyData?: Buffer } }[]
				}
				lidMigrationMappingSyncMessage?: { encodedMappingPayload?: Buffer }
			}
		}
		const secret = raw.messageContextInfo?.messageSecret
		if (secret && !this.#ownIds.has(id) && !this.#secrets.has(id))
			this.#secrets.set(id, secret, chat, author)
		const shared = raw.protocolMessage?.appStateSyncKeyShare?.keys
		if (shared?.length && this.d.onAppStateKeys && !this.#isOwnPeer(node, author)) {
			// Whoever holds these keys can forge our chat/contact state, so only our own account may hand them out.
			this.d.logger.event('appstate.key-share-rejected', { author, count: shared.length })
		} else if (shared?.length && this.d.onAppStateKeys) {
			const keys = shared.flatMap((k) =>
				k.keyId?.keyId && k.keyData?.keyData
					? [{ keyId: new Uint8Array(k.keyId.keyId), keyData: new Uint8Array(k.keyData.keyData) }]
					: [],
			)
			if (keys.length) this.d.onAppStateKeys(keys)
		}
		const lidPayload = raw.protocolMessage?.lidMigrationMappingSyncMessage?.encodedMappingPayload
		if (lidPayload?.length) this.#applyLidMigrationMapping(node, author, lidPayload)
		const pdoMsg = raw.protocolMessage?.peerDataOperationRequestResponseMessage
		const pdo = pdoMsg?.peerDataOperationResult
		// Answers are routed by the request type they echo; an answer without one reaches every handler.
		const pdoType = pdoMsg?.peerDataOperationRequestType
		if (
			pdo?.length &&
			this.d.onResentMessage &&
			(pdoType === undefined || pdoType === PDO_PLACEHOLDER_MESSAGE_RESEND)
		) {
			if (!this.#isOwnPeer(node, author)) {
				this.d.logger.event('resend.rejected', { author })
			} else {
				for (const r of pdo) {
					const bytes = r.placeholderMessageResendResponse?.webMessageInfoBytes
					if (bytes) this.d.onResentMessage(new Uint8Array(bytes))
				}
			}
		}
		if (
			pdo?.length &&
			this.d.onFullHistorySyncResponse &&
			(pdoType === undefined || pdoType === PDO_FULL_HISTORY_SYNC_ON_DEMAND)
		) {
			const answers = pdo.filter((r) => r.fullHistorySyncOnDemandRequestResponse)
			// Only the primary phone (device 0) holds the history, so a linked device of ours must not answer for it.
			if (answers.length && (!this.#isOwnPeer(node, author) || jidDecode(author).device !== 0)) {
				this.d.logger.event('full-history.rejected', { author })
			} else {
				for (const r of answers) {
					const a = r.fullHistorySyncOnDemandRequestResponse!
					const code = a.responseCode
					this.d.onFullHistorySyncResponse({
						...(a.requestMetadata?.requestId && { requestId: a.requestMetadata.requestId }),
						...(pdoMsg?.stanzaId && { stanzaId: pdoMsg.stanzaId }),
						...(code !== undefined && {
							responseCode: FULL_HISTORY_RESPONSE_CODES[code] ?? 'UNKNOWN',
						}),
					})
				}
			}
		}
		const hist = raw.protocolMessage?.historySyncNotification
		if (hist && this.d.onHistory && this.#isOwnPeer(node, author)) {
			const b = (x: unknown) => (x instanceof Uint8Array ? new Uint8Array(x) : undefined)
			const mk = b(hist['mediaKey'])
			if (mk || hist['initialHistBootstrapInlinePayload']) {
				const inline = b(hist['initialHistBootstrapInlinePayload'])
				this.d.onHistory({
					ref: {
						...(typeof hist['directPath'] === 'string' && { directPath: hist['directPath'] }),
						mediaKey: mk ?? new Uint8Array(32),
						...(b(hist['fileSha256']) && { fileSha256: b(hist['fileSha256'])! }),
						...(b(hist['fileEncSha256']) && { fileEncSha256: b(hist['fileEncSha256'])! }),
						...(hist['fileLength'] !== undefined && { fileLength: Number(hist['fileLength']) }),
					},
					...(typeof hist['syncType'] === 'number' || typeof hist['syncType'] === 'string'
						? { syncType: String(hist['syncType']) }
						: {}),
					...(hist['chunkOrder'] !== undefined && { chunkOrder: Number(hist['chunkOrder']) }),
					...(hist['progress'] !== undefined && { progress: Number(hist['progress']) }),
					...(inline && { inline }),
				})
				// The phone waits for this before it sends the next chunk.
				this.#sendSafe({
					tag: 'receipt',
					attrs: { id: node.attrs['id'] ?? '', to: node.attrs['from'] ?? '', type: 'hist_sync' },
				})
			}
		} else if (hist) {
			this.d.logger.event('history.rejected', { author })
		}
		const skdm = raw.senderKeyDistributionMessage
		if (skdm?.axolotlSenderKeyDistributionMessage && skdm.groupId) {
			await this.d.cipher.processSenderKeyDistribution(
				skdm.groupId,
				signalAddressString(author),
				new Uint8Array(skdm.axolotlSenderKeyDistributionMessage),
			)
			this.d.logger.event('sender-key.installed', { group: skdm.groupId, author })
		}
		this.#notePoll(id, asJson as Loose, author)
		const vote = this.#pollVote(raw, author, chat)
		if (vote) asJson['pollVote'] = vote
		const addon = this.#addon(raw, author, chat)
		if (addon) asJson['addon'] = addon
		const rsvp = this.#eventResponse(raw, author, chat)
		if (rsvp) asJson['eventResponse'] = rsvp
		const secretEdit = this.#secretEncrypted(raw, author, chat)
		if (secretEdit) asJson['secretEdit'] = secretEdit
		const text = lenient ? extractMetaAiText(asJson) : undefined
		return { json: text !== undefined ? { ...asJson, metaAiText: text } : asJson }
	}

	/** Ask the sender to re-encrypt for us; from the 2nd attempt on, include our key bundle. */
	async #sendRetry(node: BinaryNode): Promise<void> {
		const { creds, logger } = this.d
		const id = node.attrs['id'] ?? ''
		const key = `${id}:${node.attrs['participant'] ?? ''}`
		const count = (this.#retryCounts.get(key) ?? 0) + 1
		if (count > MAX_RETRIES) {
			logger.event('retry.giving-up', { id })
			const from = node.attrs['from'] ?? ''
			const participant = node.attrs['participant']
			if (id && from)
				this.d.onUndecryptable?.({
					remoteJid: from,
					id,
					fromMe: false,
					...(participant && { participant }),
				})
			return
		}
		this.#retryCounts.set(key, count)
		const attrs: Record<string, string> = { id, type: 'retry', to: node.attrs['from'] ?? '' }
		if (node.attrs['recipient']) attrs['recipient'] = node.attrs['recipient']
		if (node.attrs['participant']) attrs['participant'] = node.attrs['participant']
		const content: BinaryNode[] = [
			{
				tag: 'retry',
				attrs: { count: String(count), id, t: node.attrs['t'] ?? '', v: '1', error: '1' },
			},
			{ tag: 'registration', attrs: {}, content: be(creds.registrationId, 4) },
		]
		if (count > 1 && creds.account) {
			const [pre] = await this.#generatePreKeys(1)
			content.push({
				tag: 'keys',
				attrs: {},
				content: [
					{ tag: 'type', attrs: {}, content: Buffer.from([5]) },
					{ tag: 'identity', attrs: {}, content: creds.signedIdentityKey.publicKey },
					xmppPreKey(pre!),
					xmppSignedPreKey(creds),
					{ tag: 'device-identity', attrs: {}, content: creds.account },
				],
			})
		}
		this.#sendSafe({ tag: 'receipt', attrs, content })
		logger.event('retry.sent', { id, count, withKeys: count > 1 })
	}

	#sendSafe(node: BinaryNode): void {
		try {
			this.d.send(node)
		} catch (error) {
			this.d.logger.event('send.failed', { tag: node.tag, error })
		}
	}
}

const xmppPreKey = (k: { id: number; publicKey: Uint8Array }): BinaryNode => ({
	tag: 'key',
	attrs: {},
	content: [
		{ tag: 'id', attrs: {}, content: be(k.id, 3) },
		{ tag: 'value', attrs: {}, content: k.publicKey },
	],
})

const xmppSignedPreKey = (creds: AuthCreds): BinaryNode => ({
	tag: 'skey',
	attrs: {},
	content: [
		{ tag: 'id', attrs: {}, content: be(creds.signedPreKey.keyId, 3) },
		{ tag: 'value', attrs: {}, content: creds.signedPreKey.publicKey },
		{ tag: 'signature', attrs: {}, content: creds.signedPreKey.signature },
	],
})
