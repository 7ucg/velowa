# Changelog

## Unreleased

## 1.6.0 - 2026-12-03
- Added: `client.requestFullHistorySync({ fromTimestamp?, durationDays?, requestId? })` - ask the primary phone
  for a full history sync on demand, optionally bounded to a time window (the window is only sent when a bound
  is set). Resolves with the request id, which is also the peer stanza id. The new `history.full-sync-response`
  event carries the phone's answer code (`REQUEST_SUCCESS`, `DECLINED_SHARING_HISTORY`, ...); the history itself
  still arrives as `history` chunks. Only answers from our own primary phone (device 0) are accepted, and
  peer-data answers are now routed by the request type they echo (placeholder-resend answers behave as before).
  `sendPeerMessage` accepts an optional stanza id, and the announced history-sync capabilities are built in one
  shared place (`historySyncConfigOf`), so pairing and the on-demand request carry identical flags.
- Added: receiving group history - a `messageHistoryBundle` a member shares after adding us is downloaded,
  decrypted and validated, and delivered as the new `history.group` event (`{ group, sender, bundleId, metadata,
  messages, associated, comments, pinned, skipped }`); nothing is stored for you. The sender must be a group
  member (and, unless the group lets every member share, an admin), the bundle must be addressed to us, and
  every message is checked (group and id shape, time window, counts, no protocol or nested-bundle content,
  comments and associated children need their parent); a message that fails is listed in `skipped` and the
  rest still arrive. `key.fromMe` is always rewritten to false. A bundle is vouched for by its sender, not
  authenticated: every message carries `attestedBy` (the bundle sender) and `authorIsMember` (whether the named
  author is a current member; former members are kept but flagged), so never show the author as verified. `client.readGroupHistory(msg)` does the same on
  demand and rejects with a `GroupHistoryRejectedError` (`reason`: `not_a_receiver`, `sender_not_member`,
  `sender_not_allowed`, `bad_hash`, `download_failed`, ...). Only the receive side exists; sending a bundle is
  not built.
- Added: `GroupMetadata.shareHistoryMode` (who may share the group's history with new members, as announced in
  the group info), `GroupMetadata.historyEnabled` (the group's `<group_history/>` flag) and
  `client.setGroupHistoryEnabled(jid, enabled)` (the `group_history_toggle` app-state action).
- Changed: `groups.create` now states `member_share_group_history_mode` (default `all_member_share`, like the
  app) instead of leaving it to the server; `communities.createGroup` does the same for a community sub-group,
  while the community parent's own create stanza stays without it. Both take it as an optional last argument.
- Fixed: a request still waiting for the server when the socket closes (an iq such as an app-state patch, a
  message ack, a call ack) now rejects immediately with the typed, exported `ConnectionClosedError` instead of
  waiting out the 20 s timeout. The outcome is unknown (the server may have applied it), so re-read state before
  retrying a write.
- Fixed: a failed app-state push because of a closed connection leaves the collection state untouched, and a
  late app-state key request from a previous connection is no longer sent on the new one.
- Added: phone-number to LID pairs are learned from the primary phone's LID migration mapping sync push (own
  primary device only, bounded to 8 MiB / 100,000 mappings, `latestLid` with `assignedLid` as fallback); the
  LID map persists a whole push with one write (`setMany`).
- Fixed: undecryptable Meta AI (bot) replies are now acknowledged with a missing-message-secret nack (error 495),
  so the server stops redelivering them.
- Added: a Meta AI reply that cannot be opened (the secret of the message it answers is unknown, e.g. after a
  restart, or authentication fails) now emits `message.unavailable` with `reason: 'bot'` once per stanza instead
  of disappearing silently. Replies in Meta AI's hidden side chat are nacked with 495 and no longer logged as
  decrypt failures or surfaced as events.
- Fixed: wrapped messages (view-once v1/v2/v2-extension, ephemeral, document with caption, spoiler,
  group-mentioned, edited, question, lottie/audio sticker) are now classified by their inner content when choosing
  the stanza `type`, using the same wrapper set the receive side unwraps. A view-once or ephemeral image now
  leaves as `type="media"` instead of `type="text"`, on 1:1, group and split-group sends.
- Fixed: event cards sent through `sendEvent` (a bare top-level `eventMessage`; there is no view-once wrapper
  around it, contrary to what the 1.5.0 note says) now go out as `type="event"` with `<meta event_type="creation"/>`
  on the 1:1 and group paths. Before this they were sent as `type="text"` without the meta.
- Changed: an `EVENT_EDIT` secret-encrypted message now gets `type="event"`, `edit="1"` and a single
  `<meta event_type="edit"/>` from the sender itself, on the first send and on a retry resend; `editEvent` no
  longer builds that shape by hand. A retry resend of an event card or event edit now carries the event `<meta>`
  child like the first send (it carried none before).
- Fixed: a split group send (`sendSplitGroupMessage` / `.adminsplit`) no longer leaves a wrong "who has our sender
  key" record. The group's entries are cleared afterwards, so the next normal send hands the current key to every
  device again (members or admins could otherwise stay stuck on "waiting for this message").
- Fixed: the sender-key memory is written only after the server acked the message. A failed or timed-out group
  send no longer marks devices as having our key, so a retry still carries the key distribution.
- Fixed: a corrupt or legacy `sender-key-memory.json` no longer makes the client constructor throw. Malformed,
  legacy (`<group>#only0|...`) and old-key entries are dropped on load, and a failing save is logged instead of
  failing a delivered send.
- Fixed: a message to our own account addressed by LID is recognised as a self-chat (both the phone-number and the
  LID user are checked, as `mineOf` already did); a reply in the Message-Yourself chat found no "other" device and
  wrongly threw.
- Added: `Client.customChatList(id, name, extra?)` to create a custom chat list (filter pill), and exported
  `CHAT_LIST_TYPES`, `ChatListType` and `LabelEdit` from the package entry.
- Changed: `addLabel` now writes the whole label definition (color, predefinedId, deleted, orderIndex, isActive,
  type, isImmutable, muteEndTimeMs), validates id, name and list type (an unknown type throws instead of being
  silently dropped) and writes `predefinedId: 0` correctly. `predefinedId` is now typed as a number; the old
  string form is still accepted and converted, and `color` is optional. `deleted` is always sent (false by
  default).
- Added: a recoverable read model of custom chat labels: `getChatLabels()` returns the custom lists and the chats
  on them (persisted next to the `regular` app-state collection, so it survives restarts) with a `syncState` of
  `uninitialized`, `partial` or `synced`; `rebuildChatLabels()` downloads the collection again; the new
  `labels.update` event delivers the view when it changes. `labelChats(changes)` ties or unties several chats from
  labels in one app-state patch; two changes for the same chat and label are rejected before anything is sent.
- Fixed: app-state sync - a snapshot request answered with a non-zero collection version but no snapshot and no
  patches is retried instead of being taken as an empty collection, and a repeated collection in one reply is
  applied once.
- Fixed (security): app-state patches are now rejected (fatal for that collection) when they carry no keyId, no
  patchMac or no snapshotMac, or a wrong patchMac, for genesis and later patches alike. The check used to be
  skipped or tolerated for non-genesis patches. Needs the next wasm build to take effect.
- Added: `downloadMedia`/`mediaOf` know the group-history blob type (HKDF info `Group History`, a bare literal
  instead of the usual `WhatsApp <X> Keys`), and a message announcing the same sha256 as plaintext and ciphertext
  hash (an unencrypted blob) is now downloaded as unencrypted, verified by that hash, instead of failing on a
  `mediaKey` that cannot authenticate anything. Thumbnails get the same detection.
- Fixed: `updateMediaMessage` returned a message whose original `fileEncSha256` (which describes the expired
  upload) was still enforced on the re-uploaded bytes, so the download failed its ciphertext digest check. The
  returned media is now marked as re-uploaded: the digest check is skipped only when a 32-byte `fileSha256` is
  there to take over, and the media-key MAC still applies. `MediaRetryResult` also carries the notification's
  `messageSecret` when the phone populated it.
- Changed: `reportUser`/`reportGroup`/`reportChannel` evidence now has the shape a captured, server-accepted
  report has: the message's reporting tag goes under `<reporting><reporting_validation>` (`<reporting_tag id ts_s>`,
  plus `<reporting_content>` and the `<content_validation>` token and key when the sender's token is known),
  `<raw>` follows it, and the optional `localMessageType` is sent as `local_message_type`. The report-token key now
  derives from the real bytes of a base64-stored message secret and uses the chat as receiver. Every report
  carries a `wi_trace_id`, generated (16 random bytes, base64) when the caller gives none. The result also
  carries the server's raw `response` node. Added the full `spam_flow` catalogue (`REPORT_FLOW_SURFACES`,
  `ALL_REPORT_FLOWS`, 97 entry points; 19 are refused by the app's own check).
- Added: `devices.update` and `contact.business` events - a device linked to or removed from an account (our own,
  nested in `account_sync`, or a contact's, from a top-level `devices` notification; with the device list and
  `dhash`), and a business contact's verified name changing (jid, trust level, certificate serial).
- Changed: `simulateIncomingMessage` builds a realistic envelope: an uppercase-hex incoming id (not our own
  `3EB0...` send id), a `messageContextInfo` with `deviceListMetadata` and a `messageSecret`, an
  `extendedTextMessage` with `matchedText` for a line with a link, an optional `{ pushName }`, and it sends the
  delivery and then the read receipt for the fabricated id. The receipts are built by an exported `simulatedReceipts`
  helper covered by tests.
- Fixed (VoIP): video orientation from signaling is applied in the frame-info direction and a rotation carried by a
  picture's frame metadata is held for later pictures without it (a signaling change drops the stale one); H.264
  pictures sent after a marker on the same RTP timestamp are no longer read as stragglers of the finished picture
  and discarded, and the slices or fragments of a large, paced-out picture stay in one picture; a group call's
  Allocate carries no subscriptions, so a roster-only change or a PID change on unchanged credentials no longer
  re-sends it (the relay answered 452), while a new relay token still redials.
- Proto: refreshed `proto/WAProto.proto` to WhatsApp Web `2.3000.1057172481` from the official export, plus the
  `LIDMigrationMappingSyncPayload`/`LIDMigrationMapping` messages the LID migration sync above decodes.

## 1.5.0 - 2026-11-26
- Fixed (serious): `client.sendEvent()` sent an event card's creation as a plain `type="text"` message
  with no `<meta event_type="creation"/>` child - the server accepts it, but the WhatsApp app does not
  render it as an event at all. `messageType()` now recognizes an `eventMessage` (through its
  `viewOnceMessage` wrapper) and the stanza gets its `type="event"` plus the required `<meta>` child, for
  both 1:1 and group sends. Every event card velowa has ever sent was affected.
- Added: `GroupNotification.participantUsernames` - a participant's own username, keyed by jid, when the
  server includes it on the same `<participant>` child as the jid/phone number (distinct from
  `actorUsername`, which is only the one who made the change).
- Added: `client.editEvent(key, creator, options)` - edits an event card's details. The delivery stanza
  for this needs `type="event"`, `edit="1"` and a `<meta event_type="edit"/>` child; omitting any of
  them is accepted by the server but silently ignored by the WhatsApp app, so this builds that shape
  automatically instead of leaving it to the caller. Was entirely missing (no editEvent existed).
- Added: a LID-addressed DM now names the recipient's phone number (`peer_recipient_pn`) on the stanza
  when we know it - the same courtesy `noteLidFromAttrs` already relies on from the other direction, so
  the recipient's own devices can learn the pairing without a separate lookup. Never sent before.
- Added: `client.updateProfileStatus(text, { emoji?, ephemeralDurationSec? })` - the emoji/expiry newer
  clients show above the About text, via the account-gated `xwa2_update_text_status` mex mutation. The
  legacy `xmlns="status"` IQ (the one that actually updates the About text contacts see) always goes
  out regardless, so an account without that newer mutation still gets its text updated instead of
  silently keeping the old one.
- Proto: refreshed `proto/WAProto.proto` to WhatsApp Web `2.3000.1056008220` from the official export.
  `MessageContextInfo.lightE2Ee` was removed again (unused in velowa, like the `LIDMigrationMapping`
  removal earlier - checked this time before anything broke). The new `PrepareAddDevice`/`Epoch*`/
  `VirtualDeviceId`/`MembershipFormPublicKeys`/`EncryptedJoinRequestPayload` cluster is the same
  device-linking/epoch-rotation infrastructure already confirmed unused in both reference
  implementations' real code on an earlier pass - still not ported on purpose.
- Fixed: `extractMetaAiText` only read a rich response's `unifiedResponse.data` - the new
  `unifiedResponse.gzipData` (gzip-compressed, behind the same WhatsApp Web version's new
  `AI_MUSE_JARVIS_PAYLOAD_GZIP_ENABLED`/`..._ENVELOPE_GZIP_ENABLED` capability flags) fell through to
  "no text found" entirely. Now tries `data` then `gzipData` (gunzipped first) before giving up.
- Added: `GroupNotification.participantPhoneNumbers` and `HistoryChat.unreadReplyToMyMessageCount` - a
  group add/remove/promote/demote's `<participant>` child carries both the jid and the phone number of
  the same account, the normal way a LID<->phone-number pairing is learned for someone in a shared
  group; `client.on('group.update', ...)` now feeds any such pair into the LID map the same way
  `noteLidFromAttrs` already trusts stanza-attribute pairs. `unreadReplyToMyMessageCount` is a new
  field in a freshly re-synced WA Web proto export, a subset of `unreadCount` for unread messages that
  reply to one of our own.
- Fixed: `downloadMedia` kept trying the next candidate host after a ciphertext hash or MAC mismatch,
  downloading the whole file again per remaining host even though every host serves the same bytes and
  a mismatch there is never a per-host problem. `decryptMedia`'s three mismatch checks now throw a
  distinct `MediaVerificationError`, which stops the download immediately instead of being treated like
  any other failure worth trying elsewhere.
- Fixed: `normalizeMessageContent` only unwrapped `ephemeralMessage`/`viewOnceMessage*`/
  `documentWithCaptionMessage`/`editedMessage` - the ~20 other `FutureProofMessage`-shaped fields WA
  Web itself defines (`spoilerMessage`, `groupMentionedMessage`, `lottieStickerMessage`/
  `audioStickerMessage`, `statusMentionMessage`, `questionMessage`/`questionReplyMessage`,
  `botInvokeMessage`/`botForwardedMessage`, `newsletterAdminProfileMessage`/
  `newsletterAdminProfileStatusMessage`, `pollCreationOptionImageMessage`/`pollCreationMessageV4`,
  `eventCoverImage`, `groupStatusMessage`/`groupStatusMessageV2`/`groupStatusMentionMessage`,
  `statusAddYours`, `associatedChildMessage`, `limitSharingMessage`) were left wrapped - `getContentType`
  and `messageText` (and the bot message layer, which both build on) saw the wrapper's own field name
  instead of the real content, so e.g. a spoiler or a group-mention message's text never resolved.
- Fixed (security): `wacore-noise`'s Noise handshake state and `wacore-libsignal`'s ratchet `RootKey`/
  `ChainKey` held raw key material in plain `[u8; 32]` fields with no zeroization on drop - a key could
  linger in freed memory after use (readable via a core dump, swap, or a cold-boot style attack) long
  after the session that used it ended. Now zeroized on drop (and the Noise state's old salt/key are
  zeroized before being overwritten on every rekey, not just at the end of its lifetime); the
  intermediate HKDF output buffer in Noise's key derivation is wrapped so it zeroizes on scope exit too.
  `ChainKey` had to drop its `Copy` derive to add `Drop` (Rust disallows both together) - the three call
  sites that relied on the implicit copy now clone or borrow instead.
- Fixed: `OwnedNodeRef::slice_bytes` asserted that a slice's pointer falls within the node's backing
  buffer, which an empty slice does not reliably satisfy (its pointer can be a dangling sentinel,
  not necessarily inside the buffer) - a legitimate empty attribute/content value could panic. Now
  returns an empty `Bytes` for an empty slice before the pointer check runs.
- Added: `client.setChatWallpaper(jid, image, { dimLevel? })`, `client.setChatThemeColor(jid, { lightArgb, darkArgb?, doodle? })`,
  `client.setChatTheme(jid, colorSchemeId)` and `client.clearChatTheme(jid)` - set a chat's wallpaper or
  theme (group or 1:1) via a `CHAT_THEME_SETTING` protocol message. The wallpaper image is encrypted with
  WhatsApp's `WhatsApp Chat Wallpaper Keys` HKDF and uploaded on the `/mms/chat-wallpaper-image` path, exactly
  as the app does. The preset theme ids are exported as `CHAT_THEME_IDS`. All go out as a `media` stanza with
  the `chat_theme` mediatype. Was entirely missing.
- Added: `client.sendAudioSticker(jid, { sticker, audio }, { emojis?, seconds? })` and
  `client.sendLottieSticker(jid, image)` - an audio sticker is sent exactly the way WhatsApp does: a
  `stickerMessage` carrying the uploaded sound as its nested `audioMessage`, wrapped in `audioStickerMessage`.
  Receive helpers `isAudioSticker`, `isLottieSticker` and `audioStickerSound` (hands the nested sound to
  `downloadMedia`) are exported, and `mediaOf` now looks through FutureProofMessage wrappers so a received
  wrapped sticker downloads.
- Added: `client.stickerReact(jid, parentKey, sticker)` - react to a message with a sticker ("sticker
  annotation"): an `associatedChildMessage` tied to the message via `messageContextInfo.messageAssociation`
  (`STICKER_ANNOTATION`). `stickerReactionParentKey` reads the reacted message's key on the receive side.
- Added: every sticker method (`sendSticker`, `sendAudioSticker`, `sendLottieSticker`, `stickerReact`) now
  accepts any image or short animation (PNG, JPEG, GIF, MP4, ...), not only a ready-made WebP - it is converted
  to a 512x512 sticker WebP with `ffmpeg`. A source that is already WebP is sent untouched; `stickerConvert: false`
  skips conversion. The converter (`toStickerWebp`/`ensureStickerWebp`/`isWebp`) is exported and bounded (input
  cap, output cap, wall-clock timeout).
- Added: `client.sendSplitGroupMessage(jid, { message, selfMessage, sendToAdmins?, pmode2?, ptarget?, ... })` -
  send different content to a group's admins and non-admins in one call, with a sender-key reset and `skmsg`
  fan-out per audience. Each audience is remembered under its own message id so a non-admin can never be served
  the admin-only plaintext through the retry cache.
- Added: 1:1 DMs now also fan out to a recipient's hosted (Cloud-API, `:99@hosted` / `:99@hosted.lid`) device
  when they have one, for WhatsApp Business Coexistence. Best-effort - a hosted device that cannot be keyed is
  skipped, never failing the send; groups and calls still leave hosted devices out.
- Proto: refreshed `proto/WAProto.proto` to WhatsApp Web `2.3000.1056273360` (draft sync, bot-capability flags,
  the chat-theme/wallpaper messages, peer-device binding fields).

## 1.4.0 - 2026-11-16
- Added: `client.business.getOrderDetails(orderId, tokenBase64)` - the line items, price and catalog of
  an order message (the id and token both come off the `orderMessage` itself); was entirely missing.
- Added: `offline.preview`/`offline.completed` events - right after connecting, `<ib>` carries how many
  messages/notifications/receipts/app-data changes the server is about to redeliver from while we were
  offline (`offline_preview`), then a completion marker (`offline`) once caught up. Previously dropped
  silently (only the `<ib>`'s `dirty` child was read).
- Added: `self.picture`, `self.privacy` and `contact.blocklist` events - our own profile photo, privacy
  settings or blocklist changing from another linked device (or a server-side migration, for the
  blocklist) is only ever pushed nested inside a `<notification type="account_sync">`, never as its
  own top-level notification type; this was previously only visible as the raw, unparsed `notification`
  event. Guarded on the notification's `from` actually being our own account (or absent, as the
  server's own account_sync pushes have historically sent it), a `<privacy>` child refetches settings
  at most once per notification instead of once per such child, and a blocklist change with a jid that
  doesn't decode as a real one is dropped rather than surfaced.
- Added: `downloadMedia` retries a transient failure (network error, HTTP 429, or a 5xx) on the same
  url up to 3 times, honoring the server's `Retry-After` header when present, before moving on to the
  next candidate url - previously any failure on a url, transient or not, moved straight to the next
  one with no retry or backoff at all.
- Fixed: `MessageSecrets` (Meta AI reply decryption) kept one entry per decoded message forever in
  its `#byId`/`#originById` maps - only the per-chat list (`#byChat`) was bounded. A long-running
  connection grew these two maps without limit. Now bounds the stored secret bytes to the 5000 most
  recently seen message ids, evicting the oldest buffer first - but keeps every id it has ever seen as
  a permanent tombstone (and enforces first-write-wins for `set()` itself, not just via callers), so an
  id whose secret was evicted can never be rebound to a different secret or author later.
- Added: `client.newsletters.acceptTOSNotice(noticeId, stage)` - an account that has never created a
  channel needs this called once (`acceptTOSNotice('20601218', '5')`, the ids WhatsApp Web's own
  channel composer uses) before `create()` will work. Matches whatsmeow's `AcceptTOSNotice`.
- Added: `GroupNotification.actorUsername`/`actorCountryCode` - the server's `participant_username`/
  `participant_country_code` attributes alongside `participant` (`actor`), when it sends them.
- Fixed (security): `wacore-appstate`'s mutation loop silently skipped a mutation with no `record`
  at all instead of rejecting it, the same gap the `MISSING_MUTATION_OPERATION` fix closed for a
  missing `operation` field - WA Web's own validation (`MISSING_MUTATION_RECORD`) treats both as
  fatal. A genuine mutation always carries a record; an absent one is a corruption/tampering signal,
  not something to quietly skip and keep going as if it had never been sent. Found on a repeat pass
  of the same whatsapp-rust `validation_generated.rs` comparison that caught the operation gap.
- Fixed (security): `decryptMedia`'s unencrypted-media branch (added for thumbnails/channel media
  last commit) activated on `mediaKey.length === 0` alone - a message an attacker shaped to strip its
  `mediaKey` would downgrade what should be an authenticated AES+HMAC download into an unauthenticated
  one, verified (if at all) only by an optional `fileSha256`. Now needs an explicit `unencrypted: true`
  the *caller* sets from its own context (never inferred from the data), and that mode requires
  `fileSha256` or `fileEncSha256` - refuses outright with neither, instead of accepting anything.
  `thumbnailOf()` now throws instead of silently downgrading when a thumbnail claims encryption
  (`thumbnailEncSha256` present) but has no real 32 byte `mediaKey` to go with it, and
  `downloadStickerPackItem` requires a hash before treating a key-less item as unencrypted.
- Added: `client.server.markNotDirty(cleanType, timestampSec?)` - acknowledges a `dirty` notification's
  category (`notification` event, `type: 'dirty'`, a `<dirty type="..." timestamp="...">` child) as
  handled up to that timestamp, so the server stops flagging it. Matches whatsmeow's `MarkNotDirty`.
- Added: `client.downloadThumbnail(message)` and `client.fetchStickerPack(packId)` /
  `downloadStickerPackItem(item)` - a message's own small preview (e.g. a link preview's picture),
  independent of its main attachment, and looking up a sticker pack's metadata/stickers by id
  (`stickerPackMessage.stickerPackId`) from WhatsApp's public, unauthenticated catalog endpoint.
  Matches whatsmeow's `DownloadThumbnail`/`FetchStickerPack`.
- Fixed: `decryptMedia` always tried to AES-decrypt and strip a MAC trailer, even for unencrypted
  media (an empty `mediaKey`) - the one shape a thumbnail without `thumbnailEncSha256` (most link
  previews) or a channel post actually has. Now passes those bytes through as they are, only
  checking `fileSha256` if one was given.
- Changed: `Receiver`'s `<iq type="error">` rejection now throws a new `IqError` (with the server's
  own `<error code="...">` pulled out as `.code`) instead of a plain `Error` whose message callers
  had to regex a stringified node out of. `profilePictureUrl`, `fetchStatusPrivacy` and the prekey
  digest check now read `.code` structurally instead of pattern-matching the message text.
- Fixed (security): `client.deleteMedia` took a `MessageKey` and a message object as two independent
  parameters, checking only `key.fromMe` - nothing tied the key to the message, so a caller could
  pair an unrelated key with someone *else's* received message and delete media that was never
  theirs. Now takes the one `Quoted` (`{ key, message }`) a sent message's own event already gives
  as a matched pair, the same shape `quoted`/`asQuoted` already use elsewhere.
- Fixed (security): `wacore-appstate`'s `known_op` defaulted a mutation with no `operation` field at
  all to SET ("proto2 enum default"), instead of rejecting it the way WA Web's own validation
  (`MISSING_MUTATION_OPERATION`, fatal) does. A genuine SET from the server always sets the field
  explicitly; a missing one is a tampering/corruption signal, not a default-value situation. Found by
  comparing against whatsapp-rust's `validation_generated.rs` line by line.
- Fixed (security): `client.deleteMedia` took a bare message object with no proof it was ours to
  delete - a `directPath`/hash taken from someone *else's* received message would delete media that
  was never ours. Now requires the message's own `MessageKey` and refuses unless `fromMe` is true,
  mirroring `updateMediaMessage`'s existing ownership check. `media.deleteMedia` also now validates
  `directPath` the same way `safeMediaUrls` does (no `..`, `@`, backslash or control characters) and
  rejects a `fileEncSha256` that isn't 32 bytes, instead of encoding unvalidated input into the
  delete request's URL.
- Fixed (security): `fetchStatusPrivacy` swallowed *any* request failure into a synthesized
  `{ type: 'contacts', isDefault: true }` default, masking real errors (a dropped connection, a
  server error) as "nothing configured yet". Now only falls back on an item-not-found answer or a
  genuinely empty one (matching whatsmeow's own `ErrIQNotFound` handling), and propagates everything
  else.
- Added: `GroupNotification.trigger` is now read off `limit_sharing_enabled` too (the "limit sharing"
  toggle), not just `ephemeral` - the tag already came through generically via `action`, only its own
  attribute was dropped.
- Fixed (serious): `#groupStanza` only added a `<participants>` node to a `status@broadcast` send when at
  least one recipient device needed a *fresh* sender key (the SKDM distribution loop). `status@broadcast`
  has no server-side roster the way a group does - the bare `<to jid="user@...">` entries in that node are
  the *only* thing telling the server who should receive the post at all. A second status to an audience
  whose devices already all had a cached sender key (so the SKDM loop contributed nothing) therefore acked
  successfully while reaching nobody. Mirrors `whatsapp-rust`'s own `ensure_status_participants`: the bare
  user-jid entries are now always added for a status send, regardless of whether any device needed a fresh
  key.
- Added: `client.fetchStatusPrivacy()` - reads the "Status privacy" lists back from the server (a separate
  `xmlns="status"` IQ, distinct from the account's general privacy settings); `setStatusPrivacy` was
  write-only until now. Matches whatsmeow's `GetStatusPrivacy`.
- Added: `client.resolveBusinessMessageLink(link)` / `resolveContactQRLink(link)` / `getContactQRLink(revoke?)`
  - resolve a `wa.me/message/<code>` "click to chat" link or a `wa.me/qr/<code>` contact-share link (the full
  URL or just the code) to the account and pre-filled text it opens, and read/revoke our own contact-share
  link. Matches whatsmeow's `ResolveBusinessMessageLink`/`ResolveContactQRLink`/`GetContactQRLink`.
- Fixed: `mexQuery` threw a bare `JSON.parse` `SyntaxError` for a `w:mex` response that isn't JSON. Some
  query ids answer with Meta's binary "Argo" wire format instead (not decoded here - a real decoder is a
  project of its own, see whatsmeow's `argo/argo.go`); now throws a clear `MexError` saying so instead of
  an opaque parse error.
- Added: `client.deleteMedia(message)` - removes an uploaded media blob from the server (e.g. right after a
  send you want to undo); a message already pointing at it still fails to load afterwards, same as
  whatsmeow's `DeleteMedia`.
- Removed: `applyLidMigrationMapping()` and the LID-migration-mapping handling in `receiver.ts`. It decoded
  `LIDMigrationMappingSyncMessage.encodedMappingPayload` with `LIDMigrationMapping`/
  `LIDMigrationMappingSyncPayload` - two message types that were never part of WhatsApp Web's own exported
  schema, reconstructed locally from whatsapp-rust/baileyrs. The latest WA Web proto export removed both
  types outright (the wrapper message that carries the opaque payload is still there, unchanged) rather
  than renaming or restructuring them, so there is no current official shape left to decode that payload
  with. `noteLidFromAttrs()` (learned from ordinary stanza attributes) remains as the other, still-live
  source of phone-number/LID pairings.

## 1.3.0 - 2026-11-11
- Added: `client.postChannelStatus(channel, text)` and `client.postChannelStatusMedia(channel, type, data, opts)` -
  a channel *status* (shows in followers' Status tray) is a distinct `<status>` stanza, not the `<message>`
  `postToChannel` sends for the permanent feed; confirmed against a real WA Web upload/send capture (full
  network + stanza logging added to the capture tooling used for this). Media needs the upload's own
  `media_id`/`server_thumb_gen` query params to get a `handle` back, which becomes the stanza's `media_id`
  attribute - except a voice note (`ptt`), where the server rejects the send (479) if that attribute is
  present at all; confirmed by comparing against a freshly captured real ptt channel status byte for byte.
- Fixed: `Receiver`'s ack dispatch only resolved a pending `sendAndWaitAck` on `class="message"` - a channel
  status send's own ack (`class="status"`) never matched, so every status send hung until its own request
  timeout even though the server had already acked it correctly.
- Fixed: `proto/WAProto.proto`'s `LIDMigrationMapping`/`LIDMigrationMappingSyncPayload` (added locally in an
  earlier session, reconstructed from whatsapp-rust/baileyrs since the official WA Web extraction never
  named them) were silently dropped by a routine proto-version refresh, since that refresh overwrites the
  whole file from the official dump. `applyLidMigrationMapping()` broke as a result (5 failing tests);
  restored the two message definitions.
- Changed: every media-sending method (`sendImage`, `sendVideo`, `sendAudio`, `sendDocument`, `sendSticker`,
  `sendMedia`, `sendImagePoll`, `sendMusic`, `sendQuestionImage`, `sendStickerPack`, `postChannelStatusMedia`)
  now takes a `MediaSource` (bytes, `{ path }`, `{ url }` or `{ stream }`) instead of only raw bytes - the
  same source type `client.send`'s content-object form already accepted, so a local file or a safely-fetched
  URL now works everywhere media does, not just through `client.send`.
- Fixed: the keepalive ping was a flat 30s `setInterval` sending a fire-and-forget `w:p` IQ with no response
  correlation, no timeout and no failure tracking - a half-open socket (our own sends still succeed, nothing
  ever comes back) was invisible to it and never triggered a reconnect; it would just sit there. Replaced
  with a randomized 15-30s tick (so many clients reconnecting after an outage don't all ping in lockstep)
  that skips the ping entirely when other real traffic already arrived recently, otherwise sends it through
  `receiver.request()` (its own 20s answer deadline) and reconnects after 3 consecutive unanswered pings
  instead of waiting for TCP to eventually notice. Also refreshes the server-clock-offset estimate from
  each successful ping's own timestamp, instead of only ever reading it once at login.
- Fixed: a dropped WebSocket that never answers past the upgrade (opens, then nothing) hung the connection
  forever - the `ws` constructor's own `handshakeTimeout` only covers the WebSocket upgrade itself, not the
  Noise handshake that follows it. Added a 20s timeout on ServerHello, closing the socket (not just marking
  internal state) if it never arrives.
- Fixed: `classifyServerFailure`'s `<stream:error>` branch didn't recognise `409` (another session replaced
  this one) or `516` (a second, less common logged-out code) - both fell through as non-terminal, so the
  client kept reconnecting against a session the server will keep refusing either way. Added
  `streamErrorReconnectHint()` for two more `<stream:error>` codes that change reconnect *behavior* without
  being terminal: `515` ("restart required") now reconnects immediately with no backoff wait, and `429`
  (rate limited) adds an extra backoff penalty on top of the normal increment.
- Fixed: `buildAck` always echoed the incoming stanza's `type` and `participant` attributes - but WA Web's
  own ack for `<notification type="encrypt">` never carries a `type` at all, and a `<receipt>` ack never
  repeats a `participant` that only duplicates its own `from`. Echoing either anyway is a stanza shape only
  this client would send.
- Added: `client.simulateIncomingMessage(from, content)` - injects a message into this client's own
  `message` event exactly as if it had really arrived, entirely local, no network traffic. Ported from a
  known WhatsApp mod feature ("Fake real-time chat"/"Modify Chat"): type something yourself and have your
  own chat view show it as if the other person sent it. The mod's own mechanism turned out to need nothing
  mod-specific on this side - a genuinely received message already reads as `fromMe: false` by default
  (`serialize()`), so building and emitting a normal-looking incoming message *is* the entire trick. Not
  for groups, the same restriction the original mod enforces (a fabricated `participant` can collide with
  real membership-list validation).
- Added: `deviceOf(id)` - guesses which client (`ios`/`web`/`android`/`desktop`/`api`) sent a message from
  its id's own shape (length and prefix) alone, matching whatsmeow/Baileys' own heuristic.
  `generateMessageId`'s own output (confirmed against whatsmeow's Go and an older Baileys' JS
  implementation - identical algorithm already) reads back as `web`.
- Added: `getFakeMsg(jid, msg)` - a test tool for the `fake-chat` defense, not an attack on anyone: builds a
  message that spoofs the `deviceSentMessage` envelope `onOwnDeviceSent`'s own-account check exists to
  reject. Send the result (`client.sendMessage(targetJid, fake.message, fake.opts)`) from an account that
  is *not* the target's own, against a target whose velowa instance you control, to verify over a real
  connection that the spoof is ignored rather than silently trusted - its id never joins the target's own
  `SentMessageIds`, so a later receipt for the same id still gets flagged by `detectFakeChat` too.
- Fixed: the `fake-chat` store (`SentMessageIds`) only ever recorded ids this device itself sent through
  `Sender` - a message the primary phone (or another linked device) sent directly would never show up in
  it, so a real receipt for it would be misread as a forged one. An incoming message that decrypts to a
  `deviceSentMessage` envelope - our own account fanning a send of its own out to its other devices, exactly
  like `Sender`'s own `dsm` does when this device sends - now feeds the same store via a new
  `Receiver.onOwnDeviceSent` hook. Gated on the envelope's sender actually being our own account: a peer has
  no legitimate reason to send one, so the content shape alone is never trusted.
- Added: `fake-chat` event - a delivery/read/played receipt naming a message id we never sent is a known
  scam technique (a fabricated tick staged, often alongside forged history, to make a conversation look
  more credible than it is). Sent message ids are now kept in a small persisted store (`SentMessageIds`,
  `features/contact/fake-chat.ts`) specifically so a receipt for an id sent in an earlier run isn't
  mistaken for a forged one right after every reconnect, when an in-memory-only cache would still be cold.
  Group receipts (no single sender to blame) and our own account's are never flagged.
- Fixed (security): a `contacts` `modify` notification's LID/PN mapping was applied unconditionally,
  letting the least-authoritative source of a mapping overwrite one already trusted from a more reliable
  one (e.g. a live usync lookup). Mirrors wacore's own learning policy for this exact notification source:
  a claim is applied only when it doesn't conflict with what is already cached, never as a blind overwrite.
- Added: six events for server notifications that previously only reached the generic `notification`
  passthrough (parseable, but unparsed) - `identity.changed` (a contact's security code changed; the
  session-clearing logic already existed, it just never told the app), `contact.picture`, `contact.about`,
  `contact.disappearing-mode`, `contact.change` (profile update / phone-number change, now also feeding the
  LID/PN mapping when both forms are known / full-resync request), and `newsletter.live-update` (live
  forwards/reactions/poll-vote counters for recent channel posts).
- Added: `keepInChat` (exempt a disappearing message from auto-delete), `pollResultSnapshot` (final tallies
  once a poll closes, V3 variant included), `stickerSyncRemove` and `conditionalReveal` (the wire envelope
  behind "schedule a message" - `encPayload`/`encIv` decrypt with a one-time reveal key delivered
  separately, not implemented here, same wire-shape-only scope as the payment messages). Rounds out the
  proto audit; the rest (business-template `highlyStructuredMessage`, superseded by `templateMessage`;
  `vpcRequestMessage`, an unclear Meta-AI-platform handshake; duplicate-shape fields like
  `instantImageMessage`/`fastRatchetKeySenderKeyDistributionMessage`; and `pollCreationMessageV4`/`V6`,
  version markers for the same structure `poll()` already builds) is intentionally left alone.
- Fixed (security): the previous fix for the spoofable `secretEncryptedMessage` edit (binding the editor to
  itself) was still incomplete - it let anyone who merely knows a message's secret (every recipient does, by
  design) self-attribute a forged edit of a message that was never theirs, since both HKDF roles equalled
  `who` regardless of whose message it actually was. `MessageSecrets` now records who actually sent each id's
  message (and in which chat) when its secret is first seen; a MESSAGE_EDIT/EVENT_EDIT/POLL_EDIT is rejected
  outright unless that record exists, names the same chat, and names the same person (via LID/PN) as the
  envelope's own sender. `POLL_ADD_OPTION` is tightened too: an unknown poll is now rejected instead of
  falling back to a wire-claimed creator, since there would be nothing left to authorize against.
- Added: `statusLinkPreviewMetadata`, `statusQuotedMessage`, `statusStickerInteraction`,
  `statusNotification` (status/story interaction) and `messageHistoryNotice` (a text-only group-history
  notice - `MessageHistoryBundle`, the variant carrying an actual media attachment, needs the upload
  pipeline and is not covered).
- Fixed (security): `#secretEncrypted` derived a MESSAGE_EDIT/EVENT_EDIT/POLL_EDIT envelope's "original
  sender" from `targetMessageKey.participant`/`fromMe` - attacker-controlled metadata on the *incoming*
  stanza, written in whichever frame the sender chose. A message, event or poll can only be edited by its
  own author; since every chat recipient already knows a message's secret (by design, for reactions and
  comments), this let any of them forge an edit of someone else's message by simply claiming, via that
  field, that the receiver (or anyone else) was the original author. Now the "original sender" for those
  three kinds is never looked up from the wire at all: it's always the envelope's own (Signal-authenticated)
  sender, same as the editor, since the two can never legitimately differ. `POLL_ADD_OPTION` is unaffected -
  any participant may add a poll option, not just its creator, and its "original sender" already came from
  the locally-remembered poll, not the wire.
- Fixed: `pollAddOption()` built `{ pollOption: [...] }`, the shape of a *different*, same-named
  `PollAddOptionMessage` nested elsewhere in the proto (inside `ConsumerApplication`) that protobufjs never
  actually resolves for `Message.pollAddOptionMessage` - the real field is `{ pollCreationMessageKey,
  addOption }`, singular, one option per message. protobufjs drops an unresolved field silently instead of
  throwing, so this shipped without any error; caught by strengthening the new builders' test helper to
  round-trip through encode+decode and check nothing vanished, not just that encoding didn't throw.
- Added: builders (`extras.ts`) for a batch of previously-unused `Message` fields - `product`, `invoice`,
  `requestPhoneNumber`, `requestLocation`/`requestLocationUpdate`, `musicMessage` (a standalone music card,
  distinct from `musicParts`' video-embedded one), `eventInvite`, `scheduledCallCreate`/`scheduledCallCancel`,
  `pollAddOption` (the plain, non-secret-encrypted form), `questionResponse`, `statusQuestionAnswer`,
  `newsletterAdminInvite`/`newsletterFollowerInvite`, `bCall`, `callLogMessage`, and the payment envelopes
  (`sendPaymentMessage`, `requestPaymentMessage`, `paymentReminderMessage`, `splitPaymentMessage`/
  `splitPaymentUpdateMessage`, `paymentInviteMessage`, `decline`/`cancelPaymentRequestMessage` - wire shape
  only; WhatsApp Pay itself is region-gated and needs a business partnership with Meta). Also added
  `futureProofMessage(field, message)`, a single generic builder for the ~15 `Message` fields that are all
  just a forward-compatible `{ message }` wrapper on the wire (spoilers, status "add yours", bot-platform
  messages, ...) - one helper instead of a dozen near-identical ones.
- Added: `secretEncryptedMessage` (`EVENT_EDIT`/`MESSAGE_EDIT`/`POLL_EDIT`/`POLL_ADD_OPTION`) - the newer
  generic secret-encrypted envelope for editing a message, an event or a poll, or adding a poll option, built
  and decrypted with `secretEncryptedMessage()`/`decryptSecretEncrypted()` (`comment.ts`), the same add-on
  mechanism as comments/reactions (empty AAD, HKDF over the parent's own `messageSecret`, LID/PN fallback
  included). Wired into the receiver as `message.secretEdit`. `MESSAGE_SCHEDULE` is a distinct mechanism
  (`ConditionalRevealMessage`'s own reveal key) and is intentionally not covered.
- Added: `HistoryChunk.globalSettings`/`callLogRecords` and `HistoryMessage.userReceipts`/`scheduledMessage` -
  four fields the already-decoded `HistorySync` blob carries but `parseHistory` silently dropped: account-wide
  settings (wallpaper, auto-download, notification previews), call history, per-recipient delivered/read/played
  receipts, and "schedule a message" metadata.
- Added: `cstoken` ("client-side"/NCT token), a privacy-token fallback for the very first message to a
  contact we hold no `tctoken` for yet - an HMAC-SHA256 over a salt the phone hands us through history sync
  (`HistorySync.nctSalt`, now parsed and persisted to creds) and the recipient's account LID. Only attached
  when both inputs are known and no `tctoken` exists; a `tctoken` always wins when we have one.
- Fixed: a poll vote, comment, encrypted reaction or event RSVP is decrypted with a key the HKDF derives from
  the exact JID strings of its two parties (the parent post's author and whoever's answering) - as contacts
  migrate to LID, either side alone can arrive addressed differently than the other's record of them, and
  decryption failed outright instead of trying the alternate form. Now retries, mirroring WA Web's own
  `decryptAddOn` resilience: the as-received pair first, then each distinct combination with one or both
  sides swapped to their known LID/PN alternate (`LidMap.swap`), before giving up.
- Fixed: a dropped connection always retried after a flat 1 second, so a server that is actually down got
  hammered with reconnect attempts instead of backing off. Now follows WA Web's own schedule: a Fibonacci
  delay in milliseconds (1s, 1s, 2s, 3s, 5s, ... capped at 15 minutes) with +-10% jitter, and a connection
  that stays up for 30s resets the count back to the start.
- Fixed: `classifyServerFailure` treated an unrecognised (or missing) `<failure reason="...">` as non-terminal,
  the same as a transient server error - so the reconnect loop would spin forever against a refusal the server
  will keep repeating (a temp ban, an outdated-client rejection, ...). WA Web's own `ConnectFailureReason` allow-
  lists only `500`/`503` as worth retrying; everything else now stops reconnecting, surfaced as a new generic
  `rejected` failure when it isn't already `logged-out`/`forbidden`. `<stream:error>`'s own code space (which
  has legitimately non-terminal codes like `515` "restart required") is unchanged.
- Fixed: group sends never carried a `phash` (the participant-hash the server uses to tell a sender its
  device list went stale), and the one helper that computed something hash-shaped (`participantHash`) hashed
  the raw JIDs instead of WA Web's own `user.0:device@server` form (the `.0` agent slot is always literal)
  and truncated the wrong way - dead code nobody called. Now computed over every recipient device plus our
  own sending device and attached to every group message (not a status post, which never carries one).
- Fixed (security): `getDevices()` trusted a non-primary device's bare `key-index` attribute at face value.
  The server also sends a signed `<key-index-list>` (`ADVSignedKeyIndexList`) naming which indexes the account
  actually considers valid; once `assertSessions` has verified a user's primary device at least once this
  session (the same trust anchor the ADV identity check already establishes), that list is now verified and a
  device whose `key-index` it doesn't accept - e.g. a relay replaying a revoked device's stale record - is
  filtered out instead of trusted on the server's word alone. No anchor yet (never-verified account) means no
  list to check against - unverified, not rejected, same as the ADV check's own first-contact behavior.
- Fixed: a structural history-sync event (group created/renamed/participant changed, ... from before this
  device's last sync) arrives as a stub (`messageStubType`/`messageStubParameters`) instead of a real message,
  and `parseHistory` silently dropped both fields - the event vanished entirely, not just undecoded.
  `HistoryMessage` now carries `stubType`/`stubParameters`; `decodeGroupStubParticipant` reads one
  `GROUP_PARTICIPANT_*` parameter (Baileys' JSON-participant convention).
- Fixed: `updateProfileName` synced the new name via app state and remembered it locally, but never sent WA
  Web's own immediate `<presence name="...">` (`WAWebPushNameBridge`'s first step) - the rename could take a
  while to show up anywhere, or not at all if the app-state sync itself failed.
- Added: `stickerMetadata` on `sendSticker` - embeds pack attribution (name, publisher, emojis, app-store links)
  as WhatsApp's own WebP EXIF convention, so the real app shows "Added by X"; `addStickerMetadata`/
  `getStickerMetadata` are exported standalone too. Upgrades a simple WebP to the extended format EXIF needs;
  verified against real `ffmpeg`-encoded lossy, lossless and animated stickers (decoded pixels came back
  byte-identical; the animated case's chunk structure, which this ffmpeg build can't itself decode either way,
  was checked byte-for-byte instead).
- Added: periodically ask the server for its own record of our uploaded prekey bundle
  (`WAWebHandleDigestKey`'s `<iq xmlns="encrypt"><digest/></iq>`) at login; a 404 (no record at all) re-uploads
  it, closing a gap `ensurePreKeys`'s own low-count check doesn't catch on its own.
- Added: `client.fetchBotProfile(jid, personaId)` - one AI bot's name/description/category, suggested prompts
  and slash commands, from `BotEntry.personaId` in `listBots`'s directory.
- Added: `client.inviteParticipant(callId, jid)` / `client.ringParticipant(callId, jid)` - add someone to an
  already-running group call, or re-ring a disconnected roster member, carrying the current roster with the
  offer so they're admitted straight into the live call. Needed a new WASM binding (`buildGroupInviteOffer`,
  wrapping whatsapp-rust's own `build_group_invite_offer`) alongside the existing `buildGroupOffer`.
- Added: `client.securityCode(peerJid, version?)` - the 60-digit numeric security code WhatsApp Web shows for
  comparing two accounts' complete identity-key sets out of band (the idea behind Signal's safety number),
  verified against WhatsApp Web's own official test vectors. Independent of the server, unlike the ADV
  verification `assertSessions` already does.
- Fixed: `subscribePresence`'d contacts went silent (no more `presence`/`chatstate` events, no error) after any
  reconnect - the server forgets presence subscriptions across one. Every subscription is now re-sent once the
  connection is back up; `unsubscribePresence(jid)` stops it (and is itself remembered, so an unsubscribe right
  before a drop stays unsubscribed after the reconnect).
- Added: `client.getOrder(jid, orderId, token)` - a placed order's line items, prices and totals, read from the
  `OrderMessage` a customer's "Review and pay" tap sends (`.sellerJid`/`.orderId`/`.token`). Was previously
  unreadable: velowa already had full catalog/collection read+write but nothing for an order once placed.
- Fixed: a `<receipt type="delivery">` carrying `<error reason="lid" type="feature-incapable"/>` (the LID peer
  never actually received the message) was reported as an ordinary delivery. `parseReceipt` now downgrades it
  to `type: 'sent'`, matching WA Web.
- Added (safety): a per-chat token bucket (burst 20, refill 10/min) on resends done for `<receipt type="retry">`,
  on top of the existing per-message/per-device cap. WhatsApp's anti-abuse penalizes the *aggregate* resend
  rate to one chat, not any single device's depth: during a mass PN<->LID migration, hundreds of devices can
  retry the same messages at once, climbing straight into an account lock while the per-device cap alone never
  engages. A throttled resend is dropped, not queued (the requester gets a fresh sender key on the next
  ordinary send anyway). Cross-referenced from `whatsapp-rust`'s `resend_rate_limiter.rs`.
- Added: react to `<notification type="encrypt"><identity/></notification>` (a contact's primary device got a
  new identity key, e.g. WhatsApp reinstalled) by dropping our stored session for it, so the next send rebuilds
  it via a fresh, ADV-verified prekey fetch instead of silently encrypting to - or failing to decrypt from -
  the old identity. Ignored for a companion device and for our own account. `SignalStorage` gained
  `removeSession` for this (`RemovableSignalStorage`, implemented by both bundled storages).
- Added: `GroupNotification` now decodes the fields `parseGroupNotification` used to drop - `subject`'s
  `subjectOwner`/`subjectOwnerPn`/`subjectOwnerUsername`/`subjectTime`, `locked`'s `threshold`, `ephemeral`'s
  `expiration`/`trigger` (and the `not_ephemeral` alias, collapsed the same way WA Web does), `growth_locked`'s
  `expiration`/`lockType`, and `request_method`/`parentGroupJid` on `membership_approval_request` /
  `created_membership_requests`.
- Fixed: `listBots`'s flattened `bots` list could repeat a bot that appears in more than one section (the real
  server does this, e.g. "Featured" and its own category) - now deduped by jid, first occurrence wins.
- Fixed (security): a prekey fetch (`assertSessions`) never checked a device's `ADVSignedDeviceIdentity`
  against the account that is supposed to own it, so a malicious/compromised relay could swap in its own
  identity key on a brand-new session (libsignal's own trust-on-first-use protects every session after
  that, but not the very first one) and the client would encrypt to it silently. `validateAdvDeviceIdentity`
  (`src/client/adv.ts`) now verifies both halves of the chain (WA Web `validateADVwithIdentityKey`): the
  account signs the device's identity key, and the device signs back; a primary device (id 0) whose own
  blob verifies becomes the trust anchor for that same user's companion devices fetched in the same batch
  (the server omits their account key, expecting the client to already hold it). A device that fails
  verification is skipped - sending to it then fails instead of silently trusting a swapped identity. Found
  by cross-referencing `whatsapp-rust`'s `usync.rs`, which pinned the same class of fix.
- Added: `client.additionalMediaHosts` - extra hostnames `downloadMedia` may also fetch from (a self-hosted
  relay mirroring WhatsApp's media CDN, say), tried after the official host, with the same HTTPS-only,
  no-credentials, no-custom-port checks.
- Added: apply `lidMigrationMappingSyncMessage` (sent by the account's own primary to its companions) to the
  phone-number <-> LID map - the authoritative counterpart to `noteLidFromAttrs`'s opportunistic learning,
  below. Rejected from anyone but our own account, to not let a peer poison the mapping.
- Added: choose the device identity. `config.platformType` (all 31 `DeviceProps.PlatformType` names), `config.releaseChannel` (`RELEASE` / `BETA` / `ALPHA` / `DEBUG`), `config.platform` and `config.webSubPlatform`; `deviceProfile(name)` with 21 presets (`DEVICE_PROFILES`, e.g. `safari-mac`, `ios-phone`), Baileys-style `Browsers.*`. Names are checked in the constructor. The device type is read when pairing; the release channel goes out on every connect. Only the default is checked on a live account. `config.historySync: 'all'` turns on every boolean of `HistorySyncConfig` (`HISTORY_SYNC_FLAGS`, 20 flags); an object sets single flags on top of the defaults.
- Added: `message.unavailable` for messages with no content for this device (view-once photos and videos stay on the phone); `setMuteState` and `muteState` on `call` events.
- Fixed: a 1:1 message could fail with "no devices found for ...@lid" (reported: typing a bot command in the bot
  number's own PN chat). `receiver.ts` never recorded the PN/LID cross-reference WhatsApp attaches to almost
  every stanza (`participant_pn`/`sender_pn`/`peer_recipient_pn` on a LID-addressed one,
  `participant_lid`/`sender_lid`/`peer_recipient_lid` on a legacy PN-addressed one), so a contact never seen
  through a group or a PN `usync` lookup had no alternate address form to fall back to once a LID `usync` query
  came back empty. `noteLidFromAttrs()` now learns the pairing from every incoming stanza, and `getDevices()`
  retries device discovery under the other form (never changing the envelope's `to`) before giving up; it also
  now logs a per-user `<error>` node from `usync` instead of silently treating it as "no devices".
- New: volume of a call's outgoing audio. `client.setCallVolume(callId, gain)` (0 silent, 1 unchanged, 2 twice as loud, peaks are clipped) and `client.callVolume(callId)`; it works at once, also for audio that is already queued, and applies to files, the microphone and everything else the call sends. `MediaSession` gets `setVolume()` / `volume`, and `applyGain()` is the sample scaling.
- New: pause a call's media. `client.pauseMedia(callId)` holds the queued audio (the call carries silence) and freezes the picture, `client.resumeMedia(callId)` goes on exactly where it stopped, `client.isMediaPaused(callId)` asks. `MediaSession` gets `pause()`, `resume()` and `paused`.
- Fixed (serious): a call-link guest (`new Client({ guest })`) created without its own `authDir` wrote its `creds.json` into the default `auth/` folder, overwriting the credentials of a paired account kept there and unlinking it (the next login was answered with `<failure reason="401"/>`). A guest now gets a private temporary auth folder (removed on `close()`) unless `authDir` is given. If you ran a guest next to an account in the same working directory before this fix, link the account again.
- Fixed: a login the server refuses (`<failure reason="401"/>` right after the handshake, or `<stream:error>` with `code="401"` / `conflict type="device_removed"`) made the client reconnect in an endless loop with `loggedOut` never set; `loggedOut` was only ever true after your own `logout()`. The client now recognises it (`classifyServerFailure`): it stops, does not reconnect, and reports `connection` / `close` with `reason: 'logged-out'` and `loggedOut: true` (`'forbidden'` for 403, `'replaced'` when another session of the device took over). Connect again after linking anew.
- New: control the audio of a running call. `client.playInCall(callId, fileOrPcm, { replace?, maxSeconds? })` plays a file (or 16 kHz mono PCM) into a call, queued after what is playing or, with `replace`, instead of it ("change the music"); `client.stopAudio(callId)` silences it; `client.queuedAudioSeconds(callId)` says how much is still queued. `MediaSession` gets `queuedSeconds` and `clearAudio()` for this. They work for any call with a media path: your own calls, answered calls, rooms and guests.
- Fixed: after the account was linked again (a new device number), messages to groups showed "Waiting for this message" on every device. The memory of who already has our sender key was kept per group only, so the new key was never distributed. It is now kept per sender key (`group|senderKeyId`); old entries are dropped and the key goes out to all devices at the next send.
- Fixed: the answer to a native-flow message (`sendInteractive` with `quickReply`, `singleSelect`, ...) and to a template button left `Message.text` empty. `messageText()` now returns the id of the tapped button or row for `interactiveResponseMessage` and `templateButtonReplyMessage`, as it already did for `buttonsResponseMessage` and `listResponseMessage`.

## 1.2.0 - 2026-11-03
- `customPairingCode` (needs `pairWithPhoneNumber`): use your own 8-character code instead of a random one.
  Validated and uppercased in the `Client` constructor, so a bad one throws right away rather than failing deep
  inside the connection; `--code=` on `velowa-pair` too (or the `VELOWA_PAIRING_CODE` env var, which does not
  show up in this machine's process list the way an argv value does). Confirmed live.
- Fixed pairing-code linking (`pairWithPhoneNumber`), reported as not working: `companion_platform_id` was hardcoded
  to `1` (Chrome) regardless of the configured `browser`, instead of the id that actually matches it (`7` for the
  library's own default, `['Windows', 'Desktop']`) — a mismatch against `companion_platform_display` the phone may
  reject. Also: the `companion_hello` / `companion_finish` iqs were sent fire-and-forget before any `Receiver`
  exists to track them, so a rejection from the server (wrong platform id or anything else) vanished silently —
  the code stayed on screen with nothing ever happening. Both requests now carry a fixed id from the moment they
  are built, and a matching `iq type="error"` closes the connection with reason `pairing-code-rejected` and logs
  the server's detail, instead of being dropped. Confirmed live: pairing-code linking now succeeds end to end.
- Call-link guest mode: `new Client({ guest: { inviteCode, guestName } })` registers a throwaway identity via `v.whatsapp.net/v2/guest_reg` and logs in with `ClientPayload.accountType = GUEST` / `product = WHATSAPP_LID` / `username` set to the lid `guest_reg` returned — no QR, no phone pairing. Once connected, `me`/`me.lid` is that lid and `joinCallLink()` (relay, roster, real media — `audioFile`/`videoFile`/`localAudio`, confirmed live: a guest's `enc_rekey` decrypts and its call key installs into the engine — and `endCall()`) works exactly as for a paired account joining its own room; see the README's "Joining as a guest". Verified live end to end multiple times against a real call link, including a full join → waiting room → admission → connected media → clean leave (the host's roster shows `state="terminated"`, not a drop) cycle.
  - Fidelity with a real browser guest session: the three `pre_pn_client_log` telemetry beacons a real session sends around the join (`guest_calling_join_clicked`/`_success`/`_waiting_room_entered`), a `status.json` fetch as the WS opens, and a browser fingerprint (`os_name`/`os_version`/`browser`/`browser_version` plus the matching `User-Agent`, on both `guest_reg` and the WS connection) picked uniformly at random per guest session from a pool of 300+ (3 OS families × 2 variants each × 60 Chrome versions — `fingerprint.ts`) instead of one fixed string. Deliberately NOT replicated: `bootloader-endpoint`/`ajax/bz`/`webworker_v1/init_script` — these carry Comet/React framework session tokens (`lsd`, `__hsi`, `__csr`, `__dyn`, ...) minted server-side when the real HTML page renders, not reproducible without rendering that page first, and carry no WhatsApp-protocol content (confirmed: the whole flow above works without them).
  - Two things only live testing turned up (neither was visible in the original browser capture this was built from): `guest_reg`'s response body is `{ ent_access_token, ent_canonical_fbid, lid, status: "ok" }` — the guest's own `lid` is assigned right there, not only at call admission as the capture alone suggested; and the login `ClientPayload` needs that `username`, above — without it the WebSocket handshake completes but the server silently drops the connection (code 1006) right after.
  - Also found live: Node's own `fetch` is unreliable against `v.whatsapp.net/v2/guest_reg` specifically (silently stalls ~30s then an empty 408, on roughly half of attempts, for reasons not root-caused) — `guestReg()` now gives it 8s before falling back to `curl` once.
  - `buildLinkJoin` takes an optional `pushName` now (confirmed on the wire for a guest join; a paired device re-joining its own link can still omit it).
- Call links: the `call` event has `waitingRoom` (who waits, `guest` for people without a WhatsApp account, their typed name) and `node` (the raw stanza); `roster` (who is connected or left) and `client.createRoom()`: a call link you own and run, with an admit rule (`all`, `guests`, `none` or your own function), guest-aware `request` / `joined` / `left` events and logging. Verified live with a browser guest: requested, admitted, joined, toggled camera and microphone, raised a hand and left.
- Silent group calls (voice chat invitations): the `call` event carries `lightweight`, `silence` and `callerPn`; `acceptCall` refuses them with a clear error (the server answers an answer with 403 and ends the call). Checked live.
- Fixed: `serialize()` did not understand a message typed on the phone to someone else (`deviceSentMessage`): `text` was empty, `chat` was our own account and `fromMe` false. It now unwraps it (once, and only when the stanza's `from` is one of our own devices and `destinationJid` is a well-formed chat JID): `chat` is the recipient, `text` the typed text, `fromMe` true, and `reply()` answers in the right chat. A `deviceSentMessage` inside a message from anyone else is a claim in the payload and is not trusted.

## 1.1.0 - 2026-11-02
- Install straight from git, without Rust: `dist/` (the build) is committed, so `npm install github:7ucg/velowa#v1.1.0` is enough.
- Automatic recovery (option `autoRecover`, on by default): a message that stays unreadable is asked for again from the phone (`message.undecryptable`, then `message.resent`), and `downloadMedia` with a key asks the phone to upload expired media again; the bot `Message.download()` uses it.
- `client.server` (AB props, reachout timelock, new-chat cap, passive mode), `client.serverTime()` and `MemoryStore` (an optional in-memory store of messages, names and chats).
- Round 2 of the Baileys / whatsapp-rust / vansnowi gap list: `updateMediaMessage` (media re-upload), `fetchMessageHistory`, `requestPlaceholderResend` (+ `message.resent` event), trusted-contact tokens (tctoken) on 1:1 messages, the send option `devices` (`recipient`, `primary`, `no-linked`), rich-response menu widgets (buttons, carousel or row of cards, open-link footer), event cards in chats (`sendEvent`, `respondToEvent`, `eventResponse` on received answers), comments and encrypted reactions on community announcement posts (`sendComment`, `addon`), sticker packs (`sendStickerPack`), `listBots`, `resyncAppState`, business cover photo, signed pre-key rotation (`rotateSignedPreKey`, automatic after 27 days) and the screen-share signal in group calls. Not built: SQL auth storage, adaptive offline resume and the history chunk queue (vansnowi), passkey (SHORTCAKE) linking, interceptor hooks, secret-encrypted edits.

## 1.0.0 - 2026-11-01
First release. Everything below is part of it.
- More of the Baileys functions: `client.account` (trusted devices, linked profiles, remove a device), `client.privacy`, `client.business` (products, collections, broadcast lists and quota), `client.calendar` (events), quick replies, `lockChat`, `setFavorites`, `pinMessage`, `sendAlbum`, `waitForMessage`, `logout`, past members and reports of groups, community pictures and ownership, channel admins, pins, search and directory. Unit-tested; the README section lists per function what was checked live, what the server answers with Bad Request or not at all, and what is untested: "More account, chat, group, channel, event and business functions".
- GitHub: no Dependabot configuration either (it runs as "Dependabot Updates" workflows and opens branches). GitHub Actions: all workflows are removed (there is no CI on GitHub; run `npm run lint`, `npm test`, `npm run check:package`, `npm run check:docs` yourself), and Dependabot no longer watches actions.
- Distribution: git only. velowa is `private` (cannot be published to npm by accident), the release workflow, `publishConfig` and the publish gate are gone, and the README and `CONTRIBUTING.md` describe the way in: clone, `npm run build`, `npm install ../velowa`. A release is a git tag.
- Licence: the velowa License (MIT with mandatory credit): copying any part of velowa's code, however small, requires credit; using it as a library does not. A credit line heads every own source file and every built file, `THIRD_PARTY_NOTICES.md` lists the code that comes from other projects with its original notices (including the AGPL-3.0 libsignal code in `rust/wacore-libsignal`), both licence files ship in the npm package, and `tests/package/license.test.ts` enforces it. README gets a "License and credit" section.
- Build: `license-file` must not point at `LICENSE` (wasm-pack emptied the file); the own crates use `LicenseRef-velowa`.
- Workflows: every action pinned to a commit SHA, the release split into a `build` job (no secrets, no cache) and a `publish` job (the token, only GitHub's own actions, publishes the exact tarball that was built), Dependabot for actions, npm and cargo; `tests/package` enforces it.
- Package rules: `npm install velowa` installs only `dist/` (14 files, 1.5 MB), runs no install script and needs no Rust; the pairing helper's `qrcode-terminal` is optional; `velowa-pair` and `velowa-logs` command line tools; npm metadata and provenance; a `prepublishOnly` gate; `tests/package` enforces all of it; `.gitattributes`, `CONTRIBUTING.md` (git and npm rules, release steps), a CI `package` job and a release workflow.
- Examples for the public: `echo-bot`, `cases-bot`, `plugin-bot/`, `notifier`, `channel-post`, `group-admin`, `calls` and `tour`, configured by environment variables (no ids or numbers in the code), with an index in `examples/README.md`; the old internal live-test scripts and the placeholder `basic-bot` are gone. `npm run check:docs` type-checks the README and the examples against the built package.
- Security: media `{ url }` in `client.send` is http(s) only and can no longer read a local file; local files need the explicit `{ path }`.
- Bots: `client.send(jid, content)` (one call for text, media, polls, buttons, lists, location, contacts, reactions, edits, forwards), a `connection` event (state, QR, pairing code, close reason), `serialize()` for a received message, `GroupCache`/`isGroupAdmin`, JID and content helpers, runnable bot examples (cases and plugins) in `examples/`. README rewritten with an index, a feature guide and checked examples (`npm run check:docs`).
- Log storage: runs are grouped by day with a `session.json` each and `logs/latest` links, big files rotate, runs older than a day are gzipped, old runs are pruned by age and total size (`ProtocolLoggerOptions.retention`), `npm run logs` lists/migrates/compresses/prunes/pins them, and the logger keeps its files open instead of reopening them per entry.
- Release build: `tsup` produces ESM (`dist/index.js`) and CommonJS (`dist/index.cjs`) with matching type files and no source maps; `exports` map with `import`/`require`; `npm run check:package` (publint + attw) is clean.
- In-call actions: `enableCamera`/`disableCamera`/`acceptVideoUpgrade`/`rejectVideoUpgrade` (video upgrade handshake, `video` call events carry `videoState`), `raiseHand`, `sendReaction` (group calls; `user_action` events carry `handRaised`, reactions arrive as media events `Reaction` with `detail`).
- Files as call media: `audioFile` (mp3, ogg, wav, m4a, ...) and `videoFile` (mp4, ... with its sound) on `startCall`, `acceptCall`, `startGroupCall` and `joinCallLink`, decoded with ffmpeg (`decodeAudioFile`, `decodeVideoFile`).
- Local audio: `localAudio: { mic, speaker }` on calls uses the machine microphone and speaker through `parec`/`pacat` (PulseAudio/PipeWire). Group video calls: `videoFrames`/`recordVideoTo` on group calls, and the offer spells the codec `h.264`/`H264` (the other spelling is never rung).
- Call links: `joinCallLink` (with or without a waiting room), `setApprovalRequired`, `answerWaitingRoom`; group calls report the relay latencies to the call service. A joiner must take the first roster update as its snapshot, not the join ack.
- Incoming group calls: `acceptCall` joins an invitation into a group call (preaccept acknowledged, then the bare accept at the call service), reads the roster from the offer, waits for the relay and the shared key; group offers are recognised by `group-jid`/`group_info`.
- Group calls: creator behaviour of WhatsApp Web (heartbeat every 10 s, transport hint, mute state, timed terminate + `group_call_duration`), the group Allocate in the web shape, and a fresh channel and UDP flow when the server moves the call to another relay; a group call now reaches the callee audio.
- Phase 0: TypeScript scaffold, vendored `wacore-{derive,binary,libsignal,noise,appstate}` building for native and wasm32, own `waproto`, CI skeleton.
- Phase 1: WABinary binding (`encodeNode`/`decodeNode`) and TS codec.
- Phase 2: Noise XX handshake, transport cipher and frame codec.
- Phase 3: Signal sessions and sender keys over TS-owned storage; key generation.
- Phase 4: app-state `AppStateCollection` (LTHash, MAC validation, mutation decryption, outgoing `buildPatch`).
- Phase 5: `Client` (QR pairing verified live, login, auto-reconnect), protocol logger, receiver (pre-keys, acks, receipts, 1:1/group decryption, retries, Meta AI `msmsg`), sender (1:1, groups, channels; send verified live to own number).
- Phase 6: media, replies/mentions/reactions/edit/delete, polls, groups, communities, newsletters, contacts/privacy, app-state sync and chat actions, history sync, calls (events + reject).
- Pairing-code linking, status posting, interactive messages, business profile/catalog, usernames, forwarding, retry resends, poll votes, `client.mex()`.
- LID addressing for Signal sessions (fixes the phone not decrypting our own-device copies), serialized cipher calls, app-state key request to the phone, `examples/example.js` live check (31/31).
- Username lookup; `examples/example-others.js` live check against a second account, a group and a channel.
- `examples/example-manage.js`: group management and status posting verified live (16/16).
- Channel posts in the phone's wire format (captured from the app): images/videos upload raw to `/newsletter/...` with `mediatype` on the plaintext node, quizzes as `pollCreationMessageV5` + `polltype=quiz_creation`, image polls/quizzes (`sendImagePoll`), questions as `questionMessage` + `questiontype=question` (text and image), music as a video with MUSIC attribution (`sendMusic`). All acked live.
- Channel image quizzes/polls: option images are posted first (MEDIA_POLL association), then the poll with the same pre-chosen id (`sendImagePoll`); music posts carry `annotations` on the video; confirmed on the phone.
- Music posts: the song has to be mixed into the video's audio track; `sendMusic` only adds the music card. Verified on the phone.
- Channel post labels: `client.newsletters.labelAiContent(jid, serverId)` and `labelPaidPartnership(jid, serverId)` (mex mutations on existing posts, seen in the phone's notifications; accepted live).
- `client.postToChannel(channel, message, {aiContent, paidPartnership})` posts and labels in one call, returns `{id, serverId}`.
- AI-content label is only shown by the app on image/video channel posts (confirmed on the phone); paid partnership shows on all.
- Channel `<status>` stanzas (reactions to channel posts, edits/revokes) are acked and emitted as the `channel.status` event.
- Group status (captured from the phone): `sendGroupStatusText`, and `groupStatus: true` on `sendImage` / `sendVideo` / `sendAudio` / `sendMusic` (groupStatusMessageV2 + `<meta is_group_status>`, text-typed stanza, no enc mediatype).
- Group status voice notes need real Opus audio (OGG) with `ptt: true`; verified on the phone.
- Channel status could not be reproduced: posts with a NEWSLETTER_STATUS attribution show up as normal posts; the real wire format needs a capture from an account that can post one.
- Channel videos (music posts) upload their own thumbnail to `/newsletter/newsletter-thumbnail-image` and reference it with `thumbnailDirectPath` / `thumbnailSha256`.
- Antiban (`new Client({ antiban: true | {...} })`): rate caps per minute/hour/day, random gaps, new-chat pause, identical-text limit, warm-up ramp, optional typing indicator. Link previews (`sendText(to, text, { linkPreview: true })`, `fetchLinkPreview`): Open Graph/Twitter/title parsing, SSRF-guarded fetch (private hosts and redirects refused), thumbnail via `sharp` when installed. Payments: `requestPayment`, `sendPaymentNote`, `declinePaymentRequest`, `cancelPaymentRequest`, `client.payments` (passkey/UPI mex; `isRecoverable` answers Bad Request, id probably stale). WAM stats: `encodeWam` (byte-identical to the reference encoder), `client.sendWam`, schema of 426 events.
- Buttons: `sendButtons` (reply buttons), `sendList`, `sendTemplate`, native-flow `sendInteractive`, replies (`replyToButtons`/`replyToList`/`replyToTemplate`/`replyToNativeFlow`) and `parseButtonReply`. Rich AI answers: `sendRichResponse` (text, code, table, LaTeX, map, images). Reports: `reportUser`, `reportGroup`, `reportChannel` (with/without evidence messages, optional block / delete chat / leave / unfollow, any `spam_flow`), `reportToAdmins`, `setMemberReportsAllowed`; evidence for received messages carries the server's reporting tag, the sender's token and the derived key (accepted live, report ids returned). Fixed the reporting-token key of messages we send (sender and receiver, verified against received tokens) and unblocking by LID.
- Rich responses: `html` section (`sendHtml`, the FOAHtml primitive from the reference), sections now carry the `__typename`s of the unified response, bot attribution as in the reference composer.
- Calls: voice and video, both directions (`startCall`, `acceptCall`, `endCall`, `media.speak`, `splitAnnexB`, recordings), over the vendored sans-IO call stack from oxidezap/whatsapp-rust (wasm engine + DTLS/SCTP relay channel, Opus via opusscript, H.264 pass-through); call links (`createCallLink`, `queryCallLink`). Verified live with a second account. Group calls and joining links are not built yet.
- Group calls (experimental, signalling only): `startGroupCall` builds the call-scoped offer (roster lists only the calling device of our own account), applies the server's ordered roster/relay snapshots, installs the shared key a participant delivers, hangs up at the call service. Group media does not connect yet (relay answers a re-allocation with STUN error 452); joining call links, incoming group calls and the waiting room are not built.
