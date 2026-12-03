// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import type { OutgoingMutation } from '../../../crypto/appstate.js'
import { encodeProto } from '../../proto.js'
import type { CollectionName } from './appstate-sync.js'
import type { MessageKey } from '../message/messages.js'

/** A message reference used to bound "mark read / archive / delete chat" actions (`messageRange`). */
export interface RangeMessage {
	key: MessageKey
	/** Unix seconds. */
	messageTimestamp: number
}

export interface PlannedMutation {
	collection: CollectionName
	mutation: Pick<OutgoingMutation, 'operation' | 'index' | 'version'> & {
		valueObject: Record<string, unknown>
	}
}

function messageRange(last?: RangeMessage[]): Record<string, unknown> | undefined {
	if (!last?.length) return undefined
	return {
		lastMessageTimestamp: last[last.length - 1]!.messageTimestamp,
		messages: last.map((m) => {
			if (!m.key.id || !m.key.remoteJid) throw new Error('incomplete message key in range')
			if (m.key.remoteJid.endsWith('@g.us') && !m.key.fromMe && !m.key.participant)
				throw new Error('a group message from someone else needs its participant')
			if (!m.messageTimestamp) throw new Error('missing timestamp in last message list')
			return {
				key: {
					remoteJid: m.key.remoteJid,
					fromMe: m.key.fromMe ?? false,
					id: m.key.id,
					...(m.key.participant && { participant: m.key.participant }),
				},
				messageTimestamp: m.messageTimestamp,
			}
		}),
	}
}

const plan = (
	collection: CollectionName,
	index: string[],
	version: number,
	valueObject: Record<string, unknown>,
	operation: 'set' | 'remove' = 'set',
): PlannedMutation => ({
	collection,
	mutation: { operation, index: JSON.stringify(index), version, valueObject },
})

/** Mute until a unix-millisecond timestamp, or unmute with `null`. */
export const mute = (jid: string, untilMs: number | null) =>
	plan('regular_high', ['mute', jid], 2, {
		muteAction: { muted: untilMs !== null, ...(untilMs !== null && { muteEndTimestamp: untilMs }) },
	})

export const archive = (jid: string, archived: boolean, last?: RangeMessage[]) =>
	plan('regular_low', ['archive', jid], 3, {
		archiveChatAction: {
			archived,
			...(messageRange(last) && { messageRange: messageRange(last) }),
		},
	})

export const markRead = (jid: string, read: boolean, last?: RangeMessage[]) =>
	plan('regular_low', ['markChatAsRead', jid], 3, {
		markChatAsReadAction: { read, ...(messageRange(last) && { messageRange: messageRange(last) }) },
	})

export const pin = (jid: string, pinned: boolean) =>
	plan('regular_low', ['pin_v1', jid], 5, { pinAction: { pinned } })

export const star = (key: MessageKey, starred: boolean) =>
	plan(
		'regular_low',
		['star', key.remoteJid, key.id, key.fromMe ? '1' : '0', key.participant ?? '0'],
		2,
		{ starAction: { starred } },
	)

export const deleteChat = (jid: string, last?: RangeMessage[]) =>
	plan('regular_high', ['deleteChat', jid, '1'], 6, {
		deleteChatAction: { ...(messageRange(last) && { messageRange: messageRange(last) }) },
	})

export const clearChat = (jid: string, last?: RangeMessage[]) =>
	plan('regular_high', ['clearChat', jid, '1', '0'], 6, {
		clearChatAction: { ...(messageRange(last) && { messageRange: messageRange(last) }) },
	})

export const deleteMessageForMe = (key: MessageKey, timestamp: number, deleteMedia = false) =>
	plan(
		'regular_high',
		['deleteMessageForMe', key.remoteJid, key.id, key.fromMe ? '1' : '0', '0'],
		3,
		{
			deleteMessageForMeAction: { deleteMedia, messageTimestamp: timestamp },
		},
	)

export const pushName = (name: string) =>
	plan('critical_block', ['setting_pushName'], 1, { pushNameSetting: { name } })

/** Save (or with `null`, remove) a contact in the phone's address book. */
export const contact = (jid: string, c: { fullName?: string; firstName?: string } | null) =>
	plan(
		'critical_unblock_low',
		['contact', jid],
		2,
		c ? { contactAction: c } : { contactAction: {} },
		c ? 'set' : 'remove',
	)

/**
 * `LabelEditAction.ListType`, spelled as the proto spells it (`proto/WAProto.proto`, `LabelEditAction`).
 * The order is the wire order 0..20, so the index into this array is the enum number.
 */
export const CHAT_LIST_TYPES = [
	'NONE',
	'UNREAD',
	'GROUPS',
	'FAVORITES',
	'PREDEFINED',
	'CUSTOM',
	'COMMUNITY',
	'SERVER_ASSIGNED',
	'DRAFTED',
	'AI_HANDOFF',
	'CHANNELS',
	'AI_RESPONDING',
	'ARCHIVED',
	'LOCKED',
	'INVITES',
	'THIRD_PARTY',
	'LEAD',
	'MENTIONS_AND_REPLIES',
	'REQUESTS',
	'BUSINESS',
	'ONE_ON_ONE',
] as const

/** One of the 21 `LabelEditAction.ListType` names. */
export type ChatListType = (typeof CHAT_LIST_TYPES)[number]

export interface LabelEdit {
	/** The account-wide upsert key. Positive decimal ids; do not reuse one you have deleted. */
	id: string
	name: string
	/**
	 * A palette index, not an RGB value. The legacy Android/iPhone label palettes are 0..19; the newer
	 * chat-list pill palette is 0..21 and reserves 0 and 10 for the AI lists.
	 */
	color?: number
	/**
	 * The predefined-list number. The wire field is an int32; a numeric string (the type this field
	 * used to have) is still accepted and converted.
	 */
	predefinedId?: number | string
	deleted?: boolean
	orderIndex?: number
	isActive?: boolean
	/** The chat-list kind. Omit it for a legacy name/color label; `'CUSTOM'` makes a real chat list. */
	type?: ChatListType
	isImmutable?: boolean
	/** Unix milliseconds. */
	muteEndTimeMs?: number
}

// `predefinedId` was typed as a string before the wire type (int32) was modelled; callers that still
// pass `'2'` keep working. An empty string meant "not set" before and still does.
const normalisePredefinedId = (v: number | string | undefined): number | undefined => {
	if (v === undefined || v === '') return undefined
	const n = typeof v === 'string' ? Number(v) : v
	if (!Number.isInteger(n)) throw new Error(`label predefinedId must be an integer: ${v}`)
	return n
}

/**
 * Create or replace a label / chat list. App state is an upsert keyed by `id`, so this is the rename
 * path too - and because it replaces the whole definition, every field you omit is dropped from the
 * label rather than left alone. Read the label back and pass its other fields along when you only mean
 * to change one.
 *
 * `type` and `isActive` are what separate a chat list from a legacy name/color label; `customChatList`
 * below is the shorthand for the common case.
 */
export const addLabel = (l: LabelEdit) => {
	// The encoder is protobufjs `fromObject` (see src/client/proto.ts), which silently drops an enum it
	// does not recognize instead of failing. Without this check a typo would send a label with no type
	// at all, which the server accepts and which then reads back as a legacy label.
	if (l.type !== undefined && !CHAT_LIST_TYPES.includes(l.type))
		throw new Error(`unknown label list type: ${l.type}`)
	if (!l.id) throw new Error('label id cannot be empty')
	if (!l.name) throw new Error('label name cannot be empty')
	const predefinedId = normalisePredefinedId(l.predefinedId)
	return plan('regular', ['label_edit', l.id], 3, {
		labelEditAction: {
			name: l.name,
			...(l.color !== undefined && { color: l.color }),
			...(predefinedId !== undefined && { predefinedId }),
			deleted: l.deleted ?? false,
			...(l.orderIndex !== undefined && { orderIndex: l.orderIndex }),
			...(l.isActive !== undefined && { isActive: l.isActive }),
			...(l.type !== undefined && { type: l.type }),
			...(l.isImmutable !== undefined && { isImmutable: l.isImmutable }),
			...(l.muteEndTimeMs !== undefined && { muteEndTimeMs: l.muteEndTimeMs }),
		},
	})
}

/**
 * A new, active custom chat list - the one the app's "new list" button makes. Equivalent to
 * `addLabel({ ..., type: 'CUSTOM', isActive: true })`.
 */
export const customChatList = (
	id: string,
	name: string,
	extra: Omit<LabelEdit, 'id' | 'name' | 'type' | 'isActive'> = {},
) => addLabel({ ...extra, id, name, type: 'CUSTOM', isActive: true })

export const labelChat = (jid: string, labelId: string, labeled: boolean) =>
	plan('regular', ['label_jid', labelId, jid], 3, { labelAssociationAction: { labeled } })

/** One entry of a batch label change: tie a chat to a label, or (`labeled: false`) take it off again. */
export interface ChatLabelChange {
	jid: string
	labelId: string
	labeled: boolean
}

/**
 * Several chat-label changes for one app-state patch. A patch holds one mutation per index, so two changes for
 * the same chat and label are refused up front (which of them should win would be a guess) instead of being
 * sent and bounced by the server.
 */
export function labelChats(changes: readonly ChatLabelChange[]): PlannedMutation[] {
	const seen = new Set<string>()
	return changes.map((c) => {
		if (!c.jid || !c.labelId) throw new Error('a label change needs a chat jid and a label id')
		const p = labelChat(c.jid, c.labelId, c.labeled)
		if (seen.has(p.mutation.index))
			throw new Error(`duplicate label change for chat ${c.jid} and label ${c.labelId}`)
		seen.add(p.mutation.index)
		return p
	})
}

export const labelMessage = (jid: string, labelId: string, messageId: string, labeled: boolean) =>
	plan('regular', ['label_message', labelId, jid, messageId, '0', '0'], 3, {
		labelAssociationAction: { labeled },
	})

/** Disappearing-message default for a chat (seconds, 0 = off). */
export const chatEphemeral = (jid: string, seconds: number) =>
	plan('regular', ['ephemeral', jid], 1, {
		chatEphemeralAction: { ephemeralExpiration: seconds, ephemeralSettingTimestamp: Date.now() },
	})

/** Lock a chat behind the phone's screen lock ("Lock chat"). */
export const lockChat = (jid: string, locked: boolean) =>
	plan('regular_high', ['lock_chat', jid], 1, { lockChatAction: { locked } })

/**
 * Whether a new or non-admin member of a group can see messages sent before they joined
 * (`group_history_toggle`, app-state action 97, category `regular_low` - `WAProto.proto`'s
 * `GroupHistoryToggleAction`/`GroupHistoryToggleMode`). The index (`[action, jid]`, one entry per group)
 * and the version (`1`) follow the shape every other single-key chat/group toggle in this file uses
 * (`lockChat`, `chatEphemeral`, `muteStatus`); no capture or doc gives this action's own index or version,
 * so both are the best-supported guess, not a confirmed wire shape.
 */
export const groupHistoryToggle = (jid: string, enabled: boolean) =>
	plan('regular_low', ['group_history_toggle', jid], 1, {
		groupHistoryToggleAction: {
			groupHistoryToggleMode: enabled
				? 'GROUP_HISTORY_TOGGLE_MODE_ON'
				: 'GROUP_HISTORY_TOGGLE_MODE_OFF',
		},
	})

/** The whole list of favourite chats (the app keeps it as one entry): pass every JID that should be a favourite. */
export const favorites = (jids: string[]) =>
	plan('regular', ['favorites'], 1, { favoritesAction: { favorites: jids.map((id) => ({ id })) } })

/** Settings that are not about one chat. */
export const disableLinkPreviews = (isPreviewsDisabled: boolean) =>
	plan('regular', ['setting_disableLinkPreviews'], 8, {
		privacySettingDisableLinkPreviewsAction: { isPreviewsDisabled },
	})
export const relayAllCalls = (isEnabled: boolean) =>
	plan('regular', ['setting_relayAllCalls'], 8, { privacySettingRelayAllCalls: { isEnabled } })
export const privateProcessing = (enabled: boolean) =>
	plan('regular', ['setting_private_processing'], 1, {
		privateProcessingSettingAction: { privateProcessingStatus: enabled ? 'ENABLED' : 'DISABLED' },
	})

/** Hide (mute) a contact's statuses. */
export const muteStatus = (jid: string, muted: boolean) =>
	plan('regular', ['user_status_mute', jid], 1, { userStatusMuteAction: { muted } })

/** A quick reply ("/shortcut" text) of a business account. Deleting needs the same \`timestamp\` it was made with. */
export const quickReply = (q: {
	shortcut: string
	message: string
	timestamp?: string
	deleted?: boolean
	keywords?: string[]
}) =>
	plan('regular', ['quick_reply', q.timestamp ?? String(Math.floor(Date.now() / 1000))], 2, {
		quickReplyAction: {
			shortcut: q.shortcut,
			message: q.message,
			keywords: q.keywords ?? [],
			count: 0,
			deleted: q.deleted ?? false,
		},
	})

/** The order of the labels in the list (label ids are numbers). */
export const reorderLabels = (sortedLabelIds: number[]) =>
	plan('regular', ['label_reordering'], 1, { labelReorderingAction: { sortedLabelIds } })

/** Encode the planned mutation into the form the wasm patch builder takes. */
export function toOutgoing(p: PlannedMutation): OutgoingMutation {
	return {
		operation: p.mutation.operation,
		index: p.mutation.index,
		version: p.mutation.version,
		value: encodeProto('SyncActionValue', { timestamp: Date.now(), ...p.mutation.valueObject }),
	}
}

export type StatusAudience = 'contacts' | 'except' | 'only'

/**
 * Who sees our statuses: `contacts` = all, `except` = all contacts except `jids`, `only` = just `jids`
 * ("My contacts" / "My contacts except..." / "Only share with..." in the app).
 */
export const statusPrivacy = (
	audience: StatusAudience,
	jids: string[] = [],
	allowSharing?: boolean,
) => {
	const mode =
		audience === 'contacts' ? 'CONTACTS' : audience === 'except' ? 'DENY_LIST' : 'ALLOW_LIST'
	return plan('regular_high', ['status_privacy'], 7, {
		statusPrivacy: {
			mode,
			modes: [mode],
			...(audience !== 'contacts' && { userJid: jids }),
			...(allowSharing !== undefined && { shareToFb: false, shareToIg: false }),
		},
	})
}
