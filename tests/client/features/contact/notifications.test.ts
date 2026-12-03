import { describe, expect, it } from 'vitest'
import type { BinaryNode } from '../../../../src/codec/index.js'
import {
	parseBlocklistNotification,
	parseBusinessNotification,
	parseContactsNotification,
	parseDevicesNotification,
	parseDisappearingModeNotification,
	parsePictureNotification,
	parseStatusNotification,
} from '../../../../src/client/features/contact/notifications.js'

const node = (
	tag: string,
	attrs: Record<string, string> = {},
	content?: BinaryNode[] | string | Uint8Array,
) => ({ tag, attrs, ...(content !== undefined && { content }) }) as BinaryNode

describe('parsePictureNotification', () => {
	it('parses a set (update)', () => {
		expect(
			parsePictureNotification(
				node('notification', { from: 'a@s.whatsapp.net', t: '1700000000' }, [
					node('set', { jid: 'a@s.whatsapp.net', author: 'a@s.whatsapp.net', id: 'P1' }),
				]),
			),
		).toEqual({
			jid: 'a@s.whatsapp.net',
			author: 'a@s.whatsapp.net',
			removed: false,
			pictureId: 'P1',
			timestamp: 1700000000,
		})
	})

	it('parses a delete, and a bare notification as a removal too', () => {
		expect(
			parsePictureNotification(
				node('notification', { from: 'a@s.whatsapp.net' }, [
					node('delete', { jid: 'a@s.whatsapp.net' }),
				]),
			),
		).toMatchObject({ jid: 'a@s.whatsapp.net', removed: true })
		expect(parsePictureNotification(node('notification', { from: 'a@s.whatsapp.net' }))).toEqual({
			jid: 'a@s.whatsapp.net',
			removed: true,
		})
	})

	it('requires from', () => {
		expect(parsePictureNotification(node('notification', {}))).toBeUndefined()
	})
})

describe('parseStatusNotification', () => {
	it('parses the new About text', () => {
		expect(
			parseStatusNotification(
				node('notification', { from: 'a@s.whatsapp.net', t: '5' }, [node('set', {}, 'hi there')]),
			),
		).toEqual({ jid: 'a@s.whatsapp.net', status: 'hi there', timestamp: 5 })
	})

	it('requires a <set> child', () => {
		expect(
			parseStatusNotification(node('notification', { from: 'a@s.whatsapp.net' })),
		).toBeUndefined()
	})
})

describe('parseDisappearingModeNotification', () => {
	it('parses duration and the required timestamp', () => {
		expect(
			parseDisappearingModeNotification(
				node('notification', { from: 'a@s.whatsapp.net' }, [
					node('disappearing_mode', { duration: '604800', t: '100' }),
				]),
			),
		).toEqual({ jid: 'a@s.whatsapp.net', duration: 604800, settingTimestamp: 100 })
	})

	it('requires the timestamp attribute (defaults duration to 0 only)', () => {
		expect(
			parseDisappearingModeNotification(
				node('notification', { from: 'a@s.whatsapp.net' }, [node('disappearing_mode', {})]),
			),
		).toBeUndefined()
	})
})

describe('parseContactsNotification', () => {
	it('parses update, modify and sync actions', () => {
		expect(
			parseContactsNotification(
				node('notification', { t: '1' }, [node('update', { jid: 'a@s.whatsapp.net' })]),
			),
		).toEqual({ action: 'update', jid: 'a@s.whatsapp.net', timestamp: 1 })
		expect(
			parseContactsNotification(
				node('notification', {}, [
					node('modify', {
						old: 'a@s.whatsapp.net',
						new: 'b@s.whatsapp.net',
						old_lid: '1@lid',
						new_lid: '2@lid',
					}),
				]),
			),
		).toEqual({
			action: 'number-changed',
			oldJid: 'a@s.whatsapp.net',
			newJid: 'b@s.whatsapp.net',
			oldLid: '1@lid',
			newLid: '2@lid',
		})
		expect(
			parseContactsNotification(node('notification', {}, [node('sync', { after: '42' })])),
		).toEqual({
			action: 'sync-requested',
			after: 42,
		})
	})

	it('ignores add/remove housekeeping and an empty notification', () => {
		expect(parseContactsNotification(node('notification', {}, [node('add', {})]))).toBeUndefined()
		expect(parseContactsNotification(node('notification', {}))).toBeUndefined()
	})
})

describe('parseBlocklistNotification', () => {
	it('parses the action/dhash and each changed jid', () => {
		expect(
			parseBlocklistNotification(
				node('blocklist', { action: 'modify', dhash: 'abc', prev_dhash: 'xyz' }, [
					node('item', { jid: 'a@s.whatsapp.net', action: 'block' }),
					node('item', { jid: 'b@s.whatsapp.net', action: 'unblock' }),
				]),
			),
		).toEqual({
			action: 'modify',
			dhash: 'abc',
			prevDhash: 'xyz',
			changes: [
				{ jid: 'a@s.whatsapp.net', action: 'block' },
				{ jid: 'b@s.whatsapp.net', action: 'unblock' },
			],
		})
	})

	it('drops a change with no jid and tolerates no attrs/children at all', () => {
		expect(
			parseBlocklistNotification(node('blocklist', {}, [node('item', { action: 'block' })])),
		).toEqual({ changes: [] })
		expect(parseBlocklistNotification(node('blocklist', {}))).toEqual({ changes: [] })
	})

	it('drops a change whose jid does not decode as a real jid', () => {
		expect(
			parseBlocklistNotification(
				node('blocklist', {}, [node('item', { jid: 'not a jid', action: 'block' })]),
			),
		).toEqual({ changes: [] })
	})
})

describe('parseDevicesNotification', () => {
	// The <devices> child of an account_sync push.
	it('parses our own device list from an account_sync devices child', () => {
		expect(
			parseDevicesNotification(
				node('notification', { from: '111111111111@lid', type: 'account_sync', t: '1700000000' }, [
					node('devices', { dhash: '2:fakehash' }, [
						node('device', { jid: '111111111111@lid' }),
						node('device', { jid: '111111111111:37@lid', 'key-index': '5' }),
						node('device', { jid: '111111111111:41@lid', 'key-index': '9' }),
					]),
				]),
			),
		).toEqual({
			jid: '111111111111@lid',
			dhash: '2:fakehash',
			devices: [
				{ jid: '111111111111@lid' },
				{ jid: '111111111111:37@lid', keyIndex: 5 },
				{ jid: '111111111111:41@lid', keyIndex: 9 },
			],
			timestamp: 1700000000,
		})
	})

	it('accepts a bare <devices> node and drops malformed device jids', () => {
		expect(
			parseDevicesNotification(
				node('devices', { dhash: 'h1' }, [
					node('device', { jid: 'x@lid' }),
					node('device', {}),
					node('device', { jid: 'not a jid' }),
				]),
			),
		).toEqual({ jid: 'x@lid', dhash: 'h1', devices: [{ jid: 'x@lid' }] })
	})

	it('returns undefined when there is no devices node', () => {
		expect(parseDevicesNotification(node('notification', { type: 'account_sync' }))).toBeUndefined()
	})
})

describe('parseBusinessNotification', () => {
	// The <verified_name> child of a business push.
	it('parses a business verified_name change', () => {
		expect(
			parseBusinessNotification(
				node('notification', { from: '222222222222@lid', type: 'business', t: '1700000100' }, [
					node('verified_name', {
						verified_level: 'unknown',
						serial: '1555550100',
						jid: '222222222222@lid',
						v: '1',
					}),
				]),
			),
		).toEqual({
			jid: '222222222222@lid',
			verifiedLevel: 'unknown',
			serial: '1555550100',
			timestamp: 1700000100,
		})
	})

	it('falls back to the notification from when the child has no jid', () => {
		expect(
			parseBusinessNotification(node('notification', { from: 'b@lid', type: 'business' })),
		).toEqual({ jid: 'b@lid' })
	})
})
