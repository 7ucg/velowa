// velowa (https://github.com/7ucg/velowa) (c) 2026 Baron. Copying any part of this file, however small, requires credit: see LICENSE.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { jidDecode } from '../jid.js'

/**
 * Phone number <-> LID mapping. WhatsApp is moving accounts to LIDs: an account's devices keep their Signal
 * sessions under the LID address, so a message for a phone-number JID must be encrypted for (and decrypted
 * from) the LID address once that mapping is known. The stanza keeps the JID the server gave us; only the
 * Signal address changes (`resolve`).
 */
export class LidMap {
	readonly #pnToLid = new Map<string, string>()
	readonly #lidToPn = new Map<string, string>()

	constructor(private readonly path?: string) {
		if (path && existsSync(path)) {
			for (const [pn, lid] of Object.entries(
				JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>,
			)) {
				this.#pnToLid.set(pn, lid)
				this.#lidToPn.set(lid, pn)
			}
		}
	}

	/** Remember that these two JIDs (any device) are the same account. Returns true when it was new. */
	set(a: string, b: string): boolean {
		if (!this.#learn(a, b)) return false
		this.#save()
		return true
	}

	/**
	 * Learn many pairs at once and persist once. The primary pushes one pair per contact, and the map file is
	 * rewritten whole, so saving per pair would make a push of n contacts cost O(n^2) blocking disk I/O.
	 * Returns how many pairs were new.
	 */
	setMany(pairs: Iterable<readonly [string, string]>): number {
		let learned = 0
		for (const [a, b] of pairs) if (this.#learn(a, b)) learned++
		if (learned) this.#save()
		return learned
	}

	/** Update the in-memory maps only; the caller saves. */
	#learn(a: string, b: string): boolean {
		let pn: string
		let lid: string
		try {
			const da = jidDecode(a)
			const db = jidDecode(b)
			if (da.server === 'lid' && db.server === 's.whatsapp.net') [lid, pn] = [da.user, db.user]
			else if (db.server === 'lid' && da.server === 's.whatsapp.net') [lid, pn] = [db.user, da.user]
			else return false
		} catch {
			return false
		}
		if (!pn || !lid || this.#pnToLid.get(pn) === lid) return false
		this.#pnToLid.set(pn, lid)
		this.#lidToPn.set(lid, pn)
		return true
	}

	lidUser(pnUser: string): string | undefined {
		return this.#pnToLid.get(pnUser)
	}

	pnUser(lidUser: string): string | undefined {
		return this.#lidToPn.get(lidUser)
	}

	/** The JID whose Signal address to use: the LID form for a phone-number JID with a known mapping, else the input. */
	resolve(jid: string): string {
		let d
		try {
			d = jidDecode(jid)
		} catch {
			return jid
		}
		if (d.server !== 's.whatsapp.net') return jid
		const lid = this.#pnToLid.get(d.user)
		if (!lid) return jid
		return d.device ? `${lid}:${d.device}@lid` : `${lid}@lid`
	}

	/**
	 * The other addressing form of a bare (device-less) user JID - the LID for a phone number we know the
	 * mapping for, or the phone number for a LID we know it for - or `undefined` when no mapping is known
	 * yet, or `jid` isn't one of those two servers. Used to retry a secret-encrypted add-on (a poll vote, a
	 * comment, a reaction, an RSVP) under the alternate namespace when the sender addressed it differently
	 * than we did: the HKDF/HMAC info that keys these is the exact JID string, so PN and LID never decrypt
	 * each other's.
	 */
	swap(jid: string): string | undefined {
		let d
		try {
			d = jidDecode(jid)
		} catch {
			return undefined
		}
		if (d.server === 's.whatsapp.net') {
			const lid = this.#pnToLid.get(d.user)
			return lid ? `${lid}@lid` : undefined
		}
		if (d.server === 'lid') {
			const pn = this.#lidToPn.get(d.user)
			return pn ? `${pn}@s.whatsapp.net` : undefined
		}
		return undefined
	}

	#save(): void {
		if (!this.path) return
		mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
		writeFileSync(`${this.path}.tmp`, JSON.stringify(Object.fromEntries(this.#pnToLid)), {
			mode: 0o600,
		})
		renameSync(`${this.path}.tmp`, this.path)
	}
}
