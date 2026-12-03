import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BinaryNode } from '../../../../src/codec/index.js'
import { buildGenesisPatch, keyId, master } from '../../../helpers/appstate.testkit.js'
import { ProtocolLogger } from '../../../../src/logging/protocol-logger.js'
import { encodeProto, protoType } from '../../../../src/client/proto.js'
import { AppStateSync, interpret } from '../../../../src/client/features/chat/appstate-sync.js'
import * as act from '../../../../src/client/features/chat/chat-actions.js'
import { ConnectionClosedError, Receiver } from '../../../../src/client/receiver.js'
import type { AppStateEvent } from '../../../../src/client/features/chat/appstate-sync.js'

const collectionAnswer = (
	name: string,
	patches: Uint8Array[],
	attrs: Record<string, string> = {},
): BinaryNode => ({
	tag: 'iq',
	attrs: { type: 'result' },
	content: [
		{
			tag: 'sync',
			attrs: {},
			content: [
				{
					tag: 'collection',
					attrs: { name, version: '1', has_more_patches: 'false', ...attrs },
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
})

function harness(
	answer: (req: BinaryNode) => BinaryNode,
	dir = mkdtempSync(join(tmpdir(), 'velowa-as-')),
	download?: ConstructorParameters<typeof AppStateSync>[0]['download'],
) {
	const requests: BinaryNode[] = []
	const events: AppStateEvent[] = []
	const sync = new AppStateSync({
		dir,
		request: async (n) => (requests.push(n), answer(n)),
		logger: new ProtocolLogger({ enabled: false }),
		onEvent: (e) => events.push(e),
		...(download && { download }),
	})
	return { sync, requests, events, dir }
}

const collectionReq = (n: BinaryNode) =>
	((n.content as BinaryNode[])[0]!.content as BinaryNode[])[0]!

describe('AppStateSync', () => {
	it('applies a patch with a key shared by the phone and emits the decoded change', async () => {
		const { patch } = buildGenesisPatch(
			master,
			keyId,
			'regular',
			['star', 'chat@s.whatsapp.net', 'MSG1', '1'],
			1700000000,
		)
		const { sync, requests, events } = harness(() => collectionAnswer('regular', [patch]))
		sync.addKeys([{ keyId, keyData: master }])
		await sync.sync(['regular'])
		expect(collectionReq(requests[0]!).attrs).toEqual({
			name: 'regular',
			version: '0',
			return_snapshot: 'true',
		})
		expect(events).toHaveLength(1)
		expect(events[0]).toMatchObject({
			collection: 'regular',
			action: 'star',
			operation: 'set',
			timestamp: 1700000000,
		})
		expect(events[0]!.index).toEqual(['star', 'chat@s.whatsapp.net', 'MSG1', '1'])
		expect(events[0]!.value).toMatchObject({ starAction: { starred: true } })
	})

	it('persists state and keys: a new instance asks for the next version only', async () => {
		const { patch } = buildGenesisPatch(master, keyId, 'regular', ['star', 'c'], 1)
		const first = harness(() => collectionAnswer('regular', [patch]))
		first.sync.addKeys([{ keyId, keyData: master }])
		await first.sync.sync(['regular'])
		const second = harness(
			() => ({
				tag: 'iq',
				attrs: {},
				content: [
					{
						tag: 'sync',
						attrs: {},
						content: [{ tag: 'collection', attrs: { name: 'regular', version: '1' } }],
					},
				],
			}),
			first.dir,
		)
		expect(second.sync.keyCount).toBe(1)
		await second.sync.sync(['regular'])
		expect(collectionReq(second.requests[0]!).attrs).toEqual({
			name: 'regular',
			version: '1',
			return_snapshot: 'false',
		})
		expect(second.events).toHaveLength(0)
	})

	it('does not loop forever when the key is missing, and emits nothing', async () => {
		const { patch } = buildGenesisPatch(master, keyId, 'regular', ['star', 'c'], 1)
		const { sync, requests, events } = harness(() => collectionAnswer('regular', [patch]))
		await sync.sync(['regular'])
		expect(events).toHaveLength(0)
		expect(requests.length).toBeLessThanOrEqual(3)
	})

	it('inlines external mutations before verification', async () => {
		const { patch } = buildGenesisPatch(master, keyId, 'regular', ['star', 'c'], 5)
		const T = protoType('SyncdPatch')
		const obj = T.toObject(T.decode(patch), { bytes: Uint8Array }) as { mutations: unknown[] }
		const external = encodeProto('SyncdPatch', {
			...obj,
			mutations: [],
			externalMutations: { directPath: '/v/x', mediaKey: new Uint8Array(32) },
		})
		const blob = encodeProto('SyncdMutations', { mutations: obj.mutations })
		const { sync, events } = harness(
			() => collectionAnswer('regular', [external]),
			undefined,
			async (ref, type) => {
				expect(type).toBe('md-app-state')
				expect(ref.directPath).toBe('/v/x')
				return Buffer.from(blob)
			},
		)
		sync.addKeys([{ keyId, keyData: master }])
		await sync.sync(['regular'])
		expect(events).toHaveLength(1)
	})
})

describe('AppStateSync key requests', () => {
	it('asks the phone for the key a patch needs, once, and not when it already has it', async () => {
		const { patch } = buildGenesisPatch(master, keyId, 'regular', ['star', 'c'], 1)
		const asked: Uint8Array[][] = []
		const dir = mkdtempSync(join(tmpdir(), 'velowa-as-'))
		const sync = new AppStateSync({
			dir,
			request: async () => collectionAnswer('regular', [patch]),
			logger: new ProtocolLogger({ enabled: false }),
			onEvent: () => {},
			onMissingKeys: (ids) => asked.push(ids),
		})
		await sync.sync(['regular'])
		await sync.sync(['regular']) // throttled: no second request within a minute
		expect(asked).toHaveLength(1)
		expect(Buffer.from(asked[0]![0]!).equals(keyId)).toBe(true)

		const withKey = harness(() => collectionAnswer('regular', [patch]))
		withKey.sync.addKeys([{ keyId, keyData: master }])
		await withKey.sync.sync(['regular'])
		expect(withKey.events).toHaveLength(1)
	})
})

describe('AppStateSync hardening', () => {
	it('ignores collection names the server invents (they end up in file names)', async () => {
		const { patch } = buildGenesisPatch(master, keyId, 'regular', ['star', 'c'], 1)
		const { sync, events, dir } = harness(() => collectionAnswer('../../evil', [patch]))
		sync.addKeys([{ keyId, keyData: master }])
		await sync.sync(['regular'])
		expect(events).toHaveLength(0)
		const { existsSync } = await import('node:fs')
		expect(existsSync(join(dir, '../../evil.state'))).toBe(false)
		await sync.sync(['../../x', 'regular_low']) // notification-driven names are filtered too
	})

	it('stops when the server keeps announcing more patches without progress', async () => {
		let calls = 0
		const { sync } = harness(() => {
			calls++
			return collectionAnswer('regular', [], { has_more_patches: 'true' })
		})
		sync.addKeys([{ keyId, keyData: master }])
		await sync.sync(['regular'])
		expect(calls).toBe(1)
	})
})

describe('interpret', () => {
	const ev = (
		action: string,
		value: Record<string, unknown>,
		operation: 'set' | 'remove' = 'set',
		more: string[] = ['c@s.whatsapp.net'],
	): AppStateEvent => ({
		collection: 'regular_low',
		index: [action, ...more],
		action,
		operation,
		value,
	})
	it('maps the common chat actions', () => {
		expect(
			interpret(ev('mute', { muteAction: { muted: true, muteEndTimestamp: '1800000000' } })).chat,
		).toEqual({ id: 'c@s.whatsapp.net', muteEndTimestamp: 1800000000 })
		expect(interpret(ev('mute', { muteAction: { muted: false } })).chat).toEqual({
			id: 'c@s.whatsapp.net',
			muteEndTimestamp: null,
		})
		expect(interpret(ev('archive', { archiveChatAction: { archived: true } })).chat).toMatchObject({
			archived: true,
		})
		expect(interpret(ev('pin_v1', { pinAction: { pinned: true } })).chat).toMatchObject({
			pinned: true,
		})
		expect(
			interpret(ev('markChatAsRead', { markChatAsReadAction: { read: false } })).chat,
		).toMatchObject({ unread: true })
		expect(interpret({ ...ev('deleteChat', {}, 'remove'), value: undefined }).chat).toMatchObject({
			deleted: true,
		})
	})
	it('maps contacts and the push name', () => {
		expect(
			interpret(ev('contact', { contactAction: { fullName: 'Max Muster', firstName: 'Max' } }))
				.contact,
		).toEqual({ id: 'c@s.whatsapp.net', fullName: 'Max Muster', firstName: 'Max' })
		expect(
			interpret(ev('setting_pushName', { pushNameSetting: { name: 'Alex' } }, 'set', [])).pushName,
		).toBe('Alex')
		expect(interpret(ev('label_edit', {})).chat).toBeUndefined()
	})
})

describe('AppStateSync push when the connection closes', () => {
	const isPatch = (n: BinaryNode) => {
		const col = (((n.content as BinaryNode[])[0]!.content as BinaryNode[]) ?? [])[0]!
		return Array.isArray(col.content) && col.content.some((c) => c.tag === 'patch')
	}

	it('rejects with the typed error, leaves the state untouched and lets the next push start clean', async () => {
		let closed = true
		const { sync, requests, events } = harness((req) => {
			if (isPatch(req)) {
				if (closed) throw new ConnectionClosedError()
				return { tag: 'iq', attrs: { type: 'result' } }
			}
			return collectionAnswer('regular', [], { version: '0' })
		})
		sync.addKeys([{ keyId, keyData: master }])
		const m = act.archive('4915600000000@s.whatsapp.net', true)
		await expect(sync.push(m.collection, [act.toOutgoing(m)])).rejects.toBeInstanceOf(
			ConnectionClosedError,
		)
		expect(events).toHaveLength(0)
		closed = false
		await sync.push(m.collection, [act.toOutgoing(m)])
		const versions = requests.filter(isPatch).map((r) => collectionReq(r).attrs['version'])
		// both attempts are built on the same base: the failed one did not advance the collection
		expect(versions).toEqual(['0', '0'])
		expect(events).toHaveLength(1)
	})

	it('a push waiting on a never-answered request fails promptly when the receiver fails its pending requests', async () => {
		const receiver = new Receiver({
			send: () => {},
		} as unknown as ConstructorParameters<typeof Receiver>[0])
		const sync = new AppStateSync({
			dir: mkdtempSync(join(tmpdir(), 'velowa-as-')),
			request: (n) => receiver.request(n),
			logger: new ProtocolLogger({ enabled: false }),
			onEvent: () => {},
		})
		sync.addKeys([{ keyId, keyData: master }])
		const m = act.archive('4915600000000@s.whatsapp.net', true)
		const pushed = sync.push(m.collection, [act.toOutgoing(m)])
		const outcome = pushed.then(
			() => 'ok',
			(e: unknown) => e,
		)
		await new Promise((r) => setTimeout(r, 10))
		receiver.failPending(new ConnectionClosedError())
		expect(await outcome).toBeInstanceOf(ConnectionClosedError)
	})
})
