// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import { rmSync } from 'node:fs'
import {
	sendContent,
	toBytes,
	type MediaSource,
	type MessageContent,
	type SendContentOptions,
} from './features/message/send-content.js'
import {
	classifyServerFailure,
	streamErrorReconnectHint,
	type ServerFailure,
} from './server-failure.js'
import {
	BACKOFF_MAX_ATTEMPTS,
	BACKOFF_STABLE_RESET_MS,
	backoffDelayMs,
	fibonacciBackoffMs,
} from './reconnect-backoff.js'
import { resolveAuthDir } from './auth-dir.js'
import {
	decodeAudioFile,
	resolveCallFiles,
	type CallFileOptions,
} from './features/call/media-files.js'
import type { LocalAudioOptions } from './features/call/local-audio.js'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { initAuthCreds, loadAuthCreds, saveAuthCreds } from '../auth/creds.js'
import type { AuthCreds } from '../auth/creds.js'
import { FileSignalStorage } from '../auth/file-signal-storage.js'
import type { BinaryNode } from '../codec/index.js'
import { createSignalCipher, newSignedPreKey } from '../crypto/signal.js'
import { TypedEmitter } from '../events/emitter.js'
import { ProtocolLogger } from '../logging/protocol-logger.js'
import { Connection, loggedFetch } from './connection.js'
import {
	guestPreFlightLog,
	guestReg,
	newGuestSession,
	type GuestRegOptions,
	type GuestSession,
} from './guest.js'
import {
	DEFAULT_CONFIG,
	guestPayload,
	handlePairSuccess,
	historySyncConfigOf,
	loginPayload,
	qrString,
	registrationPayload,
} from './pairing.js'
import type { ClientConfig } from './pairing.js'
import { checkDeviceConfig } from './device-profile.js'
import { ConnectionClosedError, Receiver } from './receiver.js'
import type { DecodedMessage, FullHistorySyncResponse } from './receiver.js'
import { AntiBan } from './antiban.js'
import type { AntiBanConfig } from './antiban.js'
import { Sender, generateMessageId } from './sender.js'
import type { AdminSplitSendOptions, SendOptions } from './sender.js'
import { AppStateSync, interpret } from './features/chat/appstate-sync.js'
import type { ChatThemeId } from './features/chat/chat-theme.js'
import type { ChatLabelsView } from './features/chat/chat-labels.js'
import * as act from './features/chat/chat-actions.js'
import type { RangeMessage } from './features/chat/chat-actions.js'
import type { AppStateEvent, ChatUpdate, ContactUpdate } from './features/chat/appstate-sync.js'
import * as contacts from './features/contact/contacts.js'
import { numericSecurityCode, type SecurityCodeVersion } from './features/account/security-code.js'
import * as callEvents from './features/call/call-events.js'
import * as extras from './features/message/extras.js'
import * as interactiveMsg from './features/message/interactive.js'
import { parsePresence, parseReceipt } from './features/message/events.js'
import type { PresenceEvent, ReceiptEvent } from './features/message/events.js'
import * as business from './features/contact/business.js'
import { Communities } from './features/community/communities.js'
import { LidMap } from './lid-map.js'
import { isJidGroup, jidDecode } from '../jid.js'
import {
	companionFinish,
	companionHello,
	generatePairingCode,
	normalizePairingCode,
} from './features/account/pairing-code.js'
import {
	Groups,
	memberLabelMessage,
	parseGroupNotification,
	setGroupProperty,
} from './features/group/groups.js'
import { fullHistorySyncRequest, loadHistory } from './features/chat/history.js'
import type { FullHistorySyncOptions, HistoryChunk } from './features/chat/history.js'
import { mexFor, type MexFn } from './features/mex.js'
import { fetchLinkPreview, linkPreviewMessage } from './features/message/link-preview.js'
import {
	Newsletters,
	parseChannelStatus,
	parseNewsletterLiveUpdate,
} from './features/channel/newsletters.js'
import type { ChannelStatusEvent, NewsletterLiveUpdate } from './features/channel/newsletters.js'
import { Usernames } from './features/contact/username.js'
import {
	parseBlocklistNotification,
	parseBusinessNotification,
	parseContactsNotification,
	parseDevicesNotification,
	parseDisappearingModeNotification,
	parsePictureNotification,
	parseStatusNotification,
} from './features/contact/notifications.js'
import { parseOfflineCompleted, parseOfflinePreview } from './features/account/offline-sync.js'
import type {
	AboutUpdate,
	BlocklistChange,
	BusinessVerifiedName,
	ContactChange,
	DeviceListUpdate,
	DisappearingModeChanged,
	PictureUpdate,
} from './features/contact/notifications.js'
import { detectFakeChat, SentMessageIds } from './features/contact/fake-chat.js'
import type { FakeChatDetected } from './features/contact/fake-chat.js'
import { Account, removeDeviceNode } from './features/account/account.js'
import {
	decodeMediaRetryNode,
	decryptMediaRetry,
	mediaRetryRequest,
	type MediaRetryResult,
} from './features/message/media-retry.js'
import { TcTokens } from './features/contact/tctoken.js'
import { commentMessage, secretEncryptedMessage } from './features/message/comment.js'
import {
	eventMessage,
	eventResponse,
	type EventOptions,
	type EventResponseType,
} from './features/message/event-message.js'
import {
	createStickerPackZip,
	newPackId,
	type StickerInput,
} from './features/message/sticker-pack.js'
import { addStickerMetadata, type StickerMetadata } from './features/message/sticker-metadata.js'
import {
	ensureStickerWebp,
	type StickerConvertOptions,
} from './features/message/sticker-convert.js'
import {
	fetchBotProfile,
	listBots,
	type BotDirectory,
	type BotProfile,
} from './features/contact/bots.js'
import {
	rotateSignedPreKeyNode,
	SIGNED_PRE_KEY_INTERVAL_MS,
	SIGNED_PRE_KEY_RETENTION,
} from './features/contact/prekey-rotation.js'
import { ServerInfo } from './features/account/server.js'
import { Room, type RoomOptions } from './features/call/room.js'
import { Business } from './features/business/manage.js'
import { Events, WwwClient } from './features/event/events.js'
import { Privacy } from './features/contact/privacy.js'
import type { GroupNotification } from './features/group/groups.js'
import { loadGroupHistory, GroupHistoryRejectedError } from './features/group/group-history.js'
import type { GroupHistoryEvent } from './features/group/group-history.js'
import * as media from './features/message/media.js'
import type { MediaOptions, MediaType } from './features/message/media.js'
import * as msg from './features/message/messages.js'
import { findUrl } from './features/message/link-preview.js'
import { MediaSession } from './features/call/call-media.js'
import {
	GroupSession,
	buildGroupEncRekey,
	buildGroupInviteOffer,
	buildGroupOffer,
	ensureVoipWasm,
	parseGroupEncRekey,
} from '../voip-wasm.js'
import { encodeNode } from '../codec/index.js'
import * as callSig from './features/call/calls.js'
import * as buttons from './features/message/buttons.js'
import { richResponse } from './features/message/rich-response.js'
import type { RichResponseOptions } from './features/message/rich-response.js'
import * as report from './features/report/report.js'
import * as payments from './features/payment/payments.js'
import { encodeWam } from '../wam/index.js'
import type { WamEvent } from '../wam/index.js'
import { protoType } from './proto.js'
import type {
	ChatState,
	MessageKey,
	Quoted,
	ReceiptType,
	TextOptions,
} from './features/message/messages.js'

/** The text a message carries (or its type), used to spot identical messages. */
function signatureOf(m: Record<string, unknown>): string {
	const field = Object.keys(m).find((k) => k !== 'messageContextInfo') ?? ''
	const body = m[field]
	if (typeof body === 'string') return `${field}:${body}`
	const b = (body ?? {}) as Record<string, unknown>
	const text = b['text'] ?? b['caption'] ?? b['name']
	return `${field}:${typeof text === 'string' ? text : ''}`
}

/**
 * Wrap a plain string as a real client would for `simulateIncomingMessage`, with the fields the wire proto
 * (waproto `Message`) carries on a genuine receive:
 *  - a line with a link becomes an `extendedTextMessage` with `matchedText` (the url) and `previewType`,
 *    the shape a real send with a link uses; a plain line stays a bare `conversation`.
 *  - both carry a `messageContextInfo` with `deviceListMetadata` (the `DeviceListMetadata` fields: key
 *    hashes + timestamps) and a `messageSecret`, exactly as a real received envelope does.
 * The hashes/secret are random base64 - a fabricated message has no real key state, nothing here is ever
 * decrypted or re-encrypted, and base64 is how a decoded `bytes` field reads once stored.
 */
function simulatedTextContent(text: string): Record<string, unknown> {
	const now = Math.floor(Date.now() / 1000)
	const messageContextInfo = {
		deviceListMetadata: {
			senderKeyHash: randomBytes(8).toString('base64'),
			senderTimestamp: String(now),
			recipientKeyHash: randomBytes(8).toString('base64'),
			recipientTimestamp: String(now),
		},
		deviceListMetadataVersion: 2,
		messageSecret: randomBytes(32).toString('base64'),
	}
	const url = findUrl(text)
	return url
		? { extendedTextMessage: { text, matchedText: url, previewType: 'NONE' }, messageContextInfo }
		: { conversation: text, messageContextInfo }
}

/**
 * The two `<receipt>` stanzas `simulateIncomingMessage` sends for its fabricated id: the delivery receipt a
 * real arrival sends first (no `type`, the double tick), then the read receipt (`type="read"` + `t`, blue
 * ticks). Pulled out of the method so the exact wire shape is testable without a live connection.
 * @internal
 */
export function simulatedReceipts(from: string, id: string, nowSeconds: number): BinaryNode[] {
	const key: MessageKey = { remoteJid: from, id, fromMe: false }
	return [
		...msg.buildReceipts([key], undefined, nowSeconds),
		...msg.buildReceipts([key], 'read', nowSeconds),
	]
}

export interface ClientOptions {
	/** Directory for credentials and Signal state. Default `./auth`. */
	authDir?: string
	/** Protocol logger; by default a new one that records everything under `./logs`. */
	logger?: ProtocolLogger
	/** Override the WhatsApp Web client version / browser identity. */
	config?: Partial<ClientConfig>
	/** Link with a pairing code instead of a QR: the phone number (digits, with country code) of the account. */
	pairWithPhoneNumber?: string
	/**
	 * Use this code instead of a random one (only with `pairWithPhoneNumber`): exactly 8 characters from the
	 * Crockford alphabet `123456789ABCDEFGHJKLMNPQRSTVWXYZ` (no `0`, `I`, `O`, `U`), case-insensitive - it is
	 * uppercased before use. Throws immediately (in the constructor) if it is not that shape.
	 *
	 * A pairing code is short-lived (minutes) and typed by hand on the phone either way, not a durable secret -
	 * but it is what proves that request is the account owner's own pairing attempt, so pick one only you know,
	 * the same way you would a random one; do not reuse a code anyone else could guess or has seen.
	 */
	customPairingCode?: string
	/**
	 * Join one call link as a call-link guest instead of a WhatsApp account: no QR, no phone pairing.
	 * The client registers a throwaway identity for `inviteCode` (a bare token or a full
	 * `https://call.whatsapp.com/...` URL, same as `joinCallLink`) via `guest_reg` (see `guest.ts`)
	 * before its first connection, then logs in with that identity (`ClientPayload.accountType = GUEST`,
	 * `username` the lid `guest_reg` returned) — the same steps a browser does when a call link is
	 * opened while logged out. Once `ready()` resolves, `me`/`me.lid` is that assigned lid and
	 * `joinCallLink()` (relay, roster, media — audioFile/videoFile/localAudio included — and
	 * `endCall()`) works exactly as it does for a paired account joining its own room; see "Joining as
	 * a guest" in the README. `authDir`/`autoRecover` and chat/message/group features do not apply.
	 */
	guest?: GuestRegOptions
	/** Reconnect automatically after a drop (default true). */
	autoReconnect?: boolean
	/**
	 * Throttle outgoing messages like a person would (rate caps, random gaps, a pause before new chats, a limit on
	 * identical texts). `true` for the defaults, or your own limits. Off by default.
	 */
	antiban?: boolean | Partial<AntiBanConfig>
	/**
	 * Heal by itself (default true): a message that stays unreadable after the sender's retries is asked for again
	 * from the phone (arrives as `message.resent`), and `downloadMedia` with a key asks the phone to upload expired
	 * media again. Turn it off to handle `message.undecryptable` yourself.
	 */
	autoRecover?: boolean
	/**
	 * Extra hostnames `downloadMedia` may also fetch from, tried after the official host once a message's
	 * `directPath`/`url` is on it (e.g. a self-hosted relay mirroring WhatsApp's media CDN). Each one is used
	 * verbatim, with the same HTTPS-only, no-credentials, no-custom-port checks as the official host - this
	 * does not relax those checks, it only widens which exact hostnames may be tried.
	 */
	additionalMediaHosts?: string[]
}

/**
 * The connection in one event: where it is (`state`) and what just happened. `qr` and `pairingCode` appear while
 * the account is being linked, `newLogin` once it was, `reason` / `code` / `willReconnect` / `loggedOut` on a close.
 */
export interface ConnectionUpdate {
	state: 'connecting' | 'open' | 'close'
	qr?: string
	pairingCode?: string
	newLogin?: boolean
	/** `close` only. */
	reason?: string
	code?: number
	willReconnect?: boolean
	/** The account was logged out on the phone: delete the auth folder and link again. */
	loggedOut?: boolean
}

/** Everything a consumer can listen for. Payloads are plain data. */
export type ClientEvents = {
	/** Connection state changes, QR codes and pairing codes in one place (the individual events below still fire). */
	connection: ConnectionUpdate
	/** A QR code to scan (Linked devices > Link a device). Refreshed until it is scanned. */
	qr: { qr: string }
	/** The 8-character code to type into WhatsApp > Linked devices > Link with phone number (pairing-code mode). */
	'pairing-code': { code: string }
	/** Pairing finished; the connection restarts with the new identity. */
	paired: { id: string; lid?: string }
	/** Logged in, pre-keys in place, ready to send and receive. */
	open: { id: string }
	/** Socket closed. */
	close: { code?: number; reason: string; willReconnect: boolean }
	/** A decrypted incoming message. */
	message: DecodedMessage
	/** Raw app-state change from the phone (mute, pin, archive, contact, settings, labels, ...). */
	'app-state': AppStateEvent
	/** A chat was muted / archived / pinned / read / deleted on another device. */
	'chat.update': ChatUpdate
	/** A contact's saved name changed. */
	'contact.update': ContactUpdate
	/**
	 * The custom chat labels or their chat memberships changed (edited on another device or by us, or rebuilt
	 * from a snapshot). Carries the whole read model, as `getChatLabels()` would return it.
	 */
	'labels.update': ChatLabelsView
	/** Delivery / read / played receipts for messages we sent. */
	receipt: ReceiptEvent
	/** Online/offline and typing indicators (after `subscribePresence`, or in open chats). */
	presence: PresenceEvent
	/** An incoming (or ended) call. Decline with `rejectCall`. */
	call: callEvents.CallEvent
	/** A channel status (or a reaction / edit / revoke of one) pushed by the server. */
	'channel.status': ChannelStatusEvent
	/** A chunk of chat history announced by the phone after linking (chats, messages, push names). */
	history: HistoryChunk
	/** A message could not be decrypted and the sender's retries ran out (before any automatic request to the phone). */
	'message.undecryptable': { key: MessageKey }
	/**
	 * A message with no content for this device, e.g. a view-once photo (only the phone can open those), or a
	 * Meta AI reply that cannot be opened (`reason: 'bot'`: the secret of the message it answers is unknown here,
	 * e.g. after a restart, or authentication failed). The bot case fires once per stanza and cannot be asked for again.
	 */
	'message.unavailable': {
		key: MessageKey
		reason: string
		kind?: string
		timestamp?: number
		pushName?: string
	}
	/** A message the phone sent again after `requestPlaceholderResend` (the key, the content and the time). */
	'message.resent': { key: MessageKey; message: Record<string, unknown>; timestamp?: number }
	/**
	 * The phone answered `requestFullHistorySync`: `responseCode` says whether it will share (`REQUEST_SUCCESS`)
	 * or why not. The history itself follows as ordinary `history` chunks.
	 */
	'history.full-sync-response': FullHistorySyncResponse
	/**
	 * A group member shared the group's recent history with us (a `messageHistoryBundle`, sent after we were added).
	 * Downloaded, decrypted and checked (sender is a member allowed to share, group and ids match, limits); entries that
	 * failed a check are listed in `skipped`. Nothing is stored for you. A bundle that is refused as a whole only logs.
	 */
	'history.group': GroupHistoryEvent
	/** A group changed (members, subject, settings). */
	'group.update': GroupNotification
	/** Any server notification, parsed or not (account_sync, devices, picture, ...). */
	notification: { type: string; node: BinaryNode }
	/** A contact's security code changed (they reinstalled WhatsApp or linked a new primary device). */
	'identity.changed': { jid: string }
	/** A contact's profile photo changed, or was removed. */
	'contact.picture': PictureUpdate
	/** A contact's About/status text changed. */
	'contact.about': AboutUpdate
	/** A contact changed their default disappearing-messages timer. */
	'contact.disappearing-mode': DisappearingModeChanged
	/** A contact's profile changed, their phone number changed, or the server asks for a full re-sync. */
	'contact.change': ContactChange
	/** Our own profile photo changed from another linked device - the server gives no detail beyond
	 * "go check it", not whether it was set or removed. */
	'self.picture': { timestamp?: number }
	/** Our own privacy settings changed from another linked device - `{ category: value }`, refetched
	 * fresh rather than trusting whatever the notification claims changed. */
	'self.privacy': Record<string, string>
	/** Our own blocklist changed from another linked device or a server-side migration - the only way
	 * such a change is ever pushed live (a direct fetch only sees the current list, not a change). */
	'contact.blocklist': BlocklistChange
	/** A device was linked to or removed from an account: our own (the `<devices>` of `account_sync`) or a
	 * contact's (a top-level `devices` notification). The live signal behind a companion being added or
	 * logged out. */
	'devices.update': DeviceListUpdate
	/** A business contact's verified name changed (name, trust level, or certificate serial). */
	'contact.business': BusinessVerifiedName
	/** Right after connecting, how much the server is about to redeliver while we were offline. */
	'offline.preview': {
		total: number
		appDataChanges: number
		messages: number
		notifications: number
		receipts: number
	}
	/** The offline redelivery from `offline.preview` has finished catching up. */
	'offline.completed': { count: number }
	/** Live counters (forwards, reactions, poll votes) for recent channel posts. */
	'newsletter.live-update': NewsletterLiveUpdate
	/** A delivery/read/played receipt named a message id we never sent - a known scam technique: a
	 * fabricated tick staged to make a conversation look more credible than it is. */
	'fake-chat': FakeChatDetected
}

/**
 * The public entry point: connect, pair by QR, stay logged in, send and receive.
 *
 * ```ts
 * const client = new Client({ authDir: 'auth' })
 * client.on('qr', ({ qr }) => showQr(qr))
 * client.on('message', (m) => console.log(m.message))
 * await client.connect()
 * await client.sendText('4915...@s.whatsapp.net', 'hi')
 * ```
 */
export interface GroupSummary {
	applied: string
	transaction_id: number
	media: string
	rekey_requested: boolean
	rekey_owed: boolean
	has_relay: boolean
	relay_endpoint?: [string, number]
	epoch_recipients: string[]
	members: string[]
	participants: unknown
}

// Keepalive: randomized so many clients reconnecting after an outage don't all ping in lockstep.
const KEEP_ALIVE_INTERVAL_MIN_MS = 15_000
const KEEP_ALIVE_INTERVAL_MAX_MS = 30_000
/** A ping is skipped (not a failure) when real data already arrived more recently than this. */
const KEEP_ALIVE_SKIP_IF_RECENT_MS = KEEP_ALIVE_INTERVAL_MIN_MS
/** Consecutive unanswered pings before giving up on this connection and reconnecting - covers a half-open
 * socket (sends still succeed, nothing ever comes back) that a single timeout alone can't distinguish from
 * one slow round trip. */
const KEEPALIVE_MAX_CONSECUTIVE_FAILURES = 3

export class Client {
	readonly logger: ProtocolLogger
	readonly #events = new TypedEmitter<ClientEvents>()
	readonly #credsPath: string
	readonly #signalDir: string
	readonly #tcTokens: TcTokens
	readonly #sentIds: SentMessageIds
	readonly #autoRecover: boolean
	#recoverTimes: number[] = []
	#signalStorage: FileSignalStorage | undefined
	#rotating: Promise<number> | undefined
	#serverOffsetMs = 0
	readonly #options: ClientOptions
	#creds: AuthCreds
	#config: ClientConfig
	#conn: Connection | undefined
	#receiver: Receiver | undefined
	#sender: Sender | undefined
	/** The live lid<->phone-number map, used to add a JID beside every `@lid` an event carries. */
	#lids: LidMap | undefined
	#qrTimer: NodeJS.Timeout | undefined
	#keepAlive: NodeJS.Timeout | undefined
	/** Last time ANY node arrived on the current connection - a dead/half-open socket (sends still work,
	 * nothing ever comes back) shows up as this going stale while pings keep timing out. */
	#lastDataReceived = 0
	/** Consecutive keepalive pings with no answer; reset on any successful one or on other inbound data. */
	#keepAliveFailures = 0
	#stopped = false
	/** Set when the server ended the session for good (see `classifyServerFailure`): no reconnect, reported on close. */
	#terminal: ServerFailure | undefined
	/** Reconnect backoff state: how many unsuccessful attempts in a row, and when the last connection opened
	 * (so `onClose` can tell a connection that proved stable - open for `BACKOFF_STABLE_RESET_MS` - from one
	 * that never really recovered, and reset the former back to attempt 0). */
	#reconnectAttempt = 0
	#connectedAt: number | undefined
	/** Set by `#handle` on a non-terminal `<stream:error>` that still changes how the next reconnect should
	 * behave (see `streamErrorReconnectHint`); read and cleared by the same close this stream:error caused. */
	#reconnectHint: 'immediate' | 'penalty' | undefined
	/** A guest's private auth folder, removed again on `close()`. */
	#guestTmp: string | undefined
	#isOpen = false
	/** JIDs `subscribePresence` was called for: the server forgets presence subscriptions across a reconnect, so these are re-sent once the connection is back up. */
	readonly #presenceSubscriptions = new Set<string>()
	#mediaConn: media.MediaConn | undefined
	#appState: AppStateSync | undefined
	#pairing: { phone: string; code: string; helloId?: string; finishId?: string } | undefined
	#ready: Promise<void> = Promise.resolve()
	readonly #isGuest: boolean
	#guestRegistered = false
	#guestLid: string | undefined
	#guestSession: GuestSession | undefined

	constructor(options: ClientOptions = {}) {
		if (options.customPairingCode !== undefined && !options.pairWithPhoneNumber)
			throw new Error('customPairingCode needs pairWithPhoneNumber')
		// Validated eagerly: a bad code would otherwise only surface deep inside the connection, the first
		// time the server pushes `pair-device` - far from the call site that actually got it wrong.
		if (options.customPairingCode !== undefined) normalizePairingCode(options.customPairingCode)
		this.#options = options
		this.#isGuest = Boolean(options.guest)
		// A guest never shares the account folder (see resolveAuthDir): its credentials would overwrite the account's.
		const { dir, temporary } = resolveAuthDir(options)
		this.#guestTmp = temporary ? dir : undefined
		this.#credsPath = join(dir, 'creds.json')
		this.#signalDir = join(dir, 'signal')
		this.#autoRecover = options.autoRecover !== false
		this.#tcTokens = new TcTokens(join(dir, 'signal', 'tctokens.json'))
		this.#sentIds = new SentMessageIds(join(dir, 'signal', 'sent-ids.json'))
		this.logger = options.logger ?? new ProtocolLogger({ label: 'client' })
		// A guest identity is throwaway and scoped to one call link: never reuse a saved one.
		this.#creds = this.#isGuest
			? initAuthCreds()
			: (loadAuthCreds(this.#credsPath) ?? initAuthCreds())
		saveAuthCreds(this.#credsPath, this.#creds)
		checkDeviceConfig(options.config ?? {})
		this.#config = { ...DEFAULT_CONFIG, ...options.config }
		if (options.antiban) this.antiban = new AntiBan(options.antiban === true ? {} : options.antiban)
		// Every emitted event that carries a `@lid` also gets the phone-number JID beside it
		// (a `<key>Jid` sibling), resolved from the lid-map, so consumers always see both forms.
		const emit = this.#events.emit.bind(this.#events)
		this.#events.emit = ((event, payload) =>
			emit(event, this.#augmentLids(event, payload))) as TypedEmitter<ClientEvents>['emit']
	}

	/**
	 * Add a phone-number-JID sibling wherever an event payload carries a `@lid`, so every event exposes both
	 * forms: a scalar `foo: "<n>@lid"` gains `fooJid: "<n>@s.whatsapp.net"`, and an array `foo: [...@lid]` gains
	 * `fooJid: [...]` with each known lid mapped. Non-destructive (only adds `<key>Jid` keys, never changes an
	 * existing field) and in place on the freshly built payload. `message` and the bulk history events are
	 * skipped: a message already carries `senderJid`/`senderLid`, and walking a full history is not worth it.
	 */
	#augmentLids<K extends keyof ClientEvents>(event: K, payload: ClientEvents[K]): ClientEvents[K] {
		const lids = this.#lids
		const SKIP = new Set(['message', 'history', 'history.group', 'history.full-sync-response'])
		if (!lids || SKIP.has(event as string) || !payload || typeof payload !== 'object')
			return payload
		const isLid = (v: unknown): v is string => typeof v === 'string' && v.endsWith('@lid')
		const seen = new WeakSet<object>()
		const walk = (node: unknown): void => {
			if (!node || typeof node !== 'object' || Buffer.isBuffer(node) || seen.has(node)) return
			seen.add(node)
			if (Array.isArray(node)) {
				for (const el of node) walk(el)
				return
			}
			const obj = node as Record<string, unknown>
			for (const key of Object.keys(obj)) {
				if (key.endsWith('Jid')) continue
				const val = obj[key]
				const jidKey = `${key}Jid`
				if (isLid(val)) {
					const j = lids.swap(val)
					if (j && !(jidKey in obj)) obj[jidKey] = j
				} else if (Array.isArray(val) && val.some(isLid) && !(jidKey in obj)) {
					obj[jidKey] = val.map((v) => (isLid(v) ? (lids.swap(v) ?? v) : v))
				}
				walk(val)
			}
		}
		walk(payload)
		return payload
	}

	/** The outgoing-message limiter, when the `antiban` option is on. */
	readonly antiban?: AntiBan

	on = <K extends keyof ClientEvents>(event: K, listener: (p: ClientEvents[K]) => void) =>
		this.#events.on(event, listener)
	events = <K extends keyof ClientEvents>(event: K, signal?: AbortSignal) =>
		this.#events.events(event, signal)

	/** The paired identity, once linked. */
	get me() {
		return this.#creds.me
	}

	/** Connect (and pair if this device is not linked yet). Resolves when the socket is started. */
	async connect(): Promise<void> {
		this.#stopped = false
		if (!this.#options.config?.version) this.#config = await this.#resolveVersion()
		this.#start()
	}

	/** Resolves once logged in and ready. */
	ready(): Promise<void> {
		if (this.#isOpen) return Promise.resolve()
		return new Promise((resolve) => {
			const off = this.on('open', () => (off(), resolve()))
		})
	}

	async #live(): Promise<{ sender: Sender; receiver: Receiver; meId: string }> {
		await this.#ready
		if (!this.#sender || !this.#receiver) throw new Error('not connected')
		// `me` never gets set for a guest: there is no account, just an identity scoped to one call.
		if (!this.#isGuest && !this.#creds.me) throw new Error('not connected')
		return { sender: this.#sender, receiver: this.#receiver, meId: this.#creds.me?.id ?? '' }
	}

	/** Next id for a stanza built by hand (`request`/`sendCallAndWait`), e.g. `callSig.buildLinkJoin`. */
	async nextId(): Promise<string> {
		return (await this.#live()).receiver.nextId()
	}

	/** Send a `<call>` stanza and wait for the server's matching `<ack class="call">` (20 s timeout by default). */
	async sendCallAndWait(node: BinaryNode, timeoutMs?: number): Promise<BinaryNode> {
		return (await this.#live()).receiver.sendCallAndWait(node, timeoutMs)
	}

	/** Send text, optionally as a reply (`quoted`) and/or with @mentions. Returns the message id. */
	async sendText(to: string, text: string, opts: TextOptions = {}): Promise<string> {
		const { sender, meId } = await this.#live()
		if (this.antiban?.config.typing && !to.endsWith('@newsletter')) {
			await this.sendChatState(to, 'composing').catch(() => undefined)
			await new Promise((r) => setTimeout(r, this.antiban!.typingMs(text)))
			await this.sendChatState(to, 'paused').catch(() => undefined)
		}
		let body = msg.textMessage(text)
		if (opts.linkPreview) {
			const p =
				opts.linkPreview === true
					? await fetchLinkPreview(text).catch(() => undefined)
					: opts.linkPreview
			if (p) body = linkPreviewMessage(text, p)
		}
		return sender.sendMessage(to, msg.withContext(body, to, opts, meId))
	}

	/** Forward a received message (its WAProto content) to another chat. */
	async forwardMessage(to: string, message: Record<string, unknown>, score = 1): Promise<string> {
		return this.sendMessage(to, msg.forward(message, score))
	}

	/**
	 * Send anything with one call: `client.send(jid, { text: 'hi' })`, `{ image }`, `{ video }`, `{ audio, voiceNote }`,
	 * `{ document, mimetype }`, `{ sticker }`, `{ poll }`, `{ location }`, `{ contacts }`, `{ react }`, `{ edit, text }`,
	 * `{ revoke }`, `{ forward }`, `{ text, buttons }`, `{ text, sections, buttonText }`. Media can be bytes, a file
	 * path or URL (`{ url }`) or a stream. Returns the message id.
	 */
	send = (to: string, content: MessageContent, options?: SendContentOptions): Promise<string> =>
		sendContent(this, to, content, options)

	/** Send a raw stanza (an `iq`) and wait for its answer: the escape hatch for anything not wrapped yet. */
	request = async (node: BinaryNode): Promise<BinaryNode> =>
		(await this.#live()).receiver.request(node)

	/** Send a raw stanza as-is, with no `id` added and no answer awaited (for stanzas such as `chatstate` and `ib`). */
	sendNode = async (node: BinaryNode): Promise<void> => {
		;(await this.#live()).receiver.sendNode(node)
	}

	/** Run any WhatsApp Web GraphQL (`w:mex`) query by id, e.g. the ones listed in baron-baileys-v2. */
	mex = <T = unknown>(queryId: string, variables: unknown, dataPath?: string): Promise<T> =>
		mexFor(
			async (n) => (await this.#live()).receiver.request(n),
			() => `mex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
		)<T>(queryId, variables, dataPath)

	/** Send a raw WAProto `Message` object. */
	async sendMessage(
		to: string,
		message: Record<string, unknown>,
		opts: SendOptions = {},
	): Promise<string> {
		const { sender } = await this.#live()
		return sender.sendMessage(to, message, opts)
	}

	/**
	 * Send different raw WAProto message content to admins and non-admins in a group.
	 * The participant roles are read from the group metadata.
	 */
	async sendSplitGroupMessage(
		groupJid: string,
		options: AdminSplitSendOptions = {},
	): Promise<
		{ msgId: string; admins: number; adminTargets: number; nonAdmins: number } | undefined
	> {
		const { sender } = await this.#live()
		return sender.sendSplitGroupMessage(groupJid, options)
	}

	/**
	 * Inject a message into this client's own `message` event exactly as if it had really arrived from
	 * `from` - entirely local, no network traffic, nothing sent or received for real. Ported from a known
	 * WhatsApp mod feature ("Fake real-time chat"/"Modify Chat"): type something yourself and have your
	 * own chat view show it as if the other person sent it. The result needs no special handling on your
	 * side - a genuinely received message already reads as `fromMe: false` by default (see `serialize()`),
	 * so building and emitting a normal-looking incoming message is the entire trick.
	 *
	 * It always tells the server the message arrived and was read, so the fake is indistinguishable from a
	 * real receive on the wire: the delivery receipt a real arrival sends (double tick) and then the read
	 * receipt (blue ticks / `t`). These are real `<receipt>`s to `from` for the fabricated id - they only
	 * mean anything against a target whose message id this really is (your own test account, a device you
	 * control); a peer that never sent this id ignores them. Fired detached, so the method stays synchronous.
	 *
	 * A string is wrapped the way a real client would: a plain line becomes a bare `conversation`, but a
	 * line that contains a link becomes an `extendedTextMessage` (the shape a real send with a link uses).
	 * Either way it carries a `messageContextInfo` with `deviceListMetadata`, so the stored/emitted proto
	 * matches a genuine receive rather than a bare `{ conversation }`. The id is in the incoming-message
	 * format (random uppercase hex), not our own `3EB0…` send id, and `pushName` sets the sender's display
	 * name. Pass a full content object to bypass all of this.
	 *
	 * Not for groups, same restriction the original mod enforces: a fabricated `participant` can collide
	 * with real membership-list validation if this ever gets mixed into real group state.
	 */
	simulateIncomingMessage(
		from: string,
		content: string | Record<string, unknown>,
		opts: { pushName?: string } = {},
	): DecodedMessage {
		if (isJidGroup(from)) throw new Error('simulateIncomingMessage: not for groups')
		const decoded: DecodedMessage = {
			// Real incoming ids are uppercase hex (the mobile app's `AC…`/`A5…` family), not the `3EB0…`
			// shape `generateMessageId` makes for our own sends - using that would mark the fake as self-sent.
			id: randomBytes(16).toString('hex').toUpperCase(),
			from,
			message: typeof content === 'string' ? simulatedTextContent(content) : content,
			timestamp: Math.floor(Date.now() / 1000),
			...(opts.pushName && { pushName: opts.pushName }),
		}
		this.#events.emit('message', decoded)
		// Mandatory: a real receive acks delivery and a read marks it read; mirror both so the fake behaves
		// identically on the wire (see `simulatedReceipts`).
		void this.sendSimulatedReceipts(from, decoded.id).catch((e) =>
			this.logger.event('simulate.receipt-failed', e),
		)
		return decoded
	}

	/**
	 * Send the delivery then the read receipt for a fabricated incoming message. Its own method so a test can
	 * observe which id the simulation addresses without a live connection.
	 * @internal
	 */
	async sendSimulatedReceipts(from: string, id: string): Promise<void> {
		const { receiver } = await this.#live()
		for (const n of simulatedReceipts(from, id, Math.floor(Date.now() / 1000))) receiver.sendNode(n)
	}

	/** React to a message with an emoji (empty string removes the reaction). */
	async react(key: MessageKey, emoji: string): Promise<string> {
		const { sender } = await this.#live()
		const r = msg.reaction(key, emoji)
		return sender.sendMessage(key.remoteJid, r.message, r.opts)
	}

	/** Edit the text of one of our own messages. */
	async edit(key: MessageKey, newText: string): Promise<string> {
		const { sender } = await this.#live()
		const r = msg.edit(key, newText)
		return sender.sendMessage(key.remoteJid, r.message, r.opts)
	}

	/** Delete a message for everyone. */
	async revoke(key: MessageKey): Promise<string> {
		const { sender } = await this.#live()
		const r = msg.revoke(key)
		return sender.sendMessage(key.remoteJid, r.message, r.opts)
	}

	async #getMediaConn(): Promise<media.MediaConn> {
		const { receiver } = await this.#live()
		const c = this.#mediaConn
		if (c && Date.now() - c.fetchedAt < c.ttl * 1000) return c
		return (this.#mediaConn = media.parseMediaConn(
			await receiver.request(media.mediaConnRequest()),
		))
	}

	/** Encrypt, upload and send an image / video / audio / document / sticker. `data` is bytes, a local path
	 * (`{ path }`), an `http(s)` URL (`{ url }`) or a stream (`{ stream }`); see `MediaSource`. */
	async sendMedia(
		to: string,
		type: MediaType,
		data: MediaSource,
		opts: MediaOptions & TextOptions = {},
		/** Wrap the built media message in a FutureProofMessage field (audio / lottie sticker, sticker reaction). */
		fpWrapper?: 'audioStickerMessage' | 'lottieStickerMessage' | 'associatedChildMessage',
	): Promise<string> {
		const { sender, meId } = await this.#live()
		const bytes = await toBytes(data)
		// Channels are not end-to-end encrypted: the file goes up as is and the message has no media key.
		const channel = to.endsWith('@newsletter')
		const enc = channel ? media.rawMedia(bytes) : media.encryptMedia(bytes, type)
		const uploaded = await media.uploadMedia(await this.#getMediaConn(), type, enc, fetch, channel)
		const built = media.mediaMessage(type, enc, uploaded, opts)
		if (channel) media.stripMediaKeys(built.message)
		if (opts.fields) {
			const key = Object.keys(built.message)[0]!
			built.message[key] = { ...(built.message[key] as object), ...opts.fields }
		}
		// Videos get no server-made preview: the phone uploads its own thumbnail and points the message at it.
		if (channel && type === 'video' && !uploaded.thumbnail && opts.jpegThumbnail) {
			const raw = media.rawMedia(opts.jpegThumbnail)
			const t = await media.uploadMedia(
				await this.#getMediaConn(),
				'image',
				raw,
				fetch,
				true,
				media.NEWSLETTER_THUMBNAIL_PATH,
			)
			uploaded.thumbnail = { directPath: t.directPath, sha256: raw.fileSha256 }
		}
		if (uploaded.thumbnail && (type === 'image' || type === 'video')) {
			const body = built.message[Object.keys(built.message)[0]!] as Record<string, unknown>
			body['thumbnailDirectPath'] = uploaded.thumbnail.directPath
			body['thumbnailSha256'] = uploaded.thumbnail.sha256
		}
		let message = msg.withContext(built.message, to, opts, meId)
		if (opts.association)
			message = {
				...message,
				messageContextInfo: {
					...(message['messageContextInfo'] as object | undefined),
					messageAssociation: opts.association,
				},
			}
		const field = Object.keys(message).find((k) => k !== 'messageContextInfo')!
		const authorLid = (this.#creds.me?.lid ?? '').replace(/[:.]\d+@/, '@')
		const gsSource =
			type === 'audio'
				? 'AUDIO'
				: opts.contextInfo?.['statusSourceType'] === 'MUSIC_STANDALONE'
					? 'MUSIC_STANDALONE'
					: type === 'video'
						? 'VIDEO'
						: 'IMAGE'
		const extraContext = {
			...opts.contextInfo,
			...(opts.groupStatus && {
				...extras.groupStatusContext(
					authorLid,
					gsSource,
					(opts.contextInfo?.['statusAttributions'] as unknown[] | undefined) ?? [],
				),
			}),
			...(channel && { mediaDomainInfo: { mediaKeyDomain: 'MEDIA_KEY_DOMAIN_NON_E2EE' } }),
		}
		if (Object.keys(extraContext).length) {
			const body = message[field] as Record<string, unknown>
			message = {
				...message,
				[field]: { ...body, contextInfo: { ...(body['contextInfo'] as object), ...extraContext } },
			}
		}
		const base = opts.viewOnce ? extras.viewOnce(message) : message
		let wire: Record<string, unknown> = base
		if (fpWrapper) {
			// Hoist the envelope's messageContextInfo (secret + any association) to the top level; only the
			// inner content goes inside the wrapper - WA's own audio-sticker / sticker-annotation shape.
			const { messageContextInfo, ...inner } = base as Record<string, unknown>
			wire = {
				...(messageContextInfo ? { messageContextInfo } : {}),
				[fpWrapper]: { message: inner },
			}
		}
		const gs = opts.groupStatus ? extras.groupStatus(wire) : undefined
		const q = opts.isQuestion ? extras.question(wire) : undefined
		// Channel media carries its kind on the plaintext node, not on the stanza.
		let serverId: string | undefined
		const id = await sender.sendMessage(to, gs ? gs.message : q ? q.message : wire, {
			// Group statuses go out like text: no mediatype on the enc node.
			...(!gs && { encAttrs: { mediatype: built.mediaType } }),
			extraNodes: [
				...(gs?.opts.extraNodes ?? []),
				...(q?.opts.extraNodes ?? []),
				...(opts.extraNodes ?? []),
			],
			onAck: (ack) => (serverId = ack.attrs['server_id']),
		})
		if (channel && serverId && opts.labels?.aiContent)
			await this.newsletters.labelAiContent(to, serverId)
		if (channel && serverId && opts.labels?.paidPartnership)
			await this.newsletters.labelPaidPartnership(to, serverId)
		return id
	}

	sendImage = (to: string, data: MediaSource, opts: MediaOptions & TextOptions = {}) =>
		this.sendMedia(to, 'image', data, opts)
	sendVideo = (to: string, data: MediaSource, opts: MediaOptions & TextOptions = {}) =>
		this.sendMedia(to, 'video', data, opts)
	sendAudio = (to: string, data: MediaSource, opts: MediaOptions & TextOptions = {}) =>
		this.sendMedia(to, 'audio', data, opts)
	sendDocument = (to: string, data: MediaSource, opts: MediaOptions & TextOptions = {}) =>
		this.sendMedia(to, 'document', data, opts)
	/**
	 * Sticker bytes ready to send: any image or short animation (PNG, JPEG, GIF, MP4, ...) is converted to a
	 * 512x512 sticker WebP via `ffmpeg` (a source that is already WebP passes straight through); set
	 * `stickerConvert: false` to send the bytes untouched. `stickerMetadata` is then stamped on as EXIF.
	 */
	async #stickerBytes(
		data: MediaSource,
		opts: { stickerMetadata?: StickerMetadata; stickerConvert?: StickerConvertOptions | false },
	): Promise<Uint8Array> {
		let bytes: Uint8Array = await toBytes(data)
		if (opts.stickerConvert !== false)
			bytes = await ensureStickerWebp(bytes, opts.stickerConvert ?? {})
		return opts.stickerMetadata ? addStickerMetadata(bytes, opts.stickerMetadata) : bytes
	}

	/**
	 * `data` may be any image or short animation (PNG, JPEG, GIF, MP4, ...): it is converted to a WhatsApp sticker
	 * WebP for you (needs `ffmpeg`); pass a WebP to skip conversion, or `stickerConvert: false` to force it.
	 * `stickerMetadata` embeds pack attribution (WhatsApp's own EXIF convention) so the app shows "Added by X".
	 */
	async sendSticker(
		to: string,
		data: MediaSource,
		opts: MediaOptions &
			TextOptions & {
				stickerMetadata?: StickerMetadata
				stickerConvert?: StickerConvertOptions | false
			} = {},
	): Promise<string> {
		const { stickerMetadata, stickerConvert, ...rest } = opts
		return this.sendMedia(
			to,
			'sticker',
			await this.#stickerBytes(data, { stickerMetadata, stickerConvert }),
			rest,
		)
	}

	/**
	 * Send an audio sticker: an (animated) sticker with a sound. On the wire it is a `stickerMessage` that
	 * carries the uploaded sound as its nested `audioMessage`, wrapped in `audioStickerMessage` - exactly the
	 * shape WhatsApp sends. `data.sticker` is the WebP; `data.audio` the sound (e.g. Opus/OGG).
	 */
	async sendAudioSticker(
		to: string,
		data: { sticker: MediaSource; audio: MediaSource },
		opts: MediaOptions &
			TextOptions & {
				stickerMetadata?: StickerMetadata
				stickerConvert?: StickerConvertOptions | false
				emojis?: string
				seconds?: number
			} = {},
	): Promise<string> {
		const { stickerMetadata, stickerConvert, emojis, seconds, fields, ...rest } = opts
		// Upload the sound first and build its audioMessage; it is nested inside the sticker, not sent on its own.
		const audioEnc = media.encryptMedia(await toBytes(data.audio), 'audio')
		const audioUp = await media.uploadMedia(await this.#getMediaConn(), 'audio', audioEnc, fetch)
		const audioMessage = (
			media.mediaMessage('audio', audioEnc, audioUp, { seconds }).message as Record<string, unknown>
		)['audioMessage']
		const stickerBytes = await this.#stickerBytes(data.sticker, { stickerMetadata, stickerConvert })
		return this.sendMedia(
			to,
			'sticker',
			stickerBytes,
			{
				...rest,
				fields: { audioMessage, isAnimated: true, ...(emojis ? { emojis } : {}), ...fields },
			},
			'audioStickerMessage',
		)
	}

	/**
	 * React to a message with a sticker ("sticker annotation"): the sticker is wrapped in
	 * `associatedChildMessage` and tied to `parentKey` via `messageContextInfo.messageAssociation`.
	 */
	async stickerReact(
		to: string,
		parentKey: MessageKey,
		sticker: MediaSource,
		opts: MediaOptions &
			TextOptions & {
				stickerMetadata?: StickerMetadata
				stickerConvert?: StickerConvertOptions | false
			} = {},
	): Promise<string> {
		const { stickerMetadata, stickerConvert, ...rest } = opts
		return this.sendMedia(
			to,
			'sticker',
			await this.#stickerBytes(sticker, { stickerMetadata, stickerConvert }),
			{
				...rest,
				association: {
					associationType: 'STICKER_ANNOTATION',
					parentMessageKey: {
						remoteJid: parentKey.remoteJid,
						fromMe: parentKey.fromMe ?? false,
						id: parentKey.id,
					},
				},
			},
			'associatedChildMessage',
		)
	}

	/** Send a Lottie (animated) sticker: a sticker wrapped in `lottieStickerMessage`. */
	async sendLottieSticker(
		to: string,
		data: MediaSource,
		opts: MediaOptions &
			TextOptions & {
				stickerMetadata?: StickerMetadata
				stickerConvert?: StickerConvertOptions | false
			} = {},
	): Promise<string> {
		const { stickerMetadata, stickerConvert, ...rest } = opts
		return this.sendMedia(
			to,
			'sticker',
			await this.#stickerBytes(data, { stickerMetadata, stickerConvert }),
			rest,
			'lottieStickerMessage',
		)
	}

	/**
	 * Send a `CHAT_THEME_SETTING` protocol message to a chat (group or 1:1). The stanza goes out as `media` with
	 * the `chat_theme` mediatype WhatsApp expects for a theme change.
	 */
	async #sendChatTheme(
		jid: string,
		chatThemeSetting: Record<string, unknown>,
		opts: { messageId?: string } = {},
	): Promise<string> {
		const { sender } = await this.#live()
		return sender.sendMessage(
			jid,
			{ protocolMessage: { type: 'CHAT_THEME_SETTING', chatThemeSetting } },
			{
				...(opts.messageId && { messageId: opts.messageId }),
				encAttrs: { mediatype: 'chat_theme' },
				stanzaAttrs: { type: 'media' },
			},
		)
	}

	/**
	 * Set a custom image as a chat's wallpaper (group or 1:1), via a `CHAT_THEME_SETTING` protocol message.
	 * `image` is any image source; it is encrypted and uploaded like a normal image. `dimLevel` (0..1, default 0)
	 * darkens it behind the messages. Returns the sent message id.
	 *
	 * The wallpaper image is encrypted with WhatsApp's `WhatsApp Chat Wallpaper Keys` HKDF derivation and uploaded
	 * on the `chat-wallpaper-image` media path, exactly as the app does. `hkdfLabel` (default `'Chat Wallpaper'`)
	 * overrides the label word if a future build ever changes it.
	 */
	async setChatWallpaper(
		jid: string,
		image: MediaSource,
		opts: {
			dimLevel?: number
			hkdfLabel?: string
			settingTimestampMs?: number
			messageId?: string
		} = {},
	): Promise<string> {
		const enc = media.encryptMediaWithLabel(
			await toBytes(image),
			opts.hkdfLabel ?? 'Chat Wallpaper',
		)
		const up = await media.uploadMedia(
			await this.#getMediaConn(),
			'image',
			enc,
			fetch,
			false,
			'/mms/chat-wallpaper-image',
		)
		return this.#sendChatTheme(
			jid,
			{
				settingTimestampMs: opts.settingTimestampMs ?? Date.now(),
				customImage: {
					directPath: up.directPath,
					mediaKey: enc.mediaKey,
					fileEncSha256: enc.fileEncSha256,
					fileSha256: enc.fileSha256,
					dimLevel: opts.dimLevel ?? 0,
				},
			},
			opts,
		)
	}

	/**
	 * Set a solid-colour background for a chat (group or 1:1). Colours are ARGB integers (e.g. `0xFFFF0000` for
	 * opaque red); `darkArgb` defaults to `lightArgb`. Optional doodle overlay with its own colours.
	 */
	async setChatThemeColor(
		jid: string,
		opts: {
			lightArgb: number
			darkArgb?: number
			doodle?: boolean
			doodleLightArgb?: number
			doodleDarkArgb?: number
			settingTimestampMs?: number
			messageId?: string
		},
	): Promise<string> {
		return this.#sendChatTheme(
			jid,
			{
				settingTimestampMs: opts.settingTimestampMs ?? Date.now(),
				solidColor: {
					backgroundLightArgb: opts.lightArgb,
					backgroundDarkArgb: opts.darkArgb ?? opts.lightArgb,
					isDoodleEnabled: opts.doodle ?? false,
					...(opts.doodleLightArgb !== undefined && { doodleLightArgb: opts.doodleLightArgb }),
					...(opts.doodleDarkArgb !== undefined && { doodleDarkArgb: opts.doodleDarkArgb }),
				},
			},
			opts,
		)
	}

	/**
	 * Apply one of WhatsApp's preset chat themes to a chat (group or 1:1) by its id (see `CHAT_THEME_IDS`),
	 * e.g. `'Emerald@Minimal'`.
	 */
	async setChatTheme(
		jid: string,
		colorSchemeId: ChatThemeId | (string & {}),
		opts: { settingTimestampMs?: number; messageId?: string } = {},
	): Promise<string> {
		return this.#sendChatTheme(
			jid,
			{ settingTimestampMs: opts.settingTimestampMs ?? Date.now(), colorSchemeId },
			opts,
		)
	}

	/** Clear a chat's custom theme / wallpaper, returning it to the default. */
	async clearChatTheme(
		jid: string,
		opts: { settingTimestampMs?: number; messageId?: string } = {},
	): Promise<string> {
		return this.#sendChatTheme(
			jid,
			{ settingTimestampMs: opts.settingTimestampMs ?? Date.now(), clearTheme: true },
			opts,
		)
	}

	/** Download and decrypt the media of a received message (`event.message`). */
	async downloadMedia(
		message: Record<string, unknown>,
		opts: { key?: MessageKey } = {},
	): Promise<Buffer> {
		const m = media.mediaOf(message)
		if (!m) throw new Error('message carries no downloadable media')
		const extraHosts = this.#options.additionalMediaHosts ?? []
		try {
			return await media.downloadMedia(m.ref, m.type, undefined, extraHosts)
		} catch (e) {
			// 404 / 410: the file expired on the server. With the message key the phone can upload it again.
			const text = `${(e as Error).message} ${((e as Error).cause as Error | undefined)?.message ?? ''}`
			if (!this.#autoRecover || !opts.key || !/HTTP (404|410)\b/.test(text)) throw e
			const fresh = await this.updateMediaMessage(opts.key, message)
			const again = media.mediaOf(fresh)!
			return media.downloadMedia(again.ref, again.type, undefined, extraHosts)
		}
	}
	/**
	 * Download, decrypt and validate the group history a member shared with us (`message.messageHistoryBundle` of
	 * a received message, normally handled for you and delivered as `history.group`). Rejects with a
	 * `GroupHistoryRejectedError` (`reason` says why) for a bundle that is not for us, not from a member allowed to
	 * share, or malformed; entries that fail a per-message check are left out and listed in `skipped`.
	 */
	async readGroupHistory(
		m: Pick<DecodedMessage, 'id' | 'from' | 'participant' | 'timestamp' | 'message'>,
	): Promise<GroupHistoryEvent> {
		const me = this.#creds.me
		return loadGroupHistory(
			{
				message: m.message,
				group: m.from,
				sender: m.participant ?? '',
				bundleId: m.id,
				...(m.timestamp !== undefined && { timestamp: m.timestamp }),
				me: [me?.id, me?.lid].filter((x): x is string => !!x),
			},
			{
				group: (jid) => this.groups.metadata(jid),
				download: (ref, type) =>
					media.downloadMedia(ref, type, undefined, this.#options.additionalMediaHosts ?? []),
			},
		)
	}
	/** Download a message's own thumbnail (a link preview's picture, or a media message's small preview) -
	 * independent of, and usually much smaller than, its main attachment. Most link-preview thumbnails are
	 * unencrypted. */
	async downloadThumbnail(message: Record<string, unknown>): Promise<Buffer> {
		const ref = media.thumbnailOf(message)
		if (!ref) throw new Error('message carries no thumbnail')
		return media.downloadMedia(ref, 'image', undefined, this.#options.additionalMediaHosts ?? [])
	}
	/** Look up a sticker pack's metadata and stickers by id (`stickerPackMessage.stickerPackId`). */
	fetchStickerPack = (packId: string) => media.fetchStickerPack(packId)
	/** Download one sticker from a pack returned by `fetchStickerPack`. Most packs are encrypted like any
	 * other sticker; an item with no `mediaKey` at all is treated as unencrypted, but only when a hash to
	 * verify it against is actually present - never silently, unauthenticated. */
	async downloadStickerPackItem(item: media.StickerPackItem): Promise<Buffer> {
		const hasKey = !!item.mediaKey && item.mediaKey.length === 32
		if (!hasKey && !item.fileSha256 && !item.fileEncSha256)
			throw new Error(
				'sticker pack item has no mediaKey and no hash to verify an unencrypted download',
			)
		return media.downloadMedia(
			{
				...(item.directPath && { directPath: item.directPath }),
				...(item.url && { url: item.url }),
				mediaKey: hasKey ? item.mediaKey! : new Uint8Array(0),
				...(item.fileSha256 && { fileSha256: item.fileSha256 }),
				...(item.fileEncSha256 && { fileEncSha256: item.fileEncSha256 }),
				...(!hasKey && { unencrypted: true }),
			},
			'sticker',
			undefined,
			this.#options.additionalMediaHosts ?? [],
		)
	}
	/** Delete an uploaded media blob from the server (e.g. right after a send you want to undo). Only removes
	 * the upload itself; a message that already points at it still fails to load afterwards. Pass the one
	 * `Quoted` (`{ key, message }`) a *sent* message's event already gives you as one piece (e.g. the id
	 * `sendImage` returned, paired with the content you sent) - a bare `directPath`/hash lifted out of
	 * someone *else's* received message, with an unrelated `key.fromMe: true` tacked on, must not be able to
	 * delete media that was never ours to remove; requiring the matched pair makes that far harder to do by
	 * accident than two independent parameters would. */
	async deleteMedia({ key, message }: Quoted): Promise<void> {
		if (!key.fromMe) throw new Error('can only delete media from a message we sent ourselves')
		const m = media.mediaOf(message)
		if (!m) throw new Error('message carries no deletable media')
		if (!media.isUploadableMedia(m.type))
			throw new Error('only media we uploaded ourselves can be deleted')
		if (!m.ref.directPath || !m.ref.fileEncSha256)
			throw new Error(
				'media has no directPath/fileEncSha256 to delete by (a channel post strips both)',
			)
		await media.deleteMedia(
			await this.#getMediaConn(),
			m.type,
			m.ref.directPath,
			m.ref.fileEncSha256,
		)
	}

	async #peerDataOperation(request: Record<string, unknown>, id?: string): Promise<string> {
		const { sender } = await this.#live()
		return sender.sendPeerMessage(
			{
				protocolMessage: {
					type: 'PEER_DATA_OPERATION_REQUEST_MESSAGE',
					peerDataOperationRequestMessage: request,
				},
			},
			id,
		)
	}

	/**
	 * Send a sticker pack: WebP stickers (512x512, up to 60), a WebP cover and a JPEG thumbnail. The recipient
	 * can add the whole pack to their stickers.
	 */
	async sendStickerPack(
		to: string,
		pack: {
			name: string
			publisher: string
			stickers: (Omit<StickerInput, 'data'> & { data: MediaSource })[]
			/** WebP cover (the pack's tray icon). */
			cover: MediaSource
			/** JPEG preview shown in the chat. */
			thumbnail: MediaSource
			packId?: string
			description?: string
			caption?: string
		},
	): Promise<string> {
		const { sender } = await this.#live()
		const packId = pack.packId ?? newPackId()
		const [stickers, cover, thumbnail] = await Promise.all([
			Promise.all(pack.stickers.map(async (s) => ({ ...s, data: await toBytes(s.data) }))),
			toBytes(pack.cover),
			toBytes(pack.thumbnail),
		])
		const zip = createStickerPackZip(packId, stickers, cover)
		const mediaKey = randomBytes(32)
		const encZip = media.encryptMedia(zip.zip, 'sticker-pack', mediaKey)
		const encThumb = media.encryptMedia(thumbnail, 'sticker-pack-thumbnail', mediaKey)
		const conn = await this.#getMediaConn()
		const [zipUp, thumbUp] = await Promise.all([
			media.uploadMedia(conn, 'document', encZip, fetch, false, '/mms/sticker-pack'),
			media.uploadMedia(conn, 'document', encThumb, fetch, false, '/mms/thumbnail-sticker-pack'),
		])
		return sender.sendMessage(to, {
			stickerPackMessage: {
				stickerPackId: packId,
				name: pack.name,
				publisher: pack.publisher,
				stickers: zip.stickers,
				fileLength: encZip.fileLength,
				fileSha256: encZip.fileSha256,
				fileEncSha256: encZip.fileEncSha256,
				mediaKey,
				directPath: zipUp.directPath,
				mediaKeyTimestamp: Math.floor(Date.now() / 1000),
				...(pack.caption !== undefined && { caption: pack.caption }),
				...(pack.description !== undefined && { packDescription: pack.description }),
				thumbnailDirectPath: thumbUp.directPath,
				thumbnailSha256: encThumb.fileSha256,
				thumbnailEncSha256: encThumb.fileEncSha256,
				stickerPackSize: zip.zip.length,
				trayIconFileName: zip.trayIconFileName,
			},
		})
	}

	/**
	 * Send an event card (invitation with name, time, place and an optional call link) to a chat or group.
	 * Guests answer it; their answers arrive as messages with an `eventResponse` field.
	 */
	async sendEvent(to: string, o: EventOptions): Promise<string> {
		const { sender } = await this.#live()
		return sender.sendMessage(to, eventMessage(o))
	}

	/**
	 * Edit an event card's details. `key` is the card's key and `creator` who sent it (the card must have been
	 * received here, because its secret is needed). The delivery stanza for this needs `type="event"`, `edit="1"`
	 * and a `<meta event_type="edit"/>` child - omitting any of them is accepted by the server but the WhatsApp
	 * app silently ignores the edit. The sender derives all three from the `EVENT_EDIT` envelope itself, on the
	 * first send and on a retry resend alike.
	 */
	async editEvent(key: MessageKey, creator: string, o: EventOptions): Promise<string> {
		const { sender, receiver } = await this.#live()
		const secret = receiver.secretOf(key.id)
		if (!secret)
			throw new Error('the secret of this event is unknown (the card was not received here)')
		const me = this.#creds.me?.id
		if (!me) throw new Error('not paired')
		const strip = (j: string) => j.replace(/:\d+@/, '@')
		const { messageContextInfo: _secret, ...inner } = eventMessage(o)
		void _secret
		return sender.sendMessage(
			key.remoteJid,
			secretEncryptedMessage('EVENT_EDIT', key, inner, {
				parentSenderJid: strip(creator),
				modifierJid: strip(
					creator.endsWith('@lid') && this.#creds.me?.lid ? this.#creds.me.lid : me,
				),
				secret,
			}),
		)
	}

	/**
	 * Comment on a post in a Community Announcement Group (an announcement under a community). `parent` is the post's
	 * key; it must have been received here (its secret is needed). Comments arrive as `addon` on the message.
	 */
	async sendComment(parent: MessageKey, text: string): Promise<string> {
		const { sender, receiver } = await this.#live()
		const secret = receiver.secretOf(parent.id)
		if (!secret) throw new Error('the secret of this post is unknown (it was not received here)')
		const me = this.#creds.me
		if (!me) throw new Error('not paired')
		const strip = (j: string) => j.replace(/:\d+@/, '@')
		const author = parent.participant ?? (parent.fromMe ? me.id : parent.remoteJid)
		return sender.sendMessage(
			parent.remoteJid,
			commentMessage(parent, text, {
				parentSenderJid: strip(author),
				modifierJid: strip(me.lid ?? me.id),
				secret,
			}),
		)
	}

	/**
	 * Answer an event card: going, not going or maybe. `key` is the card's key and `creator` who sent it
	 * (the card must have been seen by this client, because its secret is needed).
	 */
	async respondToEvent(
		key: MessageKey,
		creator: string,
		response: EventResponseType,
		extraGuestCount?: number,
	): Promise<string> {
		const { sender, receiver } = await this.#live()
		const secret = receiver.secretOf(key.id)
		if (!secret)
			throw new Error('the secret of this event is unknown (the card was not received here)')
		const me = this.#creds.me?.id
		if (!me) throw new Error('not paired')
		const strip = (j: string) => j.replace(/:\d+@/, '@')
		return sender.sendMessage(
			key.remoteJid,
			eventResponse(
				key,
				{ response, ...(extraGuestCount !== undefined && { extraGuestCount }) },
				{
					eventMsgId: key.id,
					eventCreatorJid: strip(creator),
					responderJid: strip(
						creator.endsWith('@lid') && this.#creds.me?.lid ? this.#creds.me.lid : me,
					),
					secret,
				},
			),
			{ encAttrs: { 'decrypt-fail': 'hide' } },
		)
	}

	/**
	 * Ask the phone for older messages of a chat, starting before `oldest` (the oldest message you have).
	 * The answer arrives as a `history` event.
	 */
	fetchMessageHistory = (count: number, oldest: MessageKey, oldestTimestampMs: number) =>
		this.#peerDataOperation({
			peerDataOperationRequestType: 'HISTORY_SYNC_ON_DEMAND',
			historySyncOnDemandRequest: {
				chatJid: oldest.remoteJid,
				oldestMsgFromMe: !!oldest.fromMe,
				oldestMsgId: oldest.id,
				oldestMsgTimestampMs: oldestTimestampMs,
				onDemandMsgCount: count,
			},
		})

	/**
	 * Ask the phone for a full history sync (as after linking), optionally bounded to a time window:
	 * `fromTimestamp` (unix seconds) and/or `durationDays`; leave both out (or 0) to let the phone decide.
	 * Resolves with the request id, which the phone's answer echoes in `history.full-sync-response`
	 * (`responseCode`); pass your own `requestId` to know it before sending, as the answer can beat this
	 * promise. The history itself arrives as ordinary `history` chunks if the phone agrees.
	 */
	async requestFullHistorySync(opts: FullHistorySyncOptions = {}): Promise<string> {
		const { requestId } = opts
		if (requestId !== undefined && !requestId) throw new Error('requestId must not be empty')
		// Build (and so validate) before touching the connection, with a placeholder id for the check.
		fullHistorySyncRequest(requestId ?? '', {}, opts)
		const { meId } = await this.#live()
		const id = requestId ?? generateMessageId(meId)
		return this.#peerDataOperation(
			fullHistorySyncRequest(id, historySyncConfigOf(this.#config), opts),
			id,
		)
	}

	/**
	 * Ask the phone to send a message again that arrived undecryptable ("Waiting for this message").
	 * The answer arrives as a `message.resent` event.
	 */
	requestPlaceholderResend = (key: MessageKey) =>
		this.#peerDataOperation({
			peerDataOperationRequestType: 'PLACEHOLDER_MESSAGE_RESEND',
			placeholderMessageResendRequest: [{ messageKey: key }],
		})

	/**
	 * Ask the phone that sent a media message to upload it again (the file expired on WhatsApp's servers).
	 * Returns the message with the new `directPath`, ready for `downloadMedia`. Its media is marked as
	 * re-uploaded, so the original `fileEncSha256` (which describes the expired upload) is no longer enforced;
	 * the media-key MAC and `fileSha256` still are.
	 */
	async updateMediaMessage(
		key: MessageKey,
		message: Record<string, unknown>,
		timeoutMs = 30_000,
	): Promise<Record<string, unknown>> {
		const m = media.mediaOf(message)
		if (!m) throw new Error('message carries no media')
		const me = this.#creds.me
		if (!me) throw new Error('not paired')
		const ownUsers = new Set(
			[me.id, me.lid].filter((x): x is string => !!x).map((x) => x.split(/[:@]/)[0]!),
		)
		// Only an answer from the server or from our own account counts, about this very message, and a result
		// only counts when it decrypts with this message's media key: anything else is ignored, not trusted.
		const answer = new Promise<MediaRetryResult>((resolve, reject) => {
			const timer = setTimeout(() => (off(), reject(new Error('media retry timed out'))), timeoutMs)
			const off = this.on('notification', ({ type, node }) => {
				if (type !== 'mediaretry' || node.attrs['id'] !== key.id) return
				const from = node.attrs['from'] ?? ''
				if (from !== 's.whatsapp.net' && !ownUsers.has(from.split(/[:@]/)[0]!)) return
				const ev = decodeMediaRetryNode(node)
				if (
					!ev ||
					ev.key.remoteJid !== key.remoteJid ||
					!!ev.key.fromMe !== !!key.fromMe ||
					(ev.key.participant ?? '') !== (key.participant ?? '')
				)
					return
				if (ev.error) {
					clearTimeout(timer)
					off()
					reject(new Error(`media re-upload failed (${ev.error.code})`))
					return
				}
				if (!ev.media) return
				try {
					const r = decryptMediaRetry(ev.media, m.ref.mediaKey, key.id)
					clearTimeout(timer)
					off()
					resolve(r)
				} catch {
					/* not encrypted with this media key: not ours, keep waiting */
				}
			})
		})
		answer.catch(() => undefined)
		await this.#q(mediaRetryRequest(key, m.ref.mediaKey, me.lid ?? me.id))
		const r = await answer
		if (r.result !== 'SUCCESS' || !r.directPath)
			throw new Error(`media re-upload failed on the phone (${r.result})`)
		const fresh = media.markReuploaded(
			message,
			r.directPath,
			`https://${media.MEDIA_HOST}${r.directPath}`,
		)
		if (!fresh) throw new Error('message carries no media')
		return fresh
	}

	/** Mark messages as read (`read-self` keeps read receipts private). */
	async markRead(keys: MessageKey[], type: ReceiptType = 'read'): Promise<void> {
		const { receiver } = await this.#live()
		for (const node of msg.buildReceipts(keys, type, Math.floor(Date.now() / 1000)))
			receiver.sendNode(node)
	}

	/** Show "typing…" / "recording…" / stop in a chat. */
	async sendChatState(to: string, state: ChatState): Promise<void> {
		const { receiver, meId } = await this.#live()
		const me = to.endsWith('@lid') && this.#creds.me?.lid ? this.#creds.me.lid : meId
		receiver.sendNode(msg.chatState(me, to, state))
	}

	/** Go online/offline. Needs the account's display name (`setName`). */
	async sendPresence(type: 'available' | 'unavailable'): Promise<void> {
		const { receiver } = await this.#live()
		const name = this.#creds.me?.name
		if (!name) throw new Error('set a display name first: client.setName(...)')
		// WhatsApp Web, whatsapp-rust and Baileys announce the session before going online; without it the
		// server seems not to treat the device as active (typing indicators do not reach the other side).
		if (type === 'available') receiver.sendNode(msg.unifiedSession(this.serverTime()))
		receiver.sendNode(msg.presence(name, type))
	}

	/** Resolve once the phone has shared the app-state keys (needed for chat actions); false on timeout. */
	async waitForAppState(timeoutMs = 30_000): Promise<boolean> {
		const t0 = Date.now()
		while (Date.now() - t0 < timeoutMs) {
			if ((this.#appState?.keyCount ?? 0) > 0) return true
			await new Promise((r) => setTimeout(r, 500))
		}
		return false
	}

	/**
	 * Fetch the app-state collections again (chats, contacts, settings synced from the phone). With `fromScratch`
	 * the local copy is dropped first and the full state is downloaded; use it when chat actions stop sticking.
	 */
	async resyncAppState(
		collections?: readonly string[],
		o: { fromScratch?: boolean } = {},
	): Promise<void> {
		if (!this.#appState) throw new Error('not connected')
		if (o.fromScratch) this.#appState.reset(collections)
		await this.#appState.sync(collections)
	}

	/**
	 * Set the cover photo of a business profile: uploads the JPEG (unencrypted, to the profile-picture service) and
	 * points the profile at it. Returns the photo's id, which \`business.removeCoverPhoto\` takes.
	 */
	async setBusinessCoverPhoto(jpeg: Uint8Array): Promise<string> {
		const raw = media.rawMedia(jpeg)
		const conn = await this.#getMediaConn()
		const token = media.uploadToken(raw.fileSha256)
		let last: unknown
		for (const host of conn.hosts) {
			try {
				const res = await fetch(
					`https://${host}/pps/biz-cover-photo/${token}?auth=${encodeURIComponent(conn.auth)}&token=${token}`,
					{
						method: 'POST',
						headers: {
							'Content-Type': 'application/octet-stream',
							Origin: 'https://web.whatsapp.com',
						},
						body: new Uint8Array(raw.encrypted),
					},
				)
				const j = (await res.json().catch(() => undefined)) as
					{ fbid?: string | number; meta_hmac?: string; ts?: number | string } | undefined
				if (res.ok && j?.fbid !== undefined && j.meta_hmac && j.ts !== undefined) {
					const id = String(j.fbid)
					await this.business.setCoverPhoto({ id, token: j.meta_hmac, timestamp: Number(j.ts) })
					return id
				}
				last = new Error(`cover photo upload to ${host} failed (HTTP ${res.status})`)
			} catch (e) {
				last = e
			}
		}
		throw new Error('cover photo upload failed on all hosts', { cause: last })
	}

	/**
	 * Make a new signed pre-key and tell the server (WhatsApp Web does this about every four weeks, and so does
	 * this client after connecting). The old key stays on disk, so messages already on the way still decrypt.
	 * Returns the new key id.
	 */
	rotateSignedPreKey(): Promise<number> {
		// One rotation at a time: two overlapping ones would pick the same id and overwrite each other's key.
		this.#rotating ??= this.#rotateSignedPreKey().finally(() => (this.#rotating = undefined))
		return this.#rotating
	}

	async #rotateSignedPreKey(): Promise<number> {
		const { receiver } = await this.#live()
		const storage = this.#signalStorage
		if (!storage) throw new Error('not connected')
		const creds = this.#creds
		// The next id nobody holds a key for (ids wrap at 24 bits; an id that still has a record is skipped).
		let id = creds.signedPreKey.keyId
		for (let tries = 0; ; tries++) {
			id = id >= 0xffffff ? 1 : id + 1
			if (!(await storage.loadSignedPreKey(id))) break
			if (tries > 100) throw new Error('no free signed pre-key id')
		}
		const spk = newSignedPreKey(creds.signedIdentityKey.privateKey, id)
		await storage.storeSignedPreKey(id, spk.record)
		await receiver.request(rotateSignedPreKeyNode(id, spk.publicKey, spk.signature))
		const chain = [creds.signedPreKey.keyId, ...(creds.retiredSignedPreKeys ?? [])]
		creds.signedPreKey = {
			keyId: id,
			record: spk.record,
			publicKey: spk.publicKey,
			signature: spk.signature,
		}
		creds.signedPreKeyAt = Date.now()
		creds.retiredSignedPreKeys = chain.slice(0, SIGNED_PRE_KEY_RETENTION - 1)
		saveAuthCreds(this.#credsPath, creds)
		// The keys that fell out of the window: their private keys are destroyed now.
		for (const stale of chain.slice(SIGNED_PRE_KEY_RETENTION - 1))
			await storage.removeSignedPreKey(stale)
		return id
	}

	/** Server-side information: experiment flags, reachout timelock, the new-chat limit, passive mode. */
	readonly server: ServerInfo = new ServerInfo(
		(n) => this.#q(n),
		(queryId, variables, dataPath) => this.#mexCall(queryId, variables, dataPath),
	)

	/** The server's clock in unix seconds (our clock corrected by the offset seen at login). */
	serverTime = (): number => Math.floor((Date.now() + this.#serverOffsetMs) / 1000)

	/** The AI bots WhatsApp offers this account (Meta AI and others), by section. */
	listBots = async (): Promise<BotDirectory> => listBots((n) => this.#q(n))
	/** One bot's own profile: name/description/category, suggested prompts and slash commands (`BotEntry.personaId`). */
	async fetchBotProfile(jid: string, personaId: string): Promise<BotProfile | undefined> {
		return fetchBotProfile(this.#q, await this.#sid(), jid, personaId)
	}

	/** Group management: `client.groups.create(...)`, `.updateParticipants(...)`, `.metadata(...)`, ... */
	readonly groups: Groups = new Groups(
		async (node) => (await this.#live()).receiver.request(node),
		(queryId, variables, dataPath) => this.#mexCall(queryId, variables, dataPath),
	)

	async #push(p: act.PlannedMutation): Promise<void> {
		await this.#live()
		if (!this.#appState) throw new Error('not connected')
		await this.#appState.push(p.collection, [act.toOutgoing(p)])
	}

	/** Several planned mutations of one collection in a single app-state patch. */
	async #pushAll(ps: act.PlannedMutation[]): Promise<void> {
		const first = ps[0]
		if (!first) return
		if (ps.some((p) => p.collection !== first.collection))
			throw new Error('one app-state patch cannot span several collections')
		await this.#live()
		if (!this.#appState) throw new Error('not connected')
		await this.#appState.push(first.collection, ps.map(act.toOutgoing))
	}

	/** Archive / unarchive a chat on all devices. */
	archiveChat = (jid: string, archived = true, last?: RangeMessage[]) =>
		this.#push(act.archive(jid, archived, last))
	/** Mute until the given unix-millisecond time (`-1` = forever), or `null` to unmute. */
	muteChat = (jid: string, untilMs: number | null) => this.#push(act.mute(jid, untilMs))
	pinChat = (jid: string, pinned = true) => this.#push(act.pin(jid, pinned))
	/** Lock a chat behind the phone's screen lock (or unlock it). */
	lockChat = (jid: string, locked = true) => this.#push(act.lockChat(jid, locked))
	/** The list of favourite chats: pass every JID that should be a favourite (an empty list clears it). */
	setFavorites = (jids: string[]) => this.#push(act.favorites(jids))
	/** Hide a contact's statuses (or show them again). */
	muteContactStatus = (jid: string, muted = true) => this.#push(act.muteStatus(jid, muted))
	/** Business quick replies ("/shortcut"): create or change one, or delete it with the timestamp it was made with. */
	setQuickReply = (q: Parameters<typeof act.quickReply>[0]) => this.#push(act.quickReply(q))
	/** Order of the labels in the list (numeric label ids). */
	reorderLabels = (ids: number[]) => this.#push(act.reorderLabels(ids))
	/** Settings of the whole account kept in app state: previews off, relay all calls, private processing. */
	setLinkPreviewsDisabled = (disabled = true) => this.#push(act.disableLinkPreviews(disabled))
	setRelayAllCalls = (enabled = true) => this.#push(act.relayAllCalls(enabled))
	setPrivateProcessing = (enabled = true) => this.#push(act.privateProcessing(enabled))
	/** Mark a chat read / unread on all devices. */
	markChatRead = (jid: string, read = true, last?: RangeMessage[]) =>
		this.#push(act.markRead(jid, read, last))
	starMessage = (key: MessageKey, starred = true) => this.#push(act.star(key, starred))
	deleteChat = (jid: string, last?: RangeMessage[]) => this.#push(act.deleteChat(jid, last))
	clearChat = (jid: string, last?: RangeMessage[]) => this.#push(act.clearChat(jid, last))
	deleteMessageForMe = (key: MessageKey, timestamp: number, deleteMedia = false) =>
		this.#push(act.deleteMessageForMe(key, timestamp, deleteMedia))
	/** Save a contact in the phone's address book, or remove it with `null`. */
	saveContact = (jid: string, c: { fullName?: string; firstName?: string } | null) =>
		this.#push(act.contact(jid, c))
	/**
	 * Change the account's display name (push name): announces it to the server right away
	 * (`<presence name="...">`, as WA Web's `WAWebPushNameBridge` does), syncs it to app state so other
	 * devices see it too, and remembers it locally for presence stanzas this client builds afterward.
	 */
	async updateProfileName(name: string): Promise<void> {
		const { receiver } = await this.#live()
		receiver.sendNode({ tag: 'presence', attrs: { name } })
		await this.#push(act.pushName(name))
		this.setName(name)
	}
	addLabel = (l: act.LabelEdit) => this.#push(act.addLabel(l))
	/** Create a custom chat list (a filter pill in the chat list). `id` is the account-wide upsert key. */
	customChatList = (id: string, name: string, extra?: Parameters<typeof act.customChatList>[2]) =>
		this.#push(act.customChatList(id, name, extra))
	labelChat = (jid: string, labelId: string, labeled = true) =>
		this.#push(act.labelChat(jid, labelId, labeled))
	/**
	 * Tie several chats to labels (or take them off) in ONE app-state patch, instead of one patch per chat.
	 * Two changes for the same chat and label are rejected before anything is sent. If the connection drops
	 * mid-send the patch may or may not have reached the phone: read `getChatLabels()` back (after a
	 * `resyncAppState(['regular'])`) before retrying.
	 */
	labelChats = async (changes: readonly act.ChatLabelChange[]): Promise<void> =>
		this.#pushAll(act.labelChats(changes))
	/**
	 * The custom chat labels and which chats carry them, as last synced from the phone. Persisted next to the
	 * app-state collection, so it survives restarts. Check `syncState` first: `uninitialized` means no
	 * trustworthy copy exists yet (call `rebuildChatLabels()`), `partial` that a rebuild did not finish or the
	 * collection failed its integrity check, `synced` that the lists are current. Needs a live connection,
	 * like the other app-state calls.
	 */
	getChatLabels(): ChatLabelsView {
		if (!this.#appState) throw new Error('not connected')
		return this.#appState.labels()
	}
	/** Download the `regular` app-state collection from scratch and return the rebuilt chat labels. */
	async rebuildChatLabels(): Promise<ChatLabelsView> {
		await this.resyncAppState(['regular'], { fromScratch: true })
		return this.getChatLabels()
	}
	labelMessage = (jid: string, labelId: string, messageId: string, labeled = true) =>
		this.#push(act.labelMessage(jid, labelId, messageId, labeled))
	/** Default disappearing-messages timer for a 1:1 chat, in seconds (0 = off). */
	setChatEphemeral = (jid: string, seconds: number) => this.#push(act.chatEphemeral(jid, seconds))

	/** Communities: create, link sub-groups, deactivate (members/settings: use `groups` with the community JID). */
	readonly communities: Communities = new Communities(
		async (node) => (await this.#live()).receiver.request(node),
		(queryId, variables, dataPath) => this.#mexCall(queryId, variables, dataPath),
		this.groups,
	)

	/** Channels: `client.newsletters.metadata('invite', code)`, `.follow(jid)`, ... (posting: `sendText(jid, ...)`). */
	readonly newsletters: Newsletters = new Newsletters(
		(queryId, variables, dataPath) =>
			mexFor(
				async (n) => (await this.#live()).receiver.request(n),
				() => `mex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
			)(queryId, variables, dataPath),
		async (n) => (await this.#live()).receiver.request(n),
		() => `nl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
	)

	/** Usernames: `client.usernames.check('name')`, `.set(...)`, `.mine()`. */
	readonly usernames: Usernames = new Usernames((queryId, variables, dataPath) =>
		mexFor(
			async (n) => (await this.#live()).receiver.request(n),
			() => `mex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
		)(queryId, variables, dataPath),
	)

	#mexCall: MexFn = (queryId, variables, dataPath) =>
		mexFor(
			async (n) => (await this.#live()).receiver.request(n),
			() => `mex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
		)(queryId, variables, dataPath)

	/** The account: `client.account.trustedDevices()`, `.removeDevice(jid)`, linked profiles. See also `logout()`. */
	readonly account: Account = new Account(
		(n) => this.#q(n),
		(queryId, variables, dataPath) => this.#mexCall(queryId, variables, dataPath),
	)

	/** More privacy: settings by feature, allow / block lists, text status, who is online, reminders, push settings. */
	readonly privacy: Privacy = new Privacy(
		(n) => this.#q(n),
		(queryId, variables, dataPath) => this.#mexCall(queryId, variables, dataPath),
	)

	/** Run a business: products, catalog and collections, broadcast lists and their quota. */
	readonly business: Business = new Business(
		(n) => this.#q(n),
		(queryId, variables, dataPath) => this.#mexCall(queryId, variables, dataPath),
	)

	/** Calendar events (Termine): create, list, update, RSVP, invite, invite link. Uses WhatsApp's HTTP GraphQL. */
	readonly #www = new WwwClient((queryId, variables, dataPath) =>
		this.#mexCall(queryId, variables, dataPath),
	)
	readonly calendar: Events = new Events(this.#www)

	#q = async (node: BinaryNode) => (await this.#live()).receiver.request(node)
	#sid = async () => (await this.#live()).receiver.nextId()

	/** Which phone numbers are registered on WhatsApp? */
	async onWhatsApp(...numbers: string[]) {
		return contacts.onWhatsApp(this.#q, await this.#sid(), numbers)
	}
	/** Look up an account by username (`@name`). */
	async findUserByUsername(username: string, pin?: string) {
		return contacts.findUserByUsername(this.#q, await this.#sid(), username, pin)
	}
	/** Profile "About" text of users. */
	async fetchStatus(...jids: string[]) {
		return contacts.fetchStatus(this.#q, await this.#sid(), jids)
	}
	/** Resolve a `wa.me/message/<code>` "click to chat" link to the business account and pre-filled text it opens. */
	resolveBusinessMessageLink = (link: string) => contacts.resolveBusinessMessageLink(this.#q, link)
	/** Resolve a `wa.me/qr/<code>` contact-share link to the account it points at. */
	resolveContactQRLink = (link: string) => contacts.resolveContactQRLink(this.#q, link)
	/** Our own `wa.me/qr/<code>` contact-share link; `revoke: true` issues a fresh one. */
	getContactQRLink = (revoke = false) => contacts.getContactQRLink(this.#q, revoke)
	/** The usernames some contacts have set. */
	async contactUsernames(...jids: string[]) {
		return contacts.contactUsernames(this.#q, await this.#sid(), jids)
	}
	/** LIDs for phone-number JIDs. */
	async lidsFor(...jids: string[]) {
		return contacts.lidsFor(this.#q, await this.#sid(), jids)
	}

	/**
	 * The 60-digit numeric security code WhatsApp Web shows for comparing your and `peerJid`'s complete
	 * identity-key sets out of band (the idea behind Signal's safety number): read the same digits off both
	 * devices and compare them by some channel other than this connection to catch a swapped identity
	 * independently of the server - a check `assertSessions`'s own ADV verification cannot make, since that
	 * trusts the server's signed chain in the first place. `version` (`V4`, LID-based, by default; `V3` is
	 * phone-number based) must match on both ends or the digits never agree. `peerJid` must be given in its
	 * phone-number form (LID resolution for the other side is looked up here). A point-in-time snapshot: wrong
	 * again once either side's identity or device list changes - recompute rather than cache it for long.
	 */
	async securityCode(peerJid: string, version: SecurityCodeVersion = 'V4'): Promise<string> {
		const { sender } = await this.#live()
		const storage = this.#signalStorage
		if (!storage) throw new Error('not connected')
		const creds = this.#creds
		if (!creds.me) throw new Error('not paired')
		if (peerJid.endsWith('@lid'))
			throw new Error('securityCode needs the phone-number form of peerJid')
		const meUser = creds.me.id.replace(/:\d+@.*/, '')
		const peerUser = peerJid.replace(/:\d+@.*/, '').replace(/@.*/, '')
		const ownBare = `${meUser}@s.whatsapp.net`
		const peerBare = `${peerUser}@s.whatsapp.net`
		const devices = await sender.getDevices([ownBare, peerBare])
		const ownOthers = devices.filter((d) => d.user === meUser)
		const peerDevices = devices.filter((d) => d.user === peerUser)
		if (!peerDevices.length) throw new Error(`no devices found for ${peerJid}`)
		const toEstablish = [...ownOthers, ...peerDevices].map((d) => d.jid)
		if (toEstablish.length) await sender.assertSessions(toEstablish)
		const identityOf = async (jid: string): Promise<Uint8Array> => {
			const a = sender.addr(jid)
			const key = await storage.loadIdentity(a.name, a.device)
			if (!key) throw new Error(`identity key for ${jid} is unavailable`)
			return key
		}
		const ownKeys = [
			creds.signedIdentityKey.publicKey,
			...(await Promise.all(ownOthers.map((d) => identityOf(d.jid)))),
		]
		const peerKeys = await Promise.all(peerDevices.map((d) => identityOf(d.jid)))
		let localUser = meUser
		let remoteUser = peerUser
		if (version === 'V4') {
			if (!creds.me.lid) throw new Error('own LID is unavailable')
			localUser = creds.me.lid.replace(/:\d+@.*/, '')
			const found = (await this.lidsFor(peerBare)).find((x) => x.pn === peerBare)
			if (!found) throw new Error(`no LID known for ${peerJid}`)
			remoteUser = found.lid.replace(/@.*/, '')
		}
		return numericSecurityCode(version, localUser, ownKeys, remoteUser, peerKeys)
	}
	profilePictureUrl = (jid: string, type: 'preview' | 'image' = 'preview') =>
		contacts.profilePictureUrl(this.#q, jid, type)
	/** Set our own "About" text, and optionally an emoji/an expiry newer clients show above it. */
	updateProfileStatus = (text: string, o?: contacts.StatusOptions) =>
		contacts.updateStatus(this.#q, text, o, this.mex)
	fetchBlocklist = () => contacts.fetchBlocklist(this.#q)
	/** Block a contact; `entryPoint` / `reason` are what the app reports with it (see `contacts.BlockOptions`). */
	async blockUser(jid: string, o: contacts.BlockOptions = {}): Promise<void> {
		return contacts.updateBlockStatus(this.#q, jid, 'block', await this.#withLid(jid, o))
	}
	async unblockUser(jid: string): Promise<void> {
		return contacts.updateBlockStatus(this.#q, jid, 'unblock', await this.#withLid(jid, {}))
	}
	async #withLid(jid: string, o: contacts.BlockOptions): Promise<contacts.BlockOptions> {
		if (o.lid || jid.endsWith('@lid')) return o
		const found = await this.lidsFor(jid).catch(() => [])
		const lid = found.find((x) => x.pn === jid)?.lid
		return lid ? { ...o, lid } : o
	}
	fetchPrivacySettings = () => contacts.fetchPrivacySettings(this.#q)
	updatePrivacy = (name: contacts.PrivacyCategory, value: contacts.PrivacyValue) =>
		contacts.updatePrivacy(this.#q, name, value)

	/** Post a text status/story visible to `recipients` (the audience must be given explicitly). */
	async sendStatusText(
		text: string,
		recipients: string[],
		privacy: 'contacts' | 'allowlist' | 'denylist' = 'contacts',
	): Promise<string> {
		const { sender } = await this.#live()
		return sender.sendMessage('status@broadcast', msg.textMessage(text), {
			statusRecipients: recipients,
			statusPrivacy: privacy,
		})
	}

	/** Public business profile of an account (null if it is not a business). */
	getBusinessProfile = (jid: string) => business.getBusinessProfile(this.#q, jid)
	/** Edit our own business profile (WhatsApp Business accounts only). */
	updateBusinessProfile = (u: business.BusinessProfileUpdate) =>
		business.updateBusinessProfile(this.#q, u)
	getCatalog = (jid?: string, limit = 10, cursor?: string) =>
		business.getCatalog(
			this.#q,
			jid ?? this.#creds.me?.id.replace(/:\d+@/, '@') ?? '',
			limit,
			cursor,
		)
	getCollections = (jid?: string, limit = 51) =>
		business.getCollections(this.#q, jid ?? this.#creds.me?.id.replace(/:\d+@/, '@') ?? '', limit)
	/**
	 * Read a placed order's line items and totals. `jid`/`orderId`/`token` come from the `orderMessage` the
	 * customer's "Review and pay" tap sent (`.sellerJid`/`.orderId`/`.token`).
	 */
	getOrder = (jid: string, orderId: string, token: string) =>
		business.getOrder(this.mex, jid, orderId, token)

	/** Buttons / list message (native flow). Build buttons with `quickReply`, `urlButton`, `singleSelect`, ... from the package. */
	async sendInteractive(to: string, o: interactiveMsg.InteractiveOptions): Promise<string> {
		const { sender } = await this.#live()
		const m = interactiveMsg.interactive(o)
		return sender.sendMessage(to, m.message, m.opts)
	}

	/** Who may see our statuses (the "Status privacy" screen). */
	setStatusPrivacy = (audience: act.StatusAudience, jids: string[] = []) =>
		this.#push(act.statusPrivacy(audience, jids))
	/** Read the current "Status privacy" lists back from the server. */
	fetchStatusPrivacy = () => contacts.fetchStatusPrivacy(this.#q)

	/** Group permission "Add other members": everyone or only admins. */
	setGroupMemberAddMode = (jid: string, mode: 'admin_add' | 'all_member_add') =>
		this.groups.setMemberAddMode(jid, mode)
	/** Group permission "Send message history" (members may send past messages to new members). */
	setGroupShareHistory = (jid: string, mode: 'all_member_share' | 'admin_share') =>
		setGroupProperty(this.mex, jid, 'member_share_group_history_mode', mode.toUpperCase())
	/**
	 * Whether a new/non-admin member of a group can see messages sent before they joined
	 * (`group_history_toggle` app-state action; distinct from {@link setGroupShareHistory}, which says who
	 * may send that history once this is on). Needs a live connection, like the other app-state calls.
	 */
	setGroupHistoryEnabled = (jid: string, enabled = true) =>
		this.#push(act.groupHistoryToggle(jid, enabled))
	/** Our "member tag" in a group (shown next to the name; empty string removes it). */
	async setMemberLabel(groupJid: string, label: string): Promise<string> {
		const { sender } = await this.#live()
		return sender.sendMessage(groupJid, memberLabelMessage(label), {
			extraNodes: [{ tag: 'meta', attrs: { tag_reason: 'user_update', appdata: 'member_tag' } }],
		})
	}

	/** Send a poll (2-12 options). Votes arrive encrypted as `pollUpdateMessage`. */
	/** Resolve with the next received message for which `match` is true, or `undefined` after `timeoutMs`. */
	waitForMessage(
		match: (m: DecodedMessage) => boolean = () => true,
		timeoutMs = 30_000,
	): Promise<DecodedMessage | undefined> {
		return new Promise((resolve) => {
			const timer = setTimeout(() => (off(), resolve(undefined)), timeoutMs)
			const off = this.on('message', (m) => {
				if (!match(m)) return
				clearTimeout(timer)
				off()
				resolve(m)
			})
		})
	}

	/** Pin a message in its chat for `seconds` (default 24 hours; 7 days = 604800, 30 days = 2592000). */
	async pinMessage(key: MessageKey, seconds = 86_400): Promise<string> {
		return this.sendMessage(
			key.remoteJid,
			{
				pinInChatMessage: { key, type: 'PIN_FOR_ALL', senderTimestampMs: Date.now() },
				messageContextInfo: {
					messageSecret: randomBytes(32),
					messageAddOnDurationInSecs: seconds,
					messageAddOnExpiryType: 'STATIC',
				},
			},
			{ encAttrs: { 'decrypt-fail': 'hide' }, stanzaAttrs: { edit: '2' } },
		)
	}

	async unpinMessage(key: MessageKey): Promise<string> {
		return this.sendMessage(
			key.remoteJid,
			{
				pinInChatMessage: { key, type: 'UNPIN_FOR_ALL', senderTimestampMs: Date.now() },
				messageContextInfo: {
					messageSecret: randomBytes(32),
					messageAddOnDurationInSecs: 0,
					messageAddOnExpiryType: 'STATIC',
				},
			},
			{ encAttrs: { 'decrypt-fail': 'hide' }, stanzaAttrs: { edit: '2' } },
		)
	}

	/**
	 * Send an album: two to ten pictures and videos that WhatsApp shows as one block. Every item is a picture
	 * (`image`) or a video (`video`) with an optional `caption`. Returns the id of the album message.
	 */
	async sendAlbum(
		to: string,
		items: { image?: MediaSource; video?: MediaSource; caption?: string; mimetype?: string }[],
		o: { delayMs?: number } = {},
	): Promise<string> {
		if (items.length < 2 || items.length > 10) throw new Error('an album has 2 to 10 items')
		for (const i of items)
			if (!i.image === !i.video) throw new Error('each album item is an image or a video')
		const { sender } = await this.#live()
		const albumId = await sender.sendMessage(to, {
			albumMessage: {
				expectedImageCount: items.filter((i) => i.image).length,
				expectedVideoCount: items.filter((i) => i.video).length,
			},
		})
		for (const item of items) {
			const kind = item.image ? 'image' : 'video'
			await this.sendMedia(to, kind, await toBytes((item.image ?? item.video)!), {
				...(item.caption && { caption: item.caption }),
				...(item.mimetype && { mimetype: item.mimetype }),
				association: {
					associationType: 'MEDIA_ALBUM',
					parentMessageKey: { remoteJid: to, fromMe: true, id: albumId },
				},
			})
			await new Promise((r) => setTimeout(r, o.delayMs ?? 500))
		}
		return albumId
	}

	async sendPoll(to: string, name: string, values: string[], selectableCount = 1): Promise<string> {
		const { sender } = await this.#live()
		const p = extras.poll(name, values, selectableCount)
		return sender.sendMessage(to, p.message, p.opts)
	}
	/**
	 * Post to a channel and optionally label the post ("AI content", "paid partnership").
	 * Returns the message id and the post's server number.
	 */
	async postToChannel(
		channel: string,
		message: Record<string, unknown> | string,
		labels: { aiContent?: boolean; paidPartnership?: boolean } = {},
		opts: SendOptions = {},
	): Promise<{ id: string; serverId?: string }> {
		const { sender } = await this.#live()
		let serverId: string | undefined
		const id = await sender.sendMessage(
			channel,
			typeof message === 'string' ? msg.textMessage(message) : message,
			{ ...opts, onAck: (ack) => (serverId = ack.attrs['server_id']) },
		)
		if (serverId && labels.aiContent) await this.newsletters.labelAiContent(channel, serverId)
		if (serverId && labels.paidPartnership)
			await this.newsletters.labelPaidPartnership(channel, serverId)
		return { id, ...(serverId && { serverId }) }
	}
	/**
	 * Post a channel status (shows in followers' Status tray, distinct from `postToChannel`'s permanent
	 * feed post).
	 */
	async postChannelStatus(
		channel: string,
		text: string,
		opts: SendOptions = {},
	): Promise<{ id: string; serverId?: string }> {
		const { sender } = await this.#live()
		let serverId: string | undefined
		const id = await sender.sendChannelStatus(channel, msg.textMessage(text), {
			...opts,
			onAck: (ack) => (serverId = ack.attrs['server_id']),
		})
		return { id, ...(serverId && { serverId }) }
	}
	/**
	 * Post an image/video/audio channel status. Uploads to the same `/newsletter/newsletter-image`-style
	 * path `sendMedia` uses for normal channel posts, but with `media_id`/`server_thumb_gen` on the query
	 * string - that's what makes the server's response carry a `handle`, which becomes the `<status>`
	 * stanza's own `media_id` attribute (confirmed against WA Web's own upload).
	 */
	async postChannelStatusMedia(
		channel: string,
		type: MediaType,
		data: MediaSource,
		opts: MediaOptions & SendOptions = {},
	): Promise<{ id: string; serverId?: string }> {
		const { sender } = await this.#live()
		const enc = media.rawMedia(await toBytes(data))
		const uploaded = await media.uploadMedia(
			await this.#getMediaConn(),
			type,
			enc,
			fetch,
			true,
			undefined,
			{ media_id: String(Math.floor(Math.random() * 1e16)), server_thumb_gen: '1' },
		)
		if (!uploaded.handle) throw new Error('channel-status upload did not return a handle')
		// Videos get no server-made preview here either (same as a normal channel post): upload our own.
		if (type === 'video' && !uploaded.thumbnail && opts.jpegThumbnail) {
			const raw = media.rawMedia(opts.jpegThumbnail)
			const t = await media.uploadMedia(
				await this.#getMediaConn(),
				'image',
				raw,
				fetch,
				true,
				media.NEWSLETTER_THUMBNAIL_PATH,
			)
			uploaded.thumbnail = { directPath: t.directPath, sha256: raw.fileSha256 }
		}
		const built = media.mediaMessage(type, enc, uploaded, opts)
		media.stripMediaKeys(built.message)
		if (uploaded.thumbnail) {
			const body = built.message[Object.keys(built.message)[0]!] as Record<string, unknown>
			body['thumbnailDirectPath'] = uploaded.thumbnail.directPath
			body['thumbnailSha256'] = uploaded.thumbnail.sha256
		}
		// A voice-note status needs its own background color and a statusSourceType, or the server
		// rejects the <status> send (error 479) - confirmed against a captured real ptt channel status.
		if (type === 'audio' && opts.ptt) {
			const audio = built.message['audioMessage'] as Record<string, unknown>
			audio['backgroundArgb'] = opts.fields?.['backgroundArgb'] ?? 0xff1e88e5
			audio['contextInfo'] = {
				...(audio['contextInfo'] as object | undefined),
				statusSourceType: 'AUDIO',
			}
		}
		let serverId: string | undefined
		const id = await sender.sendChannelStatus(channel, built.message, {
			...opts,
			// A voice note is the one media kind that must NOT carry media_id on the <status> stanza - the
			// server rejects it (error 479) if it does, even though the same upload still returns a handle.
			// Confirmed live: identical content with media_id omitted went through; every other field here
			// already matched a freshly captured real ptt channel status byte for byte.
			...(type === 'audio' && opts.ptt ? {} : { mediaId: uploaded.handle }),
			encAttrs: { mediatype: built.mediaType, ...opts.encAttrs },
			onAck: (ack) => (serverId = ack.attrs['server_id']),
		})
		return { id, ...(serverId && { serverId }) }
	}
	/**
	 * Post a text status to a group. Pictures, videos and voice notes: `sendImage(group, data, { groupStatus: true })`,
	 * `sendVideo`, `sendAudio(..., { ptt: true, groupStatus: true })`.
	 */
	async sendGroupStatusText(
		group: string,
		text: string,
		o: { backgroundArgb?: number; textArgb?: number; font?: string } = {},
	): Promise<string> {
		const { sender } = await this.#live()
		const lid = (this.#creds.me?.lid ?? '').replace(/[:.]\d+@/, '@')
		const gs = extras.groupStatus({
			extendedTextMessage: {
				text,
				textArgb: o.textArgb ?? 0xffffffff,
				backgroundArgb: o.backgroundArgb ?? 0xff1e88e5,
				font: o.font ?? 'SYSTEM',
				previewType: 'NONE',
				contextInfo: extras.groupStatusContext(lid, 'TEXT'),
			},
		})
		return sender.sendMessage(group, gs.message, gs.opts)
	}
	// ---- calls ---------------------------------------------------------------------------------

	readonly #calls = new Map<string, callSig.CallState>()

	/** Calls this client knows about (placed or received), by call id. */
	get calls(): ReadonlyMap<string, callSig.CallState> {
		return this.#calls
	}

	/**
	 * Place a voice (or video) call and let the callee's devices ring. Resolves with the call once the server accepted
	 * the offer; follow it through the `call` events (`preaccept` = ringing, `accept`, `reject`, `terminate`).
	 * Media is not connected here: without it the callee can answer but hears nothing, and the call ends.
	 */
	async startCall(
		to: string,
		o: {
			video?: boolean
			audioIn?: Int16Array
			recordTo?: string
			/** Video calls: H.264 access units to send, looped (see `splitAnnexB`). */
			videoFrames?: Uint8Array[]
			recordVideoTo?: string
			/** Use this machine's microphone and speaker. */
			localAudio?: LocalAudioOptions
			videoFps?: number
		} & CallFileOptions = {},
	): Promise<callSig.CallState> {
		o = await resolveCallFiles(o)
		const { sender, receiver } = await this.#live()
		const own = this.#creds.me?.lid
		if (!own) throw new Error('no own LID yet; wait for the login to finish')
		// The call key is bound to LIDs, so a phone-number callee is resolved first.
		let peer = to.replace(/:\d+@/, '@')
		if (!peer.endsWith('@lid')) {
			const found = (await this.lidsFor(peer)).find((x) => x.pn === peer)
			if (!found) throw new Error(`no LID known for ${peer}`)
			peer = found.lid
		}
		const devices = await sender.getDevices([peer])
		const ring = devices.map((d) => d.jid)
		if (!ring.length) throw new Error(`no devices found for ${peer}`)
		const callKey = new Uint8Array(randomBytes(32))
		const keys = await sender.encryptForDevices(ring, { call: { callKey } })
		if (!keys.length) throw new Error('could not encrypt the call key for any device')
		const callId = callSig.newCallId()
		const id = receiver.nextId()
		const offer = callSig.buildOffer({
			callId,
			to: peer,
			creator: own,
			keys: keys.map((k) => ({ jid: k.jid, type: k.type, ciphertext: k.ciphertext })),
			multiDevice: ring.length > 1,
			video: !!o.video,
			opus: true,
			id,
			...(keys.some((k) => k.type === 'pkmsg') &&
				this.#creds.account && { deviceIdentity: this.#creds.account }),
		})
		const state: callSig.CallState = {
			callId,
			peer,
			creator: own,
			direction: 'outgoing',
			video: !!o.video,
			devices: ring,
			status: 'calling',
			startedAt: Date.now(),
			callKey,
		}
		this.#calls.set(callId, state)
		try {
			const ack = await receiver.sendCallAndWait(offer)
			const relay = (Array.isArray(ack.content) ? ack.content : []).find((c) => c.tag === 'relay')
			if (relay) {
				state.relay = relay
				// The media path: allocate on the relay now, so audio flows the moment the callee picks up.
				const media = new MediaSession({
					callId,
					direction: 'outgoing',
					selfLid: own,
					peerLid: peer,
					callKey,
					relay,
					codec: 'opus',
					enableVideo: !!o.video,
					...(o.audioIn && { audioIn: o.audioIn }),
					...(o.recordTo && { recordTo: o.recordTo }),
					...(o.videoFrames && {
						video: { frames: o.videoFrames, ...(o.videoFps && { fps: o.videoFps }) },
					}),
					...(o.recordVideoTo && { recordVideoTo: o.recordVideoTo }),
					...(o.localAudio && { localAudio: o.localAudio }),
				})
				state.media = media
				media.on('closed', () => void 0)
				media.start()
			}
		} catch (e) {
			state.status = 'ended'
			throw e
		}
		return state
	}

	/** The roster and key traffic of a group call (`group_update`, `enc_rekey`) from the call's creator. */
	#groupCallTraffic(c: callEvents.CallEvent, node: BinaryNode): void {
		const st = this.#calls.get(c.callId)
		const action = Array.isArray(node.content) ? node.content[0] : undefined
		if (!st?.groupSession || !action) return
		if (c.status === 'group_update') {
			this.#reportRelayLatency(st, action)
			try {
				const summary = st.groupSession.applyUpdate(encodeNode(action)) as GroupSummary
				if (summary.applied === 'applied') {
					for (const m of summary.members) st.members?.add(m)
					if (st.waiting) {
						// Let in: the waiting-room heartbeat becomes the call's own.
						st.waiting = false
						if (st.heartbeat) clearInterval(st.heartbeat)
						delete st.heartbeat
						this.#startHeartbeat(st)
					}
					if (st.groupEngine) {
						const r = st.groupSession.pushToEngine(st.groupEngine, performance.now())
						this.logger.event('call.group-push', { transaction: summary.transaction_id, result: r })
					}
					void this.#startGroupMedia(st, summary, {}).catch((e: unknown) =>
						this.logger.event('call.group-error', e),
					)
				}
			} catch (e) {
				this.logger.event('call.group-update-failed', e)
			}
		} else if (c.status === 'enc_rekey') {
			void this.#installEpoch(st, action, c.from).catch((e: unknown) =>
				this.logger.event('call.epoch-failed', e),
			)
		}
	}

	/** Decrypt a shared key delivered to us and give it to the engine. */
	async #installEpoch(st: callSig.CallState, action: BinaryNode, from: string): Promise<void> {
		const { receiver } = await this.#live()
		const r = parseGroupEncRekey(encodeNode(action)) as {
			transaction_id: number
			enc_type: string
			ciphertext: number[]
		}
		// The envelope is a Signal message from the device that sent the stanza, not from the call creator.
		const raw = await receiver.decryptCallKey(from, r.enc_type, Uint8Array.from(r.ciphertext))
		if (!raw) throw new Error('the epoch envelope holds no key')
		if (!st.groupEngine) {
			// Answered a call whose relay has not arrived yet: keep the key for the engine.
			st.pendingEpoch = { transaction: r.transaction_id, key: raw }
			this.logger.event('call.group-epoch', {
				transaction: r.transaction_id,
				from,
				applied: 'pending',
			})
			return
		}
		const applied = st.groupEngine.applyGroupEpoch(r.transaction_id, raw)
		this.logger.event('call.group-epoch', { transaction: r.transaction_id, from, applied })
		st.epochTx = r.transaction_id
	}

	#trackCall(c: callEvents.CallEvent, node?: BinaryNode): void {
		const userOf = (jid: string): string => jid.split('@')[0]!.replace(/[:.]\d+$/, '')
		const st = this.#calls.get(c.callId)
		if (st) {
			// Only the other side of this very call may move it: a stanza from anyone else (or from a different
			// account that guessed the call id) is ignored. In a group call that means the call service
			// (`<call-id>@call`) or one of the people in the call.
			const fromService = c.from === `${c.callId}@call`
			const fromMember = !!st.members?.has(userOf(c.from) + '@lid')
			const allowed = st.groupSession
				? fromService || fromMember
				: st.group
					? // a group invitation we have not answered yet: the call service or the person who started it
						fromService || userOf(c.from) === userOf(st.creator)
					: userOf(c.from) === userOf(st.peer)
			if (!allowed) {
				this.logger.event('call.ignored-stanza', {
					callId: c.callId,
					from: c.from,
					status: c.status,
				})
				return
			}
			// Roster updates only from the service; shared keys only from people in the call.
			if (node && st.groupSession) {
				if (c.status === 'group_update' && fromService) this.#groupCallTraffic(c, node)
				if (c.status === 'enc_rekey' && fromMember) this.#groupCallTraffic(c, node)
			}
			if (c.status === 'video' && c.videoState !== undefined) this.#onVideoState(st, c)
			if (c.status === 'accept' && !st.groupSession) st.peerDevice = c.from
			if (c.status === 'preaccept' || c.status === 'ringing') st.status = 'ringing'
			else if (c.status === 'accept') {
				st.status = 'connected'
				// The answering device's LID decides the keys we receive with (1:1 calls; groups share one epoch).
				if (!st.groupSession) st.media?.rekeyRecv(c.from)
			} else if (c.status === 'reject' || c.status === 'terminate') {
				// In a group call one person hanging up is not the end of the call; only the service ends it.
				if (st.groupSession && !fromService) return
				this.#finishCall(st, c.status)
			}
			return
		}
		if (c.status !== 'offer') return
		// The creator named in the offer has to be the account the stanza really came from (groups: the group).
		const creator = c.creator ?? c.from
		if (!c.isGroup && userOf(creator) !== userOf(c.from)) {
			this.logger.event('call.ignored-offer', { callId: c.callId, from: c.from, creator })
			return
		}
		this.#calls.set(c.callId, {
			callId: c.callId,
			peer: creator.replace(/:\d+@/, '@'),
			creator,
			direction: 'incoming',
			video: !!c.isVideo,
			devices: [creator],
			status: 'ringing',
			startedAt: Date.now(),
			...(c.isGroup && { group: c.group ?? c.from }),
			...(c.lightweight && { lightweight: true }),
			...(node && { offer: node, offerFrom: c.from }),
		})
		this.#pruneCalls()
	}

	/** Mark a call over: stop its media, forget its key. */
	#finishCall(st: callSig.CallState, reason: string): void {
		st.status = 'ended'
		if (st.heartbeat) clearInterval(st.heartbeat)
		delete st.heartbeat
		st.media?.close(reason)
		delete st.media
		st.callKey?.fill(0)
		delete st.callKey
		this.#pruneCalls()
	}

	/** Keep the call table small: at most 200 entries, ended calls go first. */
	#pruneCalls(): void {
		if (this.#calls.size <= 200) return
		for (const [id, c] of this.#calls) {
			if (c.status === 'ended') this.#calls.delete(id)
			if (this.#calls.size <= 200) return
		}
		while (this.#calls.size > 200) this.#calls.delete(this.#calls.keys().next().value!)
	}

	/**
	 * Answer an incoming call: decrypt the call key from the offer, tell the caller we are ringing and answering, and
	 * connect the media. `audioIn` is spoken into the call, `recordTo` saves what the caller says (16 kHz mono WAV).
	 */
	async acceptCall(
		callId: string,
		o: {
			audioIn?: Int16Array
			recordTo?: string
			videoFrames?: Uint8Array[]
			recordVideoTo?: string
			/** Use this machine's microphone and speaker. */
			localAudio?: LocalAudioOptions
			videoFps?: number
		} & CallFileOptions = {},
	): Promise<callSig.CallState> {
		o = await resolveCallFiles(o)
		const c = this.#calls.get(callId)
		if (!c || c.direction !== 'incoming' || !c.offer) throw new Error(`no incoming call ${callId}`)
		// The server refuses to let a silent call be answered (preaccept gets error 403 and the service ends it).
		if (c.lightweight)
			throw new Error(
				`call ${callId} is a silent group call (a voice chat invitation): it rings nobody, and a linked device cannot join it (the server answers 403 while the account's voice_chat_companion_experience_version is below 2)`,
			)
		if (c.group) return this.#acceptGroupCall(c, o)
		const { receiver } = await this.#live()
		const own = this.#creds.me
		if (!own?.lid) throw new Error('no own LID yet')
		const inner = (Array.isArray(c.offer.content) ? c.offer.content[0] : undefined) as BinaryNode
		const kids = Array.isArray(inner?.content) ? inner.content : []
		// Our copy of the call key: a bare <enc>, or the one addressed to this device inside <destination>.
		const ours = (n: BinaryNode) => [own.lid, own.id].includes(n.attrs['jid'] ?? '')
		let enc = kids.find((k) => k.tag === 'enc')
		if (!enc) {
			const dest = kids.find((k) => k.tag === 'destination')
			const to = (Array.isArray(dest?.content) ? dest.content : []).find(ours)
			enc = (Array.isArray(to?.content) ? to.content : []).find((k) => k.tag === 'enc')
		}
		if (!enc || !(enc.content instanceof Uint8Array))
			throw new Error('the offer carries no call key for this device')
		const relay = kids.find((k) => k.tag === 'relay')
		if (!relay) throw new Error('the offer carries no relay')
		const target = c.offerFrom ?? c.creator
		// Ringing first, before the (possibly slow) decrypt, as the app does.
		receiver.sendNode(callSig.buildPreaccept(callId, target, c.creator, receiver.nextId(), c.video))
		const callKey = await receiver.decryptCallKey(
			c.creator,
			enc.attrs['type'] ?? 'msg',
			enc.content,
		)
		if (!callKey) throw new Error('could not read the call key')
		c.callKey = callKey
		const media = new MediaSession({
			callId,
			direction: 'incoming',
			selfLid: own.lid,
			peerLid: c.creator,
			callKey,
			relay,
			codec: 'opus',
			enableVideo: c.video,
			...(o.audioIn && { audioIn: o.audioIn }),
			...(o.recordTo && { recordTo: o.recordTo }),
			...(o.videoFrames && {
				video: { frames: o.videoFrames, ...(o.videoFps && { fps: o.videoFps }) },
			}),
			...(o.recordVideoTo && { recordVideoTo: o.recordVideoTo }),
			...(o.localAudio && { localAudio: o.localAudio }),
		})
		c.media = media
		media.start()
		receiver.sendNode(callSig.buildAccept(callId, target, c.creator, receiver.nextId(), c.video))
		c.status = 'connected'
		return c
	}

	/** Create a call link (a "room") that others can join: `https://call.whatsapp.com/{voice|video}/{token}`. */
	async createCallLink(media: callSig.CallLinkMedia = 'audio'): Promise<callSig.CallLink> {
		const { receiver } = await this.#live()
		const ack = await receiver.sendCallAndWait(callSig.buildLinkCreate(media, receiver.nextId()))
		return callSig.parseLinkCreateAck(ack)
	}

	/**
	 * Open a room: create a call link, join it as its owner and let people in by a rule (`admit`: everybody, only
	 * guests without a WhatsApp account, nobody automatically, or your own function). People open the link in a browser.
	 * The returned room tells you who asks, who is let in, who is inside and who leaves (see \`RoomEvents\`).
	 */
	async createRoom(
		o: RoomOptions & callSig.GroupMediaOptions & CallFileOptions = {},
	): Promise<Room> {
		const media = o.media ?? 'video'
		const { admit, maxGuests, media: _unused, ...mediaOptions } = o
		void _unused
		const link = await this.createCallLink(media)
		const call = await this.joinCallLink(link.url, media, mediaOptions)
		const me = this.#creds.me?.lid ?? this.#creds.me?.id ?? ''
		const room = new Room(
			this,
			{ url: link.url, token: link.token, callId: call.callId, media, owner: me },
			{ ...(admit !== undefined && { admit }), ...(maxGuests !== undefined && { maxGuests }) },
		)
		room.on('trace', (t) => this.logger.event(`room.${t.kind}`, t.data))
		for (const k of ['request', 'admitted', 'denied', 'joined', 'left', 'closed'] as const)
			room.on(k, (p) => this.logger.event(`room.${k}`, p))
		await room.setApprovalRequired(true)
		return room
	}

	/** Who made a call link and whether joiners have to be let in. `link` is the token or the whole URL. */
	async queryCallLink(
		link: string,
		media: callSig.CallLinkMedia = 'audio',
	): Promise<callSig.CallLinkPreview> {
		const token = callSig.parseCallLinkToken(link)
		const { receiver } = await this.#live()
		const ack = await receiver.sendCallAndWait(
			callSig.buildLinkQuery(token, media, receiver.nextId()),
		)
		return callSig.parseLinkQueryAck(ack)
	}

	/**
	 * Start a group call: an ad-hoc call with at least two other people, or one bound to an existing group
	 * (`o.group`, at least one other member). Everyone's devices ring. The shared media key is generated here and sent
	 * to every device that connects.
	 */
	async startGroupCall(
		targets: string[],
		o: {
			group?: string
			video?: boolean
		} & callSig.GroupMediaOptions &
			CallFileOptions = {},
	): Promise<callSig.CallState> {
		o = await resolveCallFiles(o)
		const { sender, receiver } = await this.#live()
		const own = this.#creds.me?.lid
		if (!own) throw new Error('no own LID yet; wait for the login to finish')
		ensureVoipWasm()
		const ownUser = own.replace(/:\d+@/, '@')
		// A call bound to a group has to name everyone in it; the server refuses a partial roster (error 412).
		if (o.group && !targets.length)
			targets = (await this.groups.metadata(o.group)).participants.map((p) => p.id)
		const users: string[] = []
		for (const t of targets) {
			let u = t.replace(/:\d+@/, '@')
			if (!u.endsWith('@lid')) {
				const found = (await this.lidsFor(u)).find((x) => x.pn === u)
				if (!found) throw new Error(`no LID known for ${u}`)
				u = found.lid
			}
			if (u !== ownUser && !users.includes(u)) users.push(u)
		}
		// Cloud-API "hosted" devices (id 99) are not part of a call roster.
		const isHosted = (jid: string) => /:99@/.test(jid)
		const devices = (await sender.getDevices(users)).filter((d) => !isHosted(d.jid))
		// The roster lists every device of the other participants, but only the calling device of ours (as the app does).
		const participants = [
			{
				jid: ownUser,
				devices: [{ jid: own, capability: [...callSig.CAPABILITY_STANDARD_OPUS_OFFER] }],
			},
			...users.map((u) => ({
				jid: u,
				devices: devices
					.filter((d) => d.jid.replace(/:\d+@/, '@') === u)
					.map((d) => ({ jid: d.jid })),
			})),
		]
		if (participants.slice(1).some((p) => !p.devices.length))
			throw new Error('a participant has no devices')
		const callId = callSig.newCallId()
		const id = receiver.nextId()
		const offer = buildGroupOffer(
			JSON.stringify({
				call_id: callId,
				id,
				creator: own,
				...(o.group && { group_jid: o.group }),
				participants,
				audio_rate: 16000,
				video: !!o.video,
			}),
		) as BinaryNode
		const session = new GroupSession(callId, own, own)
		const state: callSig.CallState = {
			callId,
			peer: o.group ?? users[0]!,
			creator: own,
			direction: 'outgoing',
			video: !!o.video,
			...(o.group && { group: o.group }),
			devices: devices.map((d) => d.jid),
			status: 'calling',
			startedAt: Date.now(),
			groupSession: session,
			members: new Set([ownUser, ...users]),
		}
		this.#calls.set(callId, state)
		try {
			const ack = await receiver.sendCallAndWait(offer)
			const summary = session.applyAck(encodeNode(ack)) as GroupSummary
			this.#startHeartbeat(state)
			await this.#startGroupMedia(state, summary, o)
		} catch (e) {
			// The offer is out: end it, or it keeps ringing everyone it reached.
			try {
				receiver.sendNode(callSig.buildTerminate(callId, `${callId}@call`, own, receiver.nextId()))
			} catch {
				/* connection gone: the server ends it on its own */
			}
			this.#finishCall(state, 'failed')
			throw e
		}
		return state
	}

	/** This group call's current roster, in the `buildGroupInviteOffer`/`buildGroupOffer` participants shape. */
	async #currentRosterParticipants(
		c: callSig.CallState,
		ownUser: string,
		own: string,
	): Promise<{ jid: string; devices: { jid: string }[] }[]> {
		const { sender } = await this.#live()
		const isHosted = (jid: string) => /:99@/.test(jid)
		const users = [...(c.members ?? [])].filter((u) => u !== ownUser)
		const devices = (await sender.getDevices(users)).filter((d) => !isHosted(d.jid))
		return [
			{ jid: ownUser, devices: [{ jid: own }] },
			...users.map((u) => ({
				jid: u,
				devices: devices
					.filter((d) => d.jid.replace(/:\d+@/, '@') === u)
					.map((d) => ({ jid: d.jid })),
			})),
		]
	}

	async #resolveCallTarget(target: string): Promise<string> {
		const user = target.replace(/:\d+@/, '@')
		if (user.endsWith('@lid')) return user
		const found = (await this.lidsFor(user)).find((x) => x.pn === user)
		if (!found) throw new Error(`no LID known for ${target}`)
		return found.lid
	}

	async #sendParticipantInvite(
		callId: string,
		c: callSig.CallState,
		targetUser: string,
	): Promise<void> {
		const { sender, receiver } = await this.#live()
		const own = this.#creds.me?.lid
		if (!own) throw new Error('no own LID yet; wait for the login to finish')
		const ownUser = own.replace(/:\d+@/, '@')
		const isHosted = (jid: string) => /:99@/.test(jid)
		const targetDevices = (await sender.getDevices([targetUser]))
			.filter((d) => !isHosted(d.jid))
			.map((d) => d.jid)
		if (!targetDevices.length) throw new Error(`${targetUser} has no devices`)
		const participants = await this.#currentRosterParticipants(c, ownUser, own)
		const id = receiver.nextId()
		const offer = buildGroupInviteOffer(
			JSON.stringify({
				call_id: callId,
				id,
				to: targetUser,
				creator: c.creator,
				target_devices: targetDevices,
				participants,
				video: c.video,
			}),
		) as BinaryNode
		await receiver.sendCallAndWait(offer)
	}

	/**
	 * Invite a user who is not yet in this group call's roster. The current roster travels with the offer, as
	 * the app does, so the invitee is admitted straight into the live call rather than just answering this one
	 * device's offer. Use `ringParticipant` for someone already in the roster but disconnected.
	 */
	async inviteParticipant(callId: string, target: string): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.groupSession) throw new Error(`${callId} is not a running group call`)
		const targetUser = await this.#resolveCallTarget(target)
		if (c.members?.has(targetUser)) throw new Error(`${target} is already in this call`)
		await this.#sendParticipantInvite(callId, c, targetUser)
	}

	/** Re-ring a disconnected participant who is already in this group call's roster. */
	async ringParticipant(callId: string, target: string): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.groupSession) throw new Error(`${callId} is not a running group call`)
		const targetUser = await this.#resolveCallTarget(target)
		if (!c.members?.has(targetUser)) throw new Error(`${target} is not in this call's roster`)
		await this.#sendParticipantInvite(callId, c, targetUser)
	}

	/** Build the group engine once the server gave us a relay, then deliver the shared key where it is owed. */
	async #startGroupMedia(
		state: callSig.CallState,
		summary: GroupSummary,
		o: callSig.GroupMediaOptions,
	): Promise<void> {
		const session = state.groupSession!
		// An invitation we answered gets its relay with a later roster update.
		if (!summary.relay_endpoint && (state.direction === 'incoming' || state.awaitsRelay)) return
		if (!summary.relay_endpoint) throw new Error('the group call has no relay yet')
		o = { ...state.mediaOptions, ...o }
		if (!state.groupEngine) {
			const engine = session.createEngine(state.direction === 'incoming', true, state.video)
			state.groupEngine = engine
			const media = new MediaSession({
				callId: state.callId,
				direction: state.direction,
				selfLid: state.creator,
				peerLid: state.creator,
				callKey: new Uint8Array(32),
				group: {
					engine,
					relay: { ip: summary.relay_endpoint[0], port: summary.relay_endpoint[1] },
				},
				codec: 'opus',
				enableVideo: state.video,
				...(o.audioIn && { audioIn: o.audioIn }),
				...(o.recordTo && { recordTo: o.recordTo }),
				...(o.videoFrames && {
					video: { frames: o.videoFrames, ...(o.videoFps && { fps: o.videoFps }) },
				}),
				...(o.recordVideoTo && { recordVideoTo: o.recordVideoTo }),
				...(o.localAudio && { localAudio: o.localAudio }),
			})
			state.media = media
			media.on('connected', () => {
				if (state.status !== 'ended') state.status = 'connected'
			})
			media.start()
			if (state.pendingEpoch) {
				const { transaction, key } = state.pendingEpoch
				delete state.pendingEpoch
				const applied = engine.applyGroupEpoch(transaction, key)
				state.epochTx = transaction
				this.logger.event('call.group-epoch', { transaction, applied })
				key.fill(0)
			}
		}
		await this.#groupEpoch(state, summary)
		this.#hintTransport(state, summary)
	}

	/**
	 * Tell the call service how far each relay of a roster update is from us (once per relay block). The service
	 * picks the call's relay from everyone's reports, and drops a participant that never reported.
	 */
	#reportRelayLatency(st: callSig.CallState, holder: BinaryNode): void {
		const relay = (Array.isArray(holder.content) ? holder.content : []).find(
			(k) => k.tag === 'relay',
		)
		const tx = relay?.attrs['transaction-id']
		if (!relay || !tx || st.latencyTx === tx) return
		st.latencyTx = tx
		const seen = new Set<string>()
		const reports: { name: string; rtt: number; address: Uint8Array }[] = []
		for (const te of Array.isArray(relay.content) ? relay.content : []) {
			const name = te.attrs['relay_name']
			if (te.tag !== 'te2' || !name || seen.has(name)) continue
			if (!(te.content instanceof Uint8Array) || te.content.length !== 6) continue
			seen.add(name)
			reports.push({ name, rtt: Number(te.attrs['c2r_rtt'] ?? 0) || 0, address: te.content })
		}
		void this.#live()
			.then(({ receiver }) => {
				for (const r of reports)
					receiver.sendNode(
						callSig.buildRelayLatency(
							st.callId,
							st.creator,
							tx,
							r.name,
							r.rtt,
							r.address,
							receiver.nextId(),
						),
					)
			})
			.catch((e: unknown) => this.logger.event('call.latency-failed', e))
	}

	/** A pending call-link join pings the waiting room every 10 s until it is let in. */
	#startWaitingHeartbeat(st: callSig.CallState): void {
		const beat = () => {
			void this.#live()
				.then(({ receiver }) =>
					receiver.sendNode(
						callSig.buildWaitingRoomHeartbeat(st.callId, st.creator, receiver.nextId()),
					),
				)
				.catch((e: unknown) => this.logger.event('call.heartbeat-failed', e))
		}
		beat()
		st.heartbeat = setInterval(beat, 10_000)
		st.heartbeat.unref()
	}

	/**
	 * Join a call link ("room"). When the creator wants to approve joiners the call waits in the waiting room
	 * (`status` `ringing`, `waiting` true) and goes on once the creator lets us in.
	 */
	async joinCallLink(
		link: string,
		media: callSig.CallLinkMedia = 'audio',
		o: callSig.GroupMediaOptions & CallFileOptions = {},
	): Promise<callSig.CallState> {
		o = await resolveCallFiles(o)
		const token = callSig.parseCallLinkToken(link)
		const { receiver } = await this.#live()
		const own = this.#creds.me?.lid
		if (!own) throw new Error('no own LID yet; wait for the login to finish')
		ensureVoipWasm()
		const ack = await receiver.sendCallAndWait(
			callSig.buildLinkJoin(
				token,
				media,
				receiver.nextId(),
				this.#isGuest ? this.#options.guest!.guestName : undefined,
			),
		)
		const join = callSig.parseLinkJoinAck(ack, token)
		if (this.#isGuest && join.inWaitingRoom && this.#guestSession)
			void guestPreFlightLog('guest_calling_waiting_room_entered', this.#guestSession, this.#config)
		const user = (j: string) => j.replace(/:\d+@/, '@')
		const session = new GroupSession(join.callId, join.creator, own)
		const state: callSig.CallState = {
			callId: join.callId,
			peer: user(join.creator),
			creator: join.creator,
			direction: 'outgoing',
			video: join.media === 'video',
			devices: [],
			status: join.admitted ? 'connected' : 'ringing',
			startedAt: Date.now(),
			groupSession: session,
			members: new Set([user(join.creator), user(own)]),
			mediaOptions: callSig.pickMediaOptions(o),
			...(join.inWaitingRoom && { waiting: true }),
			awaitsRelay: true,
		}
		this.#calls.set(join.callId, state)
		try {
			if (join.admitted) {
				// The ack's roster has the transaction of the first update, which carries the relay and the rekey
				// request: applying it here would make that update look stale. The update is the first snapshot.
				this.#startHeartbeat(state)
			} else this.#startWaitingHeartbeat(state)
		} catch (e) {
			try {
				receiver.sendNode(
					callSig.buildTerminate(
						join.callId,
						`${join.callId}@call`,
						join.creator,
						receiver.nextId(),
					),
				)
			} catch {
				/* connection gone */
			}
			this.#finishCall(state, 'failed')
			throw e
		}
		return state
	}

	/** Where in-call video changes go: the call service in a group call, otherwise the other side's device. */
	#videoTarget(c: callSig.CallState): string {
		if (c.groupSession) return `${c.callId}@call`
		return c.peerDevice ?? c.offerFrom ?? c.creator
	}

	/** The other side changed its video: answer a request later with `acceptVideoUpgrade`, follow an accept. */
	#onVideoState(st: callSig.CallState, c: callEvents.CallEvent): void {
		const state = c.videoState
		if (state === callSig.VIDEO_STATE.request || state === 3) {
			st.videoRequest = true
		} else if (state === callSig.VIDEO_STATE.accept) {
			st.media?.releaseVideo()
		} else if (state === callSig.VIDEO_STATE.enabled) {
			// Their camera is on: make sure incoming video is decoded.
			if (st.media) st.media.acceptVideo()
		} else if (state === callSig.VIDEO_STATE.reject) {
			st.media?.stopVideo()
		}
	}

	/** Turn our camera on in a running call: asks the other side and sends once they accept. */
	async enableCamera(
		callId: string,
		o: { videoFrames?: Uint8Array[]; videoFps?: number } & CallFileOptions = {},
	): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.media) throw new Error(`no running call ${callId}`)
		o = await resolveCallFiles(o)
		if (!o.videoFrames?.length) throw new Error('enableCamera needs videoFrames or videoFile')
		const { receiver } = await this.#live()
		if (!c.media.startVideo(o.videoFrames, o.videoFps ?? 15, true))
			throw new Error('the call cannot carry video')
		c.video = true
		receiver.sendNode(
			callSig.buildVideoState(
				callId,
				this.#videoTarget(c),
				c.creator,
				receiver.nextId(),
				callSig.VIDEO_STATE.request,
				{ dec: 'H264', orientation: 0 },
			),
		)
	}

	/** Turn our camera off; the call goes on with sound. */
	async disableCamera(callId: string): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.media) throw new Error(`no running call ${callId}`)
		const { receiver } = await this.#live()
		c.media.stopVideo()
		receiver.sendNode(
			callSig.buildVideoState(
				callId,
				this.#videoTarget(c),
				c.creator,
				receiver.nextId(),
				callSig.VIDEO_STATE.stopped,
			),
		)
	}

	/** The other side asked to turn video on (see `call` events with `videoState` 11): accept, optionally sending our own picture. */
	async acceptVideoUpgrade(
		callId: string,
		o: { videoFrames?: Uint8Array[]; videoFps?: number } & CallFileOptions = {},
	): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.media || !c.videoRequest) throw new Error(`no video request on call ${callId}`)
		o = await resolveCallFiles(o)
		const { receiver } = await this.#live()
		c.videoRequest = false
		c.video = true
		const to = this.#videoTarget(c)
		if (o.videoFrames?.length) c.media.startVideo(o.videoFrames, o.videoFps ?? 15)
		else c.media.acceptVideo()
		receiver.sendNode(
			callSig.buildVideoState(
				callId,
				to,
				c.creator,
				receiver.nextId(),
				callSig.VIDEO_STATE.accept,
				{
					dec: 'H264,AV1',
					orientation: 0,
				},
			),
		)
		if (o.videoFrames?.length)
			receiver.sendNode(
				callSig.buildVideoState(
					callId,
					to,
					c.creator,
					receiver.nextId(),
					callSig.VIDEO_STATE.enabled,
					{
						dec: 'H264',
						orientation: 0,
					},
				),
			)
	}

	/** Refuse the other side's request to turn video on. */
	async rejectVideoUpgrade(callId: string): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c || !c.videoRequest) throw new Error(`no video request on call ${callId}`)
		const { receiver } = await this.#live()
		c.videoRequest = false
		receiver.sendNode(
			callSig.buildVideoState(
				callId,
				this.#videoTarget(c),
				c.creator,
				receiver.nextId(),
				callSig.VIDEO_STATE.reject,
			),
		)
	}

	/** Tell a group call whether our microphone counts as muted (the sound we send is not changed). */
	async setMuteState(callId: string, muted: boolean): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.groupSession) throw new Error(`${callId} is not a running group call`)
		const { receiver } = await this.#live()
		receiver.sendNode(callSig.buildMuteState(callId, c.creator, muted, receiver.nextId()))
	}

	/** Raise (or lower) the hand in a group call. */
	async raiseHand(callId: string, raised = true): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.groupSession) throw new Error(`${callId} is not a running group call`)
		const { receiver } = await this.#live()
		receiver.sendNode(callSig.buildRaiseHand(callId, c.creator, raised, receiver.nextId()))
	}

	/**
	 * Tell the group call that we start or stop sharing a screen. This is the signal only: the picture itself is
	 * not sent. Others report it as \`screenShare\` on the call event.
	 */
	async setScreenShare(callId: string, started: boolean, shareId?: number): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.groupSession) throw new Error(`${callId} is not a running group call`)
		const { receiver } = await this.#live()
		receiver.sendNode(
			callSig.buildScreenShare(callId, c.creator, started, shareId, receiver.nextId()),
		)
	}

	/** React with an emoji in a group call (the empty string takes it back). */
	async sendReaction(callId: string, emoji: string): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c?.groupSession || !c.media) throw new Error(`${callId} is not a running group call`)
		if (Buffer.byteLength(emoji, 'utf8') > 32) throw new Error('a reaction is a single emoji')
		c.media.react(emoji)
	}

	/** Creator of a call link: require approval for joiners (or not). */
	async setApprovalRequired(callId: string, enabled: boolean): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c) throw new Error(`unknown call ${callId}`)
		const { receiver } = await this.#live()
		await receiver.sendCallAndWait(
			callSig.buildWaitingRoomToggle(callId, c.creator, enabled, receiver.nextId()),
		)
	}

	/** Creator of a call link: let a waiting person in, or turn them away. */
	async answerWaitingRoom(callId: string, user: string, admit = true): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c) throw new Error(`unknown call ${callId}`)
		const { receiver } = await this.#live()
		await receiver.sendCallAndWait(
			callSig.buildWaitingRoomAdmit(callId, c.creator, user, receiver.nextId(), !admit),
		)
	}

	/** The creator pings the call service every 10 s; without it the server drops the call. */
	#startHeartbeat(st: callSig.CallState): void {
		if (st.direction !== 'outgoing' || st.heartbeat) return
		const beat = () => {
			void this.#live()
				.then(({ receiver }) =>
					receiver.sendNode(callSig.buildHeartbeat(st.callId, st.creator, receiver.nextId())),
				)
				.catch((e: unknown) => this.logger.event('call.heartbeat-failed', e))
		}
		beat()
		st.heartbeat = setInterval(beat, 10_000)
		st.heartbeat.unref()
	}

	/** Once a device is in the call, tell it our network (once) and announce that we are unmuted. */
	#hintTransport(st: callSig.CallState, summary: GroupSummary): void {
		if (st.direction !== 'outgoing') return
		const fresh = summary.epoch_recipients.filter(
			(j) => st.members?.has(j.replace(/:\d+@/, '@')) && !st.hinted?.has(j),
		)
		if (!fresh.length) return
		const hinted = (st.hinted ??= new Set())
		void this.#live()
			.then(({ receiver }) => {
				for (const j of fresh) {
					hinted.add(j)
					receiver.sendNode(callSig.buildTransportHint(st.callId, j, st.creator, receiver.nextId()))
				}
				receiver.sendNode(callSig.buildMuteState(st.callId, st.creator, false, receiver.nextId()))
			})
			.catch((e: unknown) => this.logger.event('call.transport-failed', e))
	}

	/** If the server asked for a shared key (and we are the creator), send it to every connected device. */
	async #groupEpoch(state: callSig.CallState, summary: GroupSummary): Promise<void> {
		if (!summary.rekey_requested && !summary.rekey_owed) return
		if (state.direction !== 'outgoing' || !summary.transaction_id) return
		if (state.epochTx !== undefined && state.epochTx >= summary.transaction_id) return
		const { sender, receiver } = await this.#live()
		const raw = new Uint8Array(randomBytes(32))
		// Only people who belong in this call get the key, whatever the roster claims.
		const recipients = summary.epoch_recipients.filter((j) =>
			state.members?.has(j.replace(/:\d+@/, '@')),
		)
		const keys = recipients.length
			? await sender.encryptForDevices(recipients, { call: { callKey: raw } })
			: []
		for (const k of keys) {
			receiver.sendNode(
				buildGroupEncRekey(
					JSON.stringify({
						call_id: state.callId,
						id: receiver.nextId(),
						to: k.jid,
						creator: state.creator,
						transaction_id: summary.transaction_id,
						enc_type: k.type,
						ciphertext: [...k.ciphertext],
						...(k.type === 'pkmsg' &&
							this.#creds.account && { device_identity: [...this.#creds.account] }),
					}),
				) as BinaryNode,
			)
		}
		state.groupEngine?.applyGroupEpoch(summary.transaction_id, raw)
		state.epochTx = summary.transaction_id
		raw.fill(0)
	}

	/** Answer an invitation into a group call: join at the call service, the relay and the shared key follow. */
	async #acceptGroupCall(
		c: callSig.CallState,
		o: callSig.GroupMediaOptions,
	): Promise<callSig.CallState> {
		const { receiver } = await this.#live()
		const own = this.#creds.me?.lid
		if (!own) throw new Error('no own LID yet')
		ensureVoipWasm()
		const inner = (Array.isArray(c.offer!.content) ? c.offer!.content[0] : undefined) as BinaryNode
		const session = new GroupSession(c.callId, c.creator, own)
		const summary = session.applyInvite(encodeNode(inner)) as GroupSummary
		c.groupSession = session
		c.members = new Set([c.creator.replace(/:\d+@/, '@'), ...summary.members])
		c.mediaOptions = callSig.pickMediaOptions(o)
		const service = `${c.callId}@call`
		// One step at a time: the service wants the preparation acknowledged before the answer.
		await receiver.sendCallAndWait(
			callSig.buildPreaccept(c.callId, service, c.creator, receiver.nextId(), c.video),
		)
		// The answer is not acknowledged on its own: the roster update that follows carries the relay.
		receiver.sendNode(
			callSig.buildAccept(c.callId, service, c.creator, receiver.nextId(), c.video, true),
		)
		c.status = 'connected'
		// The invitation may already carry the relay; otherwise the roster update after our accept does.
		await this.#startGroupMedia(c, summary, o)
		return c
	}

	/**
	 * Play audio into a running call: an audio file path (mp3, ogg, wav, m4a, ...; needs ffmpeg) or 16 kHz mono PCM.
	 * By default it is queued after what is still playing; with `replace` the current audio is dropped first, so this is
	 * "change the music". The call must have its media path up (status `connected`). Returns the seconds now queued.
	 */
	async playInCall(
		callId: string,
		source: string | Int16Array,
		o: { replace?: boolean; maxSeconds?: number } = {},
	): Promise<number> {
		const media = this.#calls.get(callId)?.media
		if (!media) throw new Error(`call ${callId} has no media path yet`)
		const pcm =
			typeof source === 'string'
				? await decodeAudioFile(source, o.maxSeconds ? { maxSeconds: o.maxSeconds } : {})
				: source
		if (o.replace) media.clearAudio()
		media.speak(pcm)
		return media.queuedSeconds
	}

	/** Set how loud this call's outgoing audio is: 0 (silent) to 2 (twice as loud, peaks are clipped), 1 = unchanged. Works at once, also for queued audio. */
	setCallVolume(callId: string, gain: number): void {
		const media = this.#calls.get(callId)?.media
		if (!media) throw new Error(`call ${callId} has no media path yet`)
		media.setVolume(gain)
	}

	/** The outgoing volume of a call (1 = unchanged), or undefined when it has no media path. */
	callVolume(callId: string): number | undefined {
		return this.#calls.get(callId)?.media?.volume
	}

	/** Pause a running call's media: the queued audio is held (the call carries silence) and the picture freezes. */
	pauseMedia(callId: string): void {
		const media = this.#calls.get(callId)?.media
		if (!media) throw new Error(`call ${callId} has no media path yet`)
		media.pause()
	}

	/** Go on after `pauseMedia`, exactly where it stopped. */
	resumeMedia(callId: string): void {
		const media = this.#calls.get(callId)?.media
		if (!media) throw new Error(`call ${callId} has no media path yet`)
		media.resume()
	}

	/** Is the media of this call paused? undefined when the call has no media path. */
	isMediaPaused(callId: string): boolean | undefined {
		return this.#calls.get(callId)?.media?.paused
	}

	/** Silence a running call (drops the audio that is still queued). The call itself goes on. */
	stopAudio(callId: string): void {
		const media = this.#calls.get(callId)?.media
		if (!media) throw new Error(`call ${callId} has no media path yet`)
		media.clearAudio()
	}

	/** Seconds of audio still queued in a call (0 when silent), or undefined when the call has no media path. */
	queuedAudioSeconds(callId: string): number | undefined {
		return this.#calls.get(callId)?.media?.queuedSeconds
	}

	/** Hang up a call we placed or answered (also cancels one that is still ringing). */
	async endCall(callId: string): Promise<void> {
		const c = this.#calls.get(callId)
		if (!c) throw new Error(`unknown call ${callId}`)
		const { receiver } = await this.#live()
		// A group call is ended once, at the call service; a 1:1 call at each device it rang on.
		if (c.groupSession) {
			const ms = Math.max(0, Date.now() - c.startedAt)
			receiver.sendNode(callSig.buildTerminateTimed(callId, c.creator, ms, receiver.nextId()))
			receiver.sendNode(callSig.buildGroupDuration(callId, c.creator, ms, receiver.nextId()))
		} else
			for (const device of c.devices)
				receiver.sendNode(callSig.buildTerminate(callId, device, c.creator, receiver.nextId()))
		this.#finishCall(c, 'hangup')
	}

	// ---- buttons, lists, templates, rich answers ----------------------------------------------

	/** Up to three reply buttons under a text (`buttonsMessage`). The tap arrives as a `message` event; see `parseButtonReply`. */
	async sendButtons(to: string, o: buttons.ButtonsOptions): Promise<string> {
		const { sender } = await this.#live()
		const m = buttons.buttonsMessage(o)
		return sender.sendMessage(to, m.message, m.opts)
	}
	/** A "choose from a list" message (`listMessage`). */
	async sendList(to: string, o: buttons.ListOptions): Promise<string> {
		const { sender } = await this.#live()
		const m = buttons.listMessage(o)
		return sender.sendMessage(to, m.message, m.opts)
	}
	/** Template buttons: quick replies, a link and a phone number (`templateMessage`). */
	async sendTemplate(to: string, o: buttons.TemplateOptions): Promise<string> {
		const { sender } = await this.#live()
		const m = buttons.templateMessage(o)
		return sender.sendMessage(to, m.message, m.opts)
	}
	/** Answer a buttons message; the tapped button's id and text come from the received message. */
	replyToButtons = (to: string, id: string, displayText: string) =>
		this.sendMessage(to, buttons.buttonsResponse(id, displayText))
	replyToList = (to: string, rowId: string, title: string, description?: string) =>
		this.sendMessage(to, buttons.listResponse(rowId, title, description))
	replyToTemplate = (to: string, id: string, displayText: string, index = 0) =>
		this.sendMessage(to, buttons.templateButtonReply(id, displayText, index))
	replyToNativeFlow = (to: string, name: string, params: Record<string, unknown>, bodyText = '') =>
		this.sendMessage(to, buttons.interactiveResponse(name, params, bodyText))
	/** A Meta AI style answer with text, code, table, LaTeX, map and images. */
	async sendRichResponse(to: string, o: RichResponseOptions): Promise<string> {
		const { sender } = await this.#live()
		const m = richResponse(o)
		return sender.sendMessage(to, m.message, m.opts)
	}

	/**
	 * Raw HTML as a Meta AI answer (experimental on WhatsApp's side). Rendered as markup and not sanitised: pass only
	 * HTML you wrote, never received or generated text. Calling this method is the opt-in.
	 */
	sendHtml = (to: string, html: string) => this.sendRichResponse(to, { html, allowRawHtml: true })

	// ---- reports ----------------------------------------------------------------------------

	readonly #reports = new report.ReportStore()

	async #sendReport(
		kind: report.ReportKind,
		jid: string,
		o: report.ReportOptions,
	): Promise<{ reportId?: string; response: BinaryNode }> {
		const { receiver } = await this.#live()
		// The server's answer to the spam IQ: a `<iq type="result">` carrying `<report id>` on success. An
		// error (548 report-token-validation-fail, 400, 403, 429, ...) rejects with an `IqError` instead, whose
		// `.code` and `.node` the caller can inspect. `response` is the raw node so a host can log it verbatim.
		const res = await receiver.request(report.buildReport(kind, jid, receiver.nextId(), o))
		const id = report.reportId(res)
		return { ...(id && { reportId: id }), response: res }
	}

	/**
	 * Report a user to WhatsApp, as "Report" in the contact menu does. The latest 5 messages of the chat go along as
	 * evidence unless you pass `messages` or `withMessages: false`. `block: true` blocks the contact afterwards
	 * ("Block contact and delete chat" additionally with `deleteChat: true`).
	 */
	async reportUser(
		jid: string,
		o: report.ReportOptions & {
			block?: boolean
			deleteChat?: boolean
			withMessages?: boolean
		} = {},
	): Promise<{ reportId?: string; blocked: boolean; response: BinaryNode }> {
		const messages = o.messages ?? (o.withMessages === false ? [] : this.#reports.recent(jid, 5))
		const sent = await this.#sendReport('user', jid, { ...o, messages })
		if (o.block) await this.blockUser(jid, { entryPoint: o.flow ?? 'overflow_menu_block' })
		if (o.block && o.deleteChat) await this.deleteChat(jid)
		return { ...sent, blocked: !!o.block }
	}
	/**
	 * Report a group. `leave: true` leaves it afterwards ("Exit group and report"). The group name is looked up when
	 * you do not give `subject`.
	 */
	async reportGroup(
		group: string,
		o: report.ReportOptions & { leave?: boolean; withMessages?: boolean } = {},
	): Promise<{ reportId?: string; left: boolean }> {
		const subject = o.subject ?? (await this.groups.metadata(group)).subject
		const messages = o.messages ?? (o.withMessages === false ? [] : this.#reports.recent(group, 5))
		const sent = await this.#sendReport('group', group, { ...o, subject, messages })
		if (o.leave) await this.groups.leave(group)
		return { ...sent, left: !!o.leave }
	}
	/** Report a channel (`unfollow: true` leaves it afterwards). */
	async reportChannel(
		channel: string,
		o: report.ReportOptions & { unfollow?: boolean; withMessages?: boolean } = {},
	): Promise<{ reportId?: string }> {
		const subject = o.subject ?? (await this.newsletters.metadata('jid', channel)).name ?? ''
		const messages =
			o.messages ?? (o.withMessages === false ? [] : this.#reports.recent(channel, 5))
		const sent = await this.#sendReport('newsletter', channel, { ...o, subject, messages })
		if (o.unfollow) await this.newsletters.unfollow(channel)
		return sent
	}
	/** Tell a group's admins about a message (it shows in their "reported messages"). */
	async reportToAdmins(group: string, messageId: string): Promise<void> {
		const { receiver } = await this.#live()
		await receiver.request(report.reportToAdmins(group, receiver.nextId(), messageId))
	}
	/** Group setting: may members report messages to the admins? */
	async setMemberReportsAllowed(group: string, allow: boolean): Promise<void> {
		const { receiver } = await this.#live()
		await receiver.request(report.setMemberReports(group, receiver.nextId(), allow))
	}

	/** Ask a contact to pay (`amount1000` is thousandths of the currency unit). */
	requestPayment = (to: string, p: payments.PaymentRequestInput) =>
		this.sendMessage(to, payments.requestPayment(to, p))
	/** Answer a payment request with a payment note. */
	sendPaymentNote = (
		to: string,
		request: MessageKey,
		o?: { note?: string; transactionData?: string },
	) => this.sendMessage(to, payments.sendPayment(request, o))
	declinePaymentRequest = (to: string, request: MessageKey) =>
		this.sendMessage(to, payments.declinePaymentRequest(request))
	cancelPaymentRequest = (to: string, request: MessageKey) =>
		this.sendMessage(to, payments.cancelPaymentRequest(request))
	/** Payments account settings (passkey, recovery check, UPI onboarding). */
	readonly payments: payments.Payments = new payments.Payments((q, v, p) => this.mex(q, v, p))

	#wamSeq = 0
	/** Report usage-statistics events (WAM) the way WhatsApp Web does. `name`s are in `WAM_EVENTS`. */
	async sendWam(events: WamEvent[]): Promise<void> {
		const { receiver } = await this.#live()
		const buffer = encodeWam(events, this.#wamSeq)
		this.#wamSeq = (this.#wamSeq + 1) & 0xffff
		await receiver.request({
			tag: 'iq',
			attrs: { to: 's.whatsapp.net', type: 'set', xmlns: 'w:stats' },
			content: [
				{ tag: 'add', attrs: { t: String(Math.round(Date.now() / 1000)) }, content: buffer },
			],
		})
	}
	/** Send a quiz: a single-choice poll with a right answer (`correctAnswer` must be one of `values`). */
	async sendQuiz(
		to: string,
		name: string,
		values: string[],
		correctAnswer: string,
	): Promise<string> {
		const { sender } = await this.#live()
		const p = extras.poll(name, values, 1, { correctAnswer })
		return sender.sendMessage(to, p.message, p.opts)
	}
	/**
	 * Channel poll or quiz whose options are images (`images[i]` belongs to `values[i]`). Like the phone, every option
	 * image goes out first as its own post pointing at the poll's id, then the poll itself.
	 */
	async sendImagePoll(
		to: string,
		name: string,
		values: string[],
		images: MediaSource[],
		o: { correctAnswer?: string } = {},
	): Promise<string> {
		if (images.length !== values.length) throw new Error('one image per option')
		const { sender, meId } = await this.#live()
		const conn = await this.#getMediaConn()
		const parentId = generateMessageId(meId)
		const hashes: string[] = []
		for (const [i, img] of images.entries()) {
			const raw = media.rawMedia(await toBytes(img))
			const uploaded = await media.uploadMedia(conn, 'image', raw, fetch, true)
			hashes.push(media.pollOptionHash(values[i]!, raw.fileSha256))
			await sender.sendMessage(
				to,
				{
					pollCreationOptionImageMessage: {
						message: {
							imageMessage: {
								url: uploaded.url,
								directPath: uploaded.directPath,
								fileSha256: raw.fileSha256,
								fileLength: raw.fileLength,
								mimetype: 'image/jpeg',
								caption: values[i],
								...(uploaded.thumbnail && {
									thumbnailDirectPath: uploaded.thumbnail.directPath,
									thumbnailSha256: uploaded.thumbnail.sha256,
								}),
								contextInfo: { mediaDomainInfo: { mediaKeyDomain: 'MEDIA_KEY_DOMAIN_NON_E2EE' } },
							},
						},
					},
					messageContextInfo: {
						messageAssociation: {
							associationType: 'MEDIA_POLL',
							parentMessageKey: { remoteJid: to, fromMe: true, id: parentId },
						},
					},
				},
				{ encAttrs: { mediatype: 'image' } },
			)
		}
		const p = extras.poll(name, values, 1, { ...o, optionImageHashes: hashes })
		return sender.sendMessage(to, p.message, { ...p.opts, messageId: parentId })
	}
	/** Send a question (the audience answers in a box). */
	async sendQuestion(to: string, text: string): Promise<string> {
		const { sender } = await this.#live()
		const q = extras.question({
			extendedTextMessage: { text, previewType: 'NONE', contextInfo: { isQuestion: true } },
		})
		return sender.sendMessage(to, q.message, q.opts)
	}
	sendQuestionImage = (to: string, data: MediaSource, question: string, opts: MediaOptions = {}) =>
		this.sendMedia(to, 'image', data, { ...opts, caption: question, isQuestion: true })
	/** Send a video with a song attached (the app's "music" post; the video is what plays). */
	sendMusic = (
		to: string,
		video: MediaSource,
		music: extras.MusicInfo,
		opts: MediaOptions = {},
	) => {
		const parts = extras.musicParts(music)
		return this.sendMedia(to, 'video', video, {
			...opts,
			contextInfo: { ...opts.contextInfo, ...parts.contextInfo },
			fields: { ...opts.fields, ...parts.fields },
			// Only channels carry the song marker; in a group it is rejected.
			...(to.endsWith('@newsletter') && {
				extraNodes: [{ tag: 'meta', attrs: { contenttype: 'song' } }],
			}),
		})
	}
	async sendLocation(
		to: string,
		latitude: number,
		longitude: number,
		o: { name?: string; address?: string } = {},
	) {
		return this.sendMessage(to, extras.location(latitude, longitude, o))
	}
	async sendContact(to: string, name: string, phoneE164: string) {
		return this.sendMessage(to, extras.contactCard(name, extras.vcardFor(name, phoneE164)))
	}
	/** Decline an incoming call (`call.callId`, `call.creator ?? call.from`). */
	async rejectCall(callId: string, callCreator: string): Promise<void> {
		const { receiver } = await this.#live()
		receiver.sendNode(callEvents.rejectCall(callId, callCreator, receiver.nextId()))
	}
	/** Set our own profile picture (square JPEG), or a group's when `jid` is given. */
	updateProfilePicture = (jpeg: Uint8Array, jid?: string) =>
		contacts.updateProfilePicture(this.#q, jpeg, jid)
	removeProfilePicture = (jid?: string) => contacts.removeProfilePicture(this.#q, jid)

	/** Remember the account's display name (used for presence). */
	setName(name: string): void {
		if (!this.#creds.me) throw new Error('not paired')
		this.#creds.me.name = name
		saveAuthCreds(this.#credsPath, this.#creds)
	}

	/** Get presence updates for a contact. Re-sent automatically after a reconnect (the server forgets it otherwise). */
	async subscribePresence(jid: string): Promise<void> {
		const { receiver } = await this.#live()
		this.#presenceSubscriptions.add(jid)
		receiver.sendNode(msg.presenceSubscribe(jid, receiver.nextId()))
	}

	/** Stop getting presence updates for a contact subscribed to with `subscribePresence`. */
	async unsubscribePresence(jid: string): Promise<void> {
		const { receiver } = await this.#live()
		this.#presenceSubscriptions.delete(jid)
		receiver.sendNode(msg.presenceUnsubscribe(jid, receiver.nextId()))
	}

	/**
	 * Log this device out of the account: tell WhatsApp to unlink it, then close. The phone shows the device gone from
	 * "Linked devices". `deleteAuth` also erases the saved login (credentials, Signal keys, app-state) from `authDir`;
	 * without it the files stay, but they no longer work.
	 */
	async logout(o: { deleteAuth?: boolean } = {}): Promise<void> {
		const me = this.#creds.me?.id
		if (me) {
			const { receiver } = await this.#live()
			// the server may close the socket before it answers
			await receiver.request(removeDeviceNode(me)).catch(() => undefined)
		}
		this.close('logged-out')
		if (o.deleteAuth) {
			rmSync(this.#credsPath, { force: true })
			rmSync(this.#signalDir, { recursive: true, force: true })
			rmSync(join(this.#signalDir, '..', 'app-state'), { recursive: true, force: true })
		}
	}

	/** Close the connection and stop reconnecting. */
	close(reason = 'client-close'): void {
		this.#stopped = true
		this.#teardown()
		this.#conn?.close(reason)
		this.logger.close(reason)
		if (this.#guestTmp) rmSync(this.#guestTmp, { recursive: true, force: true })
	}

	// ---- internals -----------------------------------------------------------------------------

	async #resolveVersion(): Promise<ClientConfig> {
		try {
			const { body } = await loggedFetch(this.logger, 'https://web.whatsapp.com/sw.js')
			const rev = body.match(/\\?"client_revision\\?":\s*(\d+)/)?.[1]
			if (rev) {
				this.logger.event('version.resolved', { revision: rev })
				return { ...this.#config, version: [2, 3000, Number(rev)] }
			}
			this.logger.event('version.fallback', { reason: 'no client_revision in sw.js' })
		} catch (error) {
			this.logger.event('version.fallback', { reason: 'fetch failed', error })
		}
		return this.#config
	}

	#teardown(): void {
		this.#www.invalidate()
		clearTimeout(this.#qrTimer)
		clearTimeout(this.#keepAlive)
		// Whatever is still waiting for the server can never be answered on this socket: reject it now with a
		// typed error instead of leaving it to the request timeout.
		this.#receiver?.failPending(new ConnectionClosedError())
		this.#receiver = undefined
		this.#sender = undefined
		this.#appState = undefined
		this.#isOpen = false
	}

	/**
	 * One-time `guest_reg` HTTP call for guest mode; cached so a reconnect does not re-register.
	 * Brackets it with the same `pre_pn_client_log` beacons a real browser guest session sends, under
	 * one shared `access_session_id`/`expid` (see `newGuestSession()` in `guest.ts`) — not required for
	 * `guest_reg` or the login to work, done to match the real client's request pattern.
	 */
	async #registerGuest(): Promise<void> {
		const session = (this.#guestSession ??= newGuestSession())
		// Accept either a bare token or a full call-link URL, same as joinCallLink().
		const inviteCode = callSig.parseCallLinkToken(this.#options.guest!.inviteCode)
		void guestPreFlightLog('guest_calling_join_clicked', session, this.#config)
		const r = await guestReg(this.#creds, this.#config, {
			...this.#options.guest!,
			inviteCode,
			accessSessionId: session.accessSessionId,
			fingerprint: session.fingerprint,
		})
		this.logger.event('guest.registered', { status: r.status, inviteCode, lid: r.lid })
		if (r.status !== 200)
			throw new Error(`guest_reg failed: HTTP ${r.status} ${r.body.slice(0, 300)}`)
		this.#guestLid = r.lid
		if (r.lid) this.#creds.me = { id: r.lid, lid: r.lid }
		this.#guestRegistered = true
		void guestPreFlightLog('guest_calling_join_success', session, this.#config)
	}

	#start(): void {
		this.#terminal = undefined
		if (this.#isGuest && !this.#guestRegistered) {
			this.#events.emit('connection', { state: 'connecting' })
			void this.#registerGuest()
				.then(() => this.#startConnection())
				.catch((error) => {
					this.logger.event('guest.reg-failed', error)
					this.#events.emit('close', { reason: 'guest-registration-failed', willReconnect: false })
					this.#events.emit('connection', {
						state: 'close',
						reason: 'guest-registration-failed',
						willReconnect: false,
					})
				})
			return
		}
		this.#startConnection()
	}

	#startConnection(): void {
		const paired = Boolean(this.#creds.me)
		const payload = this.#isGuest
			? guestPayload(this.#creds, this.#config, this.#guestLid)
			: paired
				? loginPayload(this.#creds, this.#config)
				: registrationPayload(this.#creds, this.#config)
		this.logger.event('client.start', {
			mode: this.#isGuest ? 'guest' : paired ? 'login' : 'register',
			version: this.#config.version,
			me: this.#creds.me,
		})
		const conn: Connection = new Connection(
			this.logger,
			this.#creds,
			payload,
			{
				onOpen: () => {},
				onNode: (node) => this.#handle(conn, node),
				onClose: ({ code, reason: closeReason }) => {
					// Consumed exactly once per close: set by #handle on a non-terminal <stream:error> that
					// changes how THIS reconnect should behave (see streamErrorReconnectHint).
					const hint = this.#reconnectHint
					this.#reconnectHint = undefined
					// A connection that stayed up long enough counts as recovered: the next disconnect (if any)
					// starts the backoff fresh instead of inheriting however far a much earlier run of failures
					// had climbed.
					if (
						this.#connectedAt !== undefined &&
						Date.now() - this.#connectedAt >= BACKOFF_STABLE_RESET_MS
					)
						this.#reconnectAttempt = 0
					this.#connectedAt = undefined
					this.#teardown()
					// The reason the server gave for ending the session (if it did) beats the bare socket close.
					const reason = this.#terminal ?? closeReason
					const willReconnect =
						!this.#stopped &&
						!this.#terminal &&
						(this.#options.autoReconnect ?? true) &&
						Boolean(this.#creds.me) &&
						reason !== 'logged-out'
					this.#events.emit('close', { ...(code !== undefined && { code }), reason, willReconnect })
					this.#events.emit('connection', {
						state: willReconnect ? 'connecting' : 'close',
						reason,
						...(code !== undefined && { code }),
						willReconnect,
						loggedOut: reason === 'logged-out',
					})
					if (willReconnect) {
						// `515` ("restart required") is routine and server-expected: reconnect right away,
						// without touching the backoff count either way. `429` (rate limited) gets an extra
						// penalty on top of the normal increment, so the next wait is noticeably longer instead
						// of retrying at the same cadence against a server that just asked us to slow down.
						if (hint === 'penalty')
							this.#reconnectAttempt = Math.min(this.#reconnectAttempt + 5, BACKOFF_MAX_ATTEMPTS)
						const delay =
							hint === 'immediate' ? 0 : backoffDelayMs(fibonacciBackoffMs(this.#reconnectAttempt))
						if (hint !== 'immediate')
							this.#reconnectAttempt = Math.min(this.#reconnectAttempt + 1, BACKOFF_MAX_ATTEMPTS)
						setTimeout(() => !this.#stopped && this.#start(), delay)
					} else this.logger.close('disconnect', { code, reason })
				},
			},
			undefined,
			this.#isGuest ? this.#guestSession?.fingerprint.userAgent : undefined,
		)
		this.#conn = conn
		this.#events.emit('connection', { state: 'connecting' })
		conn.connect()
		// The real guest page fetches this (a plain health check, no params) right as its WS opens.
		if (this.#isGuest)
			void loggedFetch(this.logger, 'https://web.whatsapp.com/status.json').catch(() => {})
	}

	/**
	 * Keeps the connection alive and detects a half-open socket (sends still succeed, nothing ever comes
	 * back) that a bare ack/receipt flow would never otherwise notice. Ticks every 15-30s, randomized so
	 * many clients reconnecting after an outage don't all ping in lockstep:
	 * - Real data (any inbound node) more recent than 15s ago stands in for a ping; skipped, not a failure.
	 * - Otherwise sends a `w:p` ping and waits for its own 20s answer deadline (`receiver.request`'s own
	 *   timeout). Three consecutive unanswered pings force a reconnect instead of waiting for TCP to
	 *   notice the socket is actually dead, which can take far longer than a chat client should tolerate.
	 */
	#scheduleKeepAlive(conn: Connection, receiver: Receiver): void {
		const interval =
			KEEP_ALIVE_INTERVAL_MIN_MS +
			Math.random() * (KEEP_ALIVE_INTERVAL_MAX_MS - KEEP_ALIVE_INTERVAL_MIN_MS)
		this.#keepAlive = setTimeout(() => {
			if (conn.state !== 'open') return
			if (Date.now() - this.#lastDataReceived < KEEP_ALIVE_SKIP_IF_RECENT_MS) {
				this.#keepAliveFailures = 0
				this.#scheduleKeepAlive(conn, receiver)
				return
			}
			let gaveUp = false
			void receiver
				.request({ tag: 'iq', attrs: { to: 's.whatsapp.net', type: 'get', xmlns: 'w:p' } })
				.then((res) => {
					this.#keepAliveFailures = 0
					const t = Number(res.attrs['t'])
					if (t > 1_000_000_000) this.#serverOffsetMs = t * 1000 - Date.now()
				})
				.catch((e) => {
					this.#keepAliveFailures++
					this.logger.event('keepalive.failed', {
						consecutiveFailures: this.#keepAliveFailures,
						error: e,
					})
					if (this.#keepAliveFailures >= KEEPALIVE_MAX_CONSECUTIVE_FAILURES) {
						gaveUp = true
						this.logger.event('keepalive.dead-socket', {})
						conn.close('keepalive-dead-socket')
					}
				})
				.finally(() => {
					if (!gaveUp && conn.state === 'open') this.#scheduleKeepAlive(conn, receiver)
				})
		}, interval)
	}

	#handle(conn: Connection, node: BinaryNode): void {
		this.#lastDataReceived = Date.now()
		const failure = classifyServerFailure(node)
		if (failure) {
			// The server will refuse every retry: stop here and say why, instead of reconnecting in a loop.
			this.#terminal = failure
			this.#stopped = true
			this.logger.event('server.terminal', { reason: failure, node })
			conn.close(failure)
			return
		}
		const hint = streamErrorReconnectHint(node)
		if (hint) {
			this.#reconnectHint = hint
			this.logger.event('server.reconnect-hint', { hint, node })
			return
		}
		if (this.#receiver?.handle(node)) return
		const child = (tag: string) =>
			Array.isArray(node.content) ? node.content.find((c) => c.tag === tag) : undefined

		if (node.tag === 'presence' || node.tag === 'chatstate') {
			const p = parsePresence(node)
			if (p) this.#events.emit('presence', p)
			return
		}
		if (node.tag === 'ib') {
			const preview = parseOfflinePreview(node)
			if (preview) this.#events.emit('offline.preview', preview)
			const done = parseOfflineCompleted(node)
			if (done) this.#events.emit('offline.completed', done)
		}
		const dirty = node.tag === 'ib' ? child('dirty') : undefined
		if (dirty) {
			if (dirty.attrs['type'] === 'account_sync') void this.#appState?.sync()
			// Tell the server we handled the dirty bit so it does not repeat it.
			conn.send({
				tag: 'iq',
				attrs: {
					to: 's.whatsapp.net',
					type: 'set',
					xmlns: 'urn:xmpp:whatsapp:dirty',
					id: this.#receiver?.nextId() ?? 'dirty',
				},
				content: [
					{
						tag: 'clean',
						attrs: {
							type: dirty.attrs['type'] ?? '',
							...(dirty.attrs['timestamp'] && { timestamp: dirty.attrs['timestamp'] }),
						},
					},
				],
			})
			return
		}
		// The companion_hello / companion_finish iqs below are sent with `conn.send` (no `Receiver` exists yet
		// during pairing), so a server rejection of either would otherwise vanish silently: the id matches
		// nothing, `#receiver?.handle` is a no-op, and no later branch here looks at a bare `iq type="error"`.
		// Surface it instead, so a code that was never actually accepted does not sit on screen forever.
		if (
			node.tag === 'iq' &&
			node.attrs['type'] === 'error' &&
			this.#pairing &&
			(node.attrs['id'] === this.#pairing.helloId || node.attrs['id'] === this.#pairing.finishId)
		) {
			this.logger.event('pairing-code.rejected', {
				phone: this.#pairing.phone,
				detail: node.content,
			})
			this.#pairing = undefined
			conn.close('pairing-code-rejected')
			return
		}
		const pairDevice = node.tag === 'iq' && child('pair-device')
		if (pairDevice) {
			conn.send({
				tag: 'iq',
				attrs: { to: 's.whatsapp.net', type: 'result', id: node.attrs['id'] ?? '' },
			})
			const phone = this.#options.pairWithPhoneNumber
			if (phone) {
				// Pairing-code mode: no QR; ask the phone for a code instead.
				if (!this.#pairing) {
					// Already validated and uppercased in the constructor; normalize again rather than trust
					// that nothing in between changed it.
					const code = this.#options.customPairingCode
						? normalizePairingCode(this.#options.customPairingCode)
						: generatePairingCode()
					// Fixed before the request goes out (not inside the `.then`), so a fast error reply can
					// never arrive before `#pairing.helloId` is there to match it against.
					const helloId = `pc-${Date.now().toString(36)}`
					this.#pairing = { phone, code, helloId }
					void companionHello(this.#creds, phone, code, this.#config.browser)
						.then((hello) => {
							conn.send({ ...hello, attrs: { ...hello.attrs, id: helloId } })
							this.logger.event('pairing-code.requested', { phone })
							this.#events.emit('pairing-code', { code })
							this.#events.emit('connection', { state: 'connecting', pairingCode: code })
						})
						.catch((error) => this.logger.event('pairing-code.error', error))
				}
				return
			}
			const refs = (pairDevice.content as BinaryNode[]).filter((c) => c.tag === 'ref')
			let ms = 60_000
			const next = () => {
				const ref = refs.shift()
				if (!ref) {
					this.logger.event('qr.exhausted')
					conn.close('qr-timeout')
					return
				}
				const qr = qrString(Buffer.from(ref.content as Uint8Array).toString('utf8'), this.#creds)
				this.logger.event('qr.generated', { qr })
				this.#events.emit('qr', { qr })
				this.#events.emit('connection', { state: 'connecting', qr })
				this.#qrTimer = setTimeout(next, ms)
				ms = 20_000
			}
			next()
			return
		}
		if (
			node.tag === 'notification' &&
			node.attrs['type'] === 'link_code_companion_reg' &&
			this.#pairing
		) {
			conn.send({
				tag: 'ack',
				attrs: {
					id: node.attrs['id'] ?? '',
					to: node.attrs['from'] ?? '',
					class: 'notification',
					type: 'link_code_companion_reg',
				},
			})
			const p = this.#pairing
			const finishId = `pf-${Date.now().toString(36)}`
			this.#pairing = { ...p, finishId }
			void companionFinish(node, this.#creds, p.phone, p.code)
				.then((r) => {
					if (!r) return this.logger.event('pairing-code.empty-notification')
					this.#creds.advSecretKey = r.advSecretKey
					saveAuthCreds(this.#credsPath, this.#creds)
					conn.send({ ...r.finish, attrs: { ...r.finish.attrs, id: finishId } })
					this.logger.event('pairing-code.finish-sent')
				})
				.catch((error) => this.logger.event('pairing-code.error', error))
			return
		}
		if (node.tag === 'iq' && child('pair-success')) {
			clearTimeout(this.#qrTimer)
			try {
				const { reply, update } = handlePairSuccess(node, this.#creds)
				this.#creds = { ...this.#creds, ...update }
				saveAuthCreds(this.#credsPath, this.#creds)
				this.logger.event('pair.success', { me: this.#creds.me, platform: this.#creds.platform })
				this.#events.emit('paired', {
					id: this.#creds.me!.id,
					...(this.#creds.me!.lid && { lid: this.#creds.me!.lid }),
				})
				this.#events.emit('connection', { state: 'connecting', newLogin: true })
				conn.send(reply)
			} catch (error) {
				this.logger.event('pair.error', error)
				conn.close('pair-verification-failed')
			}
			return
		}
		if (node.tag === 'success') {
			const t = Number(node.attrs['t'])
			if (t > 1_000_000_000) this.#serverOffsetMs = t * 1000 - Date.now()
			this.#ready = this.#onLoggedIn(conn)
			return
		}
		if (
			node.tag === 'iq' &&
			node.attrs['type'] === 'get' &&
			node.attrs['xmlns'] === 'urn:xmpp:ping'
		) {
			conn.send({
				tag: 'iq',
				attrs: { to: 's.whatsapp.net', type: 'result', id: node.attrs['id'] ?? '' },
			})
		}
	}

	#onAppState(e: AppStateEvent): void {
		this.#events.emit('app-state', e)
		const i = interpret(e)
		if (i.chat) this.#events.emit('chat.update', i.chat)
		if (i.contact) this.#events.emit('contact.update', i.contact)
		if (i.pushName && this.#creds.me && this.#creds.me.name !== i.pushName) {
			this.#creds.me.name = i.pushName
			saveAuthCreds(this.#credsPath, this.#creds)
		}
	}

	async #onLoggedIn(conn: Connection): Promise<void> {
		const creds = this.#creds
		const storage = new FileSignalStorage(
			this.#signalDir,
			creds.signedIdentityKey,
			creds.registrationId,
		)
		await storage.storeSignedPreKey(creds.signedPreKey.keyId, creds.signedPreKey.record)
		this.#signalStorage = storage
		const cipher = createSignalCipher(storage)
		const lids = new LidMap(join(this.#signalDir, 'lid-map.json'))
		this.#lids = lids
		if (creds.me?.lid) lids.set(creds.me.id, creds.me.lid)
		const receiver = new Receiver({
			creds,
			saveCreds: () => saveAuthCreds(this.#credsPath, creds),
			storage,
			lids,
			cipher,
			logger: this.logger,
			send: (n) => conn.send(n),
			onMessage: (m) => {
				this.#reports.add({
					id: m.id,
					t: m.timestamp ?? Math.floor(Date.now() / 1000),
					fromMe: false,
					chat: m.from,
					...(m.participant && { participant: m.participant }),
					message: m.message,
					...(m.reporting && { reporting: m.reporting }),
					// The key is derived with our JID in the same addressing as the sender's.
					...(this.#creds.me && {
						meId: (m.from.endsWith('@g.us')
							? m.from
							: (m.participant ?? m.from).endsWith('@lid') && this.#creds.me.lid
								? this.#creds.me.lid
								: this.#creds.me.id
						).replace(/:\d+@/, '@'),
					}),
				})
				this.#events.emit('message', m)
				if (
					m.from.endsWith('@g.us') &&
					(m.message as Record<string, unknown>)['messageHistoryBundle']
				)
					void this.readGroupHistory(m)
						.then((h) => {
							this.logger.event('history.group', {
								group: h.group,
								messages: h.messages.length,
								skipped: h.skipped.length,
							})
							this.#events.emit('history.group', h)
						})
						.catch((error) =>
							this.logger.event(
								error instanceof GroupHistoryRejectedError
									? 'history.group.rejected'
									: 'history.group.error',
								error instanceof GroupHistoryRejectedError
									? { reason: error.reason, group: m.from }
									: error,
							),
						)
			},
			onHistory: (n) => {
				void loadHistory(n)
					.then((chunk) => {
						this.logger.event('history.chunk', {
							syncType: chunk.syncType,
							progress: chunk.progress,
							chats: chunk.chats.length,
							messages: chunk.chats.reduce((a, c) => a + c.messages.length, 0),
						})
						for (const m of chunk.lidMappings) lids.set(m.pn, m.lid)
						if (chunk.nctSalt) {
							this.#creds.nctSalt = chunk.nctSalt
							saveAuthCreds(this.#credsPath, this.#creds)
						}
						this.#events.emit('history', chunk)
					})
					.catch((error) => this.logger.event('history.error', error))
			},
			onChannelStatus: (node) => {
				const T = protoType('Message')
				const e = parseChannelStatus(node, (b) =>
					T.toObject(T.decode(b), { longs: String, enums: String }),
				)
				if (e) this.#events.emit('channel.status', e)
			},
			onCall: (node) => {
				const c = callEvents.parseCall(node)
				if (c) this.#trackCall(c, node)
				if (c) this.#events.emit('call', { ...c, node })
			},
			onReceipt: (node) => {
				// Receipts are keyed by (chat, id): a bare id is not unique across chats.
				if (node.attrs['from']) {
					const r = parseReceipt(node)
					this.#events.emit('receipt', r)
					const fake = detectFakeChat(r, this.#sentIds, (jid) => {
						try {
							const u = jidDecode(jid).user
							return (
								(!!creds.me && jidDecode(creds.me.id).user === u) ||
								(!!creds.me?.lid && jidDecode(creds.me.lid).user === u)
							)
						} catch {
							return false
						}
					})
					if (fake) this.#events.emit('fake-chat', fake)
				}
				if (node.attrs['type'] === 'retry' && node.attrs['from'])
					void this.#sender
						?.handleRetryReceipt(node)
						.catch((e) => this.logger.event('retry.error', e))
			},
			onUnavailable: (m) => {
				this.#events.emit('message.unavailable', {
					key: {
						remoteJid: m.from,
						id: m.id,
						fromMe: false,
						...(m.participant && { participant: m.participant }),
					},
					reason: m.reason,
					...(m.kind && { kind: m.kind }),
					...(m.timestamp && { timestamp: m.timestamp }),
					...(m.pushName && { pushName: m.pushName }),
				})
			},
			onUndecryptable: (key) => {
				this.#events.emit('message.undecryptable', { key })
				if (!this.#autoRecover) return
				// At most 10 requests a minute: a burst of broken messages must not flood the phone.
				const now = Date.now()
				this.#recoverTimes = this.#recoverTimes.filter((t) => now - t < 60_000)
				if (this.#recoverTimes.length >= 10) return
				this.#recoverTimes.push(now)
				void this.requestPlaceholderResend(key).catch((e) =>
					this.logger.event('recover.resend-failed', e),
				)
			},
			onResentMessage: (bytes) => {
				const t = protoType('WebMessageInfo')
				const w = t.toObject(t.decode(bytes), { bytes: Buffer, longs: Number }) as {
					key?: MessageKey
					message?: Record<string, unknown>
					messageTimestamp?: number
				}
				if (w.key && w.message)
					this.#events.emit('message.resent', {
						key: w.key,
						message: w.message,
						...(w.messageTimestamp !== undefined && { timestamp: Number(w.messageTimestamp) }),
					})
			},
			onFullHistorySyncResponse: (r) => this.#events.emit('history.full-sync-response', r),
			onAppStateKeys: (keys) => {
				this.#appState?.addKeys(keys)
				void this.#appState?.sync()
			},
			onNotification: (node) => {
				const type = node.attrs['type'] ?? ''
				this.#events.emit('notification', { type, node })
				// A claimed LID<->phone-number pairing agrees with what we already trust (or we trust
				// neither direction yet) - never used to let a claim overwrite an existing, different
				// mapping. Both the group-participant and contacts-notification sources below are less
				// authoritative than the stanza-attrs pairs `noteLidFromAttrs` trusts unconditionally (those
				// describe the stanza's own sender/participant, not an arbitrary third party it mentions).
				const lidPairAgrees = (pnJid: string, lidJid: string): boolean => {
					try {
						const pn = jidDecode(pnJid).user
						const lid = jidDecode(lidJid).user
						const curLid = lids.lidUser(pn)
						const curPn = lids.pnUser(lid)
						return (!curLid || curLid === lid) && (!curPn || curPn === pn)
					} catch {
						return false
					}
				}
				if (type === 'privacy_token') {
					const from = node.attrs['sender_lid'] ?? node.attrs['from'] ?? ''
					this.#tcTokens.storeFrom(node, from.replace(/:\d+@/, '@'))
				}
				if (type === 'w:gp2')
					for (const n of parseGroupNotification(node)) {
						// A participant just added/promoted/etc. with both forms given is the normal way a
						// LID<->phone-number pairing is learned for someone in a shared group - the server
						// attaches both to the same <participant> child. Restricted to an actual lid/phone-number
						// pair (never two of the same kind) and to one that does not conflict with what we
						// already trust, the same policy the contacts-notification path below uses.
						for (const [jid, phoneNumber] of Object.entries(n.participantPhoneNumbers ?? {}))
							if (
								jid.endsWith('@lid') &&
								phoneNumber.endsWith('@s.whatsapp.net') &&
								lidPairAgrees(phoneNumber, jid)
							)
								lids.set(jid, phoneNumber)
						this.#events.emit('group.update', n)
					}
				if (type === 'server_sync') {
					const names = (Array.isArray(node.content) ? node.content : [])
						.filter((c) => c.tag === 'collection')
						.map((c) => c.attrs['name'] ?? '')
						.filter(Boolean)
					void this.#appState?.sync(names)
				}
				if (type === 'picture') {
					const p = parsePictureNotification(node)
					if (p) this.#events.emit('contact.picture', p)
				}
				if (type === 'status') {
					const s = parseStatusNotification(node)
					if (s) this.#events.emit('contact.about', s)
				}
				if (type === 'disappearing_mode') {
					const d = parseDisappearingModeNotification(node)
					if (d) this.#events.emit('contact.disappearing-mode', d)
				}
				if (type === 'contacts') {
					const c = parseContactsNotification(node)
					if (c) {
						// Mirrors WA Web's WAWebDBCreateLidPnMappings: a number change with both LID forms known
						// pairs up the old and new identities, not just the new one - but only when neither
						// pairing conflicts with one we already trust. This notification is one of the least
						// authoritative sources of a mapping (wacore's own learning policy seeds only genuinely
						// unseen LIDs for it and defers a conflict to a live usync instead of overwriting), so a
						// claim that disagrees with what we already have is dropped rather than applied blind.
						if (c.action === 'number-changed' && c.oldLid && c.newLid) {
							if (lidPairAgrees(c.oldJid, c.oldLid) && lidPairAgrees(c.newJid, c.newLid)) {
								lids.set(c.oldJid, c.oldLid)
								lids.set(c.newJid, c.newLid)
							}
						}
						this.#events.emit('contact.change', c)
					}
				}
				if (type === 'newsletter') {
					const n = parseNewsletterLiveUpdate(node)
					if (n) this.#events.emit('newsletter.live-update', n)
				}
				// A contact's device list changed (they linked / unlinked a device). Our own list arrives
				// nested inside account_sync below, handled there.
				if (type === 'devices') {
					const d = parseDevicesNotification(node)
					if (d) this.#events.emit('devices.update', d)
				}
				if (type === 'business') {
					const b = parseBusinessNotification(node)
					if (b) this.#events.emit('contact.business', b)
				}
				// Our own picture/privacy/blocklist changing from another linked device is only ever pushed
				// nested inside `account_sync`, never as its own top-level notification type - this is only
				// ever genuinely sent by the server about our own account, but check anyway rather than
				// trust the claim: a `from` that isn't ours (or missing, since the server's own account_sync
				// pushes have historically omitted it) is the only case worth acting on.
				if (type === 'account_sync') {
					const from = node.attrs['from']
					const isOwn = (() => {
						if (!from) return true
						try {
							const u = jidDecode(from).user
							return (
								(!!creds.me && jidDecode(creds.me.id).user === u) ||
								(!!creds.me?.lid && jidDecode(creds.me.lid).user === u)
							)
						} catch {
							return false
						}
					})()
					const childTags = new Set(
						(Array.isArray(node.content) ? node.content : []).map((c) => c.tag),
					)
					if (isOwn) {
						// Our own linked devices, pushed whenever one is added or removed - the live signal behind
						// a companion being linked or (as a `401` logout later proves) deregistered.
						if (childTags.has('devices')) {
							const d = parseDevicesNotification(node)
							if (d) this.#events.emit('devices.update', d)
						}
						if (childTags.has('picture'))
							this.#events.emit('self.picture', {
								...(node.attrs['t'] && { timestamp: Number(node.attrs['t']) }),
							})
						const blocklistChild = (Array.isArray(node.content) ? node.content : []).find(
							(c) => c.tag === 'blocklist',
						)
						if (blocklistChild)
							this.#events.emit('contact.blocklist', parseBlocklistNotification(blocklistChild))
						if (childTags.has('privacy'))
							this.fetchPrivacySettings()
								.then((settings) => this.#events.emit('self.privacy', settings))
								.catch((e) => this.logger.event('privacy.refetch-failed', e))
					}
				}
			},
			onIdentityChange: (jid) => this.#events.emit('identity.changed', { jid }),
			// The primary phone (or another linked device) sent this one, not us specifically - still our
			// own account's send, so its id belongs in the same store `fake-chat` checks receipts against.
			onOwnDeviceSent: (id) => this.#sentIds.add(id),
		})
		this.#receiver = receiver
		this.#appState = new AppStateSync({
			dir: join(this.#signalDir, '..', 'app-state'),
			request: (n) => receiver.request(n),
			logger: this.logger,
			onEvent: (e) => this.#onAppState(e),
			onLabels: (view) => this.#events.emit('labels.update', view),
			onMissingKeys: (ids) => {
				// A key request belongs to the connection that noticed the gap: after a reconnect the new
				// connection runs its own sync, so a late call from this one must not go out on it.
				if (this.#receiver !== receiver) return
				void this.#sender
					?.sendPeerMessage({
						protocolMessage: {
							type: 'APP_STATE_SYNC_KEY_REQUEST',
							appStateSyncKeyRequest: { keyIds: ids.map((keyId) => ({ keyId })) },
						},
					})
					.catch((e) => this.logger.event('appstate.key-request-failed', e))
			},
		})
		this.#sender = new Sender({
			creds,
			storage,
			lids,
			cipher,
			receiver,
			logger: this.logger,
			senderKeyMemoryPath: join(this.#signalDir, 'sender-key-memory.json'),
			tc: this.#tcTokens,
			onSent: (id, to, m) => {
				receiver.rememberOwn(id, to, m)
				this.#sentIds.add(id)
				this.#reports.add({
					id,
					t: Math.floor(Date.now() / 1000),
					fromMe: true,
					chat: to,
					message: m,
				})
			},
			...(this.antiban && {
				gate: (to, m) => this.antiban!.gate(to, AntiBan.signature(signatureOf(m))),
			}),
		})
		try {
			await receiver.request({
				tag: 'iq',
				attrs: { to: 's.whatsapp.net', type: 'set', xmlns: 'passive' },
				content: [{ tag: 'active', attrs: {} }],
			})
			await receiver.ensurePreKeys()
			// Always try: with no key yet this only discovers which keys to ask the phone for.
			void this.#appState.sync()
			void receiver
				.validateDigestKey()
				.catch((e) => this.logger.event('prekeys.digest-check-failed', e))
		} catch (error) {
			this.logger.event('login.setup-failed', error)
		}
		// The server forgets presence subscriptions across a reconnect (a network blip, a server bounce -
		// exactly what autoReconnect already recovers from for the connection itself); re-send them all.
		for (const jid of this.#presenceSubscriptions)
			receiver.sendNode(msg.presenceSubscribe(jid, receiver.nextId()))
		this.#lastDataReceived = Date.now()
		this.#keepAliveFailures = 0
		this.#scheduleKeepAlive(conn, receiver)
		this.#isOpen = true
		this.#connectedAt = Date.now()
		this.#events.emit('open', { id: creds.me?.id ?? '' })
		// A key of unknown age (a creds file from before the timestamp existed) counts as due.
		if (!creds.signedPreKeyAt || Date.now() - creds.signedPreKeyAt >= SIGNED_PRE_KEY_INTERVAL_MS)
			void this.rotateSignedPreKey().catch((e) => this.logger.event('prekey.rotate-failed', e))
		this.#events.emit('connection', { state: 'open' })
	}
}
