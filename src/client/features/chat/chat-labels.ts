// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
//
// Read model for custom chat labels ("lists") and their chat memberships. App state only ever
// delivers them as one-shot mutations in the `regular` collection (`label_edit` defines a label,
// `label_jid` ties a chat to one); a consumer that missed them could not recover the list. This
// module folds those mutations into a projection. It does no I/O: `AppStateSync` persists it next
// to the collection state and decides whether it is complete.
import type { AppStateEvent } from './appstate-sync.js'
import { CHAT_LIST_TYPES } from './chat-actions.js'
import type { ChatListType } from './chat-actions.js'

/** The Meta-AI list is a client-side entry that is never a user label. */
export const META_AI_LIST_ID = '__meta_ai_list__'

/** A label as the phone defined it (`LabelEditAction`). */
export interface ChatLabel {
	id: string
	name: string
	/** A palette index, not an RGB value. */
	color?: number
	/** Number of the predefined list this label stands for (unread, groups, ...). */
	predefinedId?: number
	orderIndex?: number
	isActive?: boolean
	type?: ChatListType
	isImmutable?: boolean
	/** Unix milliseconds. */
	muteEndTimeMs?: number
	/** Unix milliseconds of the app-state action that last wrote the label (the unit clients put in `SyncActionValue.timestamp`). */
	timestamp?: number
}

/** One chat that carries a label (`label_jid`, labeled = true). */
export interface ChatLabelMembership {
	labelId: string
	chatJid: string
	/** Unix milliseconds of the app-state action that last wrote the association. */
	timestamp?: number
}

/**
 * How far the local copy of the `regular` collection backs the view:
 * - `uninitialized`: nothing trustworthy yet (never synced, or a store that predates the projection and has
 *   not been rebuilt from a snapshot). `labels` and `memberships` are empty and mean nothing.
 * - `partial`: a rebuild started but did not reach its last page, or the collection's integrity check is
 *   known to disagree. The lists are what we have, possibly incomplete.
 * - `synced`: the lists mirror the collection at `version`.
 */
export type ChatLabelsSyncState =
	| { state: 'uninitialized' }
	| { state: 'partial'; version: number }
	| { state: 'synced'; version: number }

export interface ChatLabelsView {
	syncState: ChatLabelsSyncState
	/**
	 * Custom labels only, ordered by `orderIndex` (labels without one last, then by id). `label_reordering`
	 * actions are not folded, so a reorder that does not also rewrite `orderIndex` is not reflected here.
	 */
	labels: ChatLabel[]
	/** Chats per custom label, sorted by label id then JID. */
	memberships: ChatLabelMembership[]
}

/** The unfiltered fold of the mutations: system lists are kept so a later edit can still reclassify a label. */
export interface LabelProjection {
	labels: Map<string, ChatLabel>
	memberships: Map<string, ChatLabelMembership>
}

export const emptyProjection = (): LabelProjection => ({
	labels: new Map(),
	memberships: new Map(),
})

const membershipKey = (labelId: string, chatJid: string) => `${labelId}\u0000${chatJid}`

const num = (v: unknown): number | undefined => {
	if (v === undefined || v === null || v === '') return undefined
	const n = Number(v)
	return Number.isFinite(n) ? n : undefined
}

/** True for the two app-state actions this module reads. */
export const isLabelEvent = (e: AppStateEvent): boolean =>
	e.collection === 'regular' && (e.action === 'label_edit' || e.action === 'label_jid')

function toLabel(id: string, a: Record<string, unknown>, e: AppStateEvent): ChatLabel {
	const type = a['type']
	return {
		id,
		name: typeof a['name'] === 'string' ? a['name'] : '',
		...(num(a['color']) !== undefined && { color: num(a['color'])! }),
		...(num(a['predefinedId']) !== undefined && { predefinedId: num(a['predefinedId'])! }),
		...(num(a['orderIndex']) !== undefined && { orderIndex: num(a['orderIndex'])! }),
		...(typeof a['isActive'] === 'boolean' && { isActive: a['isActive'] }),
		...(typeof type === 'string' &&
			(CHAT_LIST_TYPES as readonly string[]).includes(type) && { type: type as ChatListType }),
		...(typeof a['isImmutable'] === 'boolean' && { isImmutable: a['isImmutable'] }),
		...(num(a['muteEndTimeMs']) !== undefined && { muteEndTimeMs: num(a['muteEndTimeMs'])! }),
		...(e.timestamp !== undefined && { timestamp: e.timestamp }),
	}
}

/**
 * Fold decoded app-state events into the projection (in place). Only SET operations count: a label or an
 * association is removed by writing `deleted` / `labeled: false`, never by a REMOVE mutation. Events of other
 * collections or actions are ignored. Returns true if any label event was seen.
 */
export function applyLabelEvents(proj: LabelProjection, events: readonly AppStateEvent[]): boolean {
	let seen = false
	for (const e of events) {
		if (!isLabelEvent(e) || e.operation !== 'set') continue
		const value = e.value ?? {}
		if (e.action === 'label_edit') {
			if (e.index.length !== 2) continue
			const id = e.index[1] ?? ''
			if (!id) continue
			seen = true
			const action = (value['labelEditAction'] ?? {}) as Record<string, unknown>
			if (action['deleted'] === true) {
				// A deleted label takes every chat association with it.
				proj.labels.delete(id)
				for (const [k, m] of proj.memberships) if (m.labelId === id) proj.memberships.delete(k)
				continue
			}
			const next = toLabel(id, action, e)
			// A rename that carries no position keeps the one the label had.
			const prev = proj.labels.get(id)
			if (next.orderIndex === undefined && prev?.orderIndex !== undefined)
				next.orderIndex = prev.orderIndex
			proj.labels.set(id, next)
		} else {
			if (e.index.length !== 3) continue
			const labelId = e.index[1] ?? ''
			const chatJid = e.index[2] ?? ''
			if (!labelId || !chatJid || !chatJid.includes('@')) continue
			seen = true
			const action = (value['labelAssociationAction'] ?? {}) as Record<string, unknown>
			const key = membershipKey(labelId, chatJid)
			if (action['labeled'] === true)
				proj.memberships.set(key, {
					labelId,
					chatJid,
					...(e.timestamp !== undefined && { timestamp: e.timestamp }),
				})
			else proj.memberships.delete(key)
		}
	}
	return seen
}

/**
 * User-visible lists only: type CUSTOM, or an old label with no type and no predefined number. The built-in
 * lists (unread, groups, favourites, server-assigned, ...) and the Meta-AI entry are not custom.
 */
export function isCustomLabel(l: ChatLabel): boolean {
	if (l.id === META_AI_LIST_ID) return false
	if (l.type === 'CUSTOM') return true
	if (l.type === undefined || l.type === 'NONE') return l.predefinedId === undefined
	return false
}

const isNumericId = (id: string) => /^\d+$/.test(id)

/** Numeric ids before non-numeric ones, numbers by value, the rest lexically. */
function compareIds(a: string, b: string): number {
	const an = isNumericId(a)
	const bn = isNumericId(b)
	if (an && bn) {
		const d = Number(a) - Number(b)
		if (d !== 0) return d
		return a < b ? -1 : a > b ? 1 : 0
	}
	if (an !== bn) return an ? -1 : 1
	return a < b ? -1 : a > b ? 1 : 0
}

/** Project the fold onto what a consumer sees: custom labels by `orderIndex`, memberships of those labels. */
export function buildChatLabelsView(
	proj: LabelProjection,
	syncState: ChatLabelsSyncState,
): ChatLabelsView {
	// Copies: the view is handed to callers and must not alias the projection that keeps being folded.
	const labels = [...proj.labels.values()]
		.filter(isCustomLabel)
		.map((l) => ({ ...l }))
		.sort((a, b) => {
			const ao = a.orderIndex
			const bo = b.orderIndex
			if (ao !== bo) {
				if (ao === undefined) return 1
				if (bo === undefined) return -1
				return ao - bo
			}
			return compareIds(a.id, b.id)
		})
	const custom = new Set(labels.map((l) => l.id))
	const memberships = [...proj.memberships.values()]
		.filter((m) => custom.has(m.labelId))
		.map((m) => ({ ...m }))
		.sort((a, b) => compareIds(a.labelId, b.labelId) || (a.chatJid < b.chatJid ? -1 : 1))
	return { syncState, labels, memberships }
}

/** On-disk form of the projection (`regular.labels.json`). */
export interface StoredLabelProjection {
	/** The `regular` collection version the lists were folded up to. */
	version: number
	/** The rebuild that produced the lists reached its last page. */
	complete: boolean
	labels: ChatLabel[]
	memberships: ChatLabelMembership[]
}

export const serializeProjection = (
	proj: LabelProjection,
	version: number,
	complete: boolean,
): StoredLabelProjection => ({
	version,
	complete,
	labels: [...proj.labels.values()],
	memberships: [...proj.memberships.values()],
})

/** Parse the stored form; anything malformed reads as "no projection" rather than as wrong data. */
export function parseStoredProjection(
	raw: unknown,
): { version: number; complete: boolean; proj: LabelProjection } | undefined {
	if (!raw || typeof raw !== 'object') return undefined
	const r = raw as Partial<StoredLabelProjection>
	if (!Number.isInteger(r.version) || typeof r.complete !== 'boolean') return undefined
	if (!Array.isArray(r.labels) || !Array.isArray(r.memberships)) return undefined
	const proj = emptyProjection()
	for (const l of r.labels) {
		if (!l || typeof l.id !== 'string' || !l.id) return undefined
		proj.labels.set(l.id, l)
	}
	for (const m of r.memberships) {
		if (!m || typeof m.labelId !== 'string' || typeof m.chatJid !== 'string') return undefined
		proj.memberships.set(membershipKey(m.labelId, m.chatJid), m)
	}
	return { version: r.version as number, complete: r.complete, proj }
}
