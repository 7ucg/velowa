import { describe, expect, it } from 'vitest'
import {
	SEND_TYPE_WRAPPERS,
	audioStickerSound,
	eventKind,
	getContentType,
	isAudioSticker,
	isLottieSticker,
	messageText,
	normalizeMessageContent,
	stickerReactionParentKey,
	unwrapForSend,
} from '../../../../src/client/features/message/content-type.js'

describe('audio sticker + sticker reaction (real wire shapes)', () => {
	// An audio sticker: a stickerMessage carrying the sound as its nested audioMessage.
	const audioSticker = {
		audioStickerMessage: {
			message: {
				stickerMessage: {
					url: 'https://mmg/enc',
					mediaKey: 'k',
					mimetype: 'image/webp',
					isAnimated: true,
					emojis: '🔊',
					audioMessage: {
						url: 'https://mmg/audio.enc',
						mimetype: 'audio/ogg; codecs=opus',
						seconds: 9,
					},
				},
			},
		},
	}
	// A sticker reaction: associatedChildMessage + messageContextInfo.messageAssociation.
	const stickerReaction = {
		messageContextInfo: {
			messageAssociation: {
				associationType: 'STICKER_ANNOTATION',
				parentMessageKey: { remoteJid: '123@g.us', fromMe: true, id: 'ABCD' },
			},
		},
		associatedChildMessage: {
			message: { stickerMessage: { url: 'https://mmg/enc', mediaKey: 'k' } },
		},
	}

	it('recognises the audio sticker and exposes its sound for download', () => {
		expect(isAudioSticker(audioSticker)).toBe(true)
		const sound = audioStickerSound(audioSticker)
		expect(sound?.audioMessage).toMatchObject({ mimetype: 'audio/ogg; codecs=opus', seconds: 9 })
		expect(audioStickerSound({ stickerMessage: { url: 'x' } })).toBeUndefined()
	})

	it('reads the parent key of a sticker reaction', () => {
		expect(stickerReactionParentKey(stickerReaction)).toEqual({
			remoteJid: '123@g.us',
			fromMe: true,
			id: 'ABCD',
		})
		expect(stickerReactionParentKey({ conversation: 'x' })).toBeUndefined()
		// the sticker itself normalizes out of the associatedChildMessage wrapper for download
		expect(normalizeMessageContent(stickerReaction)).toMatchObject({
			stickerMessage: { mediaKey: 'k' },
		})
	})
})

describe('sticker-wrapper detection', () => {
	it('recognises audio and lottie stickers, incl. under an outer wrapper', () => {
		expect(
			isAudioSticker({ audioStickerMessage: { message: { stickerMessage: { url: 'x' } } } }),
		).toBe(true)
		expect(
			isLottieSticker({ lottieStickerMessage: { message: { stickerMessage: { url: 'x' } } } }),
		).toBe(true)
		// nested under an ephemeral wrapper still counts
		expect(
			isAudioSticker({
				ephemeralMessage: { message: { audioStickerMessage: { message: { stickerMessage: {} } } } },
			}),
		).toBe(true)
		expect(isAudioSticker({ stickerMessage: { url: 'x' } })).toBe(false)
		expect(isLottieSticker({ audioStickerMessage: { message: { stickerMessage: {} } } })).toBe(
			false,
		)
		expect(isAudioSticker(undefined)).toBe(false)
	})
})

describe('normalizeMessageContent', () => {
	it('unwraps ephemeral/view-once/edited/document-with-caption as before', () => {
		expect(
			normalizeMessageContent({ ephemeralMessage: { message: { conversation: 'hi' } } }),
		).toEqual({ conversation: 'hi' })
		expect(normalizeMessageContent(undefined)).toBeUndefined()
	})

	it('unwraps the newer FutureProofMessage wrapper types (spoiler, group-mentioned, stickers, ...)', () => {
		expect(
			normalizeMessageContent({
				spoilerMessage: { message: { extendedTextMessage: { text: 'surprise' } } },
			}),
		).toEqual({ extendedTextMessage: { text: 'surprise' } })
		expect(
			normalizeMessageContent({
				groupMentionedMessage: { message: { conversation: 'hey all' } },
			}),
		).toEqual({ conversation: 'hey all' })
		expect(
			normalizeMessageContent({
				lottieStickerMessage: { message: { stickerMessage: { url: 'x' } } },
			}),
		).toEqual({ stickerMessage: { url: 'x' } })
		expect(
			normalizeMessageContent({
				audioStickerMessage: { message: { stickerMessage: { url: 'y' } } },
			}),
		).toEqual({ stickerMessage: { url: 'y' } })
		expect(
			normalizeMessageContent({
				newsletterAdminProfileStatusMessage: { message: { conversation: 'status' } },
			}),
		).toEqual({ conversation: 'status' })
	})

	it('unwraps nested combinations, e.g. an edited spoiler', () => {
		expect(
			normalizeMessageContent({
				editedMessage: { message: { spoilerMessage: { message: { conversation: 'edited' } } } },
			}),
		).toEqual({ conversation: 'edited' })
	})
})

describe('getContentType / messageText with the newer wrappers', () => {
	it('finds the real type and text through a spoiler wrapper', () => {
		const content = normalizeMessageContent({
			spoilerMessage: { message: { extendedTextMessage: { text: 'surprise' } } },
		})
		expect(getContentType(content)).toBe('extendedTextMessage')
		expect(
			messageText({ spoilerMessage: { message: { extendedTextMessage: { text: 'surprise' } } } }),
		).toBe('surprise')
	})
})

describe('unwrapForSend', () => {
	const image = { imageMessage: { mimetype: 'image/jpeg' } }

	it('looks through every send-side wrapper, nested, to the real content', () => {
		for (const key of SEND_TYPE_WRAPPERS) {
			expect(unwrapForSend({ [key]: { message: image } })).toBe(image)
		}
		const nested = { ephemeralMessage: { message: { viewOnceMessageV2: { message: image } } } }
		expect(unwrapForSend(nested)).toBe(image)
	})

	it('stops at five levels', () => {
		let m: Record<string, unknown> = image
		for (let i = 0; i < 6; i++) m = { ephemeralMessage: { message: m } }
		const out = unwrapForSend(m)
		expect(out).toHaveProperty('ephemeralMessage')
		expect(out).not.toBe(image)
	})

	it('leaves the wrappers a send must keep as they are', () => {
		for (const key of [
			'groupStatusMessage',
			'groupStatusMessageV2',
			'groupStatusMentionMessage',
			'deviceSentMessage',
			'pollCreationOptionImageMessage',
		]) {
			const m = { [key]: { message: image } }
			expect(unwrapForSend(m)).toBe(m)
		}
	})

	it('returns undefined for nothing, and the message itself when it is not wrapped', () => {
		expect(unwrapForSend(null)).toBeUndefined()
		expect(unwrapForSend(undefined)).toBeUndefined()
		expect(unwrapForSend(image)).toBe(image)
	})
})

describe('eventKind', () => {
	const card = { eventMessage: { name: 'Party' } }

	it('is "creation" for an event card, bare or wrapped', () => {
		expect(eventKind(card)).toBe('creation')
		expect(eventKind({ viewOnceMessage: { message: card } })).toBe('creation')
		expect(eventKind({ viewOnceMessageV2: { message: card } })).toBe('creation')
		expect(eventKind({ viewOnceMessageV2Extension: { message: card } })).toBe('creation')
		expect(eventKind({ ephemeralMessage: { message: card } })).toBe('creation')
	})

	it('is "edit" for an EVENT_EDIT envelope, by name or by wire number', () => {
		expect(eventKind({ secretEncryptedMessage: { secretEncType: 'EVENT_EDIT' } })).toBe('edit')
		expect(eventKind({ secretEncryptedMessage: { secretEncType: 1 } })).toBe('edit')
	})

	it('is undefined for everything else', () => {
		expect(eventKind(null)).toBeUndefined()
		expect(eventKind({ conversation: 'hi' })).toBeUndefined()
		expect(eventKind({ secretEncryptedMessage: { secretEncType: 'MESSAGE_EDIT' } })).toBeUndefined()
		expect(eventKind({ secretEncryptedMessage: { secretEncType: 'POLL_EDIT' } })).toBeUndefined()
		expect(eventKind({ encEventResponseMessage: {} })).toBeUndefined()
	})
})
