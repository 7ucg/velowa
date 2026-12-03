import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initAuthCreds, saveAuthCreds } from '../../src/auth/creds.js'
import { Client } from '../../src/client/client.js'
import { encryptMedia } from '../../src/client/features/message/media.js'
import { encodeProto } from '../../src/client/proto.js'

const GROUP = '120363000000000001@g.us'
const SENDER = '4915600000000@s.whatsapp.net'
const T0 = 1_700_000_000

let dir: string
afterEach(() => {
	vi.unstubAllGlobals()
	if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('Client.readGroupHistory', () => {
	it('fetches the members, downloads from the media host and returns the validated history', async () => {
		dir = mkdtempSync(join(tmpdir(), 'velowa-group-history-'))
		const me = '4915600000001@s.whatsapp.net'
		saveAuthCreds(join(dir, 'creds.json'), { ...initAuthCreds(), me: { id: me } })
		const c = new Client({ authDir: dir })
		const metadata = vi.fn().mockResolvedValue({
			participants: [
				{ id: SENDER, admin: 'admin' },
				{ id: me, admin: null },
			],
		})
		Object.defineProperty(c, 'groups', { value: { metadata } })
		const plain = encodeProto('GroupHistory', {
			messages: [
				{
					key: { remoteJid: GROUP, id: 'AA01', participant: SENDER },
					messageTimestamp: T0 + 5,
					message: { conversation: 'hello' },
				},
			],
		})
		const enc = encryptMedia(plain, 'group-history')
		const fetchMock = vi.fn(async () => new Response(new Uint8Array(enc.encrypted)))
		vi.stubGlobal('fetch', fetchMock)
		const b64 = (x: Uint8Array) => Buffer.from(x).toString('base64')
		const message = {
			messageHistoryBundle: {
				mimetype: 'application/protobuf',
				fileSha256: b64(enc.fileSha256),
				fileEncSha256: b64(enc.fileEncSha256),
				mediaKey: b64(enc.mediaKey),
				directPath: '/v/t62.0000-00/synthetic-bundle',
				mediaKeyTimestamp: String(T0),
				messageHistoryMetadata: {
					historyReceivers: [me],
					oldestMessageTimestampInWindow: String(T0),
					messageCount: '1',
				},
			},
		}
		const m = { id: 'B1', from: GROUP, participant: SENDER, timestamp: T0 + 60, message }
		const h = await c.readGroupHistory(m)
		expect(metadata).toHaveBeenCalledWith(GROUP)
		expect(fetchMock).toHaveBeenCalledTimes(1)
		expect(h).toMatchObject({ group: GROUP, sender: SENDER, bundleId: 'B1', skipped: [] })
		expect(h.messages.map((x) => x.key.id)).toEqual(['AA01'])
		expect(h.messages[0]!.message).toEqual({ conversation: 'hello' })
	})

	it('rejects a bundle addressed to somebody else before any request', async () => {
		dir = mkdtempSync(join(tmpdir(), 'velowa-group-history-'))
		saveAuthCreds(join(dir, 'creds.json'), {
			...initAuthCreds(),
			me: { id: '4915600000001@s.whatsapp.net' },
		})
		const c = new Client({ authDir: dir })
		const fetchMock = vi.fn()
		vi.stubGlobal('fetch', fetchMock)
		const message = {
			messageHistoryBundle: {
				mimetype: 'application/protobuf',
				fileSha256: Buffer.alloc(32, 1).toString('base64'),
				fileEncSha256: Buffer.alloc(32, 2).toString('base64'),
				mediaKey: Buffer.alloc(32, 3).toString('base64'),
				directPath: '/v/t62.0000-00/synthetic-bundle',
				mediaKeyTimestamp: String(T0),
				messageHistoryMetadata: {
					historyReceivers: ['4915600000009@s.whatsapp.net'],
					oldestMessageTimestampInWindow: String(T0),
					messageCount: '1',
				},
			},
		}
		await expect(
			c.readGroupHistory({ id: 'B2', from: GROUP, participant: SENDER, message }),
		).rejects.toMatchObject({ reason: 'not_a_receiver' })
		expect(fetchMock).not.toHaveBeenCalled()
	})
})
