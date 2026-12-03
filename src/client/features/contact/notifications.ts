// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import type { BinaryNode } from '../../../codec/index.js'
import { jidDecode } from '../../../jid.js'

const kids = (n: BinaryNode, tag?: string): BinaryNode[] =>
	Array.isArray(n.content) ? n.content.filter((c) => !tag || c.tag === tag) : []

const textOf = (n: BinaryNode | undefined): string | undefined => {
	if (typeof n?.content === 'string') return n.content
	if (n?.content instanceof Uint8Array) return Buffer.from(n.content).toString('utf8')
	return undefined
}

export interface PictureUpdate {
	jid: string
	author?: string
	removed: boolean
	pictureId?: string
	timestamp?: number
}

/**
 * `<notification type="picture">`: a contact's profile photo changed, or was removed (a `<delete>` child,
 * or none at all).
 */
export function parsePictureNotification(node: BinaryNode): PictureUpdate | undefined {
	const from = node.attrs['from']
	if (!from) return undefined
	const timestamp = node.attrs['t'] ? Number(node.attrs['t']) : undefined
	const set = kids(node, 'set')[0]
	if (set) {
		return {
			jid: set.attrs['jid'] ?? from,
			...(set.attrs['author'] && { author: set.attrs['author'] }),
			removed: false,
			...(set.attrs['id'] && { pictureId: set.attrs['id'] }),
			...(timestamp !== undefined && { timestamp }),
		}
	}
	const del = kids(node, 'delete')[0]
	if (del) {
		return {
			jid: del.attrs['jid'] ?? from,
			...(del.attrs['author'] && { author: del.attrs['author'] }),
			removed: true,
			...(timestamp !== undefined && { timestamp }),
		}
	}
	// A bare notification (no <set>/<delete> child at all) is WhatsApp's own deletion signal.
	if (kids(node).length === 0)
		return { jid: from, removed: true, ...(timestamp !== undefined && { timestamp }) }
	return undefined
}

export interface AboutUpdate {
	jid: string
	status: string
	timestamp?: number
}

/** `<notification type="status">`: a contact's About/status text changed. */
export function parseStatusNotification(node: BinaryNode): AboutUpdate | undefined {
	const from = node.attrs['from']
	const set = kids(node, 'set')[0]
	if (!from || !set) return undefined
	return {
		jid: from,
		status: textOf(set) ?? '',
		...(node.attrs['t'] && { timestamp: Number(node.attrs['t']) }),
	}
}

export interface DisappearingModeChanged {
	jid: string
	duration: number
	settingTimestamp: number
}

/** `<notification type="disappearing_mode">`: a contact changed their default disappearing-message timer. */
export function parseDisappearingModeNotification(
	node: BinaryNode,
): DisappearingModeChanged | undefined {
	const from = node.attrs['from']
	const dm = kids(node, 'disappearing_mode')[0]
	if (!from || !dm?.attrs['t']) return undefined
	return {
		jid: from,
		duration: Number(dm.attrs['duration'] ?? 0),
		settingTimestamp: Number(dm.attrs['t']),
	}
}

export interface BlocklistChange {
	/** The kind of change the server reports (e.g. `modify`), when it says one. */
	action?: string
	dhash?: string
	prevDhash?: string
	changes: { jid: string; action: string }[]
}

/** The `<blocklist>` child of `<notification type="account_sync">`: our own blocklist changed
 * (from another linked device, or a server-side migration) - distinct from a top-level blocklist
 * fetch, this is the only way a live change to it is ever pushed. */
export function parseBlocklistNotification(node: BinaryNode): BlocklistChange {
	return {
		...(node.attrs['action'] && { action: node.attrs['action'] }),
		...(node.attrs['dhash'] && { dhash: node.attrs['dhash'] }),
		...(node.attrs['prev_dhash'] && { prevDhash: node.attrs['prev_dhash'] }),
		changes: kids(node)
			.map((c) => ({ jid: c.attrs['jid'] ?? '', action: c.attrs['action'] ?? '' }))
			.filter((c) => {
				if (!c.jid) return false
				try {
					jidDecode(c.jid)
					return true
				} catch {
					return false
				}
			}),
	}
}

export interface DeviceListUpdate {
	/** Whose device list this is: our own account (the `<devices>` child of `account_sync`) or a contact
	 * (a top-level `<notification type="devices">`). */
	jid: string
	/** The server's hash of the device set; a change to it is what signals the list moved. */
	dhash?: string
	/** Every device currently on the account: the bare JID is the primary, each companion carries its
	 * key index. A companion appearing or vanishing here is how a link / unlink is learned. */
	devices: { jid: string; keyIndex?: number }[]
	timestamp?: number
}

/**
 * The `<devices>` child of `<notification type="account_sync">` (our own linked devices) or a top-level
 * `<notification type="devices">` (a contact's devices). Pushed whenever a device is linked or removed, so
 * it is the live signal behind a companion being added or logged out. Pass either the notification (its
 * `<devices>` child is found) or a bare `<devices>` node.
 */
export function parseDevicesNotification(node: BinaryNode): DeviceListUpdate | undefined {
	const dev = node.tag === 'devices' ? node : kids(node, 'devices')[0]
	if (!dev) return undefined
	const devices = kids(dev, 'device')
		.map((d) => ({
			jid: d.attrs['jid'] ?? '',
			...(d.attrs['key-index'] && { keyIndex: Number(d.attrs['key-index']) }),
		}))
		.filter((d) => {
			if (!d.jid) return false
			try {
				jidDecode(d.jid)
				return true
			} catch {
				return false
			}
		})
	if (!devices.length && !dev.attrs['dhash']) return undefined
	return {
		jid: node.attrs['from'] ?? devices[0]?.jid ?? '',
		...(dev.attrs['dhash'] && { dhash: dev.attrs['dhash'] }),
		devices,
		...(node.attrs['t'] && { timestamp: Number(node.attrs['t']) }),
	}
}

export interface BusinessVerifiedName {
	jid: string
	/** The server's trust level for the name (`unknown`, `low`, `high`, …). */
	verifiedLevel?: string
	/** The certificate serial, stable per business, so a change means the verified name was re-issued. */
	serial?: string
	timestamp?: number
}

/**
 * `<notification type="business">`: a business contact's verified name changed. The `<verified_name>`
 * child's content is a signed certificate protobuf; the attributes (jid, level, serial) are what a host
 * acts on, so this surfaces those without decoding the blob.
 */
export function parseBusinessNotification(node: BinaryNode): BusinessVerifiedName | undefined {
	const vn = kids(node, 'verified_name')[0]
	const jid = vn?.attrs['jid'] ?? node.attrs['from']
	if (!jid) return undefined
	return {
		jid,
		...(vn?.attrs['verified_level'] && { verifiedLevel: vn.attrs['verified_level'] }),
		...(vn?.attrs['serial'] && { serial: vn.attrs['serial'] }),
		...(node.attrs['t'] && { timestamp: Number(node.attrs['t']) }),
	}
}

export type ContactChange =
	| { action: 'update'; jid: string; timestamp?: number }
	| {
			action: 'number-changed'
			oldJid: string
			newJid: string
			oldLid?: string
			newLid?: string
			timestamp?: number
	  }
	| { action: 'sync-requested'; after?: number; timestamp?: number }

/**
 * `<notification type="contacts">`: a contact's profile changed (`<update jid>`), their phone number
 * changed (`<modify old new old_lid new_lid>`), or the server asks for a full re-sync (`<sync after>`).
 * `<add>`/`<remove>` roster housekeeping carries nothing worth surfacing.
 */
export function parseContactsNotification(node: BinaryNode): ContactChange | undefined {
	const child = kids(node)[0]
	if (!child) return undefined
	const timestamp = node.attrs['t'] ? Number(node.attrs['t']) : undefined
	if (child.tag === 'update') {
		const jid = child.attrs['jid']
		if (!jid) return undefined
		return { action: 'update', jid, ...(timestamp !== undefined && { timestamp }) }
	}
	if (child.tag === 'modify') {
		const oldJid = child.attrs['old']
		const newJid = child.attrs['new']
		if (!oldJid || !newJid) return undefined
		return {
			action: 'number-changed',
			oldJid,
			newJid,
			...(child.attrs['old_lid'] && { oldLid: child.attrs['old_lid'] }),
			...(child.attrs['new_lid'] && { newLid: child.attrs['new_lid'] }),
			...(timestamp !== undefined && { timestamp }),
		}
	}
	if (child.tag === 'sync') {
		return {
			action: 'sync-requested',
			...(child.attrs['after'] && { after: Number(child.attrs['after']) }),
			...(timestamp !== undefined && { timestamp }),
		}
	}
	return undefined
}
