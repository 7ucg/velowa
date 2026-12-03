import { createHash, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decodeMsg, kids, world } from '../../../helpers/world.testkit.js'
import {
	MAX_DOWNLOAD_BYTES,
	safeMediaUrls,
	decryptMedia,
	deleteMedia,
	downloadMedia,
	encryptMedia,
	fetchStickerPack,
	mediaKeys,
	mediaKeysForLabel,
	isUploadableMedia,
	markReuploaded,
	mediaMessage,
	mediaOf,
	MediaVerificationError,
	parseMediaConn,
	rawMedia,
	thumbnailOf,
	uploadMedia,
	uploadToken,
} from '../../../../src/client/features/message/media.js'

const plain = Buffer.from('hello media '.repeat(100))

describe('media crypto', () => {
	it('encrypts and decrypts, verifying MAC and hashes', () => {
		const enc = encryptMedia(plain, 'image')
		expect(enc.fileLength).toBe(plain.length)
		expect(enc.encrypted.length % 16).toBe(10) // padded blocks + 10-byte MAC
		const out = decryptMedia(enc.encrypted, enc.mediaKey, 'image', {
			fileSha256: enc.fileSha256,
			fileEncSha256: enc.fileEncSha256,
		})
		expect(out.equals(plain)).toBe(true)
	})

	it('rejects tampering, the wrong key and the wrong media type', () => {
		const enc = encryptMedia(plain, 'video')
		const bad = Buffer.from(enc.encrypted)
		bad[3] = bad[3]! ^ 1
		expect(() => decryptMedia(bad, enc.mediaKey, 'video')).toThrow(/MAC/)
		expect(() => decryptMedia(enc.encrypted, Buffer.alloc(32, 1), 'video')).toThrow()
		expect(() => decryptMedia(enc.encrypted, enc.mediaKey, 'document')).toThrow() // different HKDF label
		expect(() =>
			decryptMedia(enc.encrypted, enc.mediaKey, 'video', { fileSha256: Buffer.alloc(32) }),
		).toThrow(/hash/)
	})

	it('derives distinct keys per type but shares image and sticker', () => {
		const k = Buffer.alloc(32, 7)
		expect(mediaKeys(k, 'image').cipherKey.equals(mediaKeys(k, 'sticker').cipherKey)).toBe(true)
		expect(mediaKeys(k, 'image').cipherKey.equals(mediaKeys(k, 'video').cipherKey)).toBe(false)
	})

	it('rejects an empty mediaKey unless the caller explicitly opts into unencrypted', () => {
		expect(() => decryptMedia(plain, new Uint8Array(0), 'image')).toThrow(/32 bytes/)
		const sha = createHash('sha256').update(plain).digest()
		expect(
			decryptMedia(plain, new Uint8Array(0), 'image', {
				unencrypted: true,
				fileSha256: sha,
			}).equals(plain),
		).toBe(true)
		expect(() =>
			decryptMedia(plain, new Uint8Array(0), 'image', {
				unencrypted: true,
				fileSha256: Buffer.alloc(32),
			}),
		).toThrow(/hash/)
		// unencrypted mode still needs something to verify against - no silent, unauthenticated accept.
		expect(() => decryptMedia(plain, new Uint8Array(0), 'image', { unencrypted: true })).toThrow(
			/needs fileSha256/,
		)
	})
})

describe('upload / download', () => {
	const conn = parseMediaConn({
		tag: 'iq',
		attrs: {},
		content: [
			{
				tag: 'media_conn',
				attrs: { auth: 'AUTH+/=', ttl: '300' },
				content: [
					{ tag: 'host', attrs: { hostname: 'a.example' } },
					{ tag: 'host', attrs: { hostname: 'b.example' } },
				],
			},
		],
	})

	it('parses media_conn and builds URL-safe tokens', () => {
		expect(conn.hosts).toEqual(['a.example', 'b.example'])
		expect(conn.ttl).toBe(300)
		expect(uploadToken(Buffer.from([0xfb, 0xff, 0xfe]))).toBe('-__-')
	})

	it('falls through to the next host and returns url + directPath', async () => {
		const enc = encryptMedia(plain, 'image')
		const calls: string[] = []
		const fakeFetch = (async (url: string, init: RequestInit) => {
			calls.push(url)
			expect((init.body as Uint8Array).length).toBe(enc.encrypted.length)
			if (url.includes('a.example')) return new Response('nope', { status: 500 })
			return new Response(JSON.stringify({ url: 'https://mmg/x', direct_path: '/v/t62/x' }))
		}) as unknown as typeof fetch
		const up = await uploadMedia(conn, 'image', enc, fakeFetch)
		expect(up).toEqual({ url: 'https://mmg/x', directPath: '/v/t62/x' })
		expect(calls).toHaveLength(2)
		expect(calls[1]).toContain(
			`/mms/image/${uploadToken(enc.fileEncSha256)}?auth=AUTH%2B%2F%3D&token=`,
		)
	})

	it('fails when every host fails', async () => {
		const fakeFetch = (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch
		await expect(
			uploadMedia(conn, 'image', encryptMedia(plain, 'image'), fakeFetch),
		).rejects.toThrow(/all hosts/)
	})

	it('deletes by DELETE to the upload path, with the query stripped from directPath', async () => {
		const enc = encryptMedia(plain, 'image')
		const calls: { url: string; method?: string }[] = []
		const fakeFetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url, method: init?.method })
			return url.includes('a.example')
				? new Response('nope', { status: 500 })
				: new Response(null, { status: 200 })
		}) as unknown as typeof fetch
		await deleteMedia(conn, 'image', '/v/t62/x?ccb=1', enc.fileEncSha256, 'the-handle', fakeFetch)
		expect(calls).toHaveLength(2)
		expect(calls[1]!.method).toBe('DELETE')
		expect(calls[1]!.url).toContain(`/mms/image/${uploadToken(enc.fileEncSha256)}?`)
		expect(calls[1]!.url).toContain('d_md=')
		expect(calls[1]!.url).not.toContain('ccb')
		expect(calls[1]!.url).toContain('e_handle=the-handle')
	})

	it('delete fails when every host fails', async () => {
		const fakeFetch = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch
		await expect(
			deleteMedia(
				conn,
				'image',
				'/v/t62/x',
				encryptMedia(plain, 'image').fileEncSha256,
				undefined,
				fakeFetch,
			),
		).rejects.toThrow(/all hosts/)
	})

	it('refuses to delete on an unsafe directPath or a wrong-length hash', async () => {
		const fakeFetch = (async () => new Response(null, { status: 200 })) as unknown as typeof fetch
		const hash = encryptMedia(plain, 'image').fileEncSha256
		for (const bad of ['//evil.example/x', '/a/../b', '/a@evil.example', 'v/x'])
			await expect(deleteMedia(conn, 'image', bad, hash, undefined, fakeFetch)).rejects.toThrow(
				/unsafe/,
			)
		await expect(
			deleteMedia(conn, 'image', '/v/t62/x', new Uint8Array(16), undefined, fakeFetch),
		).rejects.toThrow(/32 byte/)
	})

	it('downloads via directPath, falls back to url, and verifies', async () => {
		const enc = encryptMedia(plain, 'document')
		const fakeFetch = (async (url: string) =>
			url.startsWith('https://mmg.whatsapp.net/v/')
				? new Response('gone', { status: 404 })
				: new Response(new Uint8Array(enc.encrypted))) as unknown as typeof fetch
		const out = await downloadMedia(
			{
				directPath: '/v/t62/x',
				url: 'https://media.whatsapp.net/alt',
				mediaKey: enc.mediaKey,
				fileSha256: enc.fileSha256,
				fileEncSha256: enc.fileEncSha256,
			},
			'document',
			fakeFetch,
		)
		expect(out.equals(plain)).toBe(true)
		await expect(downloadMedia({ mediaKey: enc.mediaKey }, 'document', fakeFetch)).rejects.toThrow(
			/neither/,
		)
	})
})

describe('download retry', () => {
	it('retries a transient HTTP failure on the same url before giving up, honoring Retry-After', async () => {
		const enc = encryptMedia(plain, 'document')
		let calls = 0
		const fakeFetch = (async () => {
			calls++
			if (calls < 3) return new Response('busy', { status: 503, headers: { 'retry-after': '0' } })
			return new Response(new Uint8Array(enc.encrypted))
		}) as unknown as typeof fetch
		const out = await downloadMedia(
			{
				directPath: '/v/t62/x',
				mediaKey: enc.mediaKey,
				fileSha256: enc.fileSha256,
				fileEncSha256: enc.fileEncSha256,
			},
			'document',
			fakeFetch,
		)
		expect(out.equals(plain)).toBe(true)
		expect(calls).toBe(3)
	})

	it('gives up on a url after exhausting retries on a persistent transient failure', async () => {
		const enc = encryptMedia(plain, 'document')
		let calls = 0
		const fakeFetch = (async () => {
			calls++
			return new Response('busy', { status: 429, headers: { 'retry-after': '0' } })
		}) as unknown as typeof fetch
		await expect(
			downloadMedia(
				{ directPath: '/v/t62/x', mediaKey: enc.mediaKey, fileEncSha256: enc.fileEncSha256 },
				'document',
				fakeFetch,
			),
		).rejects.toThrow(/media download failed/)
		expect(calls).toBe(3)
	})

	it('does not retry a non-transient client error, moving straight to the next url', async () => {
		const enc = encryptMedia(plain, 'document')
		let calls = 0
		const fakeFetch = (async (url: string) => {
			calls++
			return url.includes('mmg.whatsapp.net')
				? new Response('gone', { status: 404 })
				: new Response(new Uint8Array(enc.encrypted))
		}) as unknown as typeof fetch
		const out = await downloadMedia(
			{
				directPath: '/v/t62/x',
				url: 'https://media.whatsapp.net/alt',
				mediaKey: enc.mediaKey,
				fileEncSha256: enc.fileEncSha256,
			},
			'document',
			fakeFetch,
		)
		expect(out.equals(plain)).toBe(true)
		expect(calls).toBe(2)
	})

	it('stops on a hash/MAC mismatch instead of trying the next host - every host serves the same bytes', async () => {
		const enc = encryptMedia(plain, 'document')
		const tampered = new Uint8Array(enc.encrypted)
		tampered[0] = tampered[0]! ^ 0xff
		let calls = 0
		const fakeFetch = (async () => {
			calls++
			return new Response(tampered)
		}) as unknown as typeof fetch
		await expect(
			downloadMedia(
				{
					directPath: '/v/t62/x',
					url: 'https://media.whatsapp.net/alt',
					mediaKey: enc.mediaKey,
					fileEncSha256: enc.fileEncSha256,
				},
				'document',
				fakeFetch,
			),
		).rejects.toThrow(MediaVerificationError)
		expect(calls).toBe(1)
	})
})

describe('download safety', () => {
	it('only accepts WhatsApp media hosts and plain paths', () => {
		expect(
			safeMediaUrls({
				mediaKey: new Uint8Array(),
				directPath: '/v/t62.7118-24/a?ccb=11-4&oh=x&oe=1',
			}),
		).toEqual(['https://mmg.whatsapp.net/v/t62.7118-24/a?ccb=11-4&oh=x&oe=1'])
		for (const bad of [
			'//evil.example/x',
			'/..%2f',
			'/a/../b',
			'/a@evil.example',
			'/a\\b',
			'http://x',
			'v/x',
			'/a b',
		]) {
			expect(() => safeMediaUrls({ mediaKey: new Uint8Array(), directPath: bad }), bad).toThrow(
				/unsafe/,
			)
		}
		const okUrl = safeMediaUrls({ mediaKey: new Uint8Array(), url: 'https://mmg.whatsapp.net/x' })
		expect(okUrl).toEqual(['https://mmg.whatsapp.net/x'])
		for (const bad of [
			'http://mmg.whatsapp.net/x',
			'https://evil.example/x',
			'https://mmg.whatsapp.net.evil.example/x',
			'https://u:p@mmg.whatsapp.net/x',
			'https://mmg.whatsapp.net:8443/x',
			'https://127.0.0.1/x',
			'not a url',
		]) {
			expect(safeMediaUrls({ mediaKey: new Uint8Array(), url: bad }), bad).toEqual([])
		}
	})

	it('tries extra configured hosts too, but still exactly and only those', () => {
		expect(
			safeMediaUrls({ mediaKey: new Uint8Array(), directPath: '/v/x' }, ['relay.example.org']),
		).toEqual(['https://mmg.whatsapp.net/v/x', 'https://relay.example.org/v/x'])
		expect(
			safeMediaUrls({ mediaKey: new Uint8Array(), url: 'https://relay.example.org/x' }, [
				'relay.example.org',
			]),
		).toEqual(['https://relay.example.org/x'])
		expect(
			safeMediaUrls({ mediaKey: new Uint8Array(), url: 'https://relay.example.org/x' }, []),
		).toEqual([])
	})

	it('refuses to fetch an attacker-supplied internal URL at all', async () => {
		let called = false
		const f = (async () => ((called = true), new Response('x'))) as unknown as typeof fetch
		await expect(
			downloadMedia(
				{ mediaKey: new Uint8Array(32), url: 'https://169.254.169.254/latest' },
				'image',
				f,
			),
		).rejects.toThrow(/usable/)
		expect(called).toBe(false)
	})

	it('caps the download by declared size and by an absolute maximum', async () => {
		const enc = encryptMedia(plain, 'image')
		const big = (async () =>
			new Response(new Uint8Array(enc.encrypted.length + 100))) as unknown as typeof fetch
		await expect(
			downloadMedia(
				{ directPath: '/v/x', mediaKey: enc.mediaKey, fileLength: enc.fileLength },
				'image',
				big,
			),
		).rejects.toThrow()
		const ok = (async () => new Response(new Uint8Array(enc.encrypted))) as unknown as typeof fetch
		expect(
			(
				await downloadMedia(
					{ directPath: '/v/x', mediaKey: enc.mediaKey, fileLength: enc.fileLength },
					'image',
					ok,
				)
			).equals(plain),
		).toBe(true)
		expect(MAX_DOWNLOAD_BYTES).toBeGreaterThan(0)
	})
})

describe('media messages', () => {
	it('builds each message kind with the right mediatype hint', () => {
		const enc = encryptMedia(plain, 'image')
		const up = { url: 'https://u', directPath: '/p' }
		expect(
			mediaMessage('image', enc, up, { caption: 'hi', width: 10, height: 20 }).message[
				'imageMessage'
			],
		).toMatchObject({
			caption: 'hi',
			width: 10,
			height: 20,
			directPath: '/p',
			mimetype: 'image/jpeg',
		})
		expect(mediaMessage('video', enc, up, { gifPlayback: true }).mediaType).toBe('gif')
		expect(mediaMessage('audio', enc, up, { ptt: true, seconds: 3 }).mediaType).toBe('ptt')
		expect(mediaMessage('audio', enc, up).mediaType).toBe('audio')
		expect(
			mediaMessage('document', enc, up, { fileName: 'a.pdf' }).message['documentMessage'],
		).toMatchObject({ fileName: 'a.pdf', title: 'a.pdf' })
		expect(mediaMessage('sticker', enc, up).mediaType).toBe('sticker')
	})

	it('finds the media in a received (JSON) message', () => {
		const enc = encryptMedia(plain, 'image')
		const found = mediaOf({
			imageMessage: {
				url: 'u',
				directPath: '/p',
				mediaKey: enc.mediaKey.toString('base64'),
				fileSha256: enc.fileSha256.toString('base64'),
			},
		})
		expect(found?.type).toBe('image')
		expect(Buffer.from(found!.ref.mediaKey).equals(enc.mediaKey)).toBe(true)
		expect(mediaOf({ conversation: 'x' })).toBeUndefined()
	})

	it('treats media whose fileEncSha256 equals fileSha256 as unencrypted, keeping the mediaKey', async () => {
		const raw = rawMedia(plain)
		const key = Buffer.alloc(32, 1)
		const found = mediaOf({
			imageMessage: {
				directPath: '/p',
				mediaKey: key.toString('base64'),
				fileSha256: raw.fileSha256.toString('base64'),
				fileEncSha256: raw.fileEncSha256.toString('base64'),
			},
		})!
		expect(found.ref.unencrypted).toBe(true)
		// The key is shared with the media-retry path, so it must survive.
		expect(Buffer.from(found.ref.mediaKey).equals(key)).toBe(true)
		expect(found.ref.fileEncSha256).toBeDefined()
		const fakeFetch = (async () => new Response(new Uint8Array(raw.encrypted))) as unknown as typeof fetch
		expect((await downloadMedia(found.ref, 'image', fakeFetch)).equals(plain)).toBe(true)
		// Still verified against the plaintext hash: tampered bytes are rejected.
		const bad = Buffer.from(raw.encrypted)
		bad[0] = bad[0]! ^ 1
		const badFetch = (async () => new Response(new Uint8Array(bad))) as unknown as typeof fetch
		await expect(downloadMedia(found.ref, 'image', badFetch)).rejects.toThrow(MediaVerificationError)
	})

	it('keeps media with distinct hashes encrypted', () => {
		const enc = encryptMedia(plain, 'image')
		const found = mediaOf({
			imageMessage: {
				directPath: '/p',
				mediaKey: enc.mediaKey.toString('base64'),
				fileSha256: enc.fileSha256.toString('base64'),
				fileEncSha256: enc.fileEncSha256.toString('base64'),
			},
		})!
		expect(found.ref.unencrypted).toBeUndefined()
	})

	it('resolves media inside FutureProofMessage wrappers (audio sticker, view-once)', () => {
		const enc = encryptMedia(plain, 'sticker')
		const sticker = {
			url: 'u',
			directPath: '/p',
			mediaKey: enc.mediaKey.toString('base64'),
			fileSha256: enc.fileSha256.toString('base64'),
		}
		// A received audio sticker wraps the stickerMessage; mediaOf must look through to it.
		const audio = mediaOf({ audioStickerMessage: { message: { stickerMessage: sticker } } })
		expect(audio?.type).toBe('sticker')
		expect(Buffer.from(audio!.ref.mediaKey).equals(enc.mediaKey)).toBe(true)
		// A view-once image resolves through its wrapper too.
		const img = encryptMedia(plain, 'image')
		const vo = mediaOf({
			viewOnceMessage: {
				message: { imageMessage: { url: 'u', mediaKey: img.mediaKey.toString('base64') } },
			},
		})
		expect(vo?.type).toBe('image')
	})

	it('goes through the sender with the mediatype on every enc node and decrypts at the remote', async () => {
		const { sender, stanzas, bob0 } = await world()
		const enc = encryptMedia(plain, 'image')
		const built = mediaMessage(
			'image',
			enc,
			{ url: 'https://u', directPath: '/p' },
			{ caption: 'pic' },
		)
		await sender.sendMessage('4915611111111@s.whatsapp.net', built.message, {
			encAttrs: { mediatype: built.mediaType },
		})
		const st = stanzas[0]!
		expect(st.attrs['type']).toBe('media')
		const to = kids(kids(st, 'participants')[0]!, 'to').find((p) => p.attrs['jid'] === bob0.jid)!
		const e = kids(to, 'enc')[0]!
		expect(e.attrs['mediatype']).toBe('image')
		const m = decodeMsg(
			(await bob0.cipher.decrypt('4915600000000', 23, 'pkmsg', e.content as Uint8Array)).plaintext,
		)
		const ref = mediaOf({
			imageMessage: {
				...m['imageMessage'],
				mediaKey: Buffer.from(m['imageMessage'].mediaKey).toString('base64'),
			},
		})!
		expect(Buffer.from(ref.ref.mediaKey).equals(enc.mediaKey)).toBe(true)
	})
})

describe('group-history bundles', () => {
	it('derives keys from the bare "Group History" info string, not the wrapped label shape', () => {
		const key = Buffer.alloc(32, 9)
		const okm = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'Group History', 112))
		const k = mediaKeys(key, 'group-history')
		expect(k.iv.equals(okm.subarray(0, 16))).toBe(true)
		expect(k.cipherKey.equals(okm.subarray(16, 48))).toBe(true)
		expect(k.macKey.equals(okm.subarray(48, 80))).toBe(true)
		expect(k.cipherKey.equals(mediaKeysForLabel(key, 'Group History').cipherKey)).toBe(false)
	})

	it('round-trips a bundle and refuses to decrypt it as another blob type', () => {
		const enc = encryptMedia(plain, 'group-history')
		const expectHashes = { fileSha256: enc.fileSha256, fileEncSha256: enc.fileEncSha256 }
		expect(decryptMedia(enc.encrypted, enc.mediaKey, 'group-history', expectHashes).equals(plain)).toBe(
			true,
		)
		expect(() => decryptMedia(enc.encrypted, enc.mediaKey, 'md-msg-hist', expectHashes)).toThrow(
			MediaVerificationError,
		)
	})

	it('finds a bundle in a received message, also inside a wrapper, and it is not uploadable', () => {
		const enc = encryptMedia(plain, 'group-history')
		const bundle = {
			directPath: '/p',
			mediaKey: enc.mediaKey.toString('base64'),
			fileSha256: enc.fileSha256.toString('base64'),
			fileEncSha256: enc.fileEncSha256.toString('base64'),
		}
		const found = mediaOf({ messageHistoryBundle: bundle })!
		expect(found.type).toBe('group-history')
		expect(Buffer.from(found.ref.mediaKey).equals(enc.mediaKey)).toBe(true)
		expect(mediaOf({ ephemeralMessage: { message: { messageHistoryBundle: bundle } } })?.type).toBe(
			'group-history',
		)
		expect(isUploadableMedia(found.type)).toBe(false)
		expect(isUploadableMedia('image')).toBe(true)
	})

	it('downloads a bundle end to end', async () => {
		const enc = encryptMedia(plain, 'group-history')
		const fakeFetch = (async () => new Response(new Uint8Array(enc.encrypted))) as unknown as typeof fetch
		const found = mediaOf({
			messageHistoryBundle: {
				directPath: '/p',
				mediaKey: enc.mediaKey.toString('base64'),
				fileSha256: enc.fileSha256.toString('base64'),
				fileEncSha256: enc.fileEncSha256.toString('base64'),
			},
		})!
		expect((await downloadMedia(found.ref, found.type, fakeFetch)).equals(plain)).toBe(true)
	})
})

describe('re-uploaded downloads', () => {
	const stale = new Uint8Array(32).fill(0xee)
	const serve = (body: Uint8Array) =>
		(async () => new Response(new Uint8Array(body))) as unknown as typeof fetch
	const ref = (enc: ReturnType<typeof encryptMedia>, over: object = {}) => ({
		directPath: '/v/t62/reupload.enc',
		mediaKey: enc.mediaKey,
		fileSha256: enc.fileSha256,
		fileEncSha256: stale,
		fileLength: enc.fileLength,
		...over,
	})

	it('skips the stale ciphertext hash but keeps the MAC and the plaintext hash', async () => {
		const enc = encryptMedia(plain, 'video')
		const f = serve(enc.encrypted)
		expect((await downloadMedia(ref(enc, { reupload: true }), 'video', f)).equals(plain)).toBe(true)
		// Without the flag the stale digest is still enforced.
		await expect(downloadMedia(ref(enc), 'video', f)).rejects.toThrow(/encrypted media hash/)
		await expect(
			downloadMedia(ref(enc, { reupload: true, fileSha256: new Uint8Array(32).fill(1) }), 'video', f),
		).rejects.toThrow(/media hash mismatch/)
		await expect(
			downloadMedia(ref(enc, { reupload: true, mediaKey: Buffer.alloc(32, 5) }), 'video', f),
		).rejects.toThrow(/MAC/)
	})

	it('keeps enforcing the ciphertext digest when there is no plaintext hash to fall back on', async () => {
		const enc = encryptMedia(plain, 'video')
		const r = ref(enc, { reupload: true })
		delete (r as { fileSha256?: unknown }).fileSha256
		await expect(downloadMedia(r, 'video', serve(enc.encrypted))).rejects.toThrow(
			/encrypted media hash/,
		)
	})

	it('refuses a ref that is both re-uploaded and unencrypted', async () => {
		const enc = encryptMedia(plain, 'video')
		await expect(
			downloadMedia(ref(enc, { reupload: true, unencrypted: true }), 'video', serve(enc.encrypted)),
		).rejects.toThrow(/cannot also be unencrypted/)
	})

	it('markReuploaded points the media at the new path and mediaOf reads the flag', () => {
		const enc = encryptMedia(plain, 'image')
		const body = {
			directPath: '/old',
			mediaKey: enc.mediaKey.toString('base64'),
			fileSha256: enc.fileSha256.toString('base64'),
			fileEncSha256: enc.fileEncSha256.toString('base64'),
		}
		expect(mediaOf({ imageMessage: body })!.ref.reupload).toBeUndefined()
		const fresh = markReuploaded({ imageMessage: body }, '/new', 'https://mmg.whatsapp.net/new')!
		const found = mediaOf(fresh)!
		expect(found.ref.reupload).toBe(true)
		expect(found.ref.directPath).toBe('/new')
		expect(Buffer.from(found.ref.mediaKey).equals(enc.mediaKey)).toBe(true)
		expect(body.directPath).toBe('/old') // the original message is not mutated
		// Wrapped media (view-once, audio sticker) is patched at its real location, not dropped.
		const wrapped = markReuploaded(
			{ viewOnceMessage: { message: { imageMessage: body } } },
			'/new',
			'https://mmg.whatsapp.net/new',
		)!
		expect(mediaOf(wrapped)?.ref).toMatchObject({ directPath: '/new', reupload: true })
		expect(markReuploaded({ conversation: 'x' }, '/new', 'u')).toBeUndefined()
	})

	it('never marks unencrypted (equal-hash) media as re-uploaded', () => {
		const raw = rawMedia(plain)
		const fresh = markReuploaded(
			{
				imageMessage: {
					directPath: '/old',
					mediaKey: Buffer.alloc(32, 1).toString('base64'),
					fileSha256: raw.fileSha256.toString('base64'),
					fileEncSha256: raw.fileEncSha256.toString('base64'),
				},
			},
			'/new',
			'https://mmg.whatsapp.net/new',
		)!
		const found = mediaOf(fresh)!
		expect(found.ref.unencrypted).toBe(true)
		expect(found.ref.reupload).toBeUndefined()
	})
})

describe('thumbnailOf', () => {
	it('reads an encrypted thumbnail (a real 32 byte mediaKey required alongside encSha256)', () => {
		const key = Buffer.alloc(32, 7)
		const ref = thumbnailOf({
			extendedTextMessage: {
				text: 'hi',
				thumbnailDirectPath: '/t/1',
				thumbnailEncSha256: Buffer.from('enc').toString('base64'),
				thumbnailSha256: Buffer.from('plain').toString('base64'),
				mediaKey: key.toString('base64'),
			},
		})!
		expect(ref.directPath).toBe('/t/1')
		expect(Buffer.from(ref.mediaKey).equals(key)).toBe(true)
		expect(Buffer.from(ref.fileEncSha256!).toString()).toBe('enc')
		expect(ref.unencrypted).toBeUndefined()
	})

	it('rejects a thumbnail that claims encryption but has no real mediaKey, instead of downgrading it', () => {
		expect(() =>
			thumbnailOf({
				extendedTextMessage: {
					text: 'hi',
					thumbnailDirectPath: '/t/1',
					thumbnailEncSha256: Buffer.from('enc').toString('base64'),
					mediaKey: Buffer.from('too-short').toString('base64'),
				},
			}),
		).toThrow(/no valid mediaKey/)
	})

	it('treats a thumbnail with no encSha256 as unencrypted, ignoring any mediaKey field', () => {
		const ref = thumbnailOf({
			extendedTextMessage: { text: 'hi', thumbnailDirectPath: '/t/2' },
		})!
		expect(ref.directPath).toBe('/t/2')
		expect(ref.mediaKey.length).toBe(0)
		expect(ref.fileEncSha256).toBeUndefined()
		expect(ref.unencrypted).toBe(true)
	})

	it('treats a thumbnail whose encSha256 equals its sha256 as unencrypted, even with no mediaKey', () => {
		const h = createHash('sha256').update('thumb').digest().toString('base64')
		const ref = thumbnailOf({
			imageMessage: { thumbnailDirectPath: '/t/3', thumbnailSha256: h, thumbnailEncSha256: h },
		})!
		expect(ref.unencrypted).toBe(true)
		expect(ref.mediaKey.length).toBe(0)
		expect(Buffer.from(ref.fileSha256!).toString('base64')).toBe(h)
	})

	it('is undefined for a message with no thumbnail', () => {
		expect(thumbnailOf({ conversation: 'hi' })).toBeUndefined()
	})
})

describe('fetchStickerPack', () => {
	it('parses the sticker-pack-data response, decoding base64 byte fields', async () => {
		const body = JSON.stringify([
			{
				'sticker-pack-id': 'pack1',
				name: 'Pack',
				publisher: 'Me',
				description: 'desc',
				animated: 1,
				'tray-image-id': 'tray1',
				stickers: [
					{
						'direct-path': '/s/1',
						'media-key': Buffer.from('key').toString('base64'),
						'enc-file-hash': Buffer.from('enc').toString('base64'),
						'file-hash': Buffer.from('plain').toString('base64'),
						'file-size': 1234,
						mimetype: 'image/webp',
						width: 512,
						height: 512,
						emojis: ['😀'],
					},
				],
			},
		])
		const fakeFetch = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch
		const pack = await fetchStickerPack('pack1', fakeFetch)
		expect(pack).toMatchObject({ packId: 'pack1', name: 'Pack', publisher: 'Me', animated: true })
		expect(pack.stickers).toHaveLength(1)
		const s = pack.stickers[0]!
		expect(s.directPath).toBe('/s/1')
		expect(Buffer.from(s.mediaKey!).toString()).toBe('key')
		expect(Buffer.from(s.fileEncSha256!).toString()).toBe('enc')
		expect(s.emojis).toEqual(['😀'])
	})

	it('throws when the pack id is unknown (empty array answer)', async () => {
		const fakeFetch = (async () => new Response('[]', { status: 200 })) as unknown as typeof fetch
		await expect(fetchStickerPack('nope', fakeFetch)).rejects.toThrow(/no sticker pack/)
	})

	it('throws on an HTTP error', async () => {
		const fakeFetch = (async () => new Response('', { status: 500 })) as unknown as typeof fetch
		await expect(fetchStickerPack('x', fakeFetch)).rejects.toThrow(/HTTP 500/)
	})
})

describe('pollOptionHash', () => {
	it('is sha256-hex(sha256-hex(name) + base64(image hash))', async () => {
		const { createHash } = await import('node:crypto')
		const { pollOptionHash } = await import('../../../../src/client/features/message/media.js')
		const img = createHash('sha256').update('img').digest()
		const inner = createHash('sha256').update('k').digest('hex')
		const expected = createHash('sha256')
			.update(inner + img.toString('base64'))
			.digest('hex')
		expect(pollOptionHash('k', img)).toBe(expected)
	})
})
