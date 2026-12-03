import { describe, expect, it, vi } from 'vitest'
import {
	GroupHistoryRejectedError,
	checkGroupHistorySender,
	decodeGroupHistory,
	loadGroupHistory,
	parseGroupHistoryBundle,
	validateGroupHistory,
} from '../../../../src/client/features/group/group-history.js'
import { downloadMedia, encryptMedia } from '../../../../src/client/features/message/media.js'
import { encodeProto, protoType } from '../../../../src/client/proto.js'

const GROUP = '120363000000000001@g.us'
const SENDER = '4915600000000@s.whatsapp.net'
const ME = '4915600000001@s.whatsapp.net'
const ME_LID = '111111111111@lid'
const T0 = 1_700_000_000

const wmi = (id: string, ts: number, extra: Record<string, unknown> = {}) => ({
	key: { remoteJid: GROUP, fromMe: false, id, participant: SENDER },
	messageTimestamp: ts,
	message: { conversation: `text ${id}` },
	...extra,
})

const history = (over: Record<string, unknown> = {}) => ({
	messages: [wmi('AA01', T0 + 20), wmi('AA02', T0 + 10)],
	...over,
})

/** A `messageHistoryBundle` as it arrives in a decoded message (bytes as base64, longs as strings). */
function bundle(plain: Uint8Array, over: Record<string, unknown> = {}) {
	const enc = encryptMedia(plain, 'group-history')
	const b64 = (x: Uint8Array) => Buffer.from(x).toString('base64')
	return {
		enc,
		message: {
			messageHistoryBundle: {
				mimetype: 'application/protobuf',
				fileSha256: b64(enc.fileSha256),
				fileEncSha256: b64(enc.fileEncSha256),
				mediaKey: b64(enc.mediaKey),
				directPath: '/v/t62.0000-00/synthetic-bundle',
				mediaKeyTimestamp: String(T0),
				messageHistoryMetadata: {
					historyReceivers: [ME],
					oldestMessageTimestampInWindow: String(T0),
					messageCount: '2',
				},
				...over,
			},
		},
	}
}

const members = {
	participants: [
		{ id: SENDER, admin: 'admin' as const },
		{ id: ME, admin: null },
	],
}

describe('parseGroupHistoryBundle', () => {
	const ok = () => bundle(encodeProto('GroupHistory', history())).message

	it('accepts a well-formed bundle addressed to us (by phone JID or LID)', () => {
		const p = parseGroupHistoryBundle(ok(), { group: GROUP, me: [ME] })
		expect(p.metadata).toMatchObject({ historyReceivers: [ME], messageCount: 2 })
		expect(p.ref.fileLength).toBeGreaterThan(0)
		const viaLid = bundle(encodeProto('GroupHistory', history()), {
			messageHistoryMetadata: {
				historyReceivers: [ME_LID],
				oldestMessageTimestampInWindow: String(T0),
				messageCount: '1',
			},
		}).message
		expect(() => parseGroupHistoryBundle(viaLid, { group: GROUP, me: [ME, ME_LID] })).not.toThrow()
	})

	it('reads a millisecond window timestamp as seconds', () => {
		const m = bundle(encodeProto('GroupHistory', history()), {
			messageHistoryMetadata: {
				historyReceivers: [ME],
				oldestMessageTimestampInWindow: String(T0 * 1000),
				messageCount: '2',
			},
		}).message
		expect(
			parseGroupHistoryBundle(m, { group: GROUP, me: [ME] }).metadata
				.oldestMessageTimestampInWindow,
		).toBe(T0)
	})

	const reason = (m: Record<string, unknown>, me = [ME], group = GROUP) => {
		try {
			parseGroupHistoryBundle(m, { group, me })
		} catch (e) {
			return (e as GroupHistoryRejectedError).reason
		}
		return undefined
	}

	it('refuses everything the app refuses', () => {
		const plain = encodeProto('GroupHistory', history())
		expect(reason(ok(), [ME], '4915600000000@s.whatsapp.net')).toBe('not_group')
		expect(reason({ conversation: 'x' })).toBe('malformed')
		expect(reason(bundle(plain, { mimetype: 'text/plain' }).message)).toBe('malformed')
		expect(reason(bundle(plain, { mediaKeyTimestamp: undefined }).message)).toBe('malformed')
		expect(reason(bundle(plain, { fileSha256: Buffer.alloc(16).toString('base64') }).message)).toBe(
			'bad_hash',
		)
		expect(reason(bundle(plain, { mediaKey: Buffer.alloc(31).toString('base64') }).message)).toBe(
			'bad_hash',
		)
		const same = Buffer.alloc(32, 7).toString('base64')
		expect(reason(bundle(plain, { fileSha256: same, fileEncSha256: same }).message)).toBe(
			'bad_hash',
		)
		const meta = (m: Record<string, unknown>) =>
			bundle(plain, { messageHistoryMetadata: m }).message
		expect(
			reason(
				meta({ historyReceivers: [], oldestMessageTimestampInWindow: '5', messageCount: '1' }),
			),
		).toBe('bad_metadata')
		expect(reason(meta({ historyReceivers: [ME], messageCount: '1' }))).toBe('bad_metadata')
		expect(
			reason(
				meta({ historyReceivers: [ME], oldestMessageTimestampInWindow: '5', messageCount: '0' }),
			),
		).toBe('bad_metadata')
		expect(reason(ok(), ['4915600000009@s.whatsapp.net'])).toBe('not_a_receiver')
	})
})

describe('checkGroupHistorySender', () => {
	const thrown = (g: Parameters<typeof checkGroupHistorySender>[0], s: string) => {
		try {
			checkGroupHistorySender(g, s)
		} catch (e) {
			return (e as GroupHistoryRejectedError).reason
		}
		return undefined
	}

	it('lets an admin share, whatever the mode', () => {
		expect(thrown(members, `${SENDER.replace('@', ':7@')}`)).toBeUndefined()
	})

	it('needs member sharing for a plain member and matches by LID or phone number', () => {
		const g = { participants: [{ id: ME_LID, phoneNumber: SENDER, admin: null }] }
		expect(thrown(g, SENDER)).toBe('sender_not_allowed')
		expect(thrown({ ...g, shareHistoryMode: 'admin_share' }, SENDER)).toBe('sender_not_allowed')
		expect(thrown({ ...g, shareHistoryMode: 'all_member_share' }, SENDER)).toBeUndefined()
		expect(thrown({ ...g, shareHistoryMode: 'all_member_share_toggle_on' }, ME_LID)).toBeUndefined()
	})

	it('refuses a stranger and an unknown sender', () => {
		expect(thrown(members, '4915600000077@s.whatsapp.net')).toBe('sender_not_member')
		expect(thrown(members, '')).toBe('sender_not_member')
	})
})

describe('validateGroupHistory', () => {
	const meta = (over = {}) => ({
		historyReceivers: [ME],
		nonHistoryReceivers: [],
		oldestMessageTimestampInWindow: T0,
		messageCount: 10,
		...over,
	})
	const run = (
		h: Record<string, unknown>,
		m = meta(),
		bundleTimestamp = T0 + 100,
		withMembers: typeof members | null = members,
	) =>
		validateGroupHistory(decodeGroupHistory(encodeProto('GroupHistory', h)), {
			group: GROUP,
			sender: SENDER,
			bundleTimestamp,
			metadata: m,
			...(withMembers && { members: withMembers }),
		})

	it('keeps valid messages in bundle order and flags nothing', () => {
		const r = run(history())
		expect(r.messages.map((m) => m.key.id)).toEqual(['AA01', 'AA02'])
		expect(r.skipped).toEqual([])
		expect(r.messages[0]!.message).toEqual({ conversation: 'text AA01' })
	})

	it('skips foreign group, non-hex ids, missing author and bad times', () => {
		const r = run({
			messages: [
				wmi('AA01', T0 + 5, {
					key: { remoteJid: '120363000000000002@g.us', id: 'AA01', participant: SENDER },
				}),
				wmi('not-hex', T0 + 5),
				wmi('AA03', T0 + 5, { key: { remoteJid: GROUP, id: 'AA03' } }),
				wmi('AA04', T0 + 100 + 301),
				wmi('AA05', T0 - 1),
				wmi('AA06', T0 + 5),
			],
		})
		expect(r.messages.map((m) => m.key.id)).toEqual(['AA06'])
		expect(r.skipped.map((s) => s.reason)).toEqual([
			'invalid_jid',
			'non_hex_id',
			'missing_participant',
			'timestamp_after_bundle',
			'timestamp_too_old',
		])
	})

	it('marks every entry as attested by the bundle sender and flags authors that are not members', () => {
		const stranger = '4915600000099@s.whatsapp.net'
		const r = run({
			messages: [
				wmi('AA01', T0 + 5),
				wmi('AA02', T0 + 6, { key: { remoteJid: GROUP, id: 'AA02', participant: ME } }),
				wmi('AA03', T0 + 7, { key: { remoteJid: GROUP, id: 'AA03', participant: stranger } }),
				wmi('AA04', T0 + 8, { key: { remoteJid: GROUP, fromMe: true, id: 'AA04' } }),
			],
		})
		// The bundle sender can name any author; the entry says who vouches for it, never that it is verified.
		expect(r.messages.map((m) => m.attestedBy)).toEqual([SENDER, SENDER, SENDER, SENDER])
		expect(r.messages.map((m) => [m.key.participant, m.authorIsMember])).toEqual([
			[SENDER, true],
			[ME, true],
			[stranger, false],
			[SENDER, true],
		])
		// A former member is not a rejection reason: the entry is kept, only flagged.
		expect(r.skipped).toEqual([])
	})

	it('flags no author as a member when the member list is not given', () => {
		const r = run({ messages: [wmi('AA01', T0 + 5)] }, meta(), T0 + 100, null)
		expect(r.messages[0]).toMatchObject({ attestedBy: SENDER, authorIsMember: false })
	})

	it('makes a forged fromMe read as the bundle sender, never as us', () => {
		const r = run({
			messages: [wmi('AA01', T0 + 5, { key: { remoteJid: GROUP, fromMe: true, id: 'AA01' } })],
		})
		expect(r.messages[0]!.key).toMatchObject({ fromMe: false, participant: SENDER })
	})

	it('drops protocol traffic and duplicates', () => {
		const r = run({
			messages: [
				wmi('AA01', T0 + 5, { message: { protocolMessage: { type: 'REVOKE' } } }),
				wmi('AA02', T0 + 5, {
					message: {
						ephemeralMessage: { message: { senderKeyDistributionMessage: { groupId: GROUP } } },
					},
				}),
				wmi('AA03', T0 + 5),
				wmi('AA03', T0 + 6),
			],
		})
		expect(r.messages.map((m) => m.key.id)).toEqual(['AA03'])
		expect(r.skipped.map((s) => s.reason)).toEqual(['not_shareable', 'not_shareable', 'duplicate'])
	})

	it("caps the counted list at the sender's own messageCount", () => {
		const r = run(
			history({ messages: [wmi('AA01', T0 + 1), wmi('AA02', T0 + 2), wmi('AA03', T0 + 3)] }),
			meta({ messageCount: 2 }),
		)
		expect(r.messages.map((m) => m.key.id)).toEqual(['AA01', 'AA02'])
		expect(r.skipped).toEqual([{ id: 'AA03', reason: 'max_limit_reached' }])
	})

	it('lets pinned messages be older than the window, down to the bundle bound', () => {
		const r = run(
			{
				messages: [wmi('AA01', T0 + 5)],
				outOfWindowPinnedMessages: [wmi('BB01', T0 - 50), wmi('BB02', T0 - 500)],
			},
			meta({ oldestMessageTimestampInBundle: T0 - 100 }),
		)
		expect(r.pinned.map((m) => m.key.id)).toEqual(['BB01'])
		expect(r.skipped).toEqual([{ id: 'BB02', reason: 'timestamp_too_old' }])
	})

	it('needs the parent in the bundle for comments and associated children', () => {
		const comment = (id: string, target: string) =>
			wmi(id, T0 + 8, {
				message: { commentMessage: { targetMessageKey: { remoteJid: GROUP, id: target } } },
			})
		const child = (id: string) => wmi(id, T0 + 5)
		const r = run({
			messages: [wmi('AA01', T0 + 5)],
			commentMessages: [comment('CC01', 'AA01'), comment('CC02', 'FFFF')],
			uncountedAssociatedMessageLists: [
				{
					messages: [child('DD01')],
					parentMessage: { remoteJid: GROUP, id: 'AA01' },
					associationType: 'MEDIA_ALBUM',
				},
				{ messages: [child('DD02')], parentMessage: { remoteJid: GROUP, id: 'FFFF' } },
			],
		})
		expect(r.comments.map((m) => m.key.id)).toEqual(['CC01'])
		expect(r.associated).toHaveLength(1)
		expect(r.associated[0]).toMatchObject({
			parent: { id: 'AA01' },
			associationType: 'MEDIA_ALBUM',
		})
		expect(r.associated[0]!.messages.map((m) => m.key.id)).toEqual(['DD01'])
		expect(r.skipped).toEqual([
			{ id: 'DD02', reason: 'orphan_parent_not_in_bundle' },
			{ id: 'CC02', reason: 'invalid_comment' },
		])
	})
})

describe('loadGroupHistory', () => {
	const input = (message: Record<string, unknown>) => ({
		message,
		group: GROUP,
		sender: SENDER,
		bundleId: 'B1',
		timestamp: T0 + 100,
		me: [ME, ME_LID],
	})
	const wire = () => {
		const plain = encodeProto('GroupHistory', history())
		const b = bundle(plain)
		return {
			...b,
			download: vi.fn((ref, type) => Promise.resolve(downloadFrom(b.enc.encrypted, ref, type))),
		}
	}
	// The real downloader goes over HTTP; feed it the encrypted blob so decrypt + hash checks still run.
	const downloadFrom = async (
		encrypted: Buffer,
		ref: Parameters<typeof downloadMedia>[0],
		type: Parameters<typeof downloadMedia>[1],
	) => downloadMedia(ref, type, async () => new Response(new Uint8Array(encrypted)))

	it('downloads, decrypts and validates a bundle encrypted with the group-history key', async () => {
		const w = wire()
		const group = vi.fn().mockResolvedValue(members)
		const e = await loadGroupHistory(input(w.message), { group, download: w.download })
		expect(group).toHaveBeenCalledWith(GROUP)
		expect(w.download.mock.calls[0]![1]).toBe('group-history')
		expect(e).toMatchObject({ group: GROUP, sender: SENDER, bundleId: 'B1', skipped: [] })
		expect(e.messages.map((m) => m.key.id)).toEqual(['AA01', 'AA02'])
		expect(e.metadata.messageCount).toBe(2)
	})

	it('does not fetch the group or download for a bundle that is not for us', async () => {
		const w = wire()
		const group = vi.fn()
		await expect(
			loadGroupHistory(
				{ ...input(w.message), me: ['4915600000009@s.whatsapp.net'] },
				{ group, download: w.download },
			),
		).rejects.toMatchObject({ reason: 'not_a_receiver' })
		expect(group).not.toHaveBeenCalled()
		expect(w.download).not.toHaveBeenCalled()
	})

	it('does not download when the sender may not share', async () => {
		const w = wire()
		const group = vi.fn().mockResolvedValue({
			participants: [
				{ id: SENDER, admin: null },
				{ id: ME, admin: null },
			],
		})
		await expect(
			loadGroupHistory(input(w.message), { group, download: w.download }),
		).rejects.toMatchObject({
			reason: 'sender_not_allowed',
		})
		expect(w.download).not.toHaveBeenCalled()
	})

	it('reports a failed download and a blob that is not a GroupHistory', async () => {
		const w = wire()
		const group = vi.fn().mockResolvedValue(members)
		await expect(
			loadGroupHistory(input(w.message), {
				group,
				download: () => Promise.reject(new Error('HTTP 404')),
			}),
		).rejects.toMatchObject({ reason: 'download_failed' })
		const junk = bundle(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff]))
		await expect(
			loadGroupHistory(input(junk.message), {
				group,
				download: (ref, type) => downloadFrom(junk.enc.encrypted, ref, type),
			}),
		).rejects.toMatchObject({ reason: 'protobuf_parse_failed' })
	})

	it('refuses a blob that fails its MAC (wrong key for the label)', async () => {
		const group = vi.fn().mockResolvedValue(members)
		const wrongLabel = encryptMedia(encodeProto('GroupHistory', history()), 'md-msg-hist')
		const tampered = bundle(encodeProto('GroupHistory', history()), {
			fileEncSha256: Buffer.from(wrongLabel.fileEncSha256).toString('base64'),
			mediaKey: Buffer.from(wrongLabel.mediaKey).toString('base64'),
			fileSha256: Buffer.from(wrongLabel.fileSha256).toString('base64'),
		})
		await expect(
			loadGroupHistory(input(tampered.message), {
				group,
				download: (ref, type) => downloadFrom(wrongLabel.encrypted, ref, type),
			}),
		).rejects.toMatchObject({ reason: 'download_failed' })
	})
})

describe('GroupHistory proto', () => {
	it('is a real message type (guards the field numbers this feature reads)', () => {
		const T = protoType('GroupHistory')
		expect(T.fields['messages']!.id).toBe(1)
		expect(T.fields['uncountedAssociatedMessageLists']!.id).toBe(2)
		expect(T.fields['commentMessages']!.id).toBe(3)
		expect(T.fields['outOfWindowPinnedMessages']!.id).toBe(4)
	})
})
