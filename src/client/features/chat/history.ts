// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import { inflateSync } from 'node:zlib'
import { protoType } from '../../proto.js'
import { downloadMedia } from '../message/media.js'
import type { MediaRef } from '../message/media.js'

/** Cap on the inflated size of one history chunk (a decompression bomb guard). */
const MAX_INFLATED_BYTES = 512 * 1024 * 1024

export interface HistoryNotification {
	ref: MediaRef
	syncType?: string
	chunkOrder?: number
	progress?: number
	/** Small histories travel inline (zlib-compressed) instead of as a download. */
	inline?: Uint8Array
}

export interface HistoryMessage {
	key: { remoteJid: string; fromMe: boolean; id: string; participant?: string }
	message?: Record<string, unknown>
	timestamp?: number
	pushName?: string
	/**
	 * A structural event (group created/renamed/participant changed, ...) from before this device last
	 * synced, carried as a stub instead of a real message - `message` is absent for these. The enum name
	 * (e.g. `"GROUP_PARTICIPANT_ADD"`), matching `WebMessageInfo.StubType`. For the `GROUP_PARTICIPANT_*`
	 * family, `decodeGroupStubParticipant` reads each of `stubParameters`.
	 */
	stubType?: string
	stubParameters?: string[]
	/** Per-recipient delivered/read/played timestamps and pending/delivered device lists. */
	userReceipts?: HistoryUserReceipt[]
	/** Present when this message was sent via WhatsApp's "schedule a message" feature. */
	scheduledMessage?: HistoryScheduledMessage
}

export interface HistoryUserReceipt {
	userJid: string
	receiptTimestamp?: number
	readTimestamp?: number
	playedTimestamp?: number
	pendingDeviceJid?: string[]
	deliveredDeviceJid?: string[]
}

export interface HistoryScheduledMessage {
	revealKeyId?: string
	revealKey?: Uint8Array
	scheduledTime?: number
}

/** One participant named by a `GROUP_PARTICIPANT_*` history stub's `stubParameters` (Baileys' JSON convention). */
export interface GroupStubParticipant {
	id: string
	phoneNumber?: string
	lid?: string
	username?: string
	admin?: 'admin' | 'superadmin' | null
}

/** Decode one `HistoryMessage.stubParameters[i]` for a `GROUP_PARTICIPANT_*` stub. `undefined` if malformed. */
export function decodeGroupStubParticipant(raw: string): GroupStubParticipant | undefined {
	let parsed: unknown
	try {
		parsed = JSON.parse(raw)
	} catch {
		return undefined
	}
	if (
		!parsed ||
		typeof parsed !== 'object' ||
		typeof (parsed as Record<string, unknown>)['id'] !== 'string'
	)
		return undefined
	const obj = parsed as Record<string, unknown>
	const out: GroupStubParticipant = { id: obj['id'] as string }
	if (typeof obj['phoneNumber'] === 'string' && obj['phoneNumber'])
		out.phoneNumber = obj['phoneNumber']
	if (typeof obj['lid'] === 'string' && obj['lid']) out.lid = obj['lid']
	if (typeof obj['username'] === 'string' && obj['username']) out.username = obj['username']
	if (obj['admin'] === 'admin' || obj['admin'] === 'superadmin' || obj['admin'] === null)
		out.admin = obj['admin']
	return out
}

export interface HistoryChat {
	id: string
	name?: string
	unreadCount?: number
	/** Unread messages that are themselves a reply to one of our own messages - a subset of `unreadCount`. */
	unreadReplyToMyMessageCount?: number
	conversationTimestamp?: number
	archived?: boolean
	pinned?: boolean
	muteEndTime?: number
	ephemeralExpiration?: number
	messages: HistoryMessage[]
}

export interface HistoryChunk {
	syncType: string
	progress?: number
	chunkOrder?: number
	chats: HistoryChat[]
	pushNames: { id: string; name: string }[]
	/** LID <-> phone-number pairs learned from the history. */
	lidMappings: { lid: string; pn: string }[]
	/** NCT salt (`storeNctSaltFromHistorySync`): keys the `cstoken` privacy-token fallback (`tctoken.ts`). */
	nctSalt?: Uint8Array
	/** Wallpaper, auto-download, notification-preview and other account-wide settings, decoded as-is. */
	globalSettings?: Record<string, unknown>
	/** Call history, decoded as-is (`CallLogRecord`: callResult, duration, isVideo, participants, ...). */
	callLogRecords?: Record<string, unknown>[]
}

type Raw = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const num = (v: unknown): number | undefined =>
	v === undefined || v === null || v === '' ? undefined : Number(v)

/** Decompress + decode one `HistorySync` blob into a plain chunk. */
export function parseHistory(compressed: Uint8Array): HistoryChunk {
	const inflated = inflateSync(compressed, { maxOutputLength: MAX_INFLATED_BYTES })
	const T = protoType('HistorySync')
	const h = T.toObject(T.decode(inflated), { longs: String, bytes: String, enums: String }) as Raw
	const chats: HistoryChat[] = (h['conversations'] ?? []).map((c: Raw): HistoryChat => {
		const messages: HistoryMessage[] = (c['messages'] ?? []).flatMap((m: Raw) => {
			const w: Raw | undefined = m['message']
			if (!w?.['key']) return []
			return [
				{
					key: {
						remoteJid: w['key'].remoteJid ?? c['id'],
						fromMe: Boolean(w['key'].fromMe),
						id: w['key'].id,
						...(w['key'].participant && { participant: w['key'].participant }),
					},
					...(w['message'] && { message: w['message'] }),
					...(num(w['messageTimestamp']) !== undefined && {
						timestamp: num(w['messageTimestamp'])!,
					}),
					...(w['pushName'] && { pushName: w['pushName'] }),
					...(w['messageStubType'] && { stubType: w['messageStubType'] }),
					...(w['messageStubParameters']?.length && {
						stubParameters: w['messageStubParameters'],
					}),
					...(w['userReceipt']?.length && {
						userReceipts: w['userReceipt']
							.filter((r: Raw) => r.userJid)
							.map((r: Raw) => ({
								userJid: r.userJid,
								...(num(r.receiptTimestamp) !== undefined && {
									receiptTimestamp: num(r.receiptTimestamp)!,
								}),
								...(num(r.readTimestamp) !== undefined && {
									readTimestamp: num(r.readTimestamp)!,
								}),
								...(num(r.playedTimestamp) !== undefined && {
									playedTimestamp: num(r.playedTimestamp)!,
								}),
								...(r.pendingDeviceJid?.length && { pendingDeviceJid: r.pendingDeviceJid }),
								...(r.deliveredDeviceJid?.length && {
									deliveredDeviceJid: r.deliveredDeviceJid,
								}),
							})),
					}),
					...(w['scheduledMessageMetadata'] && {
						scheduledMessage: {
							...(w['scheduledMessageMetadata'].revealKeyId && {
								revealKeyId: w['scheduledMessageMetadata'].revealKeyId,
							}),
							...(typeof w['scheduledMessageMetadata'].revealKey === 'string' &&
								w['scheduledMessageMetadata'].revealKey.length > 0 && {
									revealKey: new Uint8Array(
										Buffer.from(w['scheduledMessageMetadata'].revealKey, 'base64'),
									),
								}),
							...(num(w['scheduledMessageMetadata'].scheduledTime) !== undefined && {
								scheduledTime: num(w['scheduledMessageMetadata'].scheduledTime)!,
							}),
						},
					}),
				},
			]
		})
		return {
			id: c['id'],
			...(c['name'] && { name: c['name'] }),
			...(c['unreadCount'] !== undefined && { unreadCount: Number(c['unreadCount']) }),
			...(num(c['unreadReplyToMyMessageCount']) !== undefined && {
				unreadReplyToMyMessageCount: num(c['unreadReplyToMyMessageCount'])!,
			}),
			...(num(c['conversationTimestamp']) !== undefined && {
				conversationTimestamp: num(c['conversationTimestamp'])!,
			}),
			...(c['archived'] !== undefined && { archived: Boolean(c['archived']) }),
			...(num(c['pinned']) !== undefined && { pinned: num(c['pinned'])! > 0 }),
			...(num(c['muteEndTime']) !== undefined && { muteEndTime: num(c['muteEndTime'])! }),
			...(num(c['ephemeralExpiration']) !== undefined && {
				ephemeralExpiration: num(c['ephemeralExpiration'])!,
			}),
			messages,
		}
	})
	return {
		syncType: String(h['syncType'] ?? 'UNKNOWN'),
		...(num(h['progress']) !== undefined && { progress: num(h['progress'])! }),
		...(num(h['chunkOrder']) !== undefined && { chunkOrder: num(h['chunkOrder'])! }),
		chats,
		pushNames: (h['pushnames'] ?? [])
			.filter((p: Raw) => p.id && p.pushname)
			.map((p: Raw) => ({ id: p.id, name: p.pushname })),
		lidMappings: (h['phoneNumberToLidMappings'] ?? [])
			.filter((m: Raw) => m.lidJid && m.pnJid)
			.map((m: Raw) => ({ lid: m.lidJid, pn: m.pnJid })),
		...(typeof h['nctSalt'] === 'string' &&
			h['nctSalt'].length > 0 && { nctSalt: new Uint8Array(Buffer.from(h['nctSalt'], 'base64')) }),
		...(h['globalSettings'] && { globalSettings: h['globalSettings'] }),
		...(h['callLogRecords']?.length && { callLogRecords: h['callLogRecords'] }),
	}
}

/** Fetch (or take inline) and parse the history a phone announced with a `historySyncNotification`. */
export async function loadHistory(
	n: HistoryNotification,
	download: typeof downloadMedia = downloadMedia,
): Promise<HistoryChunk> {
	const compressed = n.inline?.length ? n.inline : await download(n.ref, 'md-msg-hist')
	const chunk = parseHistory(compressed)
	return {
		...chunk,
		...(n.progress !== undefined && chunk.progress === undefined && { progress: n.progress }),
		...(n.chunkOrder !== undefined &&
			chunk.chunkOrder === undefined && { chunkOrder: n.chunkOrder }),
	}
}

/** Window and id options of `Client.requestFullHistorySync`. */
export interface FullHistorySyncOptions {
	/** Only history from this time on (unix seconds). */
	fromTimestamp?: number
	/** Only this many days of history. */
	durationDays?: number
	/** Your own request id (also used as the peer stanza id); generated when omitted. */
	requestId?: string
}

/**
 * Body of a `FULL_HISTORY_SYNC_ON_DEMAND` peer-data request. The request id doubles as the stanza id, so the
 * phone's answer (which echoes the id in its metadata) can be matched. The window is left out entirely unless a
 * bound is set: the phone treats an absent window as "your usual full sync", and a zero is no bound at all.
 */
export function fullHistorySyncRequest(
	id: string,
	historySyncConfig: Record<string, unknown>,
	opts: Pick<FullHistorySyncOptions, 'fromTimestamp' | 'durationDays'> = {},
): Record<string, unknown> {
	const { fromTimestamp = 0, durationDays = 0 } = opts
	for (const [name, v] of [
		['fromTimestamp', fromTimestamp],
		['durationDays', durationDays],
	] as const)
		if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${name} must be a non-negative integer`)
	return {
		peerDataOperationRequestType: 'FULL_HISTORY_SYNC_ON_DEMAND',
		fullHistorySyncOnDemandRequest: {
			requestMetadata: { requestId: id },
			historySyncConfig,
			...((fromTimestamp > 0 || durationDays > 0) && {
				fullHistorySyncOnDemandConfig: {
					...(fromTimestamp > 0 && { historyFromTimestamp: fromTimestamp }),
					...(durationDays > 0 && { historyDurationDays: durationDays }),
				},
			}),
		},
	}
}
