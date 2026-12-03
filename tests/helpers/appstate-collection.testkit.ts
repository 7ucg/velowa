import { createCipheriv, createHmac, hkdfSync } from 'node:crypto'
import { encodeProto } from '../../src/client/proto.js'

// A stateful stand-in for the server side of one app-state collection: it keeps the aggregate hash and the
// value MACs, so it can build a snapshot at any version and consecutive patches on top of it (including a
// SET that replaces an earlier value). The crypto is the same independent node:crypto re-implementation as
// `appstate.testkit.ts`; values are encoded with the real SyncActionValue schema.

const varint = (n: number) => {
	const out: number[] = []
	while (n >= 0x80) {
		out.push((n & 0x7f) | 0x80)
		n = Math.floor(n / 128)
	}
	out.push(n)
	return Buffer.from(out)
}
const ld = (field: number, body: Uint8Array) =>
	Buffer.concat([varint((field << 3) | 2), varint(body.length), body])
const vf = (field: number, n: number) => Buffer.concat([varint(field << 3), varint(n)])

const hkdf = (ikm: Uint8Array, info: string, len: number) =>
	Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), info, len))

const versionBytes = (v: number) => {
	const b = Buffer.alloc(8)
	b.writeUInt32BE(v, 4)
	return b
}

function ltHashApply(base: Buffer, items: Buffer[], sign: 1 | -1): Buffer {
	const out = Buffer.from(base)
	for (const item of items) {
		const d = hkdf(item, 'WhatsApp Patch Integrity', 128)
		for (let i = 0; i < 128; i += 2)
			out.writeUInt16LE((out.readUInt16LE(i) + sign * d.readUInt16LE(i)) & 0xffff, i)
	}
	return out
}

/** One state entry: the index components and the SyncActionValue fields (without `timestamp`). */
export interface FixtureEntry {
	index: string[]
	value: Record<string, unknown>
	timestamp?: number
}

export class CollectionFixture {
	version = 0
	#lt: Buffer = Buffer.alloc(128)
	readonly #valueMacs = new Map<string, Buffer>()
	readonly #keys: ReturnType<typeof CollectionFixture.expand>

	constructor(
		readonly name: string,
		master: Buffer,
		readonly keyId: Buffer,
	) {
		this.#keys = CollectionFixture.expand(master)
	}

	static expand(master: Uint8Array) {
		const k = hkdf(master, 'WhatsApp Mutation Keys', 160)
		return {
			index: k.subarray(0, 32),
			valueEnc: k.subarray(32, 64),
			valueMac: k.subarray(64, 96),
			snapshotMac: k.subarray(96, 128),
			patchMac: k.subarray(128, 160),
		}
	}

	#record(e: FixtureEntry) {
		const indexJson = Buffer.from(JSON.stringify(e.index))
		const value = encodeProto('SyncActionValue', { timestamp: e.timestamp ?? 1, ...e.value })
		const action = Buffer.concat([ld(1, indexJson), ld(2, value), vf(4, 2)])
		const cipher = createCipheriv('aes-256-cbc', this.#keys.valueEnc, Buffer.alloc(16))
		const withIv = Buffer.concat([Buffer.alloc(16), cipher.update(action), cipher.final()])
		const aad = Buffer.concat([
			Buffer.from([1]),
			this.keyId,
			withIv,
			Buffer.from([0, 0, 0, 0, 0, 0, 0, this.keyId.length + 1]),
		])
		const valueMac = createHmac('sha512', this.#keys.valueMac).update(aad).digest().subarray(0, 32)
		const blob = Buffer.concat([withIv, valueMac])
		const indexMac = createHmac('sha256', this.#keys.index).update(indexJson).digest()
		const record = Buffer.concat([
			ld(1, ld(1, indexMac)),
			ld(2, ld(1, blob)),
			ld(3, ld(1, this.keyId)),
		])
		return { indexJson: indexJson.toString(), valueMac, record }
	}

	#snapshotMac() {
		return createHmac('sha256', this.#keys.snapshotMac)
			.update(this.#lt)
			.update(versionBytes(this.version))
			.update(this.name)
			.digest()
	}

	/** The collection's content at `version`, as a snapshot blob. Replaces whatever the fixture held. */
	snapshot(version: number, entries: FixtureEntry[]): Uint8Array {
		this.version = version
		this.#lt = Buffer.alloc(128)
		this.#valueMacs.clear()
		const recs = entries.map((e) => this.#record(e))
		for (const r of recs) {
			this.#lt = ltHashApply(this.#lt, [r.valueMac], 1)
			this.#valueMacs.set(r.indexJson, r.valueMac)
		}
		return new Uint8Array(
			Buffer.concat([
				ld(1, vf(1, version)),
				...recs.map((r) => ld(2, r.record)),
				ld(3, this.#snapshotMac()),
				ld(4, ld(1, this.keyId)),
			]),
		)
	}

	/**
	 * The next patch (version + 1) setting `entries`. A SET of an index that already has a value takes the old
	 * value out of the hash first, like the real collection. `badSnapshotMac` writes a snapshotMac that cannot
	 * match (with a patchMac that is still valid over it): the collection then latches its mismatch flag.
	 */
	patch(entries: FixtureEntry[], opts: { badSnapshotMac?: boolean } = {}): Uint8Array {
		const recs = entries.map((e) => this.#record(e))
		for (const r of recs) {
			const old = this.#valueMacs.get(r.indexJson)
			if (old) this.#lt = ltHashApply(this.#lt, [old], -1)
			this.#lt = ltHashApply(this.#lt, [r.valueMac], 1)
			this.#valueMacs.set(r.indexJson, r.valueMac)
		}
		this.version += 1
		const snapshotMac = opts.badSnapshotMac ? Buffer.alloc(32, 0xaa) : this.#snapshotMac()
		const mac = createHmac('sha256', this.#keys.patchMac).update(snapshotMac)
		for (const r of recs) mac.update(r.valueMac)
		const patchMac = mac.update(versionBytes(this.version)).update(this.name).digest()
		return new Uint8Array(
			Buffer.concat([
				ld(1, vf(1, this.version)),
				...recs.map((r) => ld(2, Buffer.concat([vf(1, 0), ld(2, r.record)]))),
				ld(4, snapshotMac),
				ld(5, patchMac),
				ld(6, ld(1, this.keyId)),
			]),
		)
	}
}

/** `label_edit` entry for a label definition. */
export const labelEntry = (
	id: string,
	action: Record<string, unknown>,
	timestamp = 1,
): FixtureEntry => ({
	index: ['label_edit', id],
	value: { labelEditAction: action },
	timestamp,
})

/** `label_jid` entry tying a chat to a label (or, with `labeled: false`, removing it). */
export const membershipEntry = (
	labelId: string,
	jid: string,
	labeled = true,
	timestamp = 1,
): FixtureEntry => ({
	index: ['label_jid', labelId, jid],
	value: { labelAssociationAction: { labeled } },
	timestamp,
})
