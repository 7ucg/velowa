// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import { hkdfSync, randomBytes } from 'node:crypto'
import type { BinaryNode } from '../../../codec/index.js'
import { encodeProto } from '../../proto.js'
import { reportableContent } from '../../reporting.js'

/** Entry points (`spam_flow`) the app sends most often. Any other value from WhatsApp's list also works. */
export const REPORT_FLOWS = {
	/** Report from the open chat. */
	chat: 'chat',
	/** "Report" in a message's menu. */
	message: 'message_menu',
	/** Report contact from the chat's overflow menu. */
	overflowMenu: 'overflow_menu_report',
	/** Report from the contact info screen. */
	accountInfo: 'account_info_report',
	/** "Report spam" banner on an unknown chat. */
	spamBanner: '1_1_spam_banner_report',
	/** Safety card in a chat from an unknown number. */
	safetyCard: 'chat_fmx_card_safety_tools_report',
	/** Report group from the group info screen. */
	groupInfo: 'group_info_report',
	/** Report group from the spam banner. */
	groupBanner: 'group_spam_banner_report',
	/** Report group while leaving. */
	groupLeave: 'group_info_leave_report_upsell',
	/** Report channel from its info screen. */
	channel: 'newsletter_info_report',
	/** Report a status post. */
	statusPost: 'status_post_report',
	/** Report from the media viewer. */
	mediaViewer: 'media_viewer',
} as const

/**
 * Every `spam_flow` entry point the app's enum carries (97), grouped by the surface it comes from, in the
 * app's own order. 19 of these are refused by the client's own check before any stanza is sent (see
 * `REJECTED_FLOWS`); the other 78 are accepted. `REPORT_FLOWS` above is just the ergonomic shortlist of the
 * valid ones a host usually wants. Full catalogue here so any valid flow can be passed by name/string.
 */
export const REPORT_FLOW_SURFACES = {
	/** Chat / 1:1 */
	chat: [
		'chat',
		'message_menu',
		'overflow_menu',
		'overflow_menu_report',
		'overflow_menu_block',
		'block_dialog',
		'block_header_chat',
		'chat_list_block',
		'chat_list_context_menu_block',
		'chat_list_noinsub_block',
		'chat_list_swipe_delete_block_upsell',
		'chat_list_swipe_delete_report_upsell',
		'triggered_block',
		'notification_block',
		'missed_call_notification_block',
		'feedback_not_interested_block',
		'user_controls_stop_block',
		'media_viewer',
		'view_once_viewer',
		'account_info',
		'account_info_block',
		'account_info_report',
		'account_info_report_as_guest_user',
		'album_media_menu_report',
		'iab_menu_report',
		'extension_menu_report',
		'comment_actions_bottom_sheet',
		'payment_transaction_report',
	],
	/** 1:1 spam banners */
	spamBanner: [
		'1_1_spam_banner_block',
		'1_1_spam_banner_report',
		'1_1_old_spam_banner_block',
		'one_to_one_spam_banner_block_server_flagged_suspicious',
		'user_initiated_chat_suspicious_banner_block',
		'user_initiated_chat_suspicious_banner_safety_tools_block',
		'user_initiated_chat_suspicious_banner_safety_tools_report',
		'dependant_chat_request_banner_decline_report_upsell',
		'dependant_unknown_conversation_trust_signals_block',
	],
	/** FMX safety cards */
	fmxCard: [
		'chat_fmx_card_block',
		'chat_fmx_card_block_suspicious',
		'chat_fmx_card_block_server_flagged_suspicious',
		'chat_fmx_card_report_as_guest_user',
		'chat_fmx_card_safety_tools_block',
		'chat_fmx_card_safety_tools_block_suspicious',
		'chat_fmx_card_safety_tools_report',
		'chat_fmx_card_safety_tools_report_suspicious',
		'user_initiated_chat_fmx_card_safety_tools_block',
		'user_initiated_chat_fmx_card_safety_tools_report',
		'trust_question_bottomsheet_block_server_flagged_suspicious',
	],
	/** On-device scam alerts */
	scamAlert: [
		'odml_scam_alert_blocked_composer_block',
		'odml_scam_alert_bottom_sheet_block',
		'odml_scam_alert_bottom_sheet_trust',
		'odml_scam_alert_fmx_card_block',
		'odml_scam_alert_fmx_card_trust',
		'odml_scam_alert_suspicious_banner_block',
		'odml_scam_alert_suspicious_banner_trust',
	],
	/** Group / community */
	group: [
		'group_info',
		'group_info_report',
		'group_info_leave_report_upsell',
		'group_spam_banner_exit',
		'group_spam_banner_exit_group_history',
		'group_spam_banner_report',
		'left_group_spam_banner_report',
		'group_safety_check_bottom_sheet',
		'group_fmx_card_leave',
		'group_fmx_card_leave_non_suspicious',
		'group_chatlist_leave_report_upsell',
		'group_chatlist_swipe_leave_report_upsell',
		'group_overflow_menu_leave_report_upsell',
		'community_home',
		'community_announcement_group_suspicious_banner_exit_dialog',
		'community_home_suspicious_banner_exit_dialog',
		'overflow_menu_community_report',
	],
	/** Calls */
	call: [
		'call_log',
		'call_log_block',
		'call_detail_overflow_report',
		'call_detail_safety_tools_block',
		'call_detail_safety_tools_report',
		'call_spam_dialog_block',
		'call_spam_dialog_report',
		'guest_call_report',
		'guest_call_participant_report',
	],
	/** Channels / status / events */
	channel: [
		'newsletter_info_report',
		'newsletter_question_response_report',
		'channel_status_report',
		'status_post_report',
		'status_question_answer',
		'wamo_channel_report',
		'event_home_report',
		'event_info_report',
	],
	/** Business (Coexistence) */
	business: [
		'biz_account_info_block',
		'biz_block_header_chat',
		'biz_block_list',
		'biz_call_log_block',
		'biz_overflow_menu_block',
		'biz_spam_banner_block',
		'ent_client',
		'frx',
	],
} as const

/** The full set of every known `spam_flow` string (97), flattened from `REPORT_FLOW_SURFACES`. */
export const ALL_REPORT_FLOWS: ReadonlySet<string> = new Set(
	Object.values(REPORT_FLOW_SURFACES).flat(),
)

/** Values the app's own check refuses (it throws "Invalid BlockSpamReportOrigin value" before sending). */
const REJECTED_FLOWS = new Set([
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
])

/** A message to hand over as evidence. Taken from what this client sent or received (`ReportStore`). */
export interface ReportedMessage {
	id: string
	/** Unix seconds. */
	t: number
	fromMe: boolean
	/** The sender inside a group. */
	participant?: string
	/** The chat the message belongs to. */
	chat: string
	/** Decoded message (as in the `message` event). */
	message: Record<string, unknown>
	/** Our own jid, used for the reporting key of messages we received. */
	meId?: string
	/** What the server attached to a message we received: its `reporting_tag` and the sender's token. */
	reporting?: { tag?: Uint8Array; token?: Uint8Array; version?: number }
	/** WhatsApp's internal message-type int, emitted as `<raw local_message_type>` when known (the app sends
	 * it; the mapping is internal, so it is omitted rather than guessed when absent). */
	localMessageType?: number
}

export interface ReportOptions {
	/** Where the report comes from; see `REPORT_FLOWS`. Defaults per kind. */
	flow?: string
	/** Evidence (up to 210). Without any, the server only gets the chat. */
	messages?: ReportedMessage[]
	/** Whether the chat is in the address book (user) or we are a member (group); sent as `is_known_chat`. */
	isKnownChat?: boolean
	/** 24 characters; WhatsApp's own trace id. Optional. */
	wiTraceId?: string
	/** Group / channel name (required by the server for those). */
	subject?: string
	/** Groups: the user who added us. */
	source?: string
}

export type ReportKind = 'user' | 'group' | 'newsletter' | 'status'

const DEFAULT_FLOW: Record<ReportKind, string> = {
	user: REPORT_FLOWS.chat,
	group: REPORT_FLOWS.groupInfo,
	newsletter: REPORT_FLOWS.channel,
	status: REPORT_FLOWS.statusPost,
}

const MEDIA_TYPES: [string, string][] = [
	['imageMessage', 'image'],
	['videoMessage', 'video'],
	['audioMessage', 'audio'],
	['documentMessage', 'document'],
	['stickerMessage', 'sticker'],
	['locationMessage', 'location'],
	['liveLocationMessage', 'livelocation'],
	['contactMessage', 'vcard'],
	['contactsArrayMessage', 'contact_array'],
	['pollCreationMessage', 'url'],
]

const normalize = (jid: string): string => jid.replace(/:\d+@/, '@')

/** The evidence node of one message: the plain protobuf, a reporting token and the key that checks it. */
export function reportedMessageNode(m: ReportedMessage, kind: ReportKind): BinaryNode {
	const plain = encodeProto('Message', m.message)
	// A decoded message (the `message` event, and so `ReportStore`) carries proto `bytes` as base64 strings
	// (`toObject({ bytes: String })`). The report-token key must be derived from the secret's real bytes, so a
	// string is decoded here - otherwise hkdf would key off the base64 text and the server would reject the proof.
	const rawSecret = (
		m.message['messageContextInfo'] as { messageSecret?: Uint8Array | string } | undefined
	)?.messageSecret
	const secret = typeof rawSecret === 'string' ? Buffer.from(rawSecret, 'base64') : rawSecret
	const content = reportableContent(plain)
	// Evidence in the exact shape a real WhatsApp Web report sends (from a captured, server-accepted report):
	// the message's reporting tag goes under `<reporting>` as a `<reporting_validation>` block - a
	// `<reporting_tag id ts_s>`(20 bytes), and when the sender's token is known also a `<reporting_content>`
	// (the reportable proto that is HMAC'd) and a `<content_validation>` carrying the token and the key
	// derived from the message secret. `<raw>` (the full proto) comes AFTER `<reporting>`, not before.
	const reporting: BinaryNode[] = []
	// Only messages the server tagged on delivery can be proven; our own messages have no tag and go as plain
	// content. The tag alone still goes up (the real client sends tag-only validations too).
	if (!m.fromMe && m.reporting?.tag) {
		const validation: BinaryNode[] = [
			{ tag: 'reporting_tag', attrs: { id: m.id, ts_s: String(m.t) }, content: m.reporting.tag },
		]
		if (m.reporting.token && secret && content) {
			// Key = HKDF-SHA256(messageSecret, info = id ‖ sender ‖ receiver ‖ "Report Token"), empty salt
			// (HMAC zero-pads it to the scheme's 32-zero-byte salt). Use case 5 of the message-secret
			// derivation: the native report-time call is A06(chat, sender, stanzaId, secret) →
			// WCMMessageSecretAPIUsecaseCreateDerived(secret, stanzaId, sender, receiver=chat, 5) - the
			// receiver is the chat jid (the group in a group, the contact in a 1:1), NOT our own jid.
			const key = Buffer.from(
				hkdfSync(
					'sha256',
					secret,
					Buffer.alloc(0),
					Buffer.concat([
						Buffer.from(m.id),
						Buffer.from(m.participant ?? m.chat),
						Buffer.from(m.chat),
						Buffer.from('Report Token'),
					]),
					32,
				),
			)
			validation.push(
				{ tag: 'reporting_content', attrs: {}, content },
				{
					tag: 'content_validation',
					attrs: {},
					content: [
						{
							tag: 'reporting_token',
							attrs: { v: String(m.reporting.version ?? 2) },
							content: m.reporting.token,
						},
						{ tag: 'reporting_token_key', attrs: {}, content: key },
					],
				},
			)
		}
		reporting.push({ tag: 'reporting_validation', attrs: {}, content: validation })
	}
	const mediatype = MEDIA_TYPES.find(([k]) => m.message[k])?.[1]
	const who: Record<string, string> = m.fromMe
		? { to: m.chat }
		: { from: kind === 'group' ? m.chat : (m.participant ?? m.chat) }
	return {
		tag: 'message',
		attrs: {
			...who,
			t: String(m.t),
			id: m.id,
			...(kind === 'group' && !m.fromMe && m.participant ? { participant: m.participant } : {}),
		},
		content: [
			...(reporting.length ? [{ tag: 'reporting', attrs: {}, content: reporting } as BinaryNode] : []),
			{
				tag: 'raw',
				attrs: {
					v: '2',
					...(m.localMessageType !== undefined && {
						local_message_type: String(m.localMessageType),
					}),
					...(mediatype && { mediatype }),
				},
				content: plain,
			},
		],
	}
}

/**
 * One report as the app sends it: `iq set xmlns=spam` with a single `spam_list` (the reasons in the app are only the
 * entry point, `spam_flow`). Blocking, leaving a group or deleting the chat are separate actions.
 */
export function buildReport(
	kind: ReportKind,
	jid: string,
	id: string,
	o: ReportOptions = {},
): BinaryNode {
	const flow = o.flow ?? DEFAULT_FLOW[kind]
	if (REJECTED_FLOWS.has(flow))
		throw new Error(`report flow "${flow}" is refused by the app itself`)
	if (o.wiTraceId !== undefined && o.wiTraceId.length !== 24)
		throw new Error('wiTraceId must be exactly 24 characters')
	// The real client always sends a `wi_trace_id`: 16 random bytes as base64 (24 chars). Generate one when
	// the caller gives none, so our report matches a genuine one on the wire (a captured WhatsApp Web report
	// carries it on every `spam_list`, even an evidence-less profile report).
	const wiTraceId = o.wiTraceId ?? randomBytes(16).toString('base64')
	const messages = (o.messages ?? []).slice(-210)
	if ((kind === 'group' || kind === 'newsletter') && o.subject === undefined)
		throw new Error(
			`a ${kind} report needs the ${kind === 'group' ? 'group' : 'channel'} name as subject`,
		)
	return {
		tag: 'iq',
		attrs: { id, to: 's.whatsapp.net', type: 'set', xmlns: 'spam' },
		content: [
			{
				tag: 'spam_list',
				attrs: {
					jid: normalize(jid),
					spam_flow: flow,
					wi_trace_id: wiTraceId,
					...(o.isKnownChat !== undefined && { is_known_chat: String(o.isKnownChat) }),
					...(o.subject !== undefined && { subject: o.subject }),
					...(o.source && { source: normalize(o.source) }),
				},
				content: messages.map((m) => reportedMessageNode(m, kind)),
			},
		],
	}
}

/** Pull the report id out of the server's answer. */
export function reportId(res: BinaryNode): string | undefined {
	const r = Array.isArray(res.content) ? res.content.find((c) => c.tag === 'report') : undefined
	return r?.attrs['id']
}

/** Tell the group admins about a message (no WhatsApp report, just the admins' "reported messages" list). */
export function reportToAdmins(group: string, id: string, messageId: string): BinaryNode {
	return {
		tag: 'iq',
		attrs: { id, to: group, type: 'set', xmlns: 'w:g2' },
		content: [
			{
				tag: 'reports',
				attrs: {},
				content: [{ tag: 'report', attrs: { message_id: messageId } }],
			},
		],
	}
}

/** Allow or forbid members to report messages to the admins. */
export function setMemberReports(group: string, id: string, allow: boolean): BinaryNode {
	return {
		tag: 'iq',
		attrs: { id, to: group, type: 'set', xmlns: 'w:g2' },
		content: [{ tag: allow ? 'allow_admin_reports' : 'not_allow_admin_reports', attrs: {} }],
	}
}

/** Remembers recent messages (sent and received) so they can be attached to a report. In memory only. */
export class ReportStore {
	readonly #byChat = new Map<string, ReportedMessage[]>()
	constructor(private readonly perChat = 50) {}

	add(m: ReportedMessage): void {
		const list = this.#byChat.get(m.chat) ?? []
		if (list.some((x) => x.id === m.id)) return
		list.push(m)
		if (list.length > this.perChat) list.shift()
		this.#byChat.set(m.chat, list)
		if (this.#byChat.size > 500) this.#byChat.delete(this.#byChat.keys().next().value!)
	}

	/** The latest messages of a chat; `fromOthers` skips our own. */
	recent(chat: string, n = 5, fromOthers = false): ReportedMessage[] {
		const list = (this.#byChat.get(chat) ?? []).filter((m) => !fromOthers || !m.fromMe)
		return list.slice(-n)
	}
}
