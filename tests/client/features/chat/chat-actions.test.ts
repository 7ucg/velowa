import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BinaryNode } from '../../../../src/codec/index.js'
import { ProtocolLogger } from '../../../../src/logging/protocol-logger.js'
import { AppStateSync } from '../../../../src/client/features/chat/appstate-sync.js'
import type { AppStateEvent } from '../../../../src/client/features/chat/appstate-sync.js'
import { protoType } from '../../../../src/client/proto.js'
import * as act from '../../../../src/client/features/chat/chat-actions.js'

const KEY_ID = Buffer.from([9, 9, 9, 1])
const KEY = Buffer.alloc(32, 3)
const CHAT = '4915611111111@s.whatsapp.net'

const kids = (n: BinaryNode, tag?: string) =>
	Array.isArray(n.content) ? n.content.filter((c) => !tag || c.tag === tag) : []

function device(answer: (req: BinaryNode) => BinaryNode | Promise<BinaryNode>) {
	const events: AppStateEvent[] = []
	const requests: BinaryNode[] = []
	const sync = new AppStateSync({
		dir: mkdtempSync(join(tmpdir(), 'velowa-act-')),
		request: async (n) => (requests.push(n), answer(n)),
		logger: new ProtocolLogger({ enabled: false }),
		onEvent: (e) => events.push(e),
	})
	sync.addKeys([{ keyId: KEY_ID, keyData: KEY }])
	return { sync, events, requests }
}

const emptyCollection = (name: string, version = '0'): BinaryNode => ({
	tag: 'iq',
	attrs: { type: 'result' },
	content: [{ tag: 'sync', attrs: {}, content: [{ tag: 'collection', attrs: { name, version } }] }],
})

describe('chat actions as outgoing patches', () => {
	it('a patch built by one device is verified and decrypted by another', async () => {
		const sentPatches: Uint8Array[] = []
		const a = device((req) => {
			const col = kids(kids(req, 'sync')[0]!, 'collection')[0]!
			const patch = kids(col, 'patch')[0]
			if (patch) {
				sentPatches.push(patch.content as Uint8Array)
				return { tag: 'iq', attrs: { type: 'result' } }
			}
			return emptyCollection(col.attrs['name']!, col.attrs['version'])
		})

		const first = act.archive(CHAT, true)
		await a.sync.push(first.collection, [act.toOutgoing(first)])
		const second = act.archive(CHAT, false)
		await a.sync.push(second.collection, [act.toOutgoing(second)])
		expect(sentPatches).toHaveLength(2)
		expect(
			a.events.map((e) =>
				Boolean(
					(e.value as { archiveChatAction: { archived?: boolean } }).archiveChatAction.archived,
				),
			),
		).toEqual([true, false])

		// the "phone": same key, empty state, receives both patches one after another
		let served = 0
		const b = device((req) => {
			const col = kids(kids(req, 'sync')[0]!, 'collection')[0]!
			const patches = sentPatches.slice(served)
			served = sentPatches.length
			return {
				tag: 'iq',
				attrs: {},
				content: [
					{
						tag: 'sync',
						attrs: {},
						content: [
							{
								tag: 'collection',
								attrs: { name: col.attrs['name']!, version: '2' },
								content: [
									{
										tag: 'patches',
										attrs: {},
										content: patches.map((p) => ({ tag: 'patch', attrs: {}, content: p })),
									},
								],
							},
						],
					},
				],
			}
		})
		await b.sync.sync(['regular_low'])
		expect(b.events.map((e) => e.action)).toEqual(['archive', 'archive'])
		expect(b.events[0]!.index).toEqual(['archive', CHAT])
	})

	it('removal after set keeps the LTHash consistent (verified by the receiving side)', async () => {
		const sent: Uint8Array[] = []
		const a = device((req) => {
			const col = kids(kids(req, 'sync')[0]!, 'collection')[0]!
			const patch = kids(col, 'patch')[0]
			if (patch)
				return (sent.push(patch.content as Uint8Array), { tag: 'iq', attrs: { type: 'result' } })
			return emptyCollection(col.attrs['name']!, col.attrs['version'])
		})
		const set = act.contact(CHAT, { fullName: 'Max Muster' })
		await a.sync.push(set.collection, [act.toOutgoing(set)])
		const remove = act.contact(CHAT, null)
		await a.sync.push(remove.collection, [act.toOutgoing(remove)])
		const b = device((req) => {
			const col = kids(kids(req, 'sync')[0]!, 'collection')[0]!
			return {
				tag: 'iq',
				attrs: {},
				content: [
					{
						tag: 'sync',
						attrs: {},
						content: [
							{
								tag: 'collection',
								attrs: { name: col.attrs['name']!, version: '2' },
								content: [
									{
										tag: 'patches',
										attrs: {},
										content: sent.map((p) => ({ tag: 'patch', attrs: {}, content: p })),
									},
								],
							},
						],
					},
				],
			}
		})
		await b.sync.sync(['critical_unblock_low'])
		expect(b.events.map((e) => [e.action, e.operation])).toEqual([
			['contact', 'set'],
			['contact', 'remove'],
		])
		expect(b.events[0]!.value).toMatchObject({ contactAction: { fullName: 'Max Muster' } })
	})

	it('leaves state untouched when the server rejects the patch, and can retry', async () => {
		let reject = true
		const a = device((req) => {
			const col = kids(kids(req, 'sync')[0]!, 'collection')[0]!
			if (kids(col, 'patch')[0]) {
				if (reject) throw new Error('409 conflict')
				return { tag: 'iq', attrs: { type: 'result' } }
			}
			return emptyCollection(col.attrs['name']!, col.attrs['version'])
		})
		const p = act.pin(CHAT, true)
		await expect(a.sync.push(p.collection, [act.toOutgoing(p)])).rejects.toThrow(/409/)
		expect(a.events).toHaveLength(0)
		reject = false
		await a.sync.push(p.collection, [act.toOutgoing(p)])
		const patchReq = a.requests.filter((r) =>
			kids(kids(r, 'sync')[0]!, 'collection').some((c) => kids(c, 'patch').length),
		)
		// the retry carries the same base version as the rejected attempt (state was not advanced)
		expect(kids(kids(patchReq[0]!, 'sync')[0]!, 'collection')[0]!.attrs['version']).toBe('0')
		expect(kids(kids(patchReq[1]!, 'sync')[0]!, 'collection')[0]!.attrs['version']).toBe('0')
	})

	it('refuses to push without a sync key', async () => {
		const sync = new AppStateSync({
			dir: mkdtempSync(join(tmpdir(), 'velowa-act-')),
			request: async () => emptyCollection('regular'),
			logger: new ProtocolLogger({ enabled: false }),
			onEvent: () => {},
		})
		const m = act.mute(CHAT, null)
		await expect(sync.push(m.collection, [act.toOutgoing(m)])).rejects.toThrow(/sync key/)
	})
})

describe('status privacy', () => {
	it('maps the three app choices onto the distribution modes', () => {
		expect(act.statusPrivacy('contacts').mutation.valueObject).toEqual({
			statusPrivacy: { mode: 'CONTACTS', modes: ['CONTACTS'] },
		})
		expect(act.statusPrivacy('except', ['a@lid']).mutation.valueObject).toEqual({
			statusPrivacy: { mode: 'DENY_LIST', modes: ['DENY_LIST'], userJid: ['a@lid'] },
		})
		expect(act.statusPrivacy('only', ['b@lid']).mutation.valueObject).toMatchObject({
			statusPrivacy: { mode: 'ALLOW_LIST', userJid: ['b@lid'] },
		})
		const p = act.statusPrivacy('contacts')
		expect(p.collection).toBe('regular_high')
		expect(p.mutation.index).toBe(JSON.stringify(['status_privacy']))
	})
})

describe('action builders', () => {
	it('use the same indices and collections as WhatsApp Web', () => {
		expect(act.mute(CHAT, 1800000000000)).toMatchObject({
			collection: 'regular_high',
			mutation: { index: JSON.stringify(['mute', CHAT]) },
		})
		expect(act.archive(CHAT, true).collection).toBe('regular_low')
		expect(act.pin(CHAT, true).mutation.version).toBe(5)
		expect(act.star({ remoteJid: CHAT, id: 'M1', fromMe: true }, true).mutation.index).toBe(
			JSON.stringify(['star', CHAT, 'M1', '1', '0']),
		)
		expect(act.labelChat(CHAT, 'L1', true).mutation.index).toBe(
			JSON.stringify(['label_jid', 'L1', CHAT]),
		)
		expect(act.contact(CHAT, null).mutation.operation).toBe('remove')
		expect(act.pushName('x').collection).toBe('critical_block')
	})

	it('validates the optional message range', () => {
		const g = '120363@g.us'
		expect(() =>
			act.archive(g, true, [
				{ key: { remoteJid: g, id: 'A', fromMe: false }, messageTimestamp: 1 },
			]),
		).toThrow(/participant/)
		expect(() =>
			act.archive(CHAT, true, [
				{ key: { remoteJid: CHAT, id: 'A', fromMe: false }, messageTimestamp: 0 },
			]),
		).toThrow(/timestamp/)
		expect(
			act.archive(CHAT, true, [
				{ key: { remoteJid: CHAT, id: 'A', fromMe: false }, messageTimestamp: 5 },
			]).mutation.valueObject,
		).toMatchObject({
			archiveChatAction: { archived: true, messageRange: { lastMessageTimestamp: 5 } },
		})
	})
})

describe('account-wide and per-chat app-state actions', () => {
	const decode = (p: act.PlannedMutation) => {
		const t = protoType('SyncActionValue')
		return t.toObject(t.decode(act.toOutgoing(p).value), {
			defaults: false,
			enums: String,
		}) as Record<string, unknown>
	}

	it('locks a chat', () => {
		expect(decode(act.lockChat(CHAT, true))['lockChatAction']).toEqual({ locked: true })
		expect(act.lockChat(CHAT, true).mutation.index).toBe(JSON.stringify(['lock_chat', CHAT]))
	})

	it('toggles group history visibility', () => {
		const on = act.groupHistoryToggle(CHAT, true)
		expect(on.collection).toBe('regular_low')
		expect(decode(on)['groupHistoryToggleAction']).toEqual({
			groupHistoryToggleMode: 'GROUP_HISTORY_TOGGLE_MODE_ON',
		})
		expect(on.mutation.index).toBe(JSON.stringify(['group_history_toggle', CHAT]))

		const off = act.groupHistoryToggle(CHAT, false)
		expect(decode(off)['groupHistoryToggleAction']).toEqual({
			groupHistoryToggleMode: 'GROUP_HISTORY_TOGGLE_MODE_OFF',
		})
	})

	it('keeps the favourites as one list', () => {
		const p = act.favorites([CHAT, '4915622222222@s.whatsapp.net'])
		expect(decode(p)['favoritesAction']).toEqual({
			favorites: [{ id: CHAT }, { id: '4915622222222@s.whatsapp.net' }],
		})
		expect(p.mutation.index).toBe(JSON.stringify(['favorites']))
	})

	it('encodes the account settings', () => {
		expect(
			decode(act.disableLinkPreviews(true))['privacySettingDisableLinkPreviewsAction'],
		).toEqual({ isPreviewsDisabled: true })
		expect(decode(act.relayAllCalls(true))['privacySettingRelayAllCalls']).toEqual({
			isEnabled: true,
		})
		expect(decode(act.privateProcessing(true))['privateProcessingSettingAction']).toEqual({
			privateProcessingStatus: 'ENABLED',
		})
		expect(decode(act.privateProcessing(false))['privateProcessingSettingAction']).toEqual({
			privateProcessingStatus: 'DISABLED',
		})
	})

	it('hides a contact’s statuses and orders labels', () => {
		expect(decode(act.muteStatus(CHAT, true))['userStatusMuteAction']).toEqual({ muted: true })
		expect(act.muteStatus(CHAT, true).mutation.index).toBe(
			JSON.stringify(['user_status_mute', CHAT]),
		)
		expect(decode(act.reorderLabels([3, 1, 2]))['labelReorderingAction']).toEqual({
			sortedLabelIds: [3, 1, 2],
		})
	})

	it('makes a real chat list, not a legacy name/color label', () => {
		// `type`/`isActive` are what the app looks at to tell a chat list from a legacy label, and no
		// colour or order may be invented for it - the app assigns those itself.
		expect(decode(act.customChatList('42', 'Work'))['labelEditAction']).toEqual({
			name: 'Work',
			deleted: false,
			isActive: true,
			type: 'CUSTOM',
		})
		expect(act.customChatList('42', 'Work').mutation.index).toBe(
			JSON.stringify(['label_edit', '42']),
		)
	})

	it('writes a label’s complete definition', () => {
		// App state replaces the whole label on write, so every field has to reach the wire or it is
		// dropped from the label. Before this, only name/color/predefinedId/deleted were ever sent.
		const p = act.addLabel({
			id: '7',
			name: 'Leads',
			color: 3,
			predefinedId: 2,
			orderIndex: 4,
			isActive: true,
			type: 'LEAD',
			isImmutable: false,
			muteEndTimeMs: 1800000000000,
		})
		const edit = decode(p)['labelEditAction'] as Record<string, unknown>
		// `muteEndTimeMs` is an int64, so this decode helper hands it back as a protobufjs Long.
		expect(String(edit['muteEndTimeMs'])).toBe('1800000000000')
		expect({ ...edit, muteEndTimeMs: undefined }).toEqual({
			name: 'Leads',
			color: 3,
			predefinedId: 2,
			deleted: false,
			orderIndex: 4,
			isActive: true,
			type: 'LEAD',
			isImmutable: false,
			muteEndTimeMs: undefined,
		})
		expect(p.collection).toBe('regular')
		expect(p.mutation.version).toBe(3)
		expect(p.mutation.index).toBe(JSON.stringify(['label_edit', '7']))
	})

	it('still writes a zero predefinedId', () => {
		// This used to be a truthiness check, so predefined list 0 silently became a custom label.
		expect(
			decode(act.addLabel({ id: '5', name: 'Unread', predefinedId: 0 }))['labelEditAction'],
		).toEqual({ name: 'Unread', predefinedId: 0, deleted: false })
	})

	it('still accepts the old string predefinedId and converts it to the int32 wire value', () => {
		expect(
			decode(act.addLabel({ id: '5', name: 'Unread', color: 1, predefinedId: '2' }))[
				'labelEditAction'
			],
		).toEqual({ name: 'Unread', color: 1, predefinedId: 2, deleted: false })
		// An empty string used to mean "not set".
		expect(
			decode(act.addLabel({ id: '5', name: 'Unread', predefinedId: '' }))['labelEditAction'],
		).toEqual({ name: 'Unread', deleted: false })
		expect(() => act.addLabel({ id: '5', name: 'X', predefinedId: 'abc' })).toThrow(/predefinedId/)
	})

	it('carries a delete through the legacy shape', () => {
		expect(
			decode(act.addLabel({ id: '9', name: 'Old', color: 2, deleted: true }))['labelEditAction'],
		).toEqual({ name: 'Old', color: 2, deleted: true })
	})

	it('refuses a label it cannot encode', () => {
		// protobufjs drops an unknown enum name instead of failing, so an unchecked typo would send a
		// label with no type at all and read back as a legacy label.
		expect(() => act.addLabel({ id: '5', name: 'Work', type: 'NOPE' as never })).toThrow(
			/unknown label list type/,
		)
		expect(() => act.addLabel({ id: '', name: 'Work' })).toThrow(/id cannot be empty/)
		expect(() => act.addLabel({ id: '5', name: '' })).toThrow(/name cannot be empty/)
	})
})

describe('chat list public surface', () => {
	it('exposes customChatList on Client and the list types from the package entry', async () => {
		const { Client, MemoryAuthStore, CHAT_LIST_TYPES } = await import('../../../../src/index.js')
		expect(CHAT_LIST_TYPES).toHaveLength(21)
		expect(CHAT_LIST_TYPES[5]).toBe('CUSTOM')
		// The facade methods are class fields, so they only exist on an instance.
		const c = new Client({ auth: new MemoryAuthStore() } as never)
		expect(typeof c.customChatList).toBe('function')
	})
})

describe('batch chat labelling', () => {
	const A = '4915600000000@s.whatsapp.net'
	const B = '120363000000000001@g.us'

	it('plans one label_jid mutation per change, all in the regular collection', () => {
		const plans = act.labelChats([
			{ jid: A, labelId: '1', labeled: true },
			{ jid: B, labelId: '1', labeled: true },
			{ jid: A, labelId: '2', labeled: false },
		])
		expect(plans.map((p) => p.collection)).toEqual(['regular', 'regular', 'regular'])
		expect(plans.map((p) => JSON.parse(p.mutation.index))).toEqual([
			['label_jid', '1', A],
			['label_jid', '1', B],
			['label_jid', '2', A],
		])
		expect(plans[2]!.mutation.valueObject).toEqual({ labelAssociationAction: { labeled: false } })
		expect(act.labelChats([])).toEqual([])
	})

	it('rejects two changes for the same chat and label before anything is built', () => {
		expect(() =>
			act.labelChats([
				{ jid: A, labelId: '1', labeled: true },
				{ jid: A, labelId: '1', labeled: false },
			]),
		).toThrow(/duplicate label change/)
	})

	it('rejects a change without a chat or a label id', () => {
		expect(() => act.labelChats([{ jid: '', labelId: '1', labeled: true }])).toThrow(/needs a chat/)
		expect(() => act.labelChats([{ jid: A, labelId: '', labeled: true }])).toThrow(/needs a chat/)
	})

	it('Client.labelChats rejects (not throws) on a duplicate, and the label reads need a connection', async () => {
		const { Client, MemoryAuthStore } = await import('../../../../src/index.js')
		const c = new Client({ auth: new MemoryAuthStore() } as never)
		await expect(
			c.labelChats([
				{ jid: A, labelId: '1', labeled: true },
				{ jid: A, labelId: '1', labeled: true },
			]),
		).rejects.toThrow(/duplicate label change/)
		expect(() => c.getChatLabels()).toThrow('not connected')
		await expect(c.rebuildChatLabels()).rejects.toThrow('not connected')
	})
})
