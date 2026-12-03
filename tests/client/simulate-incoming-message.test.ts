// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client, simulatedReceipts } from '../../src/client/client.js'
import type { DecodedMessage } from '../../src/client/receiver.js'
import { serialize } from '../../src/bot/message.js'
import type { ProtocolLogger } from '../../src/logging/protocol-logger.js'

let dir: string
afterEach(() => {
	if (dir) rmSync(dir, { recursive: true, force: true })
})

function client(): Client {
	dir = mkdtempSync(join(tmpdir(), 'velowa-simulate-'))
	return new Client({ authDir: dir })
}

type SimMessage = {
	conversation?: string
	extendedTextMessage?: { text: string; matchedText?: string; previewType?: string }
	messageContextInfo?: {
		deviceListMetadataVersion: number
		messageSecret: string
		deviceListMetadata: { senderKeyHash: string }
	}
}

describe('simulateIncomingMessage', () => {
	it("emits on the client's own `message` event with a real incoming-message shape", () => {
		const c = client()
		const seen: DecodedMessage[] = []
		c.on('message', (m) => seen.push(m))
		const returned = c.simulateIncomingMessage('alice@s.whatsapp.net', 'hi there')
		expect(seen).toEqual([returned])
		expect(returned.from).toBe('alice@s.whatsapp.net')
		// Incoming-message id format (uppercase hex), not our own `3EB0…` send id.
		expect(returned.id).toMatch(/^[0-9A-F]{32}$/)
		expect(returned.timestamp).toBeTypeOf('number')
		// Plain text stays a bare `conversation`, but carries the deviceListMetadata envelope a real receive has.
		const m = returned.message as SimMessage
		expect(m.conversation).toBe('hi there')
		expect(m.messageContextInfo?.deviceListMetadataVersion).toBe(2)
		expect(m.messageContextInfo?.deviceListMetadata.senderKeyHash).toBeTypeOf('string')
		expect(m.messageContextInfo?.messageSecret).toBeTypeOf('string')
	})

	it('wraps a line that contains a link as an extendedTextMessage', () => {
		const c = client()
		const returned = c.simulateIncomingMessage('alice@s.whatsapp.net', 'see https://example.com now')
		const m = returned.message as SimMessage
		expect(m.extendedTextMessage?.text).toBe('see https://example.com now')
		expect(m.extendedTextMessage?.matchedText).toBe('https://example.com')
		expect(m.extendedTextMessage?.previewType).toBe('NONE')
		expect(m.conversation).toBeUndefined()
		expect(m.messageContextInfo?.deviceListMetadataVersion).toBe(2)
	})

	it('sets the sender display name from pushName', () => {
		const c = client()
		const returned = c.simulateIncomingMessage('alice@s.whatsapp.net', 'hi', { pushName: 'Alice' })
		expect(returned.pushName).toBe('Alice')
	})

	it('accepts a full message-content object unchanged (no envelope added)', () => {
		const c = client()
		const returned = c.simulateIncomingMessage('alice@s.whatsapp.net', {
			extendedTextMessage: { text: 'hi' },
		})
		expect(returned.message).toEqual({ extendedTextMessage: { text: 'hi' } })
	})

	it('refuses a group jid, same restriction the ported mod feature enforces', () => {
		const c = client()
		expect(() => c.simulateIncomingMessage('120363000000000001@g.us', 'hi')).toThrow(
			/not for groups/,
		)
	})

	it('reads back as fromMe: false through serialize() - the entire trick needs nothing more', () => {
		const c = client()
		const raw = c.simulateIncomingMessage('alice@s.whatsapp.net', 'pretend this is from alice')
		const m = serialize(c, raw)
		expect(m.fromMe).toBe(false)
		expect(m.chat).toBe('alice@s.whatsapp.net')
		expect(m.text).toBe('pretend this is from alice')
	})
})

describe('simulateIncomingMessage receipts', () => {
	it('builds a delivery receipt (no type) then a read receipt (type + t) to the sender', () => {
		const [delivered, read, ...rest] = simulatedReceipts(
			'4915600000000@s.whatsapp.net',
			'ABCDEF0123456789ABCDEF0123456789',
			1700000000,
		)
		expect(rest).toEqual([])
		// Delivery: the plain double-tick ack, carries neither `type` nor a read timestamp.
		expect(delivered).toEqual({
			tag: 'receipt',
			attrs: { id: 'ABCDEF0123456789ABCDEF0123456789', to: '4915600000000@s.whatsapp.net' },
		})
		// Read: blue ticks, stamped with the read time.
		expect(read).toEqual({
			tag: 'receipt',
			attrs: {
				id: 'ABCDEF0123456789ABCDEF0123456789',
				to: '4915600000000@s.whatsapp.net',
				t: '1700000000',
				type: 'read',
			},
		})
	})

	it('sends the receipts for the id and sender of the message it returns', () => {
		const c = client()
		const send = vi.spyOn(c, 'sendSimulatedReceipts').mockResolvedValue(undefined)
		const returned = c.simulateIncomingMessage('4915600000000@s.whatsapp.net', 'hi')
		expect(send).toHaveBeenCalledTimes(1)
		expect(send).toHaveBeenCalledWith('4915600000000@s.whatsapp.net', returned.id)
	})

	it('reports a failed receipt send instead of throwing', async () => {
		const events: Array<[string, unknown]> = []
		const logger = { event: (k: string, d?: unknown) => events.push([k, d]) } as unknown as ProtocolLogger
		dir = mkdtempSync(join(tmpdir(), 'velowa-simulate-'))
		const c = new Client({ authDir: dir, logger })
		vi.spyOn(c, 'sendSimulatedReceipts').mockRejectedValue(new Error('boom'))
		c.simulateIncomingMessage('4915600000000@s.whatsapp.net', 'hi')
		await vi.waitFor(() => expect(events.some(([k]) => k === 'simulate.receipt-failed')).toBe(true))
	})

	it('still returns and emits the message when no connection can carry the receipts', async () => {
		const events: Array<[string, unknown]> = []
		const logger = { event: (k: string, d?: unknown) => events.push([k, d]) } as unknown as ProtocolLogger
		dir = mkdtempSync(join(tmpdir(), 'velowa-simulate-'))
		const c = new Client({ authDir: dir, logger })
		const seen: DecodedMessage[] = []
		c.on('message', (m) => seen.push(m))
		const returned = c.simulateIncomingMessage('4915600000000@s.whatsapp.net', 'hi')
		expect(seen).toEqual([returned])
		// The receipts are fired detached: an unconnected client reports the failure instead of throwing.
		await vi.waitFor(() => expect(events.some(([k]) => k === 'simulate.receipt-failed')).toBe(true))
	})
})
