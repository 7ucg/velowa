import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BinaryNode } from '../../../../src/codec/index.js'
import { encodeProto } from '../../../../src/client/proto.js'
import { ProtocolLogger } from '../../../../src/logging/protocol-logger.js'
import { AppStateSync } from '../../../../src/client/features/chat/appstate-sync.js'
import type { AppStateEvent } from '../../../../src/client/features/chat/appstate-sync.js'
import type { ChatLabelsView } from '../../../../src/client/features/chat/chat-labels.js'
import * as act from '../../../../src/client/features/chat/chat-actions.js'
import { keyId, master } from '../../../helpers/appstate.testkit.js'
import {
	CollectionFixture,
	labelEntry,
	membershipEntry,
} from '../../../helpers/appstate-collection.testkit.js'

const CHAT_A = '4915600000000@s.whatsapp.net'
const CHAT_B = '120363000000000001@g.us'

const custom = (name: string, extra: Record<string, unknown> = {}) => ({
	name,
	type: 'CUSTOM',
	isActive: true,
	...extra,
})

const kids = (n: BinaryNode, tag?: string) =>
	Array.isArray(n.content) ? n.content.filter((c) => !tag || c.tag === tag) : []
const collectionReq = (n: BinaryNode) => kids(kids(n, 'sync')[0]!, 'collection')[0]!

const wrap = (collection: BinaryNode): BinaryNode => ({
	tag: 'iq',
	attrs: { type: 'result' },
	content: [{ tag: 'sync', attrs: {}, content: [collection] }],
})

/** A `<collection>` answer that points at a snapshot blob (fetched through the injected download). */
const snapshotAnswer = (version: number, attrs: Record<string, string> = {}): BinaryNode =>
	wrap({
		tag: 'collection',
		attrs: { name: 'regular', version: String(version), has_more_patches: 'false', ...attrs },
		content: [
			{
				tag: 'snapshot',
				attrs: {},
				content: encodeProto('ExternalBlobReference', {
					mediaKey: new Uint8Array(32),
					directPath: '/v/snapshot',
				}),
			},
		],
	})

const patchesAnswer = (
	version: number,
	patches: Uint8Array[],
	attrs: Record<string, string> = {},
): BinaryNode =>
	wrap({
		tag: 'collection',
		attrs: { name: 'regular', version: String(version), has_more_patches: 'false', ...attrs },
		content: [
			{
				tag: 'patches',
				attrs: {},
				content: patches.map((p) => ({ tag: 'patch', attrs: {}, content: p })),
			},
		],
	})

const collectionOf = (iq: BinaryNode): BinaryNode => kids(kids(iq, 'sync')[0]!)[0]!

const bare = (version: string): BinaryNode =>
	wrap({ tag: 'collection', attrs: { name: 'regular', version } })

function device(
	answer: (req: BinaryNode, n: number) => BinaryNode | Promise<BinaryNode>,
	opts: { dir?: string; snapshot?: () => Uint8Array } = {},
) {
	const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'velowa-lbl-'))
	const requests: BinaryNode[] = []
	const events: AppStateEvent[] = []
	const notified: ChatLabelsView[] = []
	const sync = new AppStateSync({
		dir,
		request: async (n) => (requests.push(n), answer(n, requests.length - 1)),
		logger: new ProtocolLogger({ enabled: false }),
		onEvent: (e) => events.push(e),
		onLabels: (v) => notified.push(v),
		download: async () => Buffer.from(opts.snapshot?.() ?? new Uint8Array()),
	})
	sync.addKeys([{ keyId, keyData: master }])
	return { sync, dir, requests, events, notified }
}

const fixture = () => new CollectionFixture('regular', master, keyId)
const labelsFile = (dir: string) => join(dir, 'regular.labels.json')
const ids = (v: ChatLabelsView) => v.labels.map((l) => l.id)

describe('chat labels from a snapshot', () => {
	it('rebuilds the lists, reports synced at the snapshot version and survives a restart', async () => {
		const fx = fixture()
		const snap = fx.snapshot(5, [
			labelEntry('2', custom('Leads', { orderIndex: 1 })),
			labelEntry('1', custom('Customers', { orderIndex: 0, color: 4 })),
			labelEntry('3', { name: 'Unread', type: 'UNREAD' }),
			membershipEntry('1', CHAT_A),
			membershipEntry('2', CHAT_B),
			membershipEntry('3', CHAT_A),
			{ index: ['star', CHAT_A, 'MSG1', '1'], value: { starAction: { starred: true } } },
		])
		const a = device(() => snapshotAnswer(5), { snapshot: () => snap })
		await a.sync.sync(['regular'])

		const view = a.sync.labels()
		expect(view.syncState).toEqual({ state: 'synced', version: 5 })
		expect(ids(view)).toEqual(['1', '2'])
		expect(view.labels[0]).toMatchObject({ name: 'Customers', color: 4, type: 'CUSTOM' })
		expect(view.memberships).toEqual([
			{ labelId: '1', chatJid: CHAT_A, timestamp: 1 },
			{ labelId: '2', chatJid: CHAT_B, timestamp: 1 },
		])
		expect(a.notified).toHaveLength(1)
		expect(a.events).toHaveLength(7) // the raw events still flow unchanged

		// A new instance on the same directory (a restart) reads the same view without any request.
		const b = device(() => bare('5'), { dir: a.dir })
		expect(b.sync.labels()).toEqual(view)
		expect(b.requests).toHaveLength(0)
	})

	it('a snapshot with no label at all gives a confirmed empty list, not an unknown one', async () => {
		const fx = fixture()
		const snap = fx.snapshot(2, [
			{ index: ['star', CHAT_A, 'MSG1', '1'], value: { starAction: { starred: true } } },
		])
		const a = device(() => snapshotAnswer(2), { snapshot: () => snap })
		await a.sync.sync(['regular'])
		expect(a.sync.labels()).toEqual({
			syncState: { state: 'synced', version: 2 },
			labels: [],
			memberships: [],
		})
	})

	it('a rebuild at the same version replaces an older projection instead of merging into it', async () => {
		const fx = fixture()
		const withLabels = fx.snapshot(3, [
			labelEntry('1', custom('Old')),
			membershipEntry('1', CHAT_A),
		])
		const without = fx.snapshot(3, [
			{ index: ['star', CHAT_A, 'MSG1', '1'], value: { starAction: { starred: true } } },
		])
		let snap = withLabels
		const a = device(
			(req, n) => {
				// 0: snapshot v3; 1: an unusable patch answer (forces a retry); 2: the snapshot request again.
				if (n === 0) return snapshotAnswer(3)
				if (n === 1) return patchesAnswer(4, [new Uint8Array([1, 2, 3])])
				return snapshotAnswer(3)
			},
			{ snapshot: () => snap },
		)
		await a.sync.sync(['regular'])
		expect(ids(a.sync.labels())).toEqual(['1'])

		snap = without
		await a.sync.sync(['regular'])
		expect(collectionReq(a.requests[2]!).attrs['return_snapshot']).toBe('true')
		expect(a.sync.labels()).toMatchObject({
			syncState: { state: 'synced', version: 3 },
			labels: [],
			memberships: [],
		})
	})

	it('reset forgets the projection with the collection', async () => {
		const fx = fixture()
		const snap = fx.snapshot(2, [labelEntry('1', custom('A'))])
		const a = device(() => snapshotAnswer(2), { snapshot: () => snap })
		await a.sync.sync(['regular'])
		expect(existsSync(labelsFile(a.dir))).toBe(true)
		a.sync.reset(['regular'])
		expect(existsSync(labelsFile(a.dir))).toBe(false)
		expect(a.sync.labels().syncState).toEqual({ state: 'uninitialized' })
		// And a restart does not bring it back.
		const b = device(() => bare('0'), { dir: a.dir })
		expect(b.sync.labels().syncState).toEqual({ state: 'uninitialized' })
	})
})

describe('chat labels from patches', () => {
	async function synced() {
		const fx = fixture()
		const snap = fx.snapshot(2, [
			labelEntry('1', custom('Customers')),
			membershipEntry('1', CHAT_A),
		])
		const server: { answer: (req: BinaryNode, n: number) => BinaryNode } = {
			answer: () => snapshotAnswer(2),
		}
		const a = device((req, n) => server.answer(req, n), { snapshot: () => snap })
		await a.sync.sync(['regular'])
		return { fx, a, server }
	}

	it('applies label edits, memberships and deletes on top of a synced projection', async () => {
		const { fx, a, server } = await synced()
		const p3 = fx.patch([labelEntry('1', custom('Clients')), labelEntry('4', custom('New'))])
		const p4 = fx.patch([membershipEntry('4', CHAT_B), membershipEntry('1', CHAT_A, false)])
		server.answer = () => patchesAnswer(4, [p3, p4])
		await a.sync.sync(['regular'])
		const view = a.sync.labels()
		expect(view.syncState).toEqual({ state: 'synced', version: 4 })
		expect(view.labels.map((l) => [l.id, l.name])).toEqual([
			['1', 'Clients'],
			['4', 'New'],
		])
		expect(view.memberships).toEqual([{ labelId: '4', chatJid: CHAT_B, timestamp: 1 }])
		expect(a.notified.length).toBeGreaterThanOrEqual(2)

		server.answer = () =>
			patchesAnswer(5, [fx.patch([labelEntry('4', { name: 'New', deleted: true })])])
		await a.sync.sync(['regular'])
		const after = a.sync.labels()
		expect(ids(after)).toEqual(['1'])
		expect(after.memberships).toEqual([])
	})

	it('stays uninitialized on a store that predates the projection, until a snapshot rebuilds it', async () => {
		const { fx, a, server } = await synced()
		// A store written by an older version has the collection state but no projection file.
		const dir = a.dir
		const { rmSync } = await import('node:fs')
		rmSync(labelsFile(dir))
		const b = device((req, n) => server.answer(req, n), { dir })
		server.answer = () => patchesAnswer(3, [fx.patch([labelEntry('9', custom('Late'))])])
		await b.sync.sync(['regular'])
		expect(b.sync.labels()).toEqual({
			syncState: { state: 'uninitialized' },
			labels: [],
			memberships: [],
		})
		expect(existsSync(labelsFile(dir))).toBe(false)

		const snap = fx.snapshot(3, [labelEntry('9', custom('Late'))])
		const c = device(() => snapshotAnswer(3), { dir, snapshot: () => snap })
		c.sync.reset(['regular'])
		await c.sync.sync(['regular'])
		expect(ids(c.sync.labels())).toEqual(['9'])
		expect(c.sync.labels().syncState).toEqual({ state: 'synced', version: 3 })
	})

	it('does not extend a projection across a version gap', async () => {
		const { fx, a, server } = await synced()
		// The projection claims version 1 while the collection is at 2 (an update was lost): a patch for
		// version 3 must not be folded into it.
		const stored = JSON.parse(readFileSync(labelsFile(a.dir), 'utf8')) as { version: number }
		stored.version = 1
		writeFileSync(labelsFile(a.dir), JSON.stringify(stored))
		const b = device((req, n) => server.answer(req, n), { dir: a.dir })
		expect(b.sync.labels().syncState).toEqual({ state: 'uninitialized' })
		server.answer = () => patchesAnswer(3, [fx.patch([labelEntry('7', custom('Gap'))])])
		await b.sync.sync(['regular'])
		expect(b.sync.labels().syncState).toEqual({ state: 'uninitialized' })
		expect(b.sync.labels().labels).toEqual([])
	})

	it('a malformed projection file reads as uninitialized', async () => {
		const { a } = await synced()
		writeFileSync(labelsFile(a.dir), '{not json')
		const b = device(() => bare('2'), { dir: a.dir })
		expect(b.sync.labels().syncState).toEqual({ state: 'uninitialized' })
	})

	it('is partial when the collection latched its MAC mismatch flag', async () => {
		const { fx, a, server } = await synced()
		server.answer = () =>
			patchesAnswer(3, [fx.patch([labelEntry('5', custom('Odd'))], { badSnapshotMac: true })])
		await a.sync.sync(['regular'])
		const view = a.sync.labels()
		// The patch was authentic, so its content is applied, but it can no longer be proven complete.
		expect(ids(view)).toEqual(['1', '5'])
		expect(view.syncState).toEqual({ state: 'partial', version: 3 })
		// The state survives a restart.
		const b = device(() => bare('3'), { dir: a.dir })
		expect(b.sync.labels().syncState).toEqual({ state: 'partial', version: 3 })
	})
})

describe('chat labels while a rebuild is paged or interrupted', () => {
	it('a snapshot page that says more patches follow is partial until the last page arrives', async () => {
		const fx = fixture()
		const snap = fx.snapshot(2, [labelEntry('1', custom('A'))])
		const p3 = fx.patch([labelEntry('2', custom('B'))])
		const p4 = fx.patch([membershipEntry('2', CHAT_A)])
		const a = device(
			(req, n) => {
				if (n === 0) return snapshotAnswer(2, { has_more_patches: 'true' })
				if (n === 1) return patchesAnswer(3, [p3], { has_more_patches: 'true' })
				return patchesAnswer(4, [p4])
			},
			{ snapshot: () => snap },
		)
		await a.sync.sync(['regular'])
		expect(a.requests).toHaveLength(3)
		expect(a.sync.labels().syncState).toEqual({ state: 'synced', version: 4 })
		expect(ids(a.sync.labels())).toEqual(['1', '2'])
		// Every page notified (or at least the first, partial one did).
		expect(a.notified[0]?.syncState).toEqual({ state: 'partial', version: 2 })
	})

	it('an aborted rebuild stays partial, and the next sync completes it', async () => {
		const fx = fixture()
		const snap = fx.snapshot(2, [labelEntry('1', custom('A'))])
		const p3 = fx.patch([labelEntry('2', custom('B'))])
		let fail = true
		const a = device(
			(req, n) => {
				if (n === 0) return snapshotAnswer(2, { has_more_patches: 'true' })
				if (fail) throw new Error('socket closed')
				return patchesAnswer(3, [p3])
			},
			{ snapshot: () => snap },
		)
		await a.sync.sync(['regular'])
		expect(a.sync.labels()).toMatchObject({
			syncState: { state: 'partial', version: 2 },
			labels: [{ id: '1' }],
		})
		// Restart in the middle: the partial state is what was persisted.
		const b = device(
			() => {
				if (fail) throw new Error('offline')
				return patchesAnswer(3, [p3])
			},
			{ dir: a.dir },
		)
		expect(b.sync.labels().syncState).toEqual({ state: 'partial', version: 2 })
		fail = false
		await b.sync.sync(['regular'])
		expect(b.sync.labels().syncState).toEqual({ state: 'synced', version: 3 })
		expect(ids(b.sync.labels())).toEqual(['1', '2'])
	})

	it('a rebuild that stops making progress never reads as synced', async () => {
		const fx = fixture()
		const snap = fx.snapshot(2, [labelEntry('1', custom('A'))])
		const a = device(
			(req, n) =>
				n === 0
					? snapshotAnswer(2, { has_more_patches: 'true' })
					: patchesAnswer(2, [], {
							has_more_patches: 'true',
						}),
			{ snapshot: () => snap },
		)
		await a.sync.sync(['regular'])
		expect(a.sync.labels().syncState).toEqual({ state: 'partial', version: 2 })
	})

	it('a stale snapshot is refused and leaves the earlier lists untouched', async () => {
		const fx = fixture()
		const newer = fx.snapshot(5, [labelEntry('1', custom('Current'))])
		const older = fx.snapshot(2, [labelEntry('9', custom('Stale'))])
		let snap = newer
		const a = device(
			(req, n) => {
				if (n === 0) return snapshotAnswer(5)
				if (n === 1) return patchesAnswer(6, [new Uint8Array([9])]) // unusable: forces snapshot retries
				return snapshotAnswer(2)
			},
			{ snapshot: () => snap },
		)
		await a.sync.sync(['regular'])
		snap = older
		await a.sync.sync(['regular'])
		expect(a.requests.length).toBeGreaterThanOrEqual(3)
		expect(a.sync.labels()).toMatchObject({
			syncState: { state: 'synced', version: 5 },
			labels: [{ id: '1', name: 'Current' }],
		})
	})
})

describe('empty answers', () => {
	it('a snapshot request answered with a non-zero version but no data is retried and never confirms anything', async () => {
		const a = device(() => bare('7'))
		await a.sync.sync(['regular'])
		expect(a.requests).toHaveLength(3)
		for (const r of a.requests) expect(collectionReq(r).attrs['return_snapshot']).toBe('true')
		expect(a.sync.labels().syncState).toEqual({ state: 'uninitialized' })
		expect(existsSync(labelsFile(a.dir))).toBe(false)
		expect(a.notified).toHaveLength(0)
	})

	it('a retry that finds the snapshot afterwards recovers', async () => {
		const fx = fixture()
		const snap = fx.snapshot(7, [labelEntry('1', custom('A'))])
		const a = device((req, n) => (n === 0 ? bare('7') : snapshotAnswer(7)), {
			snapshot: () => snap,
		})
		await a.sync.sync(['regular'])
		expect(a.requests).toHaveLength(2)
		expect(a.sync.labels().syncState).toEqual({ state: 'synced', version: 7 })
	})

	it('an empty answer at version 0 for a never-synced collection is a confirmed empty baseline', async () => {
		const a = device(() => bare('0'))
		await a.sync.sync(['regular'])
		expect(a.sync.labels()).toEqual({
			syncState: { state: 'synced', version: 0 },
			labels: [],
			memberships: [],
		})
		// ...and the first patch builds on it.
		const fx = fixture()
		const b = device(() => patchesAnswer(1, [fx.patch([labelEntry('1', custom('First'))])]), {
			dir: a.dir,
		})
		await b.sync.sync(['regular'])
		expect(b.sync.labels()).toMatchObject({
			syncState: { state: 'synced', version: 1 },
			labels: [{ id: '1' }],
		})
	})

	it('a genesis patch on a store with no projection starts a complete one', async () => {
		const fx = fixture()
		const a = device(() => patchesAnswer(1, [fx.patch([labelEntry('1', custom('First'))])]))
		await a.sync.sync(['regular'])
		expect(a.sync.labels()).toMatchObject({
			syncState: { state: 'synced', version: 1 },
			labels: [{ id: '1' }],
		})
	})

	it('an empty page that reports version 0 over a synced collection changes nothing', async () => {
		const fx = fixture()
		const snap = fx.snapshot(4, [labelEntry('1', custom('A'))])
		const a = device((req, n) => (n === 0 ? snapshotAnswer(4) : bare('0')), {
			snapshot: () => snap,
		})
		await a.sync.sync(['regular'])
		const before = a.sync.labels()
		await a.sync.sync(['regular'])
		expect(collectionReq(a.requests[1]!).attrs).toMatchObject({
			version: '4',
			return_snapshot: 'false',
		})
		expect(a.sync.labels()).toEqual(before)
		expect(a.sync.labels().syncState).toEqual({ state: 'synced', version: 4 })
	})

	it('a collection answered twice in one reply is applied once', async () => {
		const fx = fixture()
		const p1 = fx.patch([labelEntry('1', custom('A'))])
		const p2 = fx.patch([labelEntry('2', custom('B'))])
		// The first answer says more follows, so the collection is still wanted when its repeat shows up.
		const first = collectionOf(
			patchesAnswer(1, [p1], { has_more_patches: 'true' }),
		) as BinaryNode
		// The repeat is a different valid patch, so applying it would visibly advance the collection.
		const repeat = collectionOf(patchesAnswer(2, [p2])) as BinaryNode
		const a = device((req, n) =>
			n === 0
				? { tag: 'iq', attrs: {}, content: [{ tag: 'sync', attrs: {}, content: [first, repeat] }] }
				: bare('1'),
		)
		await a.sync.sync(['regular'])
		expect(ids(a.sync.labels())).toEqual(['1'])
		expect(a.sync.labels().syncState).toEqual({ state: 'synced', version: 1 })
		expect(a.events).toHaveLength(1)
	})

	it('keeps the action timestamp as the unix milliseconds the app writes', async () => {
		const fx = fixture()
		const ms = 1_000_000_000_000
		const snap = fx.snapshot(1, [
			labelEntry('1', custom('A'), ms),
			membershipEntry('1', CHAT_A, true, ms + 1),
		])
		const a = device(() => snapshotAnswer(1), { snapshot: () => snap })
		await a.sync.sync(['regular'])
		const view = a.sync.labels()
		expect(view.labels[0]?.timestamp).toBe(ms)
		expect(view.memberships[0]?.timestamp).toBe(ms + 1)
	})

	it('a final page without label changes still reports the move from partial to synced', async () => {
		const fx = fixture()
		const snap = fx.snapshot(2, [labelEntry('1', custom('A'))])
		const star = fx.patch([
			{ index: ['star', CHAT_A, 'MSG1', '1'], value: { starAction: { starred: true } } },
		])
		const a = device(
			(req, n) =>
				n === 0 ? snapshotAnswer(2, { has_more_patches: 'true' }) : patchesAnswer(3, [star]),
			{ snapshot: () => snap },
		)
		await a.sync.sync(['regular'])
		expect(a.sync.labels().syncState).toEqual({ state: 'synced', version: 3 })
		// The last notification must agree with what labels() now returns.
		expect(a.notified.at(-1)?.syncState).toEqual({ state: 'synced', version: 3 })
	})
})

describe('chat labels written by this device', () => {
	function writer() {
		const sent: Uint8Array[] = []
		const a = device((req) => {
			const col = collectionReq(req)
			const patch = kids(col, 'patch')[0]
			if (patch) {
				sent.push(patch.content as Uint8Array)
				return { tag: 'iq', attrs: { type: 'result' } }
			}
			return bare(col.attrs['version'] ?? '0')
		})
		return { a, sent }
	}

	it('shows a pushed label and membership in the view right away', async () => {
		const { a, sent } = writer()
		const label = act.customChatList('1', 'Customers')
		await a.sync.push(label.collection, [act.toOutgoing(label)])
		const tie = act.labelChat(CHAT_A, '1', true)
		await a.sync.push(tie.collection, [act.toOutgoing(tie)])
		expect(sent).toHaveLength(2)
		const view = a.sync.labels()
		expect(view.syncState).toEqual({ state: 'synced', version: 2 })
		expect(view.labels).toMatchObject([
			{ id: '1', name: 'Customers', type: 'CUSTOM', isActive: true },
		])
		expect(view.memberships).toMatchObject([{ labelId: '1', chatJid: CHAT_A }])
		expect(a.notified.at(-1)).toEqual(view)

		const untie = act.labelChat(CHAT_A, '1', false)
		await a.sync.push(untie.collection, [act.toOutgoing(untie)])
		expect(a.sync.labels().memberships).toEqual([])
	})

	it('a batch of chat-label changes goes out as one patch and lands in the view', async () => {
		const { a, sent } = writer()
		const label = act.customChatList('1', 'Customers')
		await a.sync.push(label.collection, [act.toOutgoing(label)])
		const plans = act.labelChats([
			{ jid: CHAT_A, labelId: '1', labeled: true },
			{ jid: CHAT_B, labelId: '1', labeled: true },
		])
		await a.sync.push(plans[0]!.collection, plans.map(act.toOutgoing))
		expect(sent).toHaveLength(2) // the label, then ONE patch for both chats
		expect(
			a.sync
				.labels()
				.memberships.map((m) => m.chatJid)
				.sort(),
		).toEqual([CHAT_B, CHAT_A].sort())
		expect(a.sync.labels().syncState).toEqual({ state: 'synced', version: 2 })
	})

	it('does not invent a projection on a store that never had one', async () => {
		const { a } = writer()
		const label = act.customChatList('1', 'Customers')
		await a.sync.push(label.collection, [act.toOutgoing(label)])
		const dir = a.dir
		const { rmSync } = await import('node:fs')
		rmSync(labelsFile(dir))
		const b = device((req) => bare(collectionReq(req).attrs['version'] ?? '0'), { dir })
		const tie = act.labelChat(CHAT_A, '1', true)
		await b.sync.push(tie.collection, [act.toOutgoing(tie)])
		expect(b.sync.labels().syncState).toEqual({ state: 'uninitialized' })
	})
})
