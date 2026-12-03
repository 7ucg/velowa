/* eslint-disable @typescript-eslint/no-explicit-any */
import { hkdfSync, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { encodeProto } from '../../../../src/client/proto.js'
import {
	ALL_REPORT_FLOWS,
	buildReport,
	REPORT_FLOW_SURFACES,
	REPORT_FLOWS,
	reportId,
	ReportStore,
	reportedMessageNode,
	reportToAdmins,
	setMemberReports,
	type ReportedMessage,
} from '../../../../src/client/features/report/report.js'

// The 19 report entry points the app refuses to send a report for (they are not reportable surfaces).
const REJECTED = [
	'account_info',
	'account_info_report_as_guest_user',
	'block_dialog',
	'call_log',
	'call_spam_dialog_block',
	'channel_status_report',
	'chat_fmx_card_report_as_guest_user',
	'chat_list_context_menu_block',
	'chat_list_swipe_delete_block_upsell',
	'chat_list_swipe_delete_report_upsell',
	'ent_client',
	'frx',
	'group_chatlist_swipe_leave_report_upsell',
	'group_info',
	'guest_call_participant_report',
	'guest_call_report',
	'overflow_menu',
	'overflow_menu_community_report',
	'payment_transaction_report',
]

const secret = randomBytes(32)
const msg = (over: Partial<ReportedMessage> = {}): ReportedMessage => ({
	id: 'M1',
	t: 1700000000,
	fromMe: true,
	chat: '4915600000000@s.whatsapp.net',
	message: { conversation: 'spam!', messageContextInfo: { messageSecret: secret } },
	...over,
})

describe('reports', () => {
	it('builds one spam_list per report with flow, trace and known-chat flags', () => {
		const iq = buildReport('user', '4915600000000:3@s.whatsapp.net', 'id1', {
			wiTraceId: 'a'.repeat(24),
			isKnownChat: false,
			messages: [],
		})
		expect(iq.attrs).toEqual({ id: 'id1', to: 's.whatsapp.net', type: 'set', xmlns: 'spam' })
		expect((iq.content as any[]).length).toBe(1)
		expect((iq.content as any[])[0]).toMatchObject({
			tag: 'spam_list',
			attrs: {
				jid: '4915600000000@s.whatsapp.net',
				spam_flow: 'chat',
				wi_trace_id: 'a'.repeat(24),
				is_known_chat: 'false',
			},
		})
	})

	it('needs a subject for groups and channels, and refuses flows the app refuses', () => {
		expect(() => buildReport('group', '1@g.us', 'i', {})).toThrow(/subject/)
		const g = buildReport('group', '1@g.us', 'i', { subject: 'Team', source: '49@s.whatsapp.net' })
		expect((g.content as any[])[0].attrs).toMatchObject({
			spam_flow: 'group_info_report',
			subject: 'Team',
			source: '49@s.whatsapp.net',
		})
		expect(() => buildReport('user', 'a@s.whatsapp.net', 'i', { flow: 'block_dialog' })).toThrow(
			/refused/,
		)
		expect(() => buildReport('user', 'a@s.whatsapp.net', 'i', { wiTraceId: 'short' })).toThrow()
	})

	it('sends our own messages as plain content (the server has no tag to match a token against)', () => {
		const m = msg()
		const node = reportedMessageNode(m, 'user')
		expect(node.attrs).toEqual({ to: m.chat, t: '1700000000', id: 'M1' })
		const kids = node.content as any[]
		expect(kids.map((c) => c.tag)).toEqual(['raw'])
		expect(Buffer.from(kids[0].content)).toEqual(Buffer.from(encodeProto('Message', m.message)))
	})

	// Navigate the capture-shaped evidence: message → [<reporting>, <raw>]; reporting → [reporting_validation];
	// validation → [reporting_tag, reporting_content, content_validation].
	const evidence = (node: any) => {
		const reporting = node.content.find((c: any) => c.tag === 'reporting')
		const rv = reporting?.content[0]
		return {
			kinds: node.content.map((c: any) => c.tag),
			rv,
			tagNode: rv?.content.find((c: any) => c.tag === 'reporting_tag'),
			reportingContent: rv?.content.find((c: any) => c.tag === 'reporting_content'),
			cv: rv?.content.find((c: any) => c.tag === 'content_validation'),
		}
	}

	it('proves received messages in the captured shape: reporting_validation, content, token + key', () => {
		const chat = '4915600000000@s.whatsapp.net'
		const tag = randomBytes(20)
		const token = randomBytes(16)
		const m = msg({ fromMe: false, chat, reporting: { tag, token, version: 2 } })
		const node = reportedMessageNode(m, 'user')
		const e = evidence(node)
		expect(e.kinds).toEqual(['reporting', 'raw']) // reporting before raw, as the real client sends
		expect(e.rv.tag).toBe('reporting_validation')
		expect(e.tagNode).toMatchObject({
			tag: 'reporting_tag',
			attrs: { id: 'M1', ts_s: '1700000000' },
		})
		expect(Buffer.from(e.tagNode.content)).toEqual(tag) // the 20-byte tag
		expect(e.reportingContent.tag).toBe('reporting_content')
		expect(e.cv.attrs).toEqual({}) // content_validation carries no `type` on the wire (captured)
		// use case 5: info = id ‖ sender ‖ receiver ‖ "Report Token"; in a 1:1 sender and receiver are both chat.
		const key = hkdfSync(
			'sha256',
			secret,
			Buffer.alloc(0),
			Buffer.from('M1' + chat + chat + 'Report Token'),
			32,
		)
		expect(Buffer.from(e.cv.content[0].content)).toEqual(token) // reporting_token (echoed)
		expect(Buffer.from(e.cv.content[1].content)).toEqual(Buffer.from(key)) // reporting_token_key
	})

	it('derives a group message key with the participant as sender and the group as receiver', () => {
		const chat = '120363000000000001@g.us'
		const participant = '4915622222222@lid'
		const tag = randomBytes(20)
		const token = randomBytes(16)
		const m = msg({ fromMe: false, chat, participant, reporting: { tag, token, version: 2 } })
		const { cv } = evidence(reportedMessageNode(m, 'group'))
		const key = hkdfSync(
			'sha256',
			secret,
			Buffer.alloc(0),
			Buffer.from('M1' + participant + chat + 'Report Token'),
			32,
		)
		expect(Buffer.from(cv.content[1].content)).toEqual(Buffer.from(key))
	})

	it('decodes a base64-string messageSecret before deriving the key (how a decoded message carries it)', () => {
		const chat = '4915600000000@s.whatsapp.net'
		const tag = randomBytes(20)
		const token = randomBytes(16)
		// A real received message (`toObject({ bytes: String })`, and so `ReportStore`) holds the secret as
		// base64, not bytes. The key must still be derived from the secret's real bytes.
		const m = msg({
			fromMe: false,
			chat,
			message: {
				conversation: 'spam!',
				messageContextInfo: { messageSecret: secret.toString('base64') },
			},
			reporting: { tag, token, version: 2 },
		})
		const { cv } = evidence(reportedMessageNode(m, 'user'))
		const key = hkdfSync(
			'sha256',
			secret,
			Buffer.alloc(0),
			Buffer.from('M1' + chat + chat + 'Report Token'),
			32,
		)
		expect(Buffer.from(cv.content[1].content)).toEqual(Buffer.from(key))
	})

	it('emits local_message_type on <raw> when set', () => {
		const m = msg({ fromMe: false, localMessageType: 8 })
		const raw = (reportedMessageNode(m, 'user').content as any[]).find((c) => c.tag === 'raw')
		expect(raw.attrs).toMatchObject({ v: '2', local_message_type: '8' })
	})

	it('marks received group messages with from + participant and omits evidence it cannot prove', () => {
		const n = reportedMessageNode(
			msg({ fromMe: false, chat: '1@g.us', participant: '99@lid', message: { conversation: 'x' } }),
			'group',
		)
		expect(n.attrs).toMatchObject({ from: '1@g.us', participant: '99@lid' })
		expect((n.content as any[]).map((c) => c.tag)).toEqual(['raw']) // no secret, no token
	})

	it('keeps the latest messages per chat and reads the report id', () => {
		const s = new ReportStore(3)
		for (let i = 0; i < 5; i++) s.add(msg({ id: `m${i}`, fromMe: i % 2 === 0 }))
		expect(s.recent(msg().chat, 5).map((m) => m.id)).toEqual(['m2', 'm3', 'm4'])
		expect(s.recent(msg().chat, 5, true).map((m) => m.id)).toEqual(['m3'])
		expect(
			reportId({ tag: 'iq', attrs: {}, content: [{ tag: 'report', attrs: { id: 'R9' } }] }),
		).toBe('R9')
	})

	it('builds the admin report and the member-report toggle', () => {
		expect(reportToAdmins('1@g.us', 'i', 'MID')).toMatchObject({
			attrs: { to: '1@g.us', xmlns: 'w:g2', type: 'set' },
			content: [{ tag: 'reports', content: [{ tag: 'report', attrs: { message_id: 'MID' } }] }],
		})
		expect((setMemberReports('1@g.us', 'i', false).content as any[])[0].tag).toBe(
			'not_allow_admin_reports',
		)
	})
})

describe('spam_flow catalogue', () => {
	it('lists all 97 flows the app enum carries, with no duplicates', () => {
		const all = Object.values(REPORT_FLOW_SURFACES).flat()
		expect(all.length).toBe(97)
		expect(new Set(all).size).toBe(97)
		expect(ALL_REPORT_FLOWS.size).toBe(97)
	})

	it('contains every rejected flow, and 78 remain accepted', () => {
		expect(REJECTED.length).toBe(19)
		expect(REJECTED.every((f) => ALL_REPORT_FLOWS.has(f))).toBe(true)
		const accepted = [...ALL_REPORT_FLOWS].filter((f) => !REJECTED.includes(f))
		expect(accepted.length).toBe(78)
	})

	it('only exposes accepted flows as the ergonomic REPORT_FLOWS shortcuts', () => {
		for (const flow of Object.values(REPORT_FLOWS)) {
			expect(ALL_REPORT_FLOWS.has(flow)).toBe(true) // a real flow
			expect(REJECTED).not.toContain(flow) // and one the app would not refuse
		}
	})

	it('refuses a rejected flow in buildReport', () => {
		expect(() => buildReport('user', 'a@s.whatsapp.net', 'i', { flow: 'group_info' })).toThrow(
			/refused/,
		)
	})
})

describe('wi_trace_id', () => {
	it('auto-generates a 24-char base64 wi_trace_id when none is given (as the real client does)', () => {
		const iq = buildReport('user', '49@s.whatsapp.net', 'i', { messages: [] })
		const t = (iq.content as any[])[0].attrs.wi_trace_id as string
		expect(t).toMatch(/^[A-Za-z0-9+/]{22}==$/) // 16 bytes → 24 base64 chars
	})
	it('keeps an explicitly given wi_trace_id', () => {
		const iq = buildReport('user', '49@s.whatsapp.net', 'i', {
			wiTraceId: 'a'.repeat(24),
			messages: [],
		})
		expect((iq.content as any[])[0].attrs.wi_trace_id).toBe('a'.repeat(24))
	})
})
