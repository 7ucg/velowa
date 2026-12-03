import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '../../../../src/client/client.js'
import { fullHistorySyncRequest } from '../../../../src/client/features/chat/history.js'
import { DEFAULT_CONFIG, historySyncConfigOf } from '../../../../src/client/pairing.js'
import { encodeProto, protoType } from '../../../../src/client/proto.js'

describe('peer data operation requests', () => {
	const decode = (m: object) => {
		const t = protoType('Message')
		return t.toObject(t.decode(encodeProto('Message', m)), { enums: String, longs: Number }) as {
			protocolMessage: { type: string; peerDataOperationRequestMessage: Record<string, unknown> }
		}
	}

	it('encodes a history request', () => {
		const d = decode({
			protocolMessage: {
				type: 'PEER_DATA_OPERATION_REQUEST_MESSAGE',
				peerDataOperationRequestMessage: {
					peerDataOperationRequestType: 'HISTORY_SYNC_ON_DEMAND',
					historySyncOnDemandRequest: {
						chatJid: 'g@g.us',
						oldestMsgFromMe: false,
						oldestMsgId: 'ID1',
						oldestMsgTimestampMs: 1700000000000,
						onDemandMsgCount: 20,
					},
				},
			},
		})
		expect(d.protocolMessage.type).toBe('PEER_DATA_OPERATION_REQUEST_MESSAGE')
		expect(d.protocolMessage.peerDataOperationRequestMessage).toMatchObject({
			peerDataOperationRequestType: 'HISTORY_SYNC_ON_DEMAND',
			historySyncOnDemandRequest: { chatJid: 'g@g.us', oldestMsgId: 'ID1', onDemandMsgCount: 20 },
		})
	})

	it('encodes a placeholder resend request', () => {
		const d = decode({
			protocolMessage: {
				type: 'PEER_DATA_OPERATION_REQUEST_MESSAGE',
				peerDataOperationRequestMessage: {
					peerDataOperationRequestType: 'PLACEHOLDER_MESSAGE_RESEND',
					placeholderMessageResendRequest: [{ messageKey: { remoteJid: 'g@g.us', id: 'ID2' } }],
				},
			},
		})
		expect(d.protocolMessage.peerDataOperationRequestMessage).toMatchObject({
			peerDataOperationRequestType: 'PLACEHOLDER_MESSAGE_RESEND',
			placeholderMessageResendRequest: [{ messageKey: { id: 'ID2' } }],
		})
	})

	describe('full history sync on demand', () => {
		const config = historySyncConfigOf(DEFAULT_CONFIG)
		const wire = (request: Record<string, unknown>) =>
			decode({
				protocolMessage: {
					type: 'PEER_DATA_OPERATION_REQUEST_MESSAGE',
					peerDataOperationRequestMessage: request,
				},
			}).protocolMessage.peerDataOperationRequestMessage as {
				peerDataOperationRequestType: string
				fullHistorySyncOnDemandRequest: {
					requestMetadata: { requestId: string }
					historySyncConfig: Record<string, unknown>
					fullHistorySyncOnDemandConfig?: {
						historyFromTimestamp?: number
						historyDurationDays?: number
					}
				}
			}

		it('encodes the id, the announced history config and the window', () => {
			const d = wire(
				fullHistorySyncRequest('REQ1', config, { fromTimestamp: 1700000000, durationDays: 30 }),
			)
			expect(d.peerDataOperationRequestType).toBe('FULL_HISTORY_SYNC_ON_DEMAND')
			const r = d.fullHistorySyncOnDemandRequest
			expect(r.requestMetadata.requestId).toBe('REQ1')
			expect(r.historySyncConfig).toMatchObject({
				supportGroupHistory: true,
				fullSyncDaysLimit: 30,
			})
			expect(r.fullHistorySyncOnDemandConfig).toEqual({
				historyFromTimestamp: 1700000000,
				historyDurationDays: 30,
			})
		})

		it('leaves the window out when both bounds are 0 or undefined', () => {
			for (const opts of [
				{},
				{ fromTimestamp: 0, durationDays: 0 },
				{ fromTimestamp: undefined },
			]) {
				const r = wire(fullHistorySyncRequest('REQ2', config, opts)).fullHistorySyncOnDemandRequest
				expect(r.fullHistorySyncOnDemandConfig).toBeUndefined()
			}
		})

		it('sends only the bound that is set', () => {
			const r = wire(
				fullHistorySyncRequest('REQ3', config, { durationDays: 7 }),
			).fullHistorySyncOnDemandRequest
			expect(r.fullHistorySyncOnDemandConfig).toEqual({ historyDurationDays: 7 })
		})

		it('rejects bounds that are not non-negative integers', () => {
			for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
				expect(() => fullHistorySyncRequest('R', config, { fromTimestamp: bad })).toThrow(
					/fromTimestamp/,
				)
				expect(() => fullHistorySyncRequest('R', config, { durationDays: bad })).toThrow(
					/durationDays/,
				)
			}
		})

		describe('Client.requestFullHistorySync', () => {
			let dir = ''
			afterEach(() => {
				if (dir) rmSync(dir, { recursive: true, force: true })
			})

			it('validates its options before it touches the connection', async () => {
				dir = mkdtempSync(join(tmpdir(), 'velowa-fullsync-'))
				const c = new Client({ authDir: dir })
				await expect(c.requestFullHistorySync({ fromTimestamp: -1 })).rejects.toThrow(
					/fromTimestamp must be a non-negative integer/,
				)
				await expect(c.requestFullHistorySync({ durationDays: 1.5 })).rejects.toThrow(
					/durationDays must be a non-negative integer/,
				)
				await expect(c.requestFullHistorySync({ requestId: '' })).rejects.toThrow(/requestId/)
			})
		})
	})
})
