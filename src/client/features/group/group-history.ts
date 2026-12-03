// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
// Receiving a group's shared history: a member who adds us (or approves us) may push the last messages of the
// group as one `Message.messageHistoryBundle`. The bundle is an ordinary end-to-end encrypted group message, but its
// payload is a media blob (HKDF info "Group History") holding a `GroupHistory` protobuf of WebMessageInfo entries.
// Anyone in the group can send such a message, so nothing in it is trusted until it has been checked here.
import { isJidGroup, jidNormalizedUser } from '../../../jid.js'
import { protoType } from '../../proto.js'
import { normalizeMessageContent } from '../message/content-type.js'
import { downloadMedia, mediaOf } from '../message/media.js'
import type { MediaRef } from '../message/media.js'
import type { GroupMetadata } from './groups.js'

/** Plaintext size ceiling for one bundle. A bundle holds at most a few hundred messages (no media, only their
 * previews), so anything near this is not a history. It also bounds the download (`MediaRef.fileLength`). */
export const MAX_GROUP_HISTORY_BYTES = 32 * 1024 * 1024
/** Hard ceiling per list, whatever the sender's own `messageCount` claims (the app offers "up to 100"). */
export const MAX_GROUP_HISTORY_MESSAGES = 1000
/** How far past the bundle's own send time a contained message may be dated (clock drift between devices). */
const CLOCK_SKEW_SECONDS = 300
/** Messages that must never be carried inside a history: protocol traffic (revokes, key shares, sync
 * notifications) and key distributions act on state when handled, and a nested bundle would let one message recurse. */
const NOT_SHAREABLE = [
	'protocolMessage',
	'senderKeyDistributionMessage',
	'fastRatchetKeySenderKeyDistributionMessage',
	'messageHistoryBundle',
	'messageHistoryNotice',
	'peerDataOperationRequestMessage',
] as const

/** Why a bundle was refused as a whole. */
export type GroupHistoryRejection =
	/** The message was not sent in a group. */
	| 'not_group'
	/** The bundle announces something other than `application/protobuf`, or a required field is absent. */
	| 'malformed'
	/** A hash is not 32 bytes (or the blob claims to be unencrypted), or the media key is not 32 bytes. */
	| 'bad_hash'
	/** The metadata does not carry receivers, a window timestamp and a message count. */
	| 'bad_metadata'
	/** We are not among `historyReceivers`: this bundle was not meant for us. */
	| 'not_a_receiver'
	/** The sender is not (or no longer) a member of the group. */
	| 'sender_not_member'
	/** The sender is a plain member and the group does not let members share history. */
	| 'sender_not_allowed'
	| 'download_failed'
	/** The blob decrypted but is not a `GroupHistory`. */
	| 'protobuf_parse_failed'

export class GroupHistoryRejectedError extends Error {
	constructor(
		readonly reason: GroupHistoryRejection,
		detail?: string,
		options?: { cause?: unknown },
	) {
		super(
			detail
				? `group history rejected (${reason}): ${detail}`
				: `group history rejected (${reason})`,
			options,
		)
		this.name = 'GroupHistoryRejectedError'
	}
}

/** Why one contained message was left out (the rest of the bundle is still delivered). */
export type GroupHistorySkipReason =
	/** `key.remoteJid` is not the bundle's group. */
	| 'invalid_jid'
	| 'non_hex_id'
	| 'missing_participant'
	/** Dated in the future (beyond the clock drift allowance) relative to the bundle itself. */
	| 'timestamp_after_bundle'
	/** Older than the oldest timestamp the sender declared for the bundle's window. */
	| 'timestamp_too_old'
	| 'not_shareable'
	| 'duplicate'
	| 'max_limit_reached'
	/** A comment or associated child whose parent is not part of the bundle. */
	| 'orphan_parent_not_in_bundle'
	| 'invalid_comment'

/** A `WebMessageInfo` as plain JSON (longs as strings, bytes as base64), with a checked key. */
export interface GroupHistoryMessage {
	key: { remoteJid: string; fromMe: boolean; id: string; participant?: string }
	/**
	 * Who vouches for this entry: the member who sent the bundle. A bundle is sender-attested, not
	 * authenticated - its sender can name any author in `key.participant` - so never present the author as
	 * verified. Different from `key.participant` whenever the bundle sender relays someone else's message.
	 */
	attestedBy: string
	/**
	 * Whether the named author is a current member of the group. Former members legitimately appear in a
	 * history, so a `false` here is not a rejection reason; it only means the claim cannot be cross-checked
	 * against the member list.
	 */
	authorIsMember: boolean
	messageTimestamp?: string | number
	message?: Record<string, unknown>
	pushName?: string
	[field: string]: unknown
}

export interface GroupHistorySkipped {
	id?: string
	reason: GroupHistorySkipReason
}

/** Children that belong to a counted message (album items, poll options, ...). Not part of `messageCount`. */
export interface GroupHistoryAssociated {
	parent: { id: string; remoteJid?: string; participant?: string }
	/** `MessageAssociation.AssociationType` name, e.g. `MEDIA_ALBUM`. */
	associationType?: string
	messages: GroupHistoryMessage[]
}

export interface GroupHistoryMetadata {
	historyReceivers: string[]
	nonHistoryReceivers: string[]
	/** Unix seconds. */
	oldestMessageTimestampInWindow: number
	/** Unix seconds; also covers older pinned messages. */
	oldestMessageTimestampInBundle?: number
	messageCount: number
}

/** A validated history bundle, as emitted by the `history.group` event. Nothing is stored for you. */
export interface GroupHistoryEvent {
	group: string
	/** Who sent the bundle (the member that shared the history with us). */
	sender: string
	/** Id of the bundle message itself. */
	bundleId: string
	metadata: GroupHistoryMetadata
	/** The history proper, in the order the sender packed them (newest first in the app). */
	messages: GroupHistoryMessage[]
	associated: GroupHistoryAssociated[]
	comments: GroupHistoryMessage[]
	/** Pinned messages older than the window. */
	pinned: GroupHistoryMessage[]
	/** Entries left out, with the reason. */
	skipped: GroupHistorySkipped[]
}

type Raw = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const num = (v: unknown): number | undefined => {
	if (v === undefined || v === null || v === '') return undefined
	const n = Number(v)
	return Number.isFinite(n) ? n : undefined
}
/** Metadata timestamps are seconds; tolerate a sender that wrote milliseconds. */
const seconds = (v: unknown): number | undefined => {
	const n = num(v)
	return n !== undefined && n > 1e11 ? Math.floor(n / 1000) : n
}
const bytesLength = (v: unknown): number =>
	typeof v === 'string' ? Buffer.from(v, 'base64').length : v instanceof Uint8Array ? v.length : 0
const asText = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** The sender-sent outer message with the checks every bundle must pass before anything is downloaded. */
export interface ParsedGroupHistoryBundle {
	ref: MediaRef
	metadata: GroupHistoryMetadata
}

/**
 * Parse-time checks of a received `messageHistoryBundle`: group chat, `application/protobuf`, 32-byte hashes and
 * key, a complete metadata block, and that we are one of its receivers. `me` lists every address we are known
 * by (phone JID and LID): a bundle names its receivers in the group's addressing mode.
 */
export function parseGroupHistoryBundle(
	message: Record<string, unknown>,
	ctx: { group: string; me: string[] },
): ParsedGroupHistoryBundle {
	if (!isJidGroup(ctx.group)) throw new GroupHistoryRejectedError('not_group')
	const inner = normalizeMessageContent(message) ?? message
	const b = inner['messageHistoryBundle'] as Raw | undefined
	if (!b) throw new GroupHistoryRejectedError('malformed', 'no messageHistoryBundle')
	if (b['mimetype'] !== 'application/protobuf')
		throw new GroupHistoryRejectedError('malformed', 'mimetype')
	if (num(b['mediaKeyTimestamp']) === undefined)
		throw new GroupHistoryRejectedError('malformed', 'mediaKeyTimestamp')
	if (
		bytesLength(b['fileSha256']) !== 32 ||
		bytesLength(b['fileEncSha256']) !== 32 ||
		bytesLength(b['mediaKey']) !== 32
	)
		throw new GroupHistoryRejectedError('bad_hash')
	const m = b['messageHistoryMetadata'] as Raw | undefined
	const receivers: string[] = Array.isArray(m?.['historyReceivers'])
		? m!['historyReceivers'].filter((x: unknown) => typeof x === 'string')
		: []
	const window = seconds(m?.['oldestMessageTimestampInWindow'])
	const count = num(m?.['messageCount'])
	if (!receivers.length || !window || window <= 0 || !count || count <= 0)
		throw new GroupHistoryRejectedError('bad_metadata')
	const mine = new Set(ctx.me.map(jidNormalizedUser).filter(Boolean))
	if (!receivers.some((r) => mine.has(jidNormalizedUser(r))))
		throw new GroupHistoryRejectedError('not_a_receiver')
	const resolved = mediaOf({ messageHistoryBundle: b })
	// Equal plaintext and ciphertext hashes read as "never encrypted": a history is always encrypted.
	if (!resolved || resolved.ref.unencrypted) throw new GroupHistoryRejectedError('bad_hash')
	const bundleOldest = seconds(m?.['oldestMessageTimestampInBundle'])
	return {
		// The bundle announces no length; bound the download ourselves.
		ref: { ...resolved.ref, fileLength: MAX_GROUP_HISTORY_BYTES },
		metadata: {
			historyReceivers: receivers,
			nonHistoryReceivers: Array.isArray(m?.['nonHistoryReceivers'])
				? m!['nonHistoryReceivers'].filter((x: unknown) => typeof x === 'string')
				: [],
			oldestMessageTimestampInWindow: window,
			...(bundleOldest !== undefined &&
				bundleOldest > 0 && { oldestMessageTimestampInBundle: bundleOldest }),
			messageCount: count,
		},
	}
}

/** The group participant known by `jid` under any of its addresses (LID, phone number), device part ignored. */
function findParticipant(group: Pick<GroupMetadata, 'participants'>, jid: string) {
	const who = jidNormalizedUser(jid)
	if (!who) return undefined
	return group.participants.find((x) =>
		[x.id, x.phoneNumber, x.lid].some((j) => j && jidNormalizedUser(j) === who),
	)
}

/**
 * Whether `sender` may have shared this group's history: it must be a member, and either an admin or - when the
 * group lets every member share (`member_share_group_history_mode`) - any member. Participants are matched by
 * any address they are known by (LID, phone number), device part ignored.
 */
export function checkGroupHistorySender(
	group: Pick<GroupMetadata, 'participants'> & { shareHistoryMode?: string },
	sender: string,
): void {
	const who = jidNormalizedUser(sender)
	const p = findParticipant(group, sender)
	if (!who || !p) throw new GroupHistoryRejectedError('sender_not_member')
	if (p.admin) return
	if (
		group.shareHistoryMode !== 'all_member_share' &&
		group.shareHistoryMode !== 'all_member_share_toggle_on'
	)
		throw new GroupHistoryRejectedError('sender_not_allowed')
}

/** Decode a decrypted bundle blob into plain JSON (longs as strings, bytes as base64). */
export function decodeGroupHistory(plain: Uint8Array): Raw {
	try {
		const T = protoType('GroupHistory')
		return T.toObject(T.decode(plain), { longs: String, bytes: String, enums: String }) as Raw
	} catch (e) {
		throw new GroupHistoryRejectedError('protobuf_parse_failed', undefined, { cause: e })
	}
}

export interface ValidateOptions {
	group: string
	sender: string
	/** The group's current members, to flag each author as a member or not (see `authorIsMember`). */
	members?: Pick<GroupMetadata, 'participants'>
	/** The bundle message's own send time (unix seconds); contained messages cannot be newer than this. */
	bundleTimestamp?: number
	metadata: GroupHistoryMetadata
}

/**
 * Per-message checks over a decoded `GroupHistory`. A message that fails is skipped (reported in `skipped`), the
 * rest still comes through: `key.remoteJid` must be this group, the id hex-only, the author known, the time
 * plausible, the content not protocol traffic, no duplicates, comments and associated children need their parent
 * in the bundle, and the counted list may not exceed the sender's own `messageCount`.
 */
export function validateGroupHistory(
	history: Raw,
	o: ValidateOptions,
): Pick<GroupHistoryEvent, 'messages' | 'associated' | 'comments' | 'pinned' | 'skipped'> {
	const skipped: GroupHistorySkipped[] = []
	const seen = new Set<string>()
	const limit = Math.min(o.metadata.messageCount, MAX_GROUP_HISTORY_MESSAGES)
	const newest = (o.bundleTimestamp ?? Math.floor(Date.now() / 1000)) + CLOCK_SKEW_SECONDS
	const windowStart = o.metadata.oldestMessageTimestampInWindow
	const bundleStart = o.metadata.oldestMessageTimestampInBundle ?? windowStart

	/** `oldest` is the lower time bound for this list (counted messages: the window; pins may be older). */
	const accept = (w: Raw, oldest: number | undefined): GroupHistoryMessage | undefined => {
		const id = asText(w?.['key']?.['id'])
		const skip = (reason: GroupHistorySkipReason) => {
			skipped.push({ ...(id && { id }), reason })
			return undefined
		}
		const key = w?.['key'] as Raw | undefined
		if (!key || key['remoteJid'] !== o.group) return skip('invalid_jid')
		if (!id || !/^[0-9a-fA-F]+$/.test(id)) return skip('non_hex_id')
		// Inside a bundle `fromMe` is from the sender's point of view; for us that is the sender. A forged
		// `fromMe: true` must never read as our own message.
		const participant = key['fromMe'] === true ? o.sender : asText(key['participant'])
		if (!participant) return skip('missing_participant')
		const ts = num(w['messageTimestamp'])
		if (ts !== undefined && ts > newest) return skip('timestamp_after_bundle')
		if (ts !== undefined && oldest !== undefined && ts < oldest) return skip('timestamp_too_old')
		const content = w['message'] as Record<string, unknown> | undefined
		if (content) {
			const flat = normalizeMessageContent(content) ?? content
			if (NOT_SHAREABLE.some((k) => content[k] != null || flat[k] != null))
				return skip('not_shareable')
		}
		if (seen.has(id)) return skip('duplicate')
		seen.add(id)
		return {
			...w,
			key: { ...key, fromMe: false, participant },
			attestedBy: o.sender,
			authorIsMember: !!o.members && !!findParticipant(o.members, participant),
		} as GroupHistoryMessage
	}

	const messages: GroupHistoryMessage[] = []
	for (const w of (history['messages'] ?? []) as Raw[]) {
		if (messages.length >= limit) {
			skipped.push({
				...(asText(w?.['key']?.['id']) && { id: w['key']['id'] }),
				reason: 'max_limit_reached',
			})
			continue
		}
		const m = accept(w, windowStart)
		if (m) messages.push(m)
	}
	const pinned: GroupHistoryMessage[] = []
	for (const w of (history['outOfWindowPinnedMessages'] ?? []) as Raw[]) {
		if (pinned.length >= MAX_GROUP_HISTORY_MESSAGES) {
			skipped.push({ reason: 'max_limit_reached' })
			continue
		}
		const m = accept(w, bundleStart)
		if (m) pinned.push(m)
	}
	const parents = new Set([...messages, ...pinned].map((m) => m.key.id))

	const associated: GroupHistoryAssociated[] = []
	for (const l of (history['uncountedAssociatedMessageLists'] ?? []) as Raw[]) {
		const parent = l['parentMessage'] as Raw | undefined
		const children = (l['messages'] ?? []) as Raw[]
		if (
			!parent?.['id'] ||
			!parents.has(parent['id']) ||
			(parent['remoteJid'] && parent['remoteJid'] !== o.group)
		) {
			for (const c of children)
				skipped.push({
					...(asText(c?.['key']?.['id']) && { id: c['key']['id'] }),
					reason: 'orphan_parent_not_in_bundle',
				})
			continue
		}
		const kept = children.flatMap((c) => accept(c, undefined) ?? [])
		if (kept.length)
			associated.push({
				parent: {
					id: parent['id'],
					...(asText(parent['remoteJid']) && { remoteJid: parent['remoteJid'] }),
					...(asText(parent['participant']) && { participant: parent['participant'] }),
				},
				...(asText(l['associationType']) && { associationType: l['associationType'] }),
				messages: kept,
			})
	}

	const comments: GroupHistoryMessage[] = []
	for (const w of (history['commentMessages'] ?? []) as Raw[]) {
		if (comments.length >= MAX_GROUP_HISTORY_MESSAGES) {
			skipped.push({ reason: 'max_limit_reached' })
			continue
		}
		const target = (w?.['message']?.['commentMessage'] as Raw | undefined)?.['targetMessageKey'] as
			Raw | undefined
		if (!target?.['id'] || !parents.has(target['id'])) {
			skipped.push({
				...(asText(w?.['key']?.['id']) && { id: w['key']['id'] }),
				reason: 'invalid_comment',
			})
			continue
		}
		const m = accept(w, undefined)
		if (m) comments.push(m)
	}
	return { messages, associated, comments, pinned, skipped }
}

export interface LoadGroupHistoryInput {
	/** The decoded message (`DecodedMessage.message`). */
	message: Record<string, unknown>
	group: string
	/** The group member who sent the bundle. */
	sender: string
	bundleId: string
	/** The bundle's send time, unix seconds. */
	timestamp?: number
	/** Every address this account is known by (phone JID, LID). */
	me: string[]
}

/**
 * Check, download, decrypt and validate one received bundle. The cheap checks run first; the group's member list
 * is only fetched (`group`) once the bundle is well-formed and addressed to us. Throws `GroupHistoryRejectedError`
 * for a bundle that is refused as a whole.
 */
export async function loadGroupHistory(
	input: LoadGroupHistoryInput,
	deps: {
		group: (
			jid: string,
		) => Promise<Pick<GroupMetadata, 'participants'> & { shareHistoryMode?: string }>
		download?: typeof downloadMedia
	},
): Promise<GroupHistoryEvent> {
	const { ref, metadata } = parseGroupHistoryBundle(input.message, {
		group: input.group,
		me: input.me,
	})
	let members
	try {
		members = await deps.group(input.group)
	} catch (e) {
		throw new GroupHistoryRejectedError('sender_not_member', 'group members could not be read', {
			cause: e,
		})
	}
	checkGroupHistorySender(members, input.sender)
	let plain: Uint8Array
	try {
		plain = await (deps.download ?? downloadMedia)(ref, 'group-history')
	} catch (e) {
		throw new GroupHistoryRejectedError('download_failed', (e as Error).message, { cause: e })
	}
	const checked = validateGroupHistory(decodeGroupHistory(plain), {
		group: input.group,
		sender: input.sender,
		members,
		...(input.timestamp !== undefined && { bundleTimestamp: input.timestamp }),
		metadata,
	})
	return {
		group: input.group,
		sender: input.sender,
		bundleId: input.bundleId,
		metadata,
		...checked,
	}
}
