import { describe, expect, it } from 'vitest'
import type { AppStateEvent } from '../../../../src/client/features/chat/appstate-sync.js'
import {
	applyLabelEvents,
	buildChatLabelsView,
	emptyProjection,
	isCustomLabel,
	parseStoredProjection,
	serializeProjection,
} from '../../../../src/client/features/chat/chat-labels.js'
import type { ChatLabel } from '../../../../src/client/features/chat/chat-labels.js'

const CHAT_A = '4915600000000@s.whatsapp.net'
const CHAT_B = '120363000000000001@g.us'
const SYNCED = { state: 'synced', version: 1 } as const

const edit = (
	id: string,
	action: Record<string, unknown>,
	over: Partial<AppStateEvent> = {},
): AppStateEvent => ({
	collection: 'regular',
	index: ['label_edit', id],
	action: 'label_edit',
	operation: 'set',
	value: { labelEditAction: action },
	...over,
})

const assoc = (
	labelId: string,
	jid: string,
	action: Record<string, unknown> | undefined,
	over: Partial<AppStateEvent> = {},
): AppStateEvent => ({
	collection: 'regular',
	index: ['label_jid', labelId, jid],
	action: 'label_jid',
	operation: 'set',
	value: action ? { labelAssociationAction: action } : {},
	...over,
})

const custom = (name = 'Customers') => ({ name, type: 'CUSTOM', isActive: true })

const fold = (events: AppStateEvent[]) => {
	const proj = emptyProjection()
	applyLabelEvents(proj, events)
	return proj
}

describe('isCustomLabel', () => {
	const l = (over: Partial<ChatLabel>): ChatLabel => ({ id: '1', name: 'x', ...over })
	it('accepts CUSTOM lists and legacy labels without a type or predefined number', () => {
		expect(isCustomLabel(l({ type: 'CUSTOM' }))).toBe(true)
		expect(isCustomLabel(l({}))).toBe(true)
		expect(isCustomLabel(l({ type: 'NONE' }))).toBe(true)
	})
	it('rejects labels that stand for a predefined list', () => {
		expect(isCustomLabel(l({ predefinedId: 2 }))).toBe(false)
		expect(isCustomLabel(l({ type: 'NONE', predefinedId: 2 }))).toBe(false)
	})
	it('rejects the built-in and server-assigned list kinds', () => {
		for (const type of ['UNREAD', 'GROUPS', 'FAVORITES', 'PREDEFINED', 'SERVER_ASSIGNED'] as const)
			expect(isCustomLabel(l({ type }))).toBe(false)
	})
	it('rejects the Meta-AI list even if it looks custom', () => {
		expect(isCustomLabel(l({ id: '__meta_ai_list__', type: 'CUSTOM' }))).toBe(false)
	})
})

describe('applyLabelEvents', () => {
	it('defines a label from a label_edit and converts the decoded numbers', () => {
		const proj = fold([
			edit(
				'3',
				{
					name: 'Customers',
					color: 4,
					orderIndex: 2,
					type: 'CUSTOM',
					muteEndTimeMs: '1900000000000',
				},
				{ timestamp: 1700000000 },
			),
		])
		expect(proj.labels.get('3')).toEqual({
			id: '3',
			name: 'Customers',
			color: 4,
			orderIndex: 2,
			type: 'CUSTOM',
			muteEndTimeMs: 1900000000000,
			timestamp: 1700000000,
		})
	})

	it('ties a chat to a label and removes the tie again with labeled: false', () => {
		const proj = fold([edit('1', custom()), assoc('1', CHAT_A, { labeled: true })])
		expect(buildChatLabelsView(proj, SYNCED).memberships).toEqual([
			{ labelId: '1', chatJid: CHAT_A },
		])
		applyLabelEvents(proj, [assoc('1', CHAT_A, { labeled: false })])
		expect(buildChatLabelsView(proj, SYNCED).memberships).toEqual([])
	})

	it('treats an association without a labeled flag as removed', () => {
		const proj = fold([edit('1', custom()), assoc('1', CHAT_A, { labeled: true })])
		applyLabelEvents(proj, [assoc('1', CHAT_A, {})])
		expect(proj.memberships.size).toBe(0)
	})

	it('deleting a label drops it and every membership of it, and only those', () => {
		const proj = fold([
			edit('1', custom('A')),
			edit('2', custom('B')),
			assoc('1', CHAT_A, { labeled: true }),
			assoc('1', CHAT_B, { labeled: true }),
			assoc('2', CHAT_A, { labeled: true }),
		])
		applyLabelEvents(proj, [edit('1', { name: 'A', deleted: true })])
		const view = buildChatLabelsView(proj, SYNCED)
		expect(view.labels.map((x) => x.id)).toEqual(['2'])
		expect(view.memberships).toEqual([{ labelId: '2', chatJid: CHAT_A }])
	})

	it('keeps the earlier order position when a rename does not carry one', () => {
		const proj = fold([edit('1', { ...custom('Old'), orderIndex: 5 })])
		applyLabelEvents(proj, [edit('1', custom('New'))])
		expect(proj.labels.get('1')).toMatchObject({ name: 'New', orderIndex: 5 })
		applyLabelEvents(proj, [edit('1', { ...custom('New'), orderIndex: 1 })])
		expect(proj.labels.get('1')?.orderIndex).toBe(1)
	})

	it('ignores REMOVE operations, other collections, other actions and malformed indexes', () => {
		const proj = fold([
			edit('1', custom()),
			assoc('1', CHAT_A, { labeled: true }),
			edit('1', { deleted: true }, { operation: 'remove' }),
			assoc('1', CHAT_A, { labeled: false }, { operation: 'remove' }),
			edit('2', custom(), { collection: 'regular_low' }),
			edit('', custom(), { index: ['label_edit', ''] }),
			edit('3', custom(), { index: ['label_edit', '3', 'extra'] }),
			assoc('1', '', { labeled: true }),
			assoc('1', 'not-a-jid', { labeled: true }),
			assoc('', CHAT_B, { labeled: true }),
			assoc('1', CHAT_B, { labeled: true }, { index: ['label_jid', '1'] }),
			{ ...edit('4', custom()), action: 'pin_v1', index: ['pin_v1', '4'] },
		])
		expect([...proj.labels.keys()]).toEqual(['1'])
		expect([...proj.memberships.values()]).toEqual([{ labelId: '1', chatJid: CHAT_A }])
	})

	it('reports whether it saw a label event', () => {
		const proj = emptyProjection()
		expect(applyLabelEvents(proj, [{ ...edit('1', {}), collection: 'regular_low' }])).toBe(false)
		expect(applyLabelEvents(proj, [edit('1', custom())])).toBe(true)
	})

	it('lets a membership arrive before its label (snapshot order is arbitrary)', () => {
		const proj = fold([assoc('1', CHAT_A, { labeled: true }), edit('1', custom())])
		expect(buildChatLabelsView(proj, SYNCED).memberships).toHaveLength(1)
	})
})

describe('buildChatLabelsView', () => {
	it('lists custom labels only and drops memberships of the others', () => {
		const proj = fold([
			edit('1', custom('Mine')),
			edit('2', { name: 'Unread', type: 'UNREAD' }),
			edit('3', { name: 'Fav', predefinedId: 3 }),
			edit('__meta_ai_list__', { name: 'AI', type: 'CUSTOM' }),
			assoc('1', CHAT_A, { labeled: true }),
			assoc('2', CHAT_A, { labeled: true }),
			assoc('3', CHAT_A, { labeled: true }),
			assoc('__meta_ai_list__', CHAT_A, { labeled: true }),
		])
		const view = buildChatLabelsView(proj, SYNCED)
		expect(view.labels.map((l) => l.id)).toEqual(['1'])
		expect(view.memberships).toEqual([{ labelId: '1', chatJid: CHAT_A }])
		expect(view.syncState).toEqual(SYNCED)
	})

	it('orders by position, undefined last, then numeric ids before text ids, then lexically', () => {
		const proj = fold([
			edit('b', { ...custom(), orderIndex: 1 }),
			edit('10', custom()),
			edit('9', custom()),
			edit('a', custom()),
			edit('7', { ...custom(), orderIndex: 3 }),
			edit('8', { ...custom(), orderIndex: 0 }),
			edit('c', { ...custom(), orderIndex: 1 }),
			edit('2', { ...custom(), orderIndex: 1 }),
		])
		expect(buildChatLabelsView(proj, SYNCED).labels.map((l) => l.id)).toEqual([
			'8',
			'2',
			'b',
			'c',
			'7',
			'9',
			'10',
			'a',
		])
	})

	it('sorts memberships by label id (numeric) and then chat', () => {
		const proj = fold([
			edit('2', custom()),
			edit('10', custom()),
			assoc('10', CHAT_A, { labeled: true }),
			assoc('2', CHAT_B, { labeled: true }),
			assoc('2', CHAT_A, { labeled: true }),
		])
		expect(
			buildChatLabelsView(proj, SYNCED).memberships.map((m) => [m.labelId, m.chatJid]),
		).toEqual(
			[
				['2', CHAT_B],
				['2', CHAT_A],
				['10', CHAT_A],
			],
		)
	})

	it('hands out copies, not the projection itself', () => {
		const proj = fold([edit('1', custom())])
		const view = buildChatLabelsView(proj, SYNCED)
		view.labels[0]!.name = 'changed'
		expect(proj.labels.get('1')?.name).toBe('Customers')
	})
})

describe('stored projection', () => {
	it('round-trips through JSON', () => {
		const proj = fold([edit('1', custom()), assoc('1', CHAT_A, { labeled: true })])
		const stored = JSON.parse(JSON.stringify(serializeProjection(proj, 7, true)))
		const back = parseStoredProjection(stored)
		expect(back).toMatchObject({ version: 7, complete: true })
		expect(buildChatLabelsView(back!.proj, SYNCED)).toEqual(buildChatLabelsView(proj, SYNCED))
	})
	it('reads anything malformed as no projection', () => {
		for (const bad of [
			null,
			'x',
			{},
			{ version: 'a', complete: true, labels: [], memberships: [] },
			{ version: 1, complete: 'yes', labels: [], memberships: [] },
			{ version: 1, complete: true, labels: [{ name: 'no id' }], memberships: [] },
			{ version: 1, complete: true, labels: [], memberships: [{ labelId: 1 }] },
		])
			expect(parseStoredProjection(bad)).toBeUndefined()
	})
})
