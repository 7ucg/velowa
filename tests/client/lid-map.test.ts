import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('node:fs', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs')>()
	return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) }
})

import { writeFileSync } from 'node:fs'
import { LidMap } from '../../src/client/lid-map.js'

describe('LidMap', () => {
	it('maps phone-number JIDs (any device) to their LID, in either argument order, and ignores other pairs', () => {
		const m = new LidMap()
		expect(m.set('4915@s.whatsapp.net', '99:3@lid')).toBe(true)
		expect(m.set('99@lid', '4915:7@s.whatsapp.net')).toBe(false) // already known
		expect(m.resolve('4915@s.whatsapp.net')).toBe('99@lid')
		expect(m.resolve('4915:7@s.whatsapp.net')).toBe('99:7@lid')
		expect(m.resolve('48@s.whatsapp.net')).toBe('48@s.whatsapp.net')
		expect(m.resolve('99@lid')).toBe('99@lid')
		expect(m.resolve('120363@g.us')).toBe('120363@g.us')
		expect(m.set('a@g.us', 'b@lid')).toBe(false)
		expect(m.pnUser('99')).toBe('4915')
	})

	it('swaps a JID (any device) to its other known addressing form, bare of any device', () => {
		const m = new LidMap()
		m.set('4915@s.whatsapp.net', '99@lid')
		expect(m.swap('4915@s.whatsapp.net')).toBe('99@lid')
		expect(m.swap('4915:7@s.whatsapp.net')).toBe('99@lid')
		expect(m.swap('99@lid')).toBe('4915@s.whatsapp.net')
		expect(m.swap('99:7@lid')).toBe('4915@s.whatsapp.net')
		expect(m.swap('48@s.whatsapp.net')).toBeUndefined() // no mapping known
		expect(m.swap('120363@g.us')).toBeUndefined() // not a PN/LID server at all
	})

	it('learns many pairs with a single save', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'velowa-lid-')), 'lid-map.json')
		const m = new LidMap(path)
		const spy = vi.mocked(writeFileSync)
		spy.mockClear()
		const pairs = Array.from(
			{ length: 50 },
			(_, i) => [`49156000000${i}@s.whatsapp.net`, `1111111111${i}@lid`] as const,
		)
		expect(m.setMany([...pairs, pairs[0]!, ['a@g.us', 'b@lid']])).toBe(50)
		expect(spy).toHaveBeenCalledTimes(1)
		expect(m.setMany(pairs)).toBe(0) // nothing new: no write
		expect(spy).toHaveBeenCalledTimes(1)
		expect(new LidMap(path).resolve('491560000007@s.whatsapp.net')).toBe('11111111117@lid')
	})

	it('persists across instances', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'velowa-lid-')), 'lid-map.json')
		new LidMap(path).set('4915@s.whatsapp.net', '99@lid')
		expect(new LidMap(path).resolve('4915@s.whatsapp.net')).toBe('99@lid')
	})
})
