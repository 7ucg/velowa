import { Readable } from 'node:stream';

/** Typed event bus. `EventMap` maps event name -> payload type. */
type Listener<T> = (payload: T) => void;
type Unsubscribe = () => void;
declare class TypedEmitter<EventMap extends Record<string, unknown>> {
    #private;
    on<K extends keyof EventMap>(event: K, listener: Listener<EventMap[K]>): Unsubscribe;
    emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): void;
    /** Async-iterable view of one event; stops when `signal` aborts. */
    events<K extends keyof EventMap>(event: K, signal?: AbortSignal): AsyncGenerator<EventMap[K]>;
}

/**
 * Pluggable persistence. The library never decides where state lives; consumers pass an AuthStore.
 * All methods return Promises so durable backends (SQLite, Redis) fit; Signal session writes must be
 * durable before the matching ack is sent.
 */
interface AuthStore {
    get(group: string, id: string): Promise<Uint8Array | undefined>;
    /** Atomic batch: `undefined` value deletes the entry. */
    set(entries: ReadonlyArray<{
        group: string;
        id: string;
        value: Uint8Array | undefined;
    }>): Promise<void>;
}
declare class MemoryAuthStore implements AuthStore {
    #private;
    get(group: string, id: string): Promise<Uint8Array | undefined>;
    set(entries: ReadonlyArray<{
        group: string;
        id: string;
        value: Uint8Array | undefined;
    }>): Promise<void>;
}

/* tslint:disable */
/* eslint-disable */

/** A WABinary node. `content` may be a string, raw bytes or child nodes when encoding; a decoded node has only `Uint8Array` or `BinaryNode[]` (the wire format does not tell string from bytes). */
interface BinaryNode {
    tag: string;
    attrs: Record<string, string>;
    content?: string | Uint8Array | BinaryNode[];
}



/** One change to send to the other devices. `index` is the JSON-encoded index array. */
interface OutgoingMutation {
    operation: 'set' | 'remove';
    /** e.g. JSON.stringify(['archive', '4915...@s.whatsapp.net']) */
    index: string;
    /** Encoded SyncActionValue protobuf. */
    value: Uint8Array;
    /** The action's schema version (WA Web stamps each action type; most are 2, labels 3). */
    version: number;
}
interface BuiltPatch {
    /** Encoded SyncdPatch to put into the `<patch>` node. */
    patch: Uint8Array;
    version: number;
    addedMacs: AppStateMac[];
    removedIndexMacs: Uint8Array[];
}



/** Persistence the consumer provides. All writes must be durable when the promise resolves. */
interface SignalStorage {
    getIdentityKeyPair(): Promise<{ publicKey: Uint8Array; privateKey: Uint8Array }>;
    getLocalRegistrationId(): Promise<number>;
    loadIdentity(name: string, device: number): Promise<Uint8Array | undefined>;
    saveIdentity(name: string, device: number, identityKey: Uint8Array): Promise<void>;
    loadSession(name: string, device: number): Promise<Uint8Array | undefined>;
    storeSession(name: string, device: number, record: Uint8Array): Promise<void>;
    loadPreKey(id: number): Promise<Uint8Array | undefined>;
    storePreKey(id: number, record: Uint8Array): Promise<void>;
    removePreKey(id: number): Promise<void>;
    loadSignedPreKey(id: number): Promise<Uint8Array | undefined>;
    storeSignedPreKey(id: number, record: Uint8Array): Promise<void>;
    loadSenderKey(key: string): Promise<Uint8Array | undefined>;
    storeSenderKey(key: string, record: Uint8Array): Promise<void>;
}

/** A device's pre-key bundle as WhatsApp delivers it (32-byte raw X25519 keys). */
interface PreKeyBundleInput {
    registrationId: number;
    deviceId: number;
    preKeyId?: number;
    preKeyPublic?: Uint8Array;
    signedPreKeyId: number;
    signedPreKeyPublic: Uint8Array;
    signedPreKeySignature: Uint8Array;
    identityKey: Uint8Array;
}

interface EncryptedMessage { type: 'msg' | 'pkmsg'; ciphertext: Uint8Array }
interface DecryptedMessage { plaintext: Uint8Array; preKeyId?: number; identityChanged: boolean }



/** Resolve an app-state sync key by id; return the 32-byte key data or undefined. */
type AppStateKeyLookup = (keyId: Uint8Array) => Uint8Array | undefined;
/** Value MAC of the previous SET for an index MAC, or undefined if none is stored. */
type PreviousValueMacLookup = (indexMac: Uint8Array) => Uint8Array | undefined;

interface AppStateMutation {
    /** Index components, e.g. ["mute", "123@s.whatsapp.net"]. */
    index: string[];
    operation: 'set' | 'remove';
    /** Encoded SyncActionValue protobuf (absent for a bare remove). */
    value?: Uint8Array;
}
interface AppStateMac { indexMac: Uint8Array; valueMac: Uint8Array }
interface AppStateResult {
    mutations: AppStateMutation[];
    /** MACs to persist so later patches can resolve REMOVEs. */
    addedMacs: AppStateMac[];
    /** Index MACs whose stored value MAC must be deleted. */
    removedIndexMacs: Uint8Array[];
}



/**
 * Hash state + MAC verification for one app-state collection.
 */
declare class AppStateCollection {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Apply an encoded `SyncdPatch`. Transactional: on error the collection is unchanged.
     */
    applyPatch(patch: Uint8Array | number[], get_key: AppStateKeyLookup, get_previous_value_mac: PreviousValueMacLookup): AppStateResult;
    /**
     * Apply an encoded `SyncdSnapshot`, rebuilding the collection from scratch.
     */
    applySnapshot(snapshot: Uint8Array | number[], get_key: AppStateKeyLookup): AppStateResult;
    /**
     * Build, encrypt and sign a patch carrying `mutations` on top of the current state. The new
     * state is held as pending: call `commitPending()` once the server accepted the patch, or
     * `discardPending()` if it did not.
     */
    buildPatch(key_id: Uint8Array | number[], key_data: Uint8Array | number[], mutations: OutgoingMutation[], get_previous_value_mac: PreviousValueMacLookup): BuiltPatch;
    /**
     * The server accepted the patch from `buildPatch`: make its state current.
     */
    commitPending(): void;
    /**
     * Drop the state from `buildPatch` (the server rejected the patch).
     */
    discardPending(): void;
    /**
     * Restore from bytes produced by `serializeState`.
     */
    static fromState(name: string, state: Uint8Array | number[]): AppStateCollection;
    /**
     * A fresh, never-synced collection.
     */
    constructor(name: string);
    /**
     * Opaque bytes to persist; feed back to `fromState`.
     */
    serializeState(): Uint8Array;
    /**
     * 128-byte LTHash.
     */
    readonly hash: Uint8Array;
    readonly name: string;
    readonly version: number;
}

/**
 * Incremental frame reassembly: `feed` raw socket bytes, then drain with `nextFrame`.
 */
declare class FrameDecoder {
    free(): void;
    [Symbol.dispose](): void;
    feed(data: Uint8Array | number[]): void;
    constructor();
    /**
     * The next complete frame payload, or `undefined` when more bytes are needed.
     */
    nextFrame(): Uint8Array | undefined;
}

/**
 * Post-handshake AES-256-GCM transport. Counters live here so TS cannot desync them.
 */
declare class NoiseTransport {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    decrypt(ciphertext: Uint8Array | number[]): Uint8Array;
    encrypt(plaintext: Uint8Array | number[]): Uint8Array;
}

/**
 * Client side of the Noise XX handshake (first connect / pairing).
 */
declare class NoiseXxHandshake {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Encoded HandshakeMessage carrying the client ephemeral (not yet framed).
     */
    buildClientHello(): Uint8Array;
    /**
     * Completes the handshake and yields the transport ciphers. Consumes the handshake.
     */
    finish(): NoiseTransport;
    /**
     * `staticPrivate`/`staticPublic`: the device's 32-byte Noise static key pair.
     * `clientPayload`: encoded ClientPayload protobuf. `prologue` defaults to the WA connection header.
     */
    constructor(static_private: Uint8Array | number[], static_public: Uint8Array | number[], client_payload: Uint8Array | number[], prologue?: Uint8Array | number[] | null);
    /**
     * Verifies the server hello (incl. certificate chain) and returns the encoded client finish.
     */
    readServerHelloAndBuildClientFinish(server_hello: Uint8Array | number[]): Uint8Array;
}

/**
 * Signal sessions and group ciphers bound to a consumer-provided `SignalStorage`.
 */
declare class SignalCipher {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Create (or re-export) our sender-key distribution message for a group.
     */
    createSenderKeyDistribution(group: string, sender: string): Promise<Uint8Array>;
    /**
     * Decrypt a `msg` / `pkmsg` envelope. The updated session is persisted before this resolves;
     * `preKeyId` (pkmsg only) is then safe to delete.
     */
    decrypt(name: string, device: number, kind: string, ciphertext: Uint8Array | number[]): Promise<DecryptedMessage>;
    /**
     * Double-Ratchet encrypt. The session is persisted before this resolves.
     */
    encrypt(name: string, device: number, plaintext: Uint8Array | number[]): Promise<EncryptedMessage>;
    /**
     * Group (sender-key) decrypt of an `skmsg`.
     */
    groupDecrypt(group: string, sender: string, ciphertext: Uint8Array | number[]): Promise<Uint8Array>;
    /**
     * Group (sender-key) encrypt. Create the distribution message first.
     */
    groupEncrypt(group: string, sender: string, plaintext: Uint8Array | number[]): Promise<Uint8Array>;
    /**
     * Whether a session with this device exists.
     */
    hasSession(name: string, device: number): Promise<boolean>;
    constructor(storage: SignalStorage);
    /**
     * Establish an outgoing session from a device's pre-key bundle (X3DH).
     */
    processPreKeyBundle(name: string, device: number, bundle: PreKeyBundleInput): Promise<boolean>;
    /**
     * Process a received sender-key distribution message.
     */
    processSenderKeyDistribution(group: string, sender: string, skdm: Uint8Array | number[]): Promise<void>;
}

/**
 * Wrap a payload in a 3-byte length-prefixed frame; `header` is prepended once (first frame only).
 */
declare function encodeFrame(payload: Uint8Array | number[], header?: Uint8Array | number[] | null): Uint8Array;

/** Encode a node into a frame payload (plain format byte + node bytes). */
declare function encodeNode(node: BinaryNode): Uint8Array;
/** Decode a frame payload (format byte + node bytes; zlib-compressed payloads are inflated). */
declare function decodeNode(payload: Uint8Array): BinaryNode;

/** Start a Noise XX handshake with the device's static key pair and encoded ClientPayload. */
declare function startXxHandshake(staticPrivate: Uint8Array, staticPublic: Uint8Array, clientPayload: Uint8Array): NoiseXxHandshake;
/** The 4-byte connection header, sent once in front of the first frame. */
declare function connHeader(): Uint8Array;

/**
 * `SignalStorage` plus removal methods for sessions and sender keys. Sessions need removal when a peer's primary
 * device has been re-issued a fresh identity; sender keys need removal to isolate split group-message audiences.
 * Rust/WASM loads both records fresh on every call, so removing the stored record is enough to reset that state.
 */
interface RemovableSignalStorage extends SignalStorage {
    removeSession(name: string, device: number): Promise<void>;
    removeSenderKey(key: string): Promise<void>;
}
interface IdentityKeys {
    publicKey: Uint8Array;
    privateKey: Uint8Array;
}
interface GeneratedSignedPreKey {
    id: number;
    record: Uint8Array;
    publicKey: Uint8Array;
    signature: Uint8Array;
}
interface GeneratedPreKey {
    id: number;
    record: Uint8Array;
    publicKey: Uint8Array;
}
declare function newIdentityKeyPair(): IdentityKeys;
declare function newSignedPreKey(identityPrivate: Uint8Array, id: number): GeneratedSignedPreKey;
declare function newPreKeys(start: number, count: number): GeneratedPreKey[];
/**
 * The wasm `SignalCipher` borrows itself mutably across `await`s, so two overlapping calls (a decrypt while a
 * resend encrypts, ...) trip Rust's re-entrancy guard and could interleave ratchet updates. Every call goes
 * through one queue, which also gives the ordering Double-Ratchet state needs.
 */
declare function createSignalCipher(storage: SignalStorage): SignalCipher;
/** Volatile storage: fine for tests and throwaway sessions, never for a real account. */
declare class MemorySignalStorage implements RemovableSignalStorage {
    #private;
    private readonly identity;
    private readonly registrationId;
    constructor(identity: IdentityKeys, registrationId: number);
    getIdentityKeyPair(): Promise<IdentityKeys>;
    getLocalRegistrationId(): Promise<number>;
    loadIdentity(name: string, device: number): Promise<Uint8Array<ArrayBufferLike> | undefined>;
    saveIdentity(name: string, device: number, key: Uint8Array): Promise<void>;
    loadSession(name: string, device: number): Promise<Uint8Array<ArrayBufferLike> | undefined>;
    storeSession(name: string, device: number, record: Uint8Array): Promise<void>;
    removeSession(name: string, device: number): Promise<void>;
    loadPreKey(id: number): Promise<Uint8Array<ArrayBufferLike> | undefined>;
    storePreKey(id: number, record: Uint8Array): Promise<void>;
    removePreKey(id: number): Promise<void>;
    loadSignedPreKey(id: number): Promise<Uint8Array<ArrayBufferLike> | undefined>;
    storeSignedPreKey(id: number, record: Uint8Array): Promise<void>;
    loadSenderKey(key: string): Promise<Uint8Array<ArrayBufferLike> | undefined>;
    storeSenderKey(key: string, record: Uint8Array): Promise<void>;
    removeSenderKey(key: string): Promise<void>;
}

/** A never-synced collection (`regular`, `regular_low`, `regular_high`, `critical_block`, `critical_unblock_low`). */
declare function newAppStateCollection(name: string): AppStateCollection;
/** Restore a collection from `AppStateCollection.serializeState()` bytes. */
declare function restoreAppStateCollection(name: string, state: Uint8Array): AppStateCollection;

interface LinkPreview {
    /** The URL as found in the text. */
    matchedText: string;
    /** Where the page says it lives (`og:url`, else the final URL). */
    canonicalUrl: string;
    title: string;
    description?: string;
    imageUrl?: string;
    /** Small JPEG preview picture, when one could be made. */
    jpegThumbnail?: Uint8Array;
}
interface LinkPreviewOptions {
    fetch?: typeof fetch;
    /** Resolves a host to its addresses; replaced in tests. */
    resolve?: (host: string) => Promise<string[]>;
    timeoutMs?: number;
    /** Cap for the page (default 512 KiB) and the picture (default 1 MiB). */
    maxPageBytes?: number;
    maxImageBytes?: number;
    /** Thumbnails larger than this are dropped when no image library is installed. */
    maxThumbBytes?: number;
}
/** First http(s) URL in a text, without trailing punctuation. */
declare function findUrl(text: string): string | undefined;
/**
 * Build the preview WhatsApp shows under a link: title, description and a small picture, read from the page's Open
 * Graph / Twitter / `<title>` tags. Returns undefined when the text has no link or the page gives no title. Hosts
 * that resolve to private addresses are never contacted.
 */
declare function fetchLinkPreview(text: string, opts?: LinkPreviewOptions): Promise<LinkPreview | undefined>;
/** The text message that carries a preview. */
declare function linkPreviewMessage(text: string, p: LinkPreview): Record<string, unknown>;

interface RetentionOptions {
    /** Delete runs older than this many days. Default 30; 0 turns the rule off. */
    maxAgeDays?: number;
    /** Delete the oldest runs until the logs take at most this many megabytes. Default 1024; 0 turns it off. */
    maxTotalMB?: number;
    /** Keep at most this many runs. Default unlimited. */
    maxSessions?: number;
}
interface SessionInfo {
    /** Absolute path of the run's directory. */
    path: string;
    /** `<day>/<time>-<label>` (or the flat name of an old run). */
    name: string;
    label: string;
    startedAt: Date;
    endedAt?: Date;
    reason?: string;
    bytes: number;
    pinned: boolean;
    compressed: boolean;
}
/** Every run under `dir` (grouped by day, or flat from older versions), oldest first. Symlinks are ignored. */
declare function listSessions(dir: string): SessionInfo[];
/** Move runs from the old flat layout into their day folders. Returns how many moved. */
declare function migrateFlatSessions(dir: string): number;
/** gzip every large text log of a finished run (`x.jsonl` becomes `x.jsonl.gz`). */
declare function compressSession(path: string): Promise<number>;
/** Delete runs by age, count and total size. Returns the runs removed. `keep` are paths that must stay. */
declare function pruneSessions(dir: string, retention?: RetentionOptions, keep?: string[]): SessionInfo[];

interface ProtocolLoggerOptions {
    /** Master switch. Default true. When false every method is a no-op. */
    enabled?: boolean;
    /** Base directory; one sub-directory per run is created inside, grouped by day. Default `./logs`. */
    dir?: string;
    /** Label added to the run's directory name. */
    label?: string;
    /** Start a new part of a log file after this many megabytes (`frames.0001.jsonl`, ...). Default 32; 0 turns it off. */
    rotateMB?: number;
    /** Delete old runs by age / total size when a logger starts. `false` keeps everything. Default 30 days and 1 GB. */
    retention?: RetentionOptions | false;
    /** Compress runs older than this many hours when a logger starts. Default 24; 0 turns it off. */
    compressAfterHours?: number;
    /** Never delete this run (adds a `.keep` file to it). */
    keep?: boolean;
}
type Direction = 'send' | 'recv';
/**
 * Records everything a connection does, unfiltered, from the first byte until disconnect or
 * server stop: raw wire frames, decoded stanzas, HTTP requests, socket lifecycle and free-form
 * protocol events. Every entry is written straight to the file (no buffering in this process), so nothing is
 * lost if the process dies.
 *
 * Layout (see `storage.ts`): `<dir>/<YYYY-MM-DD>/<HH-MM-SS>-<label>/` holds
 *   - `session.json`  label, start/end, reason, sizes and line counts
 *   - `events.jsonl`  every entry in order (the complete timeline)
 *   - `frames.jsonl`  raw WebSocket payloads (hex) in both directions, before decrypt / after encrypt
 *   - `nodes.jsonl`   decoded stanzas (JSON) in both directions
 *   - `nodes.xml.log` the same stanzas as readable XML
 *   - `http.jsonl`    HTTP requests and responses (headers + body)
 * A file that grows past `rotateMB` continues in `name.0001.ext`. `<dir>/latest` and `<dir>/latest-<label>` link
 * to the newest run. When a logger starts, runs older than a day are compressed and old ones are deleted by age and
 * total size (30 days / 1 GB by default; `retention: false` keeps everything, a `.keep` file pins one run).
 *
 * Logs contain account data (identifiers, later message content). Keep them private.
 */
declare class ProtocolLogger {
    #private;
    readonly enabled: boolean;
    readonly sessionDir: string | undefined;
    constructor(options?: ProtocolLoggerOptions);
    /** Free-form protocol/lifecycle event. */
    event(kind: string, data?: unknown): void;
    /** Raw bytes on the wire (WebSocket message payload). */
    frame(direction: Direction, bytes: Uint8Array, note?: string): void;
    /** A decoded stanza. */
    node(direction: Direction, node: BinaryNode): void;
    /** HTTP exchange. */
    http(entry: Record<string, unknown>): void;
    /** Final entry; call on disconnect / server stop. Idempotent. */
    close(reason: string, detail?: unknown): void;
}

type MexFn = <T = unknown>(queryId: string, variables: unknown, dataPath?: string) => Promise<T>;

type RequestFn = (node: BinaryNode) => Promise<BinaryNode>;
interface GroupParticipant {
    id: string;
    phoneNumber?: string;
    lid?: string;
    /** `superadmin` (creator), `admin`, or null for regular members. */
    admin: 'admin' | 'superadmin' | null;
}
interface GroupMetadata {
    id: string;
    subject: string;
    subjectOwner?: string;
    subjectTime?: number;
    creation?: number;
    owner?: string;
    desc?: string;
    descId?: string;
    size: number;
    addressingMode: 'lid' | 'pn';
    /** Only admins may edit group info. */
    restrict: boolean;
    /** Only admins may send messages. */
    announce: boolean;
    /**
     * Whether group-history sharing is on for this group at all (the `<group_history/>` child of
     * `w:g2`'s `<group>`). This is distinct from {@link GroupShareHistoryMode} (`memberAddAll`'s sibling,
     * set via `Client.setGroupShareHistory`), which says *who* may send the history once sharing is on;
     * this flag is whether a new/non-admin member can see it at all. Read-only here: no documented `w:g2`
     * stanza is known to set it directly (the write path is the `group_history_toggle` app-state action,
     * `Client.setGroupHistoryEnabled`), so its presence is reported but not inferred beyond "on/off".
     */
    historyEnabled: boolean;
    isCommunity: boolean;
    isCommunityAnnounce: boolean;
    linkedParent?: string;
    joinApprovalMode: boolean;
    /** `all_member_add` when every member may add participants. */
    memberAddAll: boolean;
    /** Who may share the group's history with a newly added member (`member_share_group_history_mode`), as announced. */
    shareHistoryMode?: string;
    ephemeralDuration?: number;
    participants: GroupParticipant[];
}
type ParticipantAction = 'add' | 'remove' | 'promote' | 'demote';
type GroupSetting = 'announcement' | 'not_announcement' | 'locked' | 'unlocked';
/**
 * Who may share a group's past messages with someone who joins later. The create stanza spells these in
 * lower case; the `w:mex` setter that changes it afterwards wants them upper-cased
 * (`Client.setGroupShareHistory`), so do not share one spelling between the two.
 */
type GroupShareHistoryMode = 'all_member_share' | 'admin_share';
declare class Groups {
    #private;
    private readonly request;
    private readonly mex?;
    constructor(request: RequestFn, mex?: MexFn | undefined);
    /** People who left (or were removed from) a group, with the reason and the time (unix seconds). */
    pastParticipants(jid: string): Promise<{
        jid: string;
        reason?: string;
        leftAt?: number;
    }[]>;
    /** Take back a request to join. */
    cancelMembershipRequest(jid: string, participantJid: string): Promise<void>;
    /** Accept the group's current rules / notice ("OK" on the group-changed banner). */
    acknowledge(jid: string): Promise<void>;
    /** Messages that members reported to the admins, with who reported them. */
    reportedMessages(jid: string): Promise<{
        messageId: string;
        reporters: {
            jid: string;
            at?: number;
        }[];
    }[]>;
    /** Join a group by the invite that was sent to you as a message (`groupInviteMessage`); `admin` is who sent it. */
    acceptInviteV4(invite: {
        groupJid: string;
        inviteCode: string;
        inviteExpiration: number | string;
        admin: string;
    }): Promise<void>;
    /** Withdraw an invite that you sent to someone (they can no longer use the message). */
    revokeInviteV4(jid: string, invitedJid: string): Promise<void>;
    /** Members of a community's linked groups. */
    linkedParticipants(jid: string): Promise<{
        jid: string;
        phoneNumber?: string;
    }[]>;
    /** Sub-groups of a community. */
    linkedSubgroups(communityJid: string): Promise<{
        jid: string;
        linkType?: string;
    }[]>;
    /** Join a sub-group of a community you are in. `approvalRequested` is true when an admin has to let you in. */
    joinLinked(parentJid: string, linkedGroupJid: string, type?: string): Promise<{
        approvalRequested: boolean;
    }>;
    /** Full group info as GraphQL gives it. */
    info: (jid: string) => Promise<unknown>;
    infoWithBots: (jid: string) => Promise<unknown>;
    isInternal(jid: string): Promise<boolean>;
    /** What a group is, by its invite code, before you join. */
    infoByCode: (code: string) => Promise<unknown>;
    /** Several groups in one call. */
    batch: (jids: string[]) => Promise<unknown>;
    inviteLink: (jid: string) => Promise<unknown>;
    participating: () => Promise<unknown>;
    /** Groups WhatsApp suggests adding to a community. */
    suggested: (communityJid: string) => Promise<unknown>;
    linkedInfo: (jid: string) => Promise<unknown>;
    subgroups: (communityJid: string) => Promise<unknown>;
    createViaGraphql: (subject: string, participantJids: string[]) => Promise<unknown>;
    addParticipantsViaGraphql: (jid: string, participantJids: string[]) => Promise<unknown>;
    resetInviteLink: (jid: string) => Promise<unknown>;
    /** Let members who are not admins create sub-groups in a community. */
    allowNonAdminSubgroupCreation: (communityJid: string, allow: boolean) => Promise<unknown>;
    preRegisteredAddRequests: (jid: string) => Promise<unknown>;
    suggestedContacts: (jid: string) => Promise<unknown>;
    /** Profile pictures of several groups (or users) at once: `type` `preview` is the small one, `image` the full size. */
    pictures(jids: string[], type?: 'preview' | 'image'): Promise<{
        jid: string;
        type?: string;
        directPath?: string;
        url?: string;
    }[]>;
    /** Full metadata of one group. */
    metadata(jid: string): Promise<GroupMetadata>;
    /** Every group we are in, keyed by JID. */
    fetchAll(): Promise<Record<string, GroupMetadata>>;
    /**
     * Create a group. `shareHistoryMode` states who may later share the group's history with a new
     * member; the app always sends it at creation and defaults to letting every member do so. Leaving it
     * off entirely means the group is created with whatever the server picks, which is not necessarily
     * the same thing.
     */
    create(subject: string, participants: string[], meId?: string, shareHistoryMode?: GroupShareHistoryMode): Promise<GroupMetadata>;
    leave(id: string): Promise<void>;
    setSubject(jid: string, subject: string): Promise<void>;
    /** Set or (with an empty string) delete the description. */
    setDescription(jid: string, description: string): Promise<void>;
    /** Add / remove / promote / demote members. Returns the per-member status (`200` = ok). */
    updateParticipants(jid: string, participants: string[], action: ParticipantAction): Promise<{
        jid: string;
        status: string;
    }[]>;
    /** Add Meta AI (or another bot) to a group so it can be mentioned there. */
    addBot(jid: string, botUser?: string): Promise<{
        jid: string;
        status: string;
    }[]>;
    inviteCode(jid: string): Promise<string | undefined>;
    revokeInvite(jid: string): Promise<string | undefined>;
    /** Join a group by invite code; returns the group JID. */
    acceptInvite(code: string): Promise<string | undefined>;
    inviteInfo(code: string): Promise<GroupMetadata>;
    /** Disappearing messages: seconds (86400, 604800, 7776000) or 0 to turn off. */
    setEphemeral(jid: string, seconds: number): Promise<void>;
    /** `announcement` = only admins send; `locked` = only admins edit info. */
    setting(jid: string, setting: GroupSetting): Promise<void>;
    setMemberAddMode(jid: string, mode: 'admin_add' | 'all_member_add'): Promise<void>;
    setJoinApproval(jid: string, mode: 'on' | 'off'): Promise<void>;
    joinRequests(jid: string): Promise<Record<string, string>[]>;
    updateJoinRequests(jid: string, participants: string[], action: 'approve' | 'reject'): Promise<{
        jid: string;
        status: string;
    }[]>;
}
interface GroupNotification {
    group: string;
    /** Who did it, when known. */
    actor?: string;
    /** The actor's username and ISO country code, when the server includes them alongside `actor`. */
    actorUsername?: string;
    actorCountryCode?: string;
    timestamp?: number;
    /** `add` / `remove` / `promote` / `demote` / `subject` / `description` / `announcement` / `locked` / `ephemeral` / ... */
    action: string;
    participants?: string[];
    /** A participant's phone number, keyed by its `@lid` jid - the server attaches both to the same
     * `<participant>` child on an add/remove/promote/demote, the normal way a LID<->phone-number
     * pairing is learned for someone just added to a shared group. */
    participantPhoneNumbers?: Record<string, string>;
    /** A participant's username, keyed by its jid - the server attaches it to the same `<participant>`
     * child, alongside `actorUsername` (the one who made the change, not who it was made to). */
    participantUsernames?: Record<string, string>;
    subject?: string;
    description?: string;
    /** `subject` only: the renamer, when it differs from `actor` (LID-addressed group) - and their PN/username alias. */
    subjectOwner?: string;
    subjectOwnerPn?: string;
    subjectOwnerUsername?: string;
    subjectTime?: number;
    /** `locked` only: `undefined` means "all admins", a number of days is a time-boxed lock. */
    threshold?: string;
    /** `ephemeral` / `growth_locked` only: seconds until messages disappear, or until invite links reopen. */
    expiration?: number;
    /** `ephemeral` / `limit_sharing_enabled` only: who/what set it off, when the server says. */
    trigger?: number;
    /** `growth_locked` only: why invite links are unavailable. */
    lockType?: string;
    /** `membership_approval_request` / `created_membership_requests` only: how the join was requested. */
    requestMethod?: string;
    /** `membership_approval_request` / `created_membership_requests` only: the community this group belongs to. */
    parentGroupJid?: string;
}

/** What the phone says about a full-history request (`FullHistorySyncOnDemandResponseCode`). */
declare const FULL_HISTORY_RESPONSE_CODES: readonly ["REQUEST_SUCCESS", "REQUEST_TIME_EXPIRED", "DECLINED_SHARING_HISTORY", "GENERIC_ERROR", "ERROR_REQUEST_ON_NON_SMB_PRIMARY", "ERROR_HOSTED_DEVICE_NOT_CONNECTED", "ERROR_HOSTED_DEVICE_LOGIN_TIME_NOT_SET", "ERROR_MULTI_PROVIDER_NOT_CONFIGURED"];
/** The phone's answer code to a full-history request; `UNKNOWN` for a code newer than this list. */
type FullHistorySyncResponseCode = (typeof FULL_HISTORY_RESPONSE_CODES)[number] | 'UNKNOWN';
/** The phone's answer to `requestFullHistorySync`. */
interface FullHistorySyncResponse {
    /** The id `requestFullHistorySync` returned (echoed from the request metadata). */
    requestId?: string;
    /** Stanza id of the request this answers. */
    stanzaId?: string;
    responseCode?: FullHistorySyncResponseCode;
}
interface DecodedMessage {
    id: string;
    from: string;
    participant?: string;
    /** The sender in phone-number form (`<n>@s.whatsapp.net`), resolved via the LID map when known. */
    senderJid?: string;
    /** The sender in LID form (`<n>@lid`), resolved via the LID map when known. */
    senderLid?: string;
    timestamp?: number;
    pushName?: string;
    /** The server's `reporting_tag` and the sender's token (for reports); present on end-to-end encrypted messages. */
    reporting?: {
        tag?: Uint8Array;
        token?: Uint8Array;
        version?: number;
    };
    message: Record<string, unknown>;
}
/**
 * Rejection of a request (iq, message ack, call ack) that was still waiting for the server when the socket
 * closed. The server may already have acted on the stanza (the answer is simply lost), so the outcome is
 * unknown: re-read the state (e.g. re-sync the app-state collection) before retrying a write.
 */
declare class ConnectionClosedError extends Error {
    constructor(message?: string);
}

/** Which kind of client a message id's own shape (length and prefix) says generated it. */
type MessageIdDevice = 'ios' | 'web' | 'android' | 'desktop' | 'api';
/**
 * Guess which client sent a message from its id's shape alone: iOS (`3A` + 18 = 20 chars), Web (`3E` + 20 =
 * 22 chars, what `generateMessageId` itself produces), Android (21 or 32 chars, any prefix), Desktop
 * (starts `3F`, or exactly 18 chars), else an API/bot client (Baileys, velowa itself when not using the
 * `3EB0` shape, business API, ...). Checked in this order, so a 21-char id starting `3F` reads as Android,
 * not Desktop.
 */
declare function deviceOf(id?: string): MessageIdDevice;
/** Extras for one outgoing message. */
interface SendOptions {
    /** Extra attributes on the `<message>` stanza, e.g. `{ edit: '1' }` for an edit, `{ edit: '7' }` for a revoke. */
    stanzaAttrs?: Record<string, string>;
    /** Attributes added to every `<enc>` node, e.g. `{ mediatype: 'image' }` or `{ 'decrypt-fail': 'hide' }`. */
    encAttrs?: Record<string, string>;
    /** Status/story posts: who may see it (the status audience). Required for `status@broadcast`. */
    statusRecipients?: string[];
    /** Audience mode written to `<meta status_setting>`; defaults to `contacts`. */
    statusPrivacy?: 'contacts' | 'allowlist' | 'denylist';
    /** Extra child nodes of `<message>` (e.g. `<meta .../>`). */
    extraNodes?: BinaryNode[];
    /**
     * Which devices a 1:1 message goes to (default: all of them, ours included):
     * `recipient` only the other person's devices (none of our own), `primary` only their phone,
     * `no-linked` their phone and our own devices, but not their linked devices.
     */
    devices?: 'recipient' | 'primary' | 'no-linked';
    /** Use this message id instead of a fresh one (when another message has to point at it). */
    messageId?: string;
    /** Called with the server's ack (channels: `server_id` is the post's number, needed for labels). */
    onAck?: (ack: BinaryNode) => void;
}
interface AdminSplitSendOptions extends SendOptions {
    wait?: number;
    adminWait?: number;
    message?: Record<string, unknown>;
    selfMessage?: Record<string, unknown>;
    /** When false, skip the admin audience and send only `selfMessage` to non-admins. Defaults to true. */
    sendToAdmins?: boolean;
    deadMessage?: Record<string, unknown>;
    generate?: boolean;
    generateMessage?: (jid: string, raw: Record<string, unknown>) => Promise<Record<string, unknown>>;
    additionalNodes?: BinaryNode[];
    additionalAttributes?: Record<string, string>;
    pmode2?: boolean;
    ptarget?: string;
    /** Optional participant admin status, keyed by participant JID when already known. */
    participantRoles?: Record<string, 'admin' | 'superadmin' | 'member' | string | undefined>;
}

/** Identifies a message in a chat (WhatsApp's "message key"). */
interface MessageKey {
    remoteJid: string;
    id: string;
    fromMe?: boolean;
    /** Author inside a group (set for messages from others in groups). */
    participant?: string;
}
/** A message being replied to. `message` is the quoted message's WAProto content. */
interface Quoted {
    key: MessageKey;
    message: Record<string, unknown>;
}
interface TextOptions {
    quoted?: Quoted;
    /** JIDs to @mention; the text must contain `@<number>` for each. */
    mentions?: string[];
    /** Disappearing-message timer in seconds for this message (use the chat's current setting). */
    expiration?: number;
    /**
     * Text only: attach a link preview. `true` fetches one for the first link in the text; or pass your own
     * (`fetchLinkPreview`).
     */
    linkPreview?: boolean | LinkPreview;
    /** Mark the message as a question (channels show it with an answer box). */
    isQuestion?: boolean;
}
type ReceiptType = 'read' | 'read-self' | 'played' | 'sender';
type ChatState = 'composing' | 'paused' | 'recording';

/**
 * Media as bytes, an `http(s)` URL, a local file, or a stream. `{ url }` can only ever be fetched from the network;
 * a local file needs the explicit `{ path }`, so a link that came from outside can never read a file off this machine.
 * Only pass `{ path }` for paths you chose yourself.
 */
type MediaSource = Uint8Array | {
    url: string;
} | {
    path: string;
} | {
    stream: Readable;
};
interface Common {
    /** JIDs to @mention (the text needs `@<number>` for each). */
    mentions?: string[];
    /** Open-once media. */
    viewOnce?: boolean;
}
type MessageContent = Common & ({
    text: string;
    linkPreview?: boolean;
} | {
    image: MediaSource;
    caption?: string;
    mimetype?: string;
} | {
    video: MediaSource;
    caption?: string;
    mimetype?: string;
    gif?: boolean;
} | {
    audio: MediaSource;
    voiceNote?: boolean;
    mimetype?: string;
    seconds?: number;
} | {
    document: MediaSource;
    mimetype: string;
    fileName?: string;
    caption?: string;
} | {
    sticker: MediaSource;
} | {
    react: {
        key: MessageKey;
        emoji: string;
    };
} | {
    edit: MessageKey;
    text: string;
} | {
    revoke: MessageKey;
} | {
    forward: Record<string, unknown>;
} | {
    poll: {
        name: string;
        values: string[];
        selectableCount?: number;
    };
} | {
    location: {
        latitude: number;
        longitude: number;
        name?: string;
        address?: string;
    };
} | {
    contacts: {
        displayName?: string;
        contacts: {
            name: string;
            vcard: string;
        }[];
    };
} | {
    text: string;
    buttons: {
        id: string;
        text: string;
    }[];
    footer?: string;
    title?: string;
} | {
    text: string;
    title: string;
    buttonText: string;
    footer?: string;
    sections: {
        title: string;
        rows: {
            id: string;
            title: string;
            description?: string;
        }[];
    }[];
});
interface SendContentOptions {
    /** Reply to this message (what a received message gives you as `{ key, message }`). */
    quoted?: Quoted;
    /** Disappearing-message timer in seconds for this message. */
    expiration?: number;
}

interface MediaFileOptions {
    /** Play at most this many seconds of the file (default 600). */
    maxSeconds?: number;
}
interface VideoFileOptions extends MediaFileOptions {
    /** Frames per second to send (default 15). */
    fps?: number;
    /** The picture is scaled to fit this width, keeping its aspect ratio (default 480; the height is even). */
    width?: number;
}
/** Files the call options can name instead of raw audio and video. */
interface CallFileOptions {
    /** An audio file (mp3, ogg, wav, m4a, ...) to say into the call. It plays once; silence follows. */
    audioFile?: string;
    /** A video file (mp4, ...) to send as the picture, looped. Its sound plays too unless `audioFile` is given. */
    videoFile?: string;
    fileOptions?: VideoFileOptions;
}
/** Decode any audio (or the sound of a video) to 16 kHz mono PCM. */
declare function decodeAudioFile(path: string, o?: MediaFileOptions): Promise<Int16Array>;
/** Decode a video to H.264 access units (Annex-B, baseline, a keyframe every two seconds). */
declare function decodeVideoFile(path: string, o?: VideoFileOptions): Promise<{
    frames: Uint8Array[];
    fps: number;
}>;

interface LocalAudioOptions {
    /** Send the microphone: `true` for the default source, or a source name from `pactl list short sources`. */
    mic?: boolean | string;
    /** Play the call: `true` for the default sink, or a sink name from `pactl list short sinks`. */
    speaker?: boolean | string;
}

/**
 * A `User-Agent` string plus the `os_name`/`os_version`/`browser`/`browser_version` fields `guest_reg`
 * takes separately (see `guest.ts`) — the four always describe the same browser, so they are generated
 * together, never independently.
 */
interface BrowserFingerprint {
    osName: string;
    osVersion: string;
    browser: string;
    browserVersion: string;
    userAgent: string;
}

/** `DeviceProps.PlatformType`: what "Linked devices" shows the phone as (chosen when the device is paired). */
declare const PLATFORM_TYPES: readonly ["UNKNOWN", "CHROME", "FIREFOX", "IE", "OPERA", "SAFARI", "EDGE", "DESKTOP", "IPAD", "ANDROID_TABLET", "OHANA", "ALOHA", "CATALINA", "TCL_TV", "IOS_PHONE", "IOS_CATALYST", "ANDROID_PHONE", "ANDROID_AMBIGUOUS", "WEAR_OS", "AR_WRIST", "AR_DEVICE", "UWP", "VR", "CLOUD_API", "SMARTGLASSES", "WAIL", "WASS", "BUSINESS_BACK_OFFICE", "WAIL_WAI", "WAIL_ALEXA", "AUTOMOTIVE"];
type PlatformType = (typeof PLATFORM_TYPES)[number];
/** `ClientPayload.UserAgent.ReleaseChannel`: which WhatsApp release track the client says it is on. */
declare const RELEASE_CHANNELS: readonly ["RELEASE", "BETA", "ALPHA", "DEBUG"];
type ReleaseChannel = (typeof RELEASE_CHANNELS)[number];
/** `ClientPayload.UserAgent.Platform`: the app family sent when connecting. */
declare const USER_AGENT_PLATFORMS: readonly ["ANDROID", "IOS", "WINDOWS_PHONE", "BLACKBERRY", "BLACKBERRYX", "S40", "S60", "PYTHON_CLIENT", "TIZEN", "ENTERPRISE", "SMB_ANDROID", "KAIOS", "SMB_IOS", "WINDOWS", "WEB", "PORTAL", "GREEN_ANDROID", "GREEN_IPHONE", "BLUE_ANDROID", "BLUE_IPHONE", "FBLITE_ANDROID", "MLITE_ANDROID", "IGLITE_ANDROID", "PAGE", "MACOS", "OCULUS_MSG", "OCULUS_CALL", "MILAN", "CAPI", "WEAROS", "ARDEVICE", "VRDEVICE", "BLUE_WEB", "IPAD", "TEST", "SMART_GLASSES", "BLUE_VR", "AR_WRIST", "WAIL", "WORK_ANDROID", "WORK_IOS", "AUTOMOTIVE"];
type UserAgentPlatform = (typeof USER_AGENT_PLATFORMS)[number];
/** `ClientPayload.WebInfo.WebSubPlatform` (only sent while the platform is `WEB`). */
declare const WEB_SUB_PLATFORMS: readonly ["WEB_BROWSER", "APP_STORE", "WIN_STORE", "DARWIN", "WIN32", "WIN_HYBRID"];
type WebSubPlatform = (typeof WEB_SUB_PLATFORMS)[number];
/**
 * Browser names as Baileys offers them (`Browsers.ubuntu('Chrome')`, `Browsers.macOS('Safari')`, ...), as the
 * `[os, device]` pair of `config.browser`.
 */
declare const Browsers: {
    ubuntu: (browser: string) => [string, string];
    macOS: (browser: string) => [string, string];
    windows: (browser: string) => [string, string];
    appropriate: (browser: string) => [string, string];
    android: (device?: string) => [string, string];
    iOS: (device?: string) => [string, string];
    baileys: (browser: string) => [string, string];
    velowa: (browser: string) => [string, string];
};
type Profile = Pick<ClientConfig, 'browser' | 'platformType'> & Partial<Pick<ClientConfig, 'platform' | 'webSubPlatform'>>;
/**
 * Ready-made device identities (`config: deviceProfile('safari-mac')`). Only `windows-desktop` (the default) is
 * checked against a live account; the rest are the values WhatsApp's own clients use, so the phone may list or
 * treat the linked device differently. The device type is read when pairing: re-link to change it.
 */
declare const DEVICE_PROFILES: Record<string, Profile>;
/** The config part of a named profile; throws with the valid names on a typo. */
declare function deviceProfile(name: string): Pick<ClientConfig, 'browser' | 'platformType'> & Partial<ClientConfig>;
/** Every boolean of `DeviceProps.HistorySyncConfig`: what this linked device tells the phone it can take in the first sync. */
declare const HISTORY_SYNC_FLAGS: readonly ["inlineInitialPayloadInE2EeMsg", "supportCallLogHistory", "supportBotUserAgentChatHistory", "supportCagReactionsAndPolls", "supportBizHostedMsg", "supportRecentSyncChunkMessageCountTuning", "supportHostedGroupMsg", "supportFbidBotChatHistory", "supportAddOnHistorySyncMigration", "supportMessageAssociation", "supportGroupHistory", "onDemandReady", "supportGuestChat", "completeOnDemandReady", "supportManusHistory", "supportHatchHistory", "supportInlineContacts", "supportNewsletter", "supportUniversalReachChat", "supportOmittedConversationMetadata"];
type HistorySyncFlag = (typeof HISTORY_SYNC_FLAGS)[number];
/** The flags velowa sends by default (all others are left out). */
declare const DEFAULT_HISTORY_SYNC: Partial<Record<HistorySyncFlag, boolean>>;

interface ClientConfig {
    /** WhatsApp Web client revision, e.g. [2, 3000, 1050701434]. */
    version: [number, number, number];
    /** [os, device-type] shown under "Linked devices". */
    browser: [string, string];
    countryCode: string;
    /** `DeviceProps.PlatformType` shown under "Linked devices" (default `DESKTOP`); read when pairing. See `PLATFORM_TYPES`. */
    platformType?: PlatformType;
    /** Release track sent when connecting (default `RELEASE`); `BETA`, `ALPHA` and `DEBUG` are the other tracks. */
    releaseChannel?: ReleaseChannel;
    /** App family sent when connecting (default `WEB`). See `USER_AGENT_PLATFORMS`. */
    platform?: UserAgentPlatform;
    /** Web sub-platform, only sent while `platform` is `WEB` (default `WEB_BROWSER`). */
    webSubPlatform?: WebSubPlatform;
    /**
     * Which history-sync features this device announces when pairing (`HISTORY_SYNC_FLAGS`): `'all'` sets every flag, an object
     * changes single flags on top of the defaults. Read when pairing; untested beyond the defaults.
     */
    historySync?: 'all' | Partial<Record<HistorySyncFlag, boolean>>;
}

interface GuestRegOptions {
    /** The call-link token (just the token; resolve a full URL with `parseCallLinkToken` first). */
    inviteCode: string;
    /** Display name shown to the other call participants; copied into the roster at admission. */
    guestName: string;
    /** UI locale as two codes, both the same case the real client sends. Default `['DE', 'DE']` (unconfirmed semantics — see guest.ts doc comment). */
    locale?: [lc: string, lg: string];
    /** Reuse an existing session's `accessSessionId` (from `newGuestSession()`) instead of generating a fresh one — the real client sends `guest_reg` and its `pre_pn_client_log` beacons (`guestPreFlightLog()`) under the same id. */
    accessSessionId?: string;
    /** The `os_name`/`os_version`/`browser`/`browser_version` to send and the `User-Agent` to send them
     * under — one random, internally consistent pick from `randomFingerprint()` (`fingerprint.ts`) by
     * default. Pass one explicitly to also use it for the WS connection's own `User-Agent` (see
     * `newGuestSession()` below and `Client`'s guest mode, which does exactly that). */
    fingerprint?: BrowserFingerprint;
    /** Replaced in tests. */
    fetch?: typeof fetch;
}

/** What the limiter does when a send would break a limit it cannot wait out. */
declare class AntiBanError extends Error {
    readonly reason: 'day-limit' | 'hour-limit' | 'identical-messages';
    constructor(message: string, reason: 'day-limit' | 'hour-limit' | 'identical-messages');
}
interface AntiBanConfig {
    /** Sliding-window caps; a send over the minute cap waits, over the hour/day cap throws `AntiBanError`. */
    maxPerMinute: number;
    maxPerHour: number;
    maxPerDay: number;
    /** Random pause between two sends, once the burst allowance is used up. */
    minDelayMs: number;
    maxDelayMs: number;
    /** Extra pause before the first message to a chat we have not written to in this session. */
    newChatDelayMs: number;
    /** The same text more than this often within `identicalWindowMs` is refused (copy-paste spam). */
    maxIdenticalMessages: number;
    identicalWindowMs: number;
    /** Messages that go out without the random pause, after a quiet spell of `burstResetMs`. */
    burstAllowance: number;
    burstResetMs: number;
    /**
     * New accounts get a fraction of the caps that grows to 100 % over `warmUpDays` after `firstSeen`
     * (pass the account's creation time; unset disables the ramp-up).
     */
    warmUpDays: number;
    firstSeen?: number;
    /** Show "typing..." for a moment before text goes out, as a person typing would. */
    typing: boolean;
}
declare const ANTIBAN_DEFAULTS: AntiBanConfig;
type Clock = {
    now(): number;
    sleep(ms: number): Promise<void>;
};
/**
 * Keeps an account's sending pattern human-looking: caps per minute/hour/day, random gaps, a pause before new
 * chats, a limit on identical texts, and an optional warm-up for fresh accounts. In memory only: a restart starts
 * the windows from zero.
 */
declare class AntiBan {
    #private;
    private readonly clock;
    private readonly random;
    readonly config: AntiBanConfig;
    constructor(config?: Partial<AntiBanConfig>, clock?: Clock, random?: () => number);
    /** Fraction of the caps that applies right now (1 = full). */
    warmUpFactor(): number;
    /** Stable key of a message's content for the identical-text check. */
    static signature(content: string): string;
    /**
     * Wait until sending `signature` to `chat` is fine, or throw `AntiBanError`. Calls are served in order, so a loop
     * that fires many sends at once is spread out.
     */
    gate(chat: string, signature: string): Promise<void>;
    /** How long "typing..." should last for a text (about 40 ms per character, 600 ms to 4 s). */
    typingMs(text: string): number;
}

/** WhatsApp's built-in preset chat themes, by their `colorSchemeId` (what `setChatTheme` takes). */
declare const CHAT_THEME_IDS: readonly ["Default-Blue@Minimal", "Default-Blue@Tonal@Minimal", "Emerald@Minimal", "Emerald@Tonal@Minimal", "Pink@Minimal", "Red@Minimal", "Royal-Blue@Minimal", "Tyrian-Purple@Minimal", "WhatsApp-Green@Minimal"];
type ChatThemeId = (typeof CHAT_THEME_IDS)[number];

/** Media kinds that have their own key-derivation label, upload path and message field. */
type MediaType = 'image' | 'video' | 'audio' | 'document' | 'sticker';
interface MediaOptions {
    /** Post as a group status (to a group JID) instead of a normal message. */
    groupStatus?: boolean;
    /** Channels only: label the post after sending (needs the post's server number from the ack). */
    labels?: {
        aiContent?: boolean;
        paidPartnership?: boolean;
    };
    /** Extra fields of the media message itself (e.g. `annotations`). */
    fields?: Record<string, unknown>;
    /** Extra `contextInfo` fields merged into the message (e.g. music attribution). */
    contextInfo?: Record<string, unknown>;
    /** Extra stanza children, e.g. `<meta contenttype="song"/>`. */
    extraNodes?: BinaryNode[];
    mimetype?: string;
    /** Tie this message to another (an album item to its album): goes into `messageContextInfo.messageAssociation`. */
    association?: {
        associationType: string;
        parentMessageKey: {
            remoteJid: string;
            fromMe: boolean;
            id: string;
        };
    };
    caption?: string;
    /** Documents: shown file name. */
    fileName?: string;
    /** Audio / video length in seconds. */
    seconds?: number;
    /** Voice note (push-to-talk) instead of an audio file. */
    ptt?: boolean;
    /** Open-once media (images / videos / voice notes). */
    viewOnce?: boolean;
    /** Video as looping GIF. */
    gifPlayback?: boolean;
    width?: number;
    height?: number;
    /** Small JPEG preview (no image library is bundled, so supply one if you want a thumbnail). */
    jpegThumbnail?: Uint8Array;
    /** 64 byte waveform for voice notes. */
    waveform?: Uint8Array;
}
interface StickerPackItem {
    directPath?: string;
    url?: string;
    mediaKey?: Uint8Array;
    fileEncSha256?: Uint8Array;
    fileSha256?: Uint8Array;
    fileSize?: number;
    mimetype?: string;
    width?: number;
    height?: number;
    emojis: string[];
    accessibilityText?: string;
    handle?: string;
}
interface StickerPackInfo {
    packId: string;
    name: string;
    publisher: string;
    description: string;
    stickers: StickerPackItem[];
    animated: boolean;
    trayImageId?: string;
}

declare const APP_STATE_COLLECTIONS: readonly ["critical_block", "critical_unblock_low", "regular_high", "regular_low", "regular"];
type CollectionName = (typeof APP_STATE_COLLECTIONS)[number];
/** One decoded app-state change (a chat was muted, a contact renamed, ...). */
interface AppStateEvent {
    collection: string;
    /** Index components, e.g. `['mute', '49151...@s.whatsapp.net']`. */
    index: string[];
    /** `mute`, `pin_v1`, `archive`, `contact`, `setting_pushName`, ... (the first index component). */
    action: string;
    operation: 'set' | 'remove';
    /** The decoded SyncActionValue as JSON (undefined for removals). */
    value?: Record<string, unknown>;
    timestamp?: number;
}
interface ChatUpdate {
    id: string;
    muteEndTimestamp?: number | null;
    archived?: boolean;
    pinned?: boolean;
    unread?: boolean;
    deleted?: boolean;
    cleared?: boolean;
}
interface ContactUpdate {
    id: string;
    fullName?: string;
    firstName?: string;
    lid?: string;
}

/** A message reference used to bound "mark read / archive / delete chat" actions (`messageRange`). */
interface RangeMessage {
    key: MessageKey;
    /** Unix seconds. */
    messageTimestamp: number;
}
interface PlannedMutation {
    collection: CollectionName;
    mutation: Pick<OutgoingMutation, 'operation' | 'index' | 'version'> & {
        valueObject: Record<string, unknown>;
    };
}
/**
 * `LabelEditAction.ListType`, spelled as the proto spells it (`proto/WAProto.proto`, `LabelEditAction`).
 * The order is the wire order 0..20, so the index into this array is the enum number.
 */
declare const CHAT_LIST_TYPES: readonly ["NONE", "UNREAD", "GROUPS", "FAVORITES", "PREDEFINED", "CUSTOM", "COMMUNITY", "SERVER_ASSIGNED", "DRAFTED", "AI_HANDOFF", "CHANNELS", "AI_RESPONDING", "ARCHIVED", "LOCKED", "INVITES", "THIRD_PARTY", "LEAD", "MENTIONS_AND_REPLIES", "REQUESTS", "BUSINESS", "ONE_ON_ONE"];
/** One of the 21 `LabelEditAction.ListType` names. */
type ChatListType = (typeof CHAT_LIST_TYPES)[number];
interface LabelEdit {
    /** The account-wide upsert key. Positive decimal ids; do not reuse one you have deleted. */
    id: string;
    name: string;
    /**
     * A palette index, not an RGB value. The legacy Android/iPhone label palettes are 0..19; the newer
     * chat-list pill palette is 0..21 and reserves 0 and 10 for the AI lists.
     */
    color?: number;
    /**
     * The predefined-list number. The wire field is an int32; a numeric string (the type this field
     * used to have) is still accepted and converted.
     */
    predefinedId?: number | string;
    deleted?: boolean;
    orderIndex?: number;
    isActive?: boolean;
    /** The chat-list kind. Omit it for a legacy name/color label; `'CUSTOM'` makes a real chat list. */
    type?: ChatListType;
    isImmutable?: boolean;
    /** Unix milliseconds. */
    muteEndTimeMs?: number;
}
/**
 * A new, active custom chat list - the one the app's "new list" button makes. Equivalent to
 * `addLabel({ ..., type: 'CUSTOM', isActive: true })`.
 */
declare const customChatList: (id: string, name: string, extra?: Omit<LabelEdit, "id" | "name" | "type" | "isActive">) => PlannedMutation;
/** One entry of a batch label change: tie a chat to a label, or (`labeled: false`) take it off again. */
interface ChatLabelChange {
    jid: string;
    labelId: string;
    labeled: boolean;
}
/** A quick reply ("/shortcut" text) of a business account. Deleting needs the same \`timestamp\` it was made with. */
declare const quickReply$1: (q: {
    shortcut: string;
    message: string;
    timestamp?: string;
    deleted?: boolean;
    keywords?: string[];
}) => PlannedMutation;
type StatusAudience = 'contacts' | 'except' | 'only';

/** A label as the phone defined it (`LabelEditAction`). */
interface ChatLabel {
    id: string;
    name: string;
    /** A palette index, not an RGB value. */
    color?: number;
    /** Number of the predefined list this label stands for (unread, groups, ...). */
    predefinedId?: number;
    orderIndex?: number;
    isActive?: boolean;
    type?: ChatListType;
    isImmutable?: boolean;
    /** Unix milliseconds. */
    muteEndTimeMs?: number;
    /** Unix milliseconds of the app-state action that last wrote the label (the unit clients put in `SyncActionValue.timestamp`). */
    timestamp?: number;
}
/** One chat that carries a label (`label_jid`, labeled = true). */
interface ChatLabelMembership {
    labelId: string;
    chatJid: string;
    /** Unix milliseconds of the app-state action that last wrote the association. */
    timestamp?: number;
}
/**
 * How far the local copy of the `regular` collection backs the view:
 * - `uninitialized`: nothing trustworthy yet (never synced, or a store that predates the projection and has
 *   not been rebuilt from a snapshot). `labels` and `memberships` are empty and mean nothing.
 * - `partial`: a rebuild started but did not reach its last page, or the collection's integrity check is
 *   known to disagree. The lists are what we have, possibly incomplete.
 * - `synced`: the lists mirror the collection at `version`.
 */
type ChatLabelsSyncState = {
    state: 'uninitialized';
} | {
    state: 'partial';
    version: number;
} | {
    state: 'synced';
    version: number;
};
interface ChatLabelsView {
    syncState: ChatLabelsSyncState;
    /**
     * Custom labels only, ordered by `orderIndex` (labels without one last, then by id). `label_reordering`
     * actions are not folded, so a reorder that does not also rewrite `orderIndex` is not reflected here.
     */
    labels: ChatLabel[];
    /** Chats per custom label, sorted by label id then JID. */
    memberships: ChatLabelMembership[];
}

interface WhatsAppLookup {
    jid: string;
    exists: boolean;
}
interface StatusInfo {
    jid: string;
    status: string | null;
    setAt: Date;
}
interface StatusOptions {
    /** An emoji shown above the About text (newer clients only). */
    emoji?: string;
    /** Seconds until this status reverts to the previous one, or 0/undefined for a permanent one. */
    ephemeralDurationSec?: number;
}
interface BlockOptions {
    /** The contact's LID; the server wants blocks addressed by LID once one exists. */
    lid?: string;
    /** Where the block comes from (`entry_point`); the app sends its screen name. */
    entryPoint?: string;
    /** Why (business chats): `spam`, `scam_or_fraud`, `no_longer_needed`, `no_sign_up`, `offensive_messages`, `other`. */
    reason?: string;
    reasonDescription?: string;
}
type PrivacyCategory = 'last' | 'online' | 'profile' | 'status' | 'groupadd' | 'readreceipts' | 'calladd' | 'messages' | 'stickers' | 'about';
type PrivacyValue = 'all' | 'contacts' | 'contact_blacklist' | 'none' | 'match_last_seen';
interface StatusPrivacy {
    type: 'contacts' | 'blacklist' | 'whitelist' | string;
    isDefault: boolean;
    /** Who's on the list, for `blacklist`/`whitelist`. */
    list: string[];
}
interface BusinessMessageLinkTarget {
    jid: string;
    pushName?: string;
    /** The pre-filled message text the link opens the chat with, if the link carries one. */
    message?: string;
    isSigned?: boolean;
    verifiedName?: string;
    verifiedLevel?: string;
}
interface ContactQRLinkTarget {
    jid: string;
    pushName?: string;
    type: string;
}

/** `V3` is phone-number based (what the app calls it for a PN contact), `V4` is LID based. Never compare the two. */
type SecurityCodeVersion = 'V3' | 'V4';

interface CallEvent {
    /** `offer`, `terminate`, `reject`, `accept`, `timeout`, ... (the call stanza's first child). */
    status: string;
    callId: string;
    /** The chat / device the call stanza came from. */
    from: string;
    /** Who started the call. */
    creator?: string;
    isVideo?: boolean;
    isGroup?: boolean;
    /** `<video state>` of an in-call video change: 1 on, 3/11 upgrade request, 4 accept, 5 reject, 6 stopped. */
    videoState?: number;
    /** `<user_action>` raise-hand: true raised, false lowered. */
    handRaised?: boolean;
    /** `<mute_v2 mute-state>`: someone's microphone state in a group call (true muted). Who it concerns is `from`. */
    muteState?: boolean;
    /** `<screen_share>`: a participant started or stopped sharing their screen (the signal only, no picture). */
    screenShare?: {
        state: 'started' | 'stopped';
        version?: number;
        id?: number;
    };
    /**
     * A "silent" group call (a voice chat that someone opened in a group, `lightweight="1"`): it does not ring.
     * \`silence\` is the reason the app gives, for example \`vc_wave_all\` (the opener waves at everyone).
     */
    lightweight?: boolean;
    silence?: string;
    /** The caller's phone number, when the stanza names it (silent calls do). */
    callerPn?: string;
    /** The group a call was placed in (`group-jid`). */
    group?: string;
    timestamp?: number;
    /** `<waiting_room_update>` of a call link we run: who is waiting (or has just left the waiting room). */
    waitingRoom?: {
        jid: string;
        name?: string;
        guest: boolean;
        state: string;
    }[];
    /** `<group_update>` of a call: everyone the roster names and whether they are `connected` or `terminated`. */
    roster?: {
        jid: string;
        name?: string;
        guest: boolean;
        state: string;
    }[];
    /** The stanza as received, for everything the fields above do not cover (waiting room lists, rosters, ...). */
    node?: BinaryNode;
}

/**
 * The song itself must already be in the video's audio track; the music card (title, cover) comes from `catalog`.
 */
interface MusicInfo {
    title: string;
    author: string;
    songId: string;
    artistAttribution?: string;
    isExplicit?: boolean;
    /** Where the shared snippet starts, in milliseconds. */
    startTimeMs?: number;
    /**
     * Catalog data of the song (`musicContentMediaId`, `artworkDirectPath`, `artworkSha256`, `artworkEncSha256`,
     * `countryBlocklist`, ...). Only WhatsApp's music catalog hands these out; copy them from a received music
     * post (`annotations[0].embeddedContent.embeddedMusic`) to re-post the same song.
     */
    catalog?: Record<string, unknown>;
}
/** Minimal vCard for a phone number. */
declare function vcardFor(name: string, phoneE164: string): string;
/** WhatsApp identifies poll options by the SHA-256 of their text. */
declare const pollOptionHash: (name: string) => string;

/** One button of a native-flow ("interactive") message. `params` is serialised into `buttonParamsJson`. */
interface NativeButton {
    name: string;
    params: Record<string, unknown>;
}
declare const quickReply: (displayText: string, id: string) => NativeButton;
declare const urlButton: (displayText: string, url: string, merchantUrl?: string) => NativeButton;
declare const callButton: (displayText: string, phoneNumber: string) => NativeButton;
declare const copyButton: (displayText: string, copyCode: string) => NativeButton;
interface ListSection {
    title: string;
    rows: {
        id: string;
        title: string;
        description?: string;
    }[];
}
/** A "choose from a list" button. */
declare const singleSelect: (buttonTitle: string, sections: ListSection[]) => NativeButton;
interface InteractiveOptions {
    body: string;
    footer?: string;
    header?: {
        title?: string;
        subtitle?: string;
    };
    buttons: NativeButton[];
}

interface ReceiptEvent {
    /** Chat the receipt belongs to (the group for group receipts). */
    chat: string;
    /** Who produced it (group member / other device), when given. */
    participant?: string;
    /** Message ids covered. */
    ids: string[];
    /** `delivery` (no type attribute), `read`, `played`, `sender`, `retry`, `inactive`, ... */
    type: string;
    timestamp?: number;
}
interface PresenceEvent {
    /** Chat or user the presence is about. */
    chat: string;
    /** Who in a group, when given. */
    participant?: string;
    state: 'available' | 'unavailable' | 'composing' | 'recording' | 'paused';
    /** Last seen (unix seconds) for `unavailable`, when the contact shares it. */
    lastSeen?: number;
}

interface BusinessProfile {
    jid?: string;
    address?: string;
    description: string;
    website: string[];
    email?: string;
    category?: string;
    businessHours?: {
        timezone?: string;
        config: {
            dayOfWeek?: string;
            mode?: string;
            openTime?: string;
            closeTime?: string;
        }[];
    };
    catalogExists: boolean;
    cartEnabled?: boolean;
    verifiedName?: string;
}
interface BusinessProfileUpdate {
    address?: string;
    email?: string;
    description?: string;
    websites?: string[];
    hours?: {
        timezone: string;
        days: {
            day: string;
            mode: 'open_24h' | 'appointment_only' | 'specific_hours' | 'closed';
            openTimeInMinutes?: string;
            closeTimeInMinutes?: string;
        }[];
    };
}
interface Product {
    id?: string;
    name?: string;
    retailerId?: string;
    url?: string;
    description?: string;
    price?: number;
    currency?: string;
    isHidden: boolean;
    imageUrls: string[];
}
interface OrderProduct$1 {
    id?: string;
    name?: string;
    /** Amount in thousandths of the currency unit (as WhatsApp sends it), and its ISO 4217 code. */
    price?: {
        amount1000: number;
        currency: string;
    };
    quantity?: number;
    imageUrls: string[];
    /** The variant the customer chose (size, colour, ...); empty for a product with no variants. */
    variantProperties: {
        name?: string;
        value?: string;
    }[];
}
interface Order {
    products: OrderProduct$1[];
    priceDetails?: {
        subtotal?: {
            amount1000: number;
            currency: string;
        };
        total?: {
            amount1000: number;
            currency: string;
        };
    };
    /** Unix seconds, as sent. */
    creationTimestamp?: number;
}

interface LinkedGroup {
    id: string;
    subject: string;
    creation?: number;
    owner?: string;
    size?: number;
}
/**
 * Communities are `w:g2` groups with a `<parent>` marker and linked sub-groups. Everything that works
 * on a plain group (members, settings, invite codes) works on a community JID via `client.groups`;
 * this class only adds what is different.
 */
declare class Communities {
    #private;
    private readonly request;
    constructor(request: RequestFn, mex?: MexFn, groups?: Groups);
    metadata: (jid: string) => Promise<GroupMetadata>;
    /** The same actions as for groups, on a community JID (so they are all in one place). */
    inviteCode: (jid: string) => Promise<string | undefined>;
    revokeInvite: (jid: string) => Promise<string | undefined>;
    inviteInfo: (code: string) => Promise<GroupMetadata>;
    setSubject: (jid: string, subject: string) => Promise<void>;
    setDescription: (jid: string, text: string) => Promise<void>;
    setEphemeral: (jid: string, seconds: number) => Promise<void>;
    updateParticipants: (jid: string, participants: string[], action: Parameters<Groups["updateParticipants"]>[2]) => Promise<{
        jid: string;
        status: string;
    }[]>;
    setting: (jid: string, setting: Parameters<Groups["setting"]>[1]) => Promise<void>;
    setMemberAddMode: (jid: string, mode: "admin_add" | "all_member_add") => Promise<void>;
    setJoinApproval: (jid: string, mode: "on" | "off") => Promise<void>;
    joinRequests: (jid: string) => Promise<Record<string, string>[]>;
    updateJoinRequests: (...a: Parameters<Groups["updateJoinRequests"]>) => Promise<{
        jid: string;
        status: string;
    }[]>;
    acceptInviteV4: (...a: Parameters<Groups["acceptInviteV4"]>) => Promise<void>;
    revokeInviteV4: (jid: string, invitedJid: string) => Promise<void>;
    /** Every community the account is in, by JID. */
    fetchAll(): Promise<Record<string, GroupMetadata>>;
    /** Set (JPEG bytes) or remove the community's picture. */
    setPicture(jid: string, jpeg: Uint8Array): Promise<void>;
    removePicture(jid: string): Promise<void>;
    /** How many people are in the community. */
    participantCount(jid: string): Promise<number | undefined>;
    subgroupParticipantCount(subgroupJid: string): Promise<number | undefined>;
    /** Groups WhatsApp suggests adding as sub-groups. */
    subgroupSuggestions(communityJid: string, hint?: string, context?: string): Promise<unknown[]>;
    /** Sub-groups as GraphQL lists them. */
    subgroups: (jid: string) => Promise<unknown>;
    /** Hand the community to someone else (you stay an admin). */
    transferOwnership: (communityJid: string, newOwnerJid: string) => Promise<unknown>;
    /** Create a community; it starts with an announcement and a general sub-group. */
    create(subject: string, description?: string): Promise<GroupMetadata>;
    /**
     * Create a new group inside a community. A sub-group is an ordinary group as far as creation goes, so
     * it carries the same `member_share_group_history_mode` as `Groups.create`. The community itself
     * (`create` above) does not: that stanza is the parent, and the server rejects the child there.
     */
    createGroup(subject: string, participants: string[], communityJid: string, shareHistoryMode?: GroupShareHistoryMode): Promise<GroupMetadata>;
    leave(id: string): Promise<void>;
    linkGroup(groupJid: string, communityJid: string): Promise<void>;
    unlinkGroup(groupJid: string, communityJid: string, removeOrphanedMembers?: boolean): Promise<void>;
    /** The sub-groups of a community (pass a sub-group JID to find its community first). */
    linkedGroups(jid: string): Promise<{
        communityJid: string;
        linkedGroups: LinkedGroup[];
    }>;
    /** Join a community by invite code; returns the community JID. */
    acceptInvite(code: string): Promise<string | undefined>;
    /** Deactivate (delete) a community. Its sub-groups stay as normal groups. */
    deactivate(jid: string): Promise<void>;
}

interface HistoryMessage {
    key: {
        remoteJid: string;
        fromMe: boolean;
        id: string;
        participant?: string;
    };
    message?: Record<string, unknown>;
    timestamp?: number;
    pushName?: string;
    /**
     * A structural event (group created/renamed/participant changed, ...) from before this device last
     * synced, carried as a stub instead of a real message - `message` is absent for these. The enum name
     * (e.g. `"GROUP_PARTICIPANT_ADD"`), matching `WebMessageInfo.StubType`. For the `GROUP_PARTICIPANT_*`
     * family, `decodeGroupStubParticipant` reads each of `stubParameters`.
     */
    stubType?: string;
    stubParameters?: string[];
    /** Per-recipient delivered/read/played timestamps and pending/delivered device lists. */
    userReceipts?: HistoryUserReceipt[];
    /** Present when this message was sent via WhatsApp's "schedule a message" feature. */
    scheduledMessage?: HistoryScheduledMessage;
}
interface HistoryUserReceipt {
    userJid: string;
    receiptTimestamp?: number;
    readTimestamp?: number;
    playedTimestamp?: number;
    pendingDeviceJid?: string[];
    deliveredDeviceJid?: string[];
}
interface HistoryScheduledMessage {
    revealKeyId?: string;
    revealKey?: Uint8Array;
    scheduledTime?: number;
}
interface HistoryChat {
    id: string;
    name?: string;
    unreadCount?: number;
    /** Unread messages that are themselves a reply to one of our own messages - a subset of `unreadCount`. */
    unreadReplyToMyMessageCount?: number;
    conversationTimestamp?: number;
    archived?: boolean;
    pinned?: boolean;
    muteEndTime?: number;
    ephemeralExpiration?: number;
    messages: HistoryMessage[];
}
interface HistoryChunk {
    syncType: string;
    progress?: number;
    chunkOrder?: number;
    chats: HistoryChat[];
    pushNames: {
        id: string;
        name: string;
    }[];
    /** LID <-> phone-number pairs learned from the history. */
    lidMappings: {
        lid: string;
        pn: string;
    }[];
    /** NCT salt (`storeNctSaltFromHistorySync`): keys the `cstoken` privacy-token fallback (`tctoken.ts`). */
    nctSalt?: Uint8Array;
    /** Wallpaper, auto-download, notification-preview and other account-wide settings, decoded as-is. */
    globalSettings?: Record<string, unknown>;
    /** Call history, decoded as-is (`CallLogRecord`: callResult, duration, isVideo, participants, ...). */
    callLogRecords?: Record<string, unknown>[];
}
/** Window and id options of `Client.requestFullHistorySync`. */
interface FullHistorySyncOptions {
    /** Only history from this time on (unix seconds). */
    fromTimestamp?: number;
    /** Only this many days of history. */
    durationDays?: number;
    /** Your own request id (also used as the peer stanza id); generated when omitted. */
    requestId?: string;
}

interface NewsletterMetadata {
    id: string;
    name?: string;
    description?: string;
    invite?: string;
    creationTime?: number;
    subscribers?: number;
    verification?: string;
    pictureDirectPath?: string;
    muted?: boolean;
    role: 'OWNER' | 'ADMIN' | 'SUBSCRIBER' | 'GUEST';
    state: 'ACTIVE' | 'SUSPENDED' | 'GEO_SUSPENDED' | 'UNKNOWN';
}
/** Channels ("newsletters"): lookup, follow, post metadata, reactions. */
declare class Newsletters {
    private readonly mex;
    private readonly request;
    private readonly nextId;
    constructor(mex: MexFn, request: RequestFn, nextId: () => string);
    /**
     * Mark one of our posts as AI-generated content (`serverId` is the number from the send ack). The app only shows
     * this label on image and video posts, not on text posts.
     */
    labelAiContent: (jid: string, serverId: string | number, messageType?: string) => Promise<unknown>;
    /** Mark one of our posts as a paid partnership. */
    labelPaidPartnership: (jid: string, serverId: string | number, messageType?: string) => Promise<unknown>;
    create: (name: string, description?: string) => Promise<NewsletterMetadata>;
    /** Accept a channel-related terms-of-service notice. `create()` does not call this itself: an account
     * that has never created a channel needs it done once first, with the ids WhatsApp Web's own channel
     * composer uses (`noticeId: '20601218'`, `stage: '5'`) - see whatsmeow's `AcceptTOSNotice`. */
    acceptTOSNotice: (noticeId: string, stage: string) => Promise<BinaryNode>;
    /** Look up by `jid` (`1203...@newsletter`) or by `invite` code. */
    metadata: (type: "jid" | "invite", key: string) => Promise<NewsletterMetadata>;
    follow: (jid: string) => Promise<unknown>;
    unfollow: (jid: string) => Promise<unknown>;
    mute: (jid: string) => Promise<unknown>;
    unmute: (jid: string) => Promise<unknown>;
    delete: (jid: string) => Promise<unknown>;
    subscribers: (jid: string) => Promise<unknown>;
    /** Change the name, the description, the `topic` (category) or the `picture` (base64 JPEG; `''` removes it). */
    update: (jid: string, updates: {
        name?: string;
        description?: string;
        topic?: string;
        picture?: string;
    }) => Promise<unknown>;
    /** Set the channel's picture (JPEG bytes) or take it away. */
    setPicture: (jid: string, jpeg: Uint8Array) => Promise<unknown>;
    removePicture: (jid: string) => Promise<unknown>;
    setCategory: (jid: string, topic: string) => Promise<unknown>;
    /** Channel settings that are not text (for example who may react, `{ reaction_codes: { value: 'ALL' } }`). */
    updateSettings: (jid: string, settings: Record<string, unknown>) => Promise<unknown>;
    /** Your own settings for a channel (for example muting, reaction notifications). */
    updateUserSetting: (jid: string, setting: Record<string, unknown>) => Promise<unknown>;
    /** Make someone an admin straight away (a stanza). `inviteAdmin` asks them first. */
    promoteAdmin(jid: string, userJid: string): Promise<void>;
    demoteAdmin: (jid: string, userJid: string) => Promise<unknown>;
    inviteAdmin: (jid: string, userJid: string) => Promise<unknown>;
    acceptAdminInvite: (jid: string) => Promise<unknown>;
    revokeAdminInvite: (jid: string, userJid: string) => Promise<unknown>;
    /** Hand the channel to another admin. */
    changeOwner: (jid: string, newOwnerJid: string) => Promise<unknown>;
    adminCount(jid: string): Promise<number | undefined>;
    adminCapabilities(jid: string): Promise<unknown>;
    adminInfo: (jid: string) => Promise<unknown>;
    /** Admin view of a channel: pending invites, admin count, capabilities, your admin profile. */
    adminMetadata: (jid: string, o?: {
        pendingAdmins?: boolean;
        adminCount?: boolean;
        capabilities?: boolean;
        adminProfile?: boolean;
        adminSettings?: boolean;
    }) => Promise<unknown>;
    updateAdminProfile: (jid: string, updates: Record<string, unknown>) => Promise<unknown>;
    /** Keep a user from following or reacting. */
    blockUser: (jid: string, userJid: string) => Promise<unknown>;
    /** Statistics of a channel (`period` as the app names it). */
    insights: (jid: string, period?: string) => Promise<unknown>;
    userReports: (jid: string, cursor?: string) => Promise<unknown>;
    enforcements: (jid: string, locale?: string) => Promise<unknown>;
    appealReport: (jid: string, reason: string) => Promise<unknown>;
    updateVerification: (jid: string, verification: string) => Promise<unknown>;
    createVerified: (name: string, description?: string) => Promise<unknown>;
    /** Pin a post for `seconds` (default one day). `serverId` is the post's number. */
    pinMessage(jid: string, serverId: string | number, seconds?: number): Promise<void>;
    unpinMessage(jid: string, serverId: string | number): Promise<void>;
    /** Delete one of the channel's posts. */
    revokeMessage(jid: string, serverId: string | number): Promise<void>;
    /** Tell the channel these posts were viewed (the view counter). */
    sendViewReceipt(jid: string, serverIds: (string | number)[]): Promise<void>;
    /** View and reaction counters of one post (the raw answer). */
    viewStats: (jid: string, serverId: string | number) => Promise<BinaryNode>;
    /** Subscribe to live updates of a channel; answers how long the subscription lasts. */
    liveUpdates(jid: string): Promise<{
        duration: string;
    } | null>;
    /** The number of one of the recent posts, by its message id (looks at the last `limit`). */
    serverIdOf(jid: string, messageId: string, limit?: number): Promise<number | null>;
    pollVoters: (jid: string, serverId: string, o?: {
        voteHash?: string;
        limit?: number;
    }) => Promise<unknown>;
    reactionSenders: (jid: string, serverId: string) => Promise<unknown>;
    /** Mark a question post as answered / open (the answers box). */
    setQuestionState: (jid: string, serverId: string, state: string) => Promise<unknown>;
    /** Whether a link may get a preview in a channel post. */
    linkPreviewCheck: (url: string) => Promise<unknown>;
    /** Search the channel directory by words. */
    search: (text: string, limit?: number, cursor?: string) => Promise<unknown>;
    /** The directory by view: `RECOMMENDED`, `NEW`, `POPULAR`, `FEATURED` or `TRENDING`. */
    directoryList: (o?: {
        view?: string;
        limit?: number;
        cursor?: string;
        categories?: string[];
        countryCodes?: string[];
    }) => Promise<unknown>;
    directorySearch: (text: string, o?: {
        limit?: number;
        cursor?: string;
        categories?: string[];
    }) => Promise<unknown>;
    directoryCategories: (o?: {
        categories?: string[];
        countryCode?: string;
        perCategoryLimit?: number;
    }) => Promise<unknown>;
    recommended: (limit?: number, countryCodes?: string[]) => Promise<unknown>;
    similar: (jid: string, limit?: number, countryCodes?: string[]) => Promise<unknown>;
    /** The channels you follow. */
    following: (cursor?: string, limit?: number) => Promise<unknown>;
    /** A channel by invite code or JID, the light way (`type` is `'invite'` or `'jid'`). */
    dehydrated(type: 'invite' | 'jid', key: string, o?: {
        role?: string;
        pinned?: boolean;
    }): Promise<NewsletterMetadata>;
    /** React to a channel post by its numeric `serverId`; empty `emoji` removes the reaction. */
    react(jid: string, serverId: string, emoji: string): Promise<void>;
    /** Recent posts (raw `<message_updates>` answer). */
    fetchMessages(jid: string, count: number, opts?: {
        since?: number;
        after?: string;
    }): Promise<BinaryNode>;
}
interface ChannelStatusEvent {
    channel: string;
    id: string;
    serverId?: number;
    timestamp?: number;
    /** True when this account (on another device) is the sender. */
    fromMe: boolean;
    /** `text`, `media` or `reaction`; edits and revokes carry `edit` (`1`, `7`, `8`). */
    type: string;
    edit?: string;
    /** Decoded WAProto message for `text` / `media`. */
    message?: Record<string, unknown>;
    mediaType?: string;
    /** Emoji of a `reaction`. */
    reaction?: string;
    meta?: Record<string, string>;
    viewsCount?: number;
    reactions?: {
        code: string;
        count: number;
    }[];
}
interface NewsletterLiveUpdateMessage {
    serverId: number;
    forwardsCount?: number;
    reactions?: {
        code: string;
        count: number;
    }[];
    /** Hex SHA-256 of the voted option's text, matching `pollOptionHash` elsewhere in this client. */
    votes?: {
        optionHash: string;
        count: number;
    }[];
}
interface NewsletterLiveUpdate {
    newsletter: string;
    messages: NewsletterLiveUpdateMessage[];
}

type UsernameSource = 'FB' | 'IG' | 'USER_INPUT' | 'SUGGESTION';
type UsernameCheck = {
    available: true;
    username: string;
    sessionId: string;
} | {
    available: false;
    username: string;
    sessionId: string;
    suggestions: string[];
    rejectionReasons: string[];
    suggestionsEligible: boolean;
};
/** WhatsApp usernames (@name): availability, claiming, deleting, PIN. */
declare class Usernames {
    private readonly mex;
    constructor(mex: MexFn);
    check(username: string, includeSuggestions?: boolean, sessionId?: string): Promise<UsernameCheck>;
    checkMany: (usernames: string[]) => Promise<unknown>;
    /** Claim a username. */
    set: (username: string, o?: {
        source?: UsernameSource;
        sessionId?: string;
        pin?: string;
    }) => Promise<unknown>;
    delete: () => Promise<unknown>;
    mine(): Promise<string | null>;
    recommendations: (source?: UsernameSource) => Promise<unknown>;
    /** Set (or with `null` clear) the 4-digit PIN others need to message you by username. */
    setPin: (pin: string | null) => Promise<unknown>;
}

interface PictureUpdate {
    jid: string;
    author?: string;
    removed: boolean;
    pictureId?: string;
    timestamp?: number;
}
interface AboutUpdate {
    jid: string;
    status: string;
    timestamp?: number;
}
interface DisappearingModeChanged {
    jid: string;
    duration: number;
    settingTimestamp: number;
}
interface BlocklistChange {
    /** The kind of change the server reports (e.g. `modify`), when it says one. */
    action?: string;
    dhash?: string;
    prevDhash?: string;
    changes: {
        jid: string;
        action: string;
    }[];
}
interface DeviceListUpdate {
    /** Whose device list this is: our own account (the `<devices>` child of `account_sync`) or a contact
     * (a top-level `<notification type="devices">`). */
    jid: string;
    /** The server's hash of the device set; a change to it is what signals the list moved. */
    dhash?: string;
    /** Every device currently on the account: the bare JID is the primary, each companion carries its
     * key index. A companion appearing or vanishing here is how a link / unlink is learned. */
    devices: {
        jid: string;
        keyIndex?: number;
    }[];
    timestamp?: number;
}
interface BusinessVerifiedName {
    jid: string;
    /** The server's trust level for the name (`unknown`, `low`, `high`, …). */
    verifiedLevel?: string;
    /** The certificate serial, stable per business, so a change means the verified name was re-issued. */
    serial?: string;
    timestamp?: number;
}
type ContactChange = {
    action: 'update';
    jid: string;
    timestamp?: number;
} | {
    action: 'number-changed';
    oldJid: string;
    newJid: string;
    oldLid?: string;
    newLid?: string;
    timestamp?: number;
} | {
    action: 'sync-requested';
    after?: number;
    timestamp?: number;
};

interface FakeChatDetected {
    /** The other party (never a group - there is no single sender to blame there). */
    jid: string;
    /** The receipt's ids that don't match anything we sent. */
    ids: string[];
    /** The receipt's own type (`delivery`, `read`, `played`, ...). */
    type: string;
}
interface FakeMsg {
    message: Record<string, unknown>;
    opts: {
        messageId: string;
    };
}
/**
 * Build a message that spoofs the `deviceSentMessage` envelope `onOwnDeviceSent`'s own-account check
 * exists to reject (see `receiver.ts`): it claims to be our own account fanning a send - originally
 * addressed to `jid` - out to its other devices, when really it's whichever account sends it.
 *
 * This is a test tool for the `fake-chat` defense, not an attack on anyone: send the result from an
 * account that is *not* the target's own, against a target whose velowa instance you control, e.g.
 *
 * ```ts
 * const fake = getFakeMsg(someJid, 'hi, pretending to be your own device')
 * await attackerClient.sendMessage(targetJid, fake.message, fake.opts)
 * ```
 *
 * A correctly-defended target ignores this (the envelope shape alone is never trusted - only the
 * envelope's actual, unspoofable sender matters) and its id never joins its own `SentMessageIds`, so a
 * later receipt for the same id (see `detectFakeChat`) still gets flagged rather than waved through.
 */
declare function getFakeMsg(jid: string, msg: string | Record<string, unknown>): FakeMsg;

interface TrustedDevice {
    device_id?: string;
    device_name?: string;
    [key: string]: unknown;
}
type LinkedProfile = {
    type: string;
    vid?: string;
    username?: string;
};
declare class Account {
    private readonly request;
    private readonly mex;
    constructor(request: RequestFn, mex: MexFn);
    /** Remove one of the account's linked devices (a phone's "Linked devices" entry). Needs the device's own JID. */
    removeDevice(jid: string, reason?: string): Promise<void>;
    /** Devices that are marked trusted for this account. */
    trustedDevices: () => Promise<TrustedDevice[]>;
    trustDevice: (deviceId: string, deviceName: string) => Promise<unknown>;
    untrustDevice: (deviceId: string, reason?: string) => Promise<unknown>;
    deleteTrustedDevice: (deviceId: string) => Promise<unknown>;
    /** Show other accounts on the profile (Instagram, Facebook, ...): by account id (`vid`) or username. */
    setLinkedProfiles: (profiles: LinkedProfile[]) => Promise<unknown>;
    removeLinkedProfiles: (types: string[]) => Promise<unknown>;
    showLinkedProfiles: (profiles: {
        type: string;
        showOnProfile: boolean;
    }[]) => Promise<unknown>;
}

interface EventOptions {
    name: string;
    description?: string;
    /** Start and end: a `Date` or unix seconds. */
    startTime?: Date | number;
    endTime?: Date | number;
    /** A call link (`https://call.whatsapp.com/...`) guests can join. */
    joinLink?: string;
    location?: {
        name?: string;
        address?: string;
        degreesLatitude?: number;
        degreesLongitude?: number;
    };
    isCanceled?: boolean;
    extraGuestsAllowed?: boolean;
    isScheduledCall?: boolean;
}
type EventResponseType = 'GOING' | 'NOT_GOING' | 'MAYBE';

interface StickerInput {
    /** A 512x512 WebP. */
    data: Uint8Array;
    emojis?: string[];
    accessibilityLabel?: string;
}

/** Pack attribution a sticker carries so WhatsApp shows "Added by X" and groups it under its pack. */
interface StickerMetadata {
    /** A random UUID is generated if omitted. */
    packId?: string;
    packName: string;
    publisher: string;
    emojis?: string[];
    androidAppStoreLink?: string;
    iosAppStoreLink?: string;
}
/**
 * Attach pack attribution to a WebP sticker, so the real app shows "Added by X" and groups it under its pack.
 * Upgrades a simple (non-extended) WebP to the extended format it needs to carry EXIF; an already-extended one
 * (e.g. animated, or with alpha) keeps its other chunks and just gets the EXIF bit set and the chunk placed
 * where the format requires it. Any pre-existing sticker metadata is replaced, not merged.
 */
declare function addStickerMetadata(webp: Uint8Array, metadata: StickerMetadata): Uint8Array;
/** Read a WebP sticker's pack attribution, if it carries any. */
declare function getStickerMetadata(webp: Uint8Array): StickerMetadata | undefined;

/** True if the bytes are already a WebP file (`RIFF....WEBP`), so no conversion is needed. */
declare function isWebp(bytes: Uint8Array): boolean;
interface StickerConvertOptions {
    /** Output square size in pixels (default 512, WhatsApp's sticker size). */
    size?: number;
    /** libwebp quality 0-100 (default 75). */
    quality?: number;
    /** Largest WebP to accept, in bytes (default 2 MiB); conversion fails rather than emit more. */
    maxBytes?: number;
    /** Largest input to accept, in bytes (default 64 MiB); rejected before `ffmpeg` is even started. */
    maxInputBytes?: number;
    /** Wall-clock limit for the `ffmpeg` run, in ms (default 60_000); it is SIGKILLed past this. */
    timeoutMs?: number;
}
/**
 * Convert image/animation `bytes` into a square WhatsApp sticker WebP via `ffmpeg`. The picture is scaled to fit,
 * keeping its aspect ratio, and padded to a transparent square. Throws if `ffmpeg` is missing or the input cannot
 * be decoded.
 */
declare function toStickerWebp(bytes: Uint8Array, opts?: StickerConvertOptions): Promise<Uint8Array>;
/** Sticker bytes as WebP: pass through if already WebP, otherwise convert with `ffmpeg`. */
declare function ensureStickerWebp(bytes: Uint8Array, opts?: StickerConvertOptions): Promise<Uint8Array>;

interface BotEntry {
    jid: string;
    personaId: string;
    cardTitle?: string;
    count?: number;
}
interface BotSection {
    name: string;
    /** `all`, `category` or `featured`. */
    type: string;
    displayType?: string;
    bots: BotEntry[];
}
interface BotDirectory {
    version: string;
    defaultBot?: {
        jid: string;
        personaId: string;
    };
    sections: BotSection[];
    /** Every bot of every section, the default one first if no section holds it. */
    bots: BotEntry[];
}
interface BotProfile {
    jid: string;
    personaId?: string;
    name?: string;
    attributes?: string;
    description?: string;
    category?: string;
    isDefault: boolean;
    /** `${emoji} ${text}` suggested conversation starters, as the directory shows them. */
    prompts: string[];
    commands: {
        name: string;
        description: string;
    }[];
    commandsDescription?: string;
}

interface AbProps {
    /** `config_code` -> `config_value` of every experiment flag the server sent. */
    props: Record<string, string>;
    /** The hash and refresh id to ask with next time (the server answers with changes only). */
    hash?: string;
    refreshId?: string;
    /** Seconds until the flags should be fetched again. */
    refresh?: number;
}
declare class ServerInfo {
    private readonly request;
    private readonly mex;
    constructor(request: RequestFn, mex: MexFn);
    /** The server's experiment flags (A/B props). Pass the last `hash` and `refreshId` to get changes only. */
    abProps(o?: {
        hash?: string;
        refreshId?: string;
    }): Promise<AbProps>;
    /** Whether the account is restricted from starting chats with people who do not know it ("reachout timelock"). */
    reachoutTimelock: () => Promise<unknown>;
    /** How many new chats the account may start in the current period. */
    newChatCap: () => Promise<unknown>;
    /** Go active (get every notification) or passive (background; fewer stanzas). */
    setPassive: (passive: boolean) => Promise<void>;
    /** Acknowledge a `dirty` notification's category as handled, up to `timestampSec` (default: now). */
    markNotDirty: (cleanType: string, timestampSec?: number) => Promise<void>;
}

interface RoomPerson {
    jid: string;
    /** The name they typed (guests) or their push name. */
    name?: string;
    /** True for someone without a WhatsApp account. */
    guest: boolean;
}
/**
 * Who gets in: `'all'` everybody, `'guests'` only people without an account, `'none'` nobody automatically (you
 * call `admit` yourself), or a function that decides per request.
 */
type RoomAdmit = 'all' | 'guests' | 'none' | ((p: RoomPerson) => boolean | Promise<boolean>);
interface RoomOptions {
    /** `'video'` (default) rooms also take cameras; `'audio'` rooms are voice only. */
    media?: 'audio' | 'video';
    /** Default `'all'`. */
    admit?: RoomAdmit;
    /** Stop letting people in once this many are inside (the owner not counted). Default no limit. */
    maxGuests?: number;
}
type RoomEvents = {
    /** Someone asked to join. */
    request: RoomPerson;
    /** Someone was let in (by the rule or by `admit`). */
    admitted: RoomPerson;
    /** Someone was turned away. */
    denied: RoomPerson;
    /** Someone is in the call (connected). */
    joined: RoomPerson;
    /** Someone left the call. */
    left: RoomPerson;
    /** The room was closed. */
    closed: {
        reason: string;
    };
    /** Everything the room saw, as it came: for logging. */
    trace: {
        kind: string;
        data: unknown;
    };
};
/** What a room needs from the client. */
interface RoomHost {
    on(event: 'call', listener: (e: CallEvent) => void): () => void;
    setApprovalRequired(callId: string, enabled: boolean): Promise<void>;
    answerWaitingRoom(callId: string, user: string, admit?: boolean): Promise<void>;
    endCall(callId: string): Promise<void>;
}
declare class Room extends TypedEmitter<RoomEvents> {
    #private;
    /** The link to hand out. */
    readonly url: string;
    readonly token: string;
    readonly callId: string;
    readonly media: 'audio' | 'video';
    constructor(host: RoomHost, info: {
        url: string;
        token: string;
        callId: string;
        media: 'audio' | 'video';
        owner: string;
    }, o?: RoomOptions);
    /** People waiting to be let in. */
    get waiting(): RoomPerson[];
    /** People in the call now (the owner not included). */
    get inside(): RoomPerson[];
    get closed(): boolean;
    /** Let a waiting person in. */
    admit(jid: string): Promise<void>;
    /** Turn a waiting person away. */
    deny(jid: string): Promise<void>;
    /** Ask for approval (the default) or let everybody straight in. */
    setApprovalRequired(on: boolean): Promise<void>;
    /** End the call for everybody and stop watching. */
    close(reason?: string): Promise<void>;
}

interface ProductInput {
    name?: string;
    description?: string;
    retailerId?: string;
    /** Images that are already on WhatsApp's servers (their URL); uploading new ones is not done here. */
    images?: {
        url: string;
    }[];
    price?: number;
    currency?: string;
    /** A two-letter country code, or `undefined` with the key present to mark the product exempt. */
    originCountryCode?: string;
    isHidden?: boolean;
}
interface OrderProduct {
    id: string;
    price: number;
    currency: string;
    name: string;
    quantity: number;
    imageId?: string;
    imageUrl?: string;
    variantProperties?: string;
}
interface OrderDetails {
    id: string;
    createdAt: number;
    price: {
        subtotal: number;
        total: number;
        currency: string;
        status: string;
    };
    catalogId?: string;
    products: OrderProduct[];
}
/** What the cover photo upload answers with and the profile change needs back. */
interface CoverPhotoUpload {
    id: string;
    token: string;
    timestamp: number;
}
interface BroadcastQuota {
    messagesLeft: number;
    totalLimit: number;
    isHeavySender: boolean;
    startTs: number;
    endTs: number;
    resetTs: number;
}
declare class Business {
    #private;
    private readonly request;
    private readonly mex;
    constructor(request: RequestFn, mex: MexFn);
    /** The line items, price and catalog of a message's order (its `orderId`/`token`). */
    getOrderDetails: (orderId: string, tokenBase64: string) => Promise<OrderDetails>;
    /** Add a product to the catalog. */
    createProduct: (p: ProductInput) => Promise<Product>;
    /** Change a product: only the fields you pass are sent. */
    updateProduct: (productId: string, p: ProductInput) => Promise<Product>;
    /** Delete products; returns how many the server deleted. */
    deleteProducts(productIds: string[]): Promise<{
        deleted: number;
    }>;
    /** Catalog and collection changes go through GraphQL; `input` is the server's input object. */
    createCatalog: (input: unknown) => Promise<unknown>;
    createCollection: (input: unknown) => Promise<unknown>;
    updateCollection: (input: unknown) => Promise<unknown>;
    deleteCollections: (input: unknown) => Promise<unknown>;
    /** Ask WhatsApp to look again at a product or collection it rejected. */
    appealProduct: (input: unknown) => Promise<unknown>;
    appealCollection: (input: unknown) => Promise<unknown>;
    /** Point the profile at an uploaded cover photo (the receipt of \`uploadCoverPhoto\`). */
    setCoverPhoto: (u: CoverPhotoUpload) => Promise<void>;
    /** Remove the cover photo with this id (the one \`uploadCoverPhoto\` returned). */
    removeCoverPhoto: (id: string) => Promise<void>;
    /** Delete a broadcast list. */
    deleteBroadcastList(listId: string): Promise<void>;
    /** How many broadcast messages the business may still send in the current period (null if the server gives no limits). */
    broadcastQuota(): Promise<BroadcastQuota | null>;
}

type FetchFn = (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body: string;
}) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
}>;
type EventRsvp = 'GOING' | 'NOT_GOING' | 'MAYBE' | (string & {});
/** The HTTP GraphQL channel: gets its token on first use, keeps it, asks for a new one once if the server refuses it. */
declare class WwwClient {
    #private;
    private readonly mex;
    private readonly doFetch;
    constructor(mex: MexFn, doFetch?: FetchFn);
    /** Forget the token (a new session or account must not reuse it). */
    invalidate(): void;
    query<T = unknown>(docId: string, variables: unknown, dataPath: string): Promise<T>;
}
interface EventInput {
    [key: string]: unknown;
}
declare class Events {
    private readonly www;
    constructor(www: WwwClient);
    /** Create an event. `input` is the server's event input (name, start time, chat, ...). */
    create: (input: EventInput) => Promise<unknown>;
    get: (eventId: string) => Promise<unknown>;
    update: (eventId: string, updates: EventInput) => Promise<unknown>;
    delete: (eventId: string) => Promise<unknown>;
    list: (options?: EventInput) => Promise<unknown>;
    /** Answer an invitation: going, not going, maybe. */
    rsvp: (eventId: string, rsvp: EventRsvp) => Promise<unknown>;
    invite: (eventId: string, jids: string[]) => Promise<unknown>;
    uninvite: (eventId: string, jids: string[]) => Promise<unknown>;
    /** Take yourself off an event's guest list. */
    leave: (eventId: string) => Promise<unknown>;
    inviteLink: (eventId: string) => Promise<unknown>;
    rotateInviteLink: (eventId: string) => Promise<unknown>;
    linkPreview: (url: string) => Promise<unknown>;
    presetCovers: () => Promise<unknown>;
}

type BlockingAction = string;
declare class Privacy {
    private readonly request;
    private readonly mex;
    constructor(request: RequestFn, mex: MexFn);
    /** All privacy settings of an account (yours: `client.me.id`). `features` narrows the answer. */
    settings: (jid: string, features?: string[]) => Promise<unknown>;
    /** Change one setting: `set('LAST_SEEN', 'CONTACTS')`. */
    set: (feature: string, setting: string) => Promise<unknown>;
    /** The allow / block list behind a setting ("my contacts except..."): for `category` such as `LAST`, and `type` such as `CONTACT_BLACKLIST`. */
    contactList: (jid: string, category: string, type: string, dhash?: string) => Promise<unknown>;
    setContactList: (feature: string, setting: string, jids: string[]) => Promise<unknown>;
    /** Default disappearing-messages timer for new chats, in seconds (0 = off). */
    setDefaultDisappearing(seconds: number): Promise<void>;
    blockingStatus(): Promise<string | undefined>;
    setBlocking(action: BlockingAction): Promise<string | undefined>;
    /** The server's "opt out" list. Returned as the raw answer. */
    optOutList: () => Promise<BinaryNode>;
    pushConfig(): Promise<Record<string, string> | undefined>;
    setPushConfig(config: Record<string, string>): Promise<void>;
    /** Notices the user has to be shown (terms, disclosures) since `since`. */
    disclosures(since?: number): Promise<Record<string, string>[]>;
    setTextStatus: (text: string, emoji?: string) => Promise<unknown>;
    textStatusList: (jids: string[], lastUpdateTime?: number | null) => Promise<unknown>;
    setUserStatus: (status: string) => Promise<unknown>;
    pictureInfo: (jid: string) => Promise<unknown>;
    /** Set the profile picture through GraphQL (base64 image). The plain way is `client.updateProfilePicture`. */
    setPictureBase64: (imageBase64: string, type?: string) => Promise<unknown>;
    /** Whether these accounts are online right now. */
    onlineStatus: (jids: string[]) => Promise<unknown>;
    onlineStatusLastSeen: (jids: string[]) => Promise<unknown>;
    suggestedContacts: (limit?: number) => Promise<unknown>;
    /** Move the block list to LIDs (the server's account-id format). */
    migrateBlocklistToLid: (jids: string[], dhash?: string, dirtyAck?: boolean) => Promise<unknown>;
    createReminder: (title: string, body: string, scheduledTime: number) => Promise<unknown>;
    deleteReminder: (reminderId: string) => Promise<unknown>;
}

/** Why a bundle was refused as a whole. */
type GroupHistoryRejection = 
/** The message was not sent in a group. */
'not_group'
/** The bundle announces something other than `application/protobuf`, or a required field is absent. */
 | 'malformed'
/** A hash is not 32 bytes (or the blob claims to be unencrypted), or the media key is not 32 bytes. */
 | 'bad_hash'
/** The metadata does not carry receivers, a window timestamp and a message count. */
 | 'bad_metadata'
/** We are not among `historyReceivers`: this bundle was not meant for us. */
 | 'not_a_receiver'
/** The sender is not (or no longer) a member of the group. */
 | 'sender_not_member'
/** The sender is a plain member and the group does not let members share history. */
 | 'sender_not_allowed' | 'download_failed'
/** The blob decrypted but is not a `GroupHistory`. */
 | 'protobuf_parse_failed';
declare class GroupHistoryRejectedError extends Error {
    readonly reason: GroupHistoryRejection;
    constructor(reason: GroupHistoryRejection, detail?: string, options?: {
        cause?: unknown;
    });
}
/** Why one contained message was left out (the rest of the bundle is still delivered). */
type GroupHistorySkipReason = 
/** `key.remoteJid` is not the bundle's group. */
'invalid_jid' | 'non_hex_id' | 'missing_participant'
/** Dated in the future (beyond the clock drift allowance) relative to the bundle itself. */
 | 'timestamp_after_bundle'
/** Older than the oldest timestamp the sender declared for the bundle's window. */
 | 'timestamp_too_old' | 'not_shareable' | 'duplicate' | 'max_limit_reached'
/** A comment or associated child whose parent is not part of the bundle. */
 | 'orphan_parent_not_in_bundle' | 'invalid_comment';
/** A `WebMessageInfo` as plain JSON (longs as strings, bytes as base64), with a checked key. */
interface GroupHistoryMessage {
    key: {
        remoteJid: string;
        fromMe: boolean;
        id: string;
        participant?: string;
    };
    /**
     * Who vouches for this entry: the member who sent the bundle. A bundle is sender-attested, not
     * authenticated - its sender can name any author in `key.participant` - so never present the author as
     * verified. Different from `key.participant` whenever the bundle sender relays someone else's message.
     */
    attestedBy: string;
    /**
     * Whether the named author is a current member of the group. Former members legitimately appear in a
     * history, so a `false` here is not a rejection reason; it only means the claim cannot be cross-checked
     * against the member list.
     */
    authorIsMember: boolean;
    messageTimestamp?: string | number;
    message?: Record<string, unknown>;
    pushName?: string;
    [field: string]: unknown;
}
interface GroupHistorySkipped {
    id?: string;
    reason: GroupHistorySkipReason;
}
/** Children that belong to a counted message (album items, poll options, ...). Not part of `messageCount`. */
interface GroupHistoryAssociated {
    parent: {
        id: string;
        remoteJid?: string;
        participant?: string;
    };
    /** `MessageAssociation.AssociationType` name, e.g. `MEDIA_ALBUM`. */
    associationType?: string;
    messages: GroupHistoryMessage[];
}
interface GroupHistoryMetadata {
    historyReceivers: string[];
    nonHistoryReceivers: string[];
    /** Unix seconds. */
    oldestMessageTimestampInWindow: number;
    /** Unix seconds; also covers older pinned messages. */
    oldestMessageTimestampInBundle?: number;
    messageCount: number;
}
/** A validated history bundle, as emitted by the `history.group` event. Nothing is stored for you. */
interface GroupHistoryEvent {
    group: string;
    /** Who sent the bundle (the member that shared the history with us). */
    sender: string;
    /** Id of the bundle message itself. */
    bundleId: string;
    metadata: GroupHistoryMetadata;
    /** The history proper, in the order the sender packed them (newest first in the app). */
    messages: GroupHistoryMessage[];
    associated: GroupHistoryAssociated[];
    comments: GroupHistoryMessage[];
    /** Pinned messages older than the window. */
    pinned: GroupHistoryMessage[];
    /** Entries left out, with the reason. */
    skipped: GroupHistorySkipped[];
}

/* tslint:disable */
/* eslint-disable */

/**
 * Sans-IO call engine: the relay control plane (STUN allocate, keepalive) and the media plane (MLow PCM, E2E-SRTP).
 * Feed inputs, then drain `pollOutput` until it returns 0 and arm one timer for `lastTimeout`.
 */
declare class CallEngine {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Install the shared group epoch (the raw key the creator delivered in `enc_rekey`).
     */
    applyGroupEpoch(transaction_id: number, raw_epoch: Uint8Array | number[]): string;
    static create(config_json: string): CallEngine;
    /**
     * Stop sending and decoding video (the camera went off); audio carries on.
     */
    disableVideo(): void;
    /**
     * Bring the video plane up in a running call. `gated` holds our outbound video back until the peer accepted.
     */
    enableVideo(gated: boolean): boolean;
    /**
     * Who sent the encoded audio of the last `6` output (group calls: the participant's device JID), or empty.
     */
    encodedSender(): string;
    /**
     * STUN error code of a `RelayAllocateFailed` event, or -1.
     */
    eventCode(): number;
    /**
     * The whole last event as text (e.g. who reacted with which emoji).
     */
    eventDetail(): string;
    /**
     * Name of the last `3` output's event (`RelayAllocated`, `MediaConnected`, ...); empty if none.
     */
    eventName(): string;
    /**
     * One H.264 Annex-B access unit (video calls).
     * One complete encoded audio payload (Opus mode).
     */
    handleEncodedAudio(now: number, payload: Uint8Array | number[]): void;
    /**
     * One 60 ms mic frame: exactly 960 samples, 16 kHz mono.
     */
    handleMicFrame(now: number, pcm: Int16Array | number[]): void;
    handleRelayPacket(now: number, packet: Uint8Array | number[]): void;
    handleTimeout(now: number): void;
    handleVideoFrame(now: number, frame: Uint8Array | number[]): void;
    isAllocated(): boolean;
    isTerminated(): boolean;
    isVideoEnabled(): boolean;
    /**
     * Deadline (ms) of the last `0` output, or -1 for none.
     */
    lastTimeout(): number;
    /**
     * The engine's media counters as text (RTP received, SRTP failures, silence reason ...), for diagnostics.
     */
    mediaStats(): string;
    /**
     * Drain one output: 0 = drained (timer armed), 1 = datagram to send, 2 = PCM to play, 3 = event, 4 = video
     * access unit from the peer, 5 = something else (ignore).
     */
    pollOutput(): number;
    pollTimeout(): number;
    /**
     * Re-derive the receive keys once the answering device is known.
     */
    rekeyRecv(answering_peer_lid: string): boolean;
    /**
     * The replacement relay transport is open: start the Allocate response budget.
     */
    relayReconnected(now: number): void;
    /**
     * React in a group call (an emoji; the empty string takes the reaction back).
     */
    sendGroupReaction(now: number, emoji: string): void;
    /**
     * Start the call (relay allocate). `now` is monotonic ms, `wallclockMs` unix epoch ms.
     */
    start(now: number, wallclock_ms: number): void;
    /**
     * The peer's encoded audio payload of the last `6` output (Opus mode).
     */
    takeEncodedAudio(): Uint8Array | undefined;
    takePlayout(): Int16Array | undefined;
    /**
     * The relay (`ip:port`) the last `OUT_RECONNECT` output asks us to dial.
     */
    takeReconnect(): string | undefined;
    takeTransmit(): Uint8Array | undefined;
    /**
     * The peer's video access unit (Annex-B bytes) of the last `4` output.
     */
    takeVideo(): Uint8Array | undefined;
}

/**
 * The roster the server holds for one group call, in the order its transactions say.
 */
declare class GroupSession {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The `<ack>` of our offer (or of a link join): the first roster and the shared relay.
     */
    applyAck(encoded_ack: Uint8Array | number[]): any;
    /**
     * The `<offer>` of an invitation into a group call (its action node, encoded): the roster it carries, if any.
     */
    applyInvite(encoded_offer: Uint8Array | number[]): any;
    /**
     * A `<group_update>` (the call stanza's action node, encoded).
     */
    applyUpdate(encoded_action: Uint8Array | number[]): any;
    /**
     * Build the group media engine from the relay snapshot. `opus` selects standard Opus (encoded I/O).
     */
    createEngine(incoming: boolean, opus: boolean, video: boolean): CallEngine;
    /**
     * `self_jid` is our own device LID; `creator` the call creator's device LID.
     */
    constructor(call_id: string, creator: string, self_jid: string);
    /**
     * Hand the engine the roster the session holds now (after `applyUpdate`).
     */
    pushToEngine(engine: CallEngine, now: number): string;
}

/** Write 16 kHz mono 16-bit PCM as a WAV file. */
declare function writeWav(path: string, pcm: Int16Array, rate?: number): void;
/**
 * Split an H.264 Annex-B stream into access units. Needs access-unit delimiters (NAL type 9), which encoders write
 * with e.g. `x264 aud=1`; every delimiter starts a new unit.
 */
declare function splitAnnexB(data: Uint8Array): Uint8Array[];
interface MediaSessionOptions {
    callId: string;
    direction: 'incoming' | 'outgoing';
    selfLid: string;
    peerLid: string;
    callKey: Uint8Array;
    /** The `<relay>` block of the offer ack (outgoing) or the offer (incoming). */
    relay?: BinaryNode;
    /** Group calls: an engine already built from the roster snapshot, and where the shared relay is. */
    group?: {
        engine: CallEngine;
        relay: {
            ip: string;
            port: number;
        };
    };
    /** 16 kHz mono signed 16-bit PCM to speak into the call, played once from the start. */
    audioIn?: Int16Array;
    /** Audio codec on the wire: standard Opus (default) or MLow. Must match what the offer announced. */
    codec?: 'opus' | 'mlow';
    /** Save what the peer says (16 kHz mono WAV) when the session ends. */
    recordTo?: string;
    /** Video calls: H.264 access units to send (looped) and where to save the peer's stream (Annex-B). */
    video?: {
        frames: Uint8Array[];
        fps?: number;
    };
    recordVideoTo?: string;
    /** Build the video plane: the call is a video call. */
    enableVideo?: boolean;
    /** Use this machine's microphone and speaker for the call (PulseAudio / PipeWire). */
    localAudio?: LocalAudioOptions;
}
type MediaEvents = {
    /** The relay accepted us; the media path is up. */
    connected: undefined;
    /** One access unit (Annex-B) of the peer's video. */
    video: Uint8Array;
    /** Group calls: who is speaking in the chunk of the last `audio` event. */
    speaker: string;
    /** A 60 ms chunk of the peer's audio (16 kHz mono PCM). */
    audio: Int16Array;
    /** Engine events by name (`RelayAllocated`, `MediaConnected`, ...). */
    event: {
        name: string;
        code?: number;
        detail?: string;
    };
    /** The media path ended (relay failed or the session was closed). */
    closed: {
        reason: string;
    };
};
/**
 * Drives the call engine for one call: UDP to the relay, the engine's timers, microphone frames in and speaker
 * frames out. The engine itself (E2E-SRTP, STUN allocate, MLow) is the vendored Rust stack.
 */
declare class MediaSession extends TypedEmitter<MediaEvents> {
    #private;
    constructor(o: MediaSessionOptions);
    /** Packets exchanged with the relay so far. */
    get stats(): {
        sent: number;
        received: number;
    };
    /** The engine's own counters (RTP in, SRTP failures, why it is silent) as text. */
    get engineStats(): string;
    /** Dial the relay: DTLS handshake first; the engine starts once the media channel is open. */
    start(): void;
    /** Our camera goes on in a running call: the frames are sent (looped) once the plane is up. */
    startVideo(frames: Uint8Array[], fps?: number, gated?: boolean): boolean;
    /** The peer accepted our upgrade: let the (held back) outbound video go. */
    releaseVideo(): void;
    /** Our camera goes off; audio carries on. */
    stopVideo(): void;
    /** Prepare to receive the peer's video (they turned their camera on). */
    acceptVideo(): boolean;
    /** React in a group call; an empty emoji takes the reaction back. */
    react(emoji: string): void;
    /** After the peer answered from a specific device, re-derive the keys we receive with. */
    rekeyRecv(answeringPeerLid: string): boolean;
    /**
     * Live microphone samples (16 kHz mono PCM): sent with the next ticks. At most about half a second is kept, so a
     * capture that runs ahead of the call clock drops its oldest audio instead of falling behind.
     */
    feedMic(pcm: Int16Array): void;
    /** Loudness of what this call sends: 0 (silent) to 2 (twice as loud, loud peaks are clipped). Default 1. Takes effect at once, also for audio already queued. */
    setVolume(gain: number): void;
    get volume(): number;
    /** Hold the audio queue and freeze the picture; `resume()` goes on exactly where it stopped. The call carries silence meanwhile. */
    pause(): void;
    resume(): void;
    get paused(): boolean;
    /** Seconds of queued audio that are still to be played (0 while the call carries only silence). */
    get queuedSeconds(): number;
    /** Drop whatever is still queued: the call carries silence from the next tick on. */
    clearAudio(): void;
    /** Say something (16 kHz mono PCM); queued after whatever is still playing. */
    speak(pcm: Int16Array): void;
    close(reason?: string): void;
}

/** What a group call does with its media: audio to send, video to send, and where to record what comes in. */
interface GroupMediaOptions {
    audioIn?: Int16Array;
    recordTo?: string;
    /** H.264 access units (Annex-B, with AUD NALs) to send, looped. */
    videoFrames?: Uint8Array[];
    recordVideoTo?: string;
    /** Use this machine's microphone and speaker. */
    localAudio?: LocalAudioOptions;
    videoFps?: number;
}
interface CallState {
    callId: string;
    /** The other side (user JID). */
    peer: string;
    /** The call creator as it appears in the stanzas. */
    creator: string;
    direction: 'outgoing' | 'incoming';
    video: boolean;
    group?: string;
    /** A silent group call (voice chat invitation, `lightweight="1"`): a notification that cannot be answered. */
    lightweight?: boolean;
    /** Devices the call rang on / came from; terminate goes to each. */
    devices: string[];
    status: 'calling' | 'ringing' | 'connected' | 'ended';
    startedAt: number;
    /** Group calls: keep-alive timer, and the devices that already got our transport hint. */
    heartbeat?: NodeJS.Timeout;
    hinted?: Set<string>;
    /** The 32-byte call key (end-to-end media key). */
    callKey?: Uint8Array;
    /** The offer stanza as received (incoming calls): its `<enc>` holds the call key. */
    offer?: BinaryNode;
    /** The `<call>` wrapper id of the offer, and the device it came from. */
    offerFrom?: string;
    /** The server's `<relay>` block from the offer ack (outgoing) or the offer (incoming). */
    relay?: BinaryNode;
    /** Group calls: the users (LIDs, no device) who belong in this call; the shared key goes to nobody else. */
    members?: Set<string>;
    /** Group calls: the roster the server holds, and the engine the roster feeds. */
    groupSession?: GroupSession;
    groupEngine?: CallEngine;
    /** Group calls we answered: media options kept until the relay arrives, and a shared key that came before the engine. */
    /** The newest relay block we reported latencies for. */
    latencyTx?: string;
    /** The device of the other side that answered (1:1), where in-call video changes go. */
    peerDevice?: string;
    /** The peer asked to turn video on and waits for our answer. */
    videoRequest?: boolean;
    /** Joined through a call link: the relay comes with the first roster update, not with the join ack. */
    awaitsRelay?: boolean;
    /** Joined through a call link and still in the waiting room. */
    waiting?: boolean;
    mediaOptions?: GroupMediaOptions;
    pendingEpoch?: {
        transaction: number;
        key: Uint8Array;
    };
    /** The newest shared-epoch transaction we installed. */
    epochTx?: number;
    /** The media path (relay socket + engine) once the call has a relay. */
    media?: MediaSession;
}
type CallLinkMedia = 'audio' | 'video';
interface CallLink {
    token: string;
    media: CallLinkMedia;
    url: string;
}
interface CallLinkPreview extends CallLink {
    creator: string;
    waitingRoomEnabled: boolean;
    /** We created the link (admin of its waiting room). */
    isAdmin: boolean;
}

type Msg = Record<string, unknown>;
interface QuickButton {
    id: string;
    text: string;
}
interface ButtonsOptions {
    text: string;
    footer?: string;
    /** Up to 3 quick-reply buttons. */
    buttons: QuickButton[];
    /** A title shown above the text. */
    title?: string;
}
interface ListOptions {
    title: string;
    text: string;
    /** Label of the button that opens the list. */
    buttonText: string;
    footer?: string;
    sections: {
        title: string;
        rows: {
            id: string;
            title: string;
            description?: string;
        }[];
    }[];
}
type TemplateButton = {
    type: 'reply';
    text: string;
    id: string;
} | {
    type: 'url';
    text: string;
    url: string;
} | {
    type: 'call';
    text: string;
    phone: string;
};
interface TemplateOptions {
    text: string;
    footer?: string;
    title?: string;
    buttons: TemplateButton[];
    templateId?: string;
}
interface ButtonReply {
    kind: 'button' | 'list' | 'template' | 'native-flow';
    /** Id of the tapped button / row. */
    id: string;
    /** What the user saw. */
    text: string;
    /** Native flow: the button's name and parameters. */
    flow?: {
        name: string;
        params: unknown;
    };
}
/**
 * Normalise the answer to a button / list / template / native-flow message from a received message
 * (`event.message`). Returns undefined for anything else.
 */
declare function parseButtonReply(message: Msg): ButtonReply | undefined;

interface CodeToken {
    content: string;
    type: 'DEFAULT' | 'STR' | 'COMMENT' | 'NUMBER' | 'KEYWORD' | 'METHOD';
}
/** Split source code into the coloured tokens the code block view expects. */
declare function tokenizeCode(code: string): CodeToken[];
interface RichResponseOptions {
    /** Markdown text. */
    text?: string;
    code?: string;
    language?: string;
    /** Table rows; each row an array of cell texts. */
    table?: {
        rows: string[][];
    };
    /** One or more LaTeX expressions. */
    latex?: string | string[];
    map?: {
        latitude: number;
        longitude: number;
        zoom?: number;
        title?: string;
        annotations?: unknown[];
    };
    /**
     * Raw HTML shown in the answer (an experimental surface WhatsApp ships under an internal name). It is rendered as
     * markup, scripts and handlers included, and is NOT sanitised here: never build it from received messages, user
     * input or model output. Needs `allowRawHtml: true`; capped at 64 KiB.
     */
    html?: string;
    allowRawHtml?: boolean;
    imageUrl?: string;
    imageUrls?: string[];
    /** Tap buttons under a title (the "menu" widget): each button answers with its label. */
    buttons?: {
        title?: string;
        labels: string[];
        toast?: string;
    };
    /** Cards with their own buttons, side by side as a scrolling carousel or as one row. */
    cards?: {
        items: {
            title: string;
            buttons: string[];
            toast?: string;
        }[];
        layout?: 'carousel' | 'row';
    };
    /** An "open link" button at the bottom. */
    footer?: {
        text: string;
        url: string;
    };
    /** The bot the answer is attributed to (default: Meta AI). */
    botJid?: string;
    responseId?: string;
}
/**
 * A "rich response" as the Meta AI chat shows it: markdown text, code with highlighting, tables, LaTeX, a map and
 * images in one bot answer. The sections are JSON inside a `richResponseMessage` forwarded as a bot message.
 */
declare function richResponse(o: RichResponseOptions): {
    message: Record<string, unknown>;
    opts: SendOptions;
};

/** Entry points (`spam_flow`) the app sends most often. Any other value from WhatsApp's list also works. */
declare const REPORT_FLOWS: {
    /** Report from the open chat. */
    readonly chat: "chat";
    /** "Report" in a message's menu. */
    readonly message: "message_menu";
    /** Report contact from the chat's overflow menu. */
    readonly overflowMenu: "overflow_menu_report";
    /** Report from the contact info screen. */
    readonly accountInfo: "account_info_report";
    /** "Report spam" banner on an unknown chat. */
    readonly spamBanner: "1_1_spam_banner_report";
    /** Safety card in a chat from an unknown number. */
    readonly safetyCard: "chat_fmx_card_safety_tools_report";
    /** Report group from the group info screen. */
    readonly groupInfo: "group_info_report";
    /** Report group from the spam banner. */
    readonly groupBanner: "group_spam_banner_report";
    /** Report group while leaving. */
    readonly groupLeave: "group_info_leave_report_upsell";
    /** Report channel from its info screen. */
    readonly channel: "newsletter_info_report";
    /** Report a status post. */
    readonly statusPost: "status_post_report";
    /** Report from the media viewer. */
    readonly mediaViewer: "media_viewer";
};
/**
 * Every `spam_flow` entry point the app's enum carries (97), grouped by the surface it comes from, in the
 * app's own order. 19 of these are refused by the client's own check before any stanza is sent (see
 * `REJECTED_FLOWS`); the other 78 are accepted. `REPORT_FLOWS` above is just the ergonomic shortlist of the
 * valid ones a host usually wants. Full catalogue here so any valid flow can be passed by name/string.
 */
declare const REPORT_FLOW_SURFACES: {
    /** Chat / 1:1 */
    readonly chat: readonly ["chat", "message_menu", "overflow_menu", "overflow_menu_report", "overflow_menu_block", "block_dialog", "block_header_chat", "chat_list_block", "chat_list_context_menu_block", "chat_list_noinsub_block", "chat_list_swipe_delete_block_upsell", "chat_list_swipe_delete_report_upsell", "triggered_block", "notification_block", "missed_call_notification_block", "feedback_not_interested_block", "user_controls_stop_block", "media_viewer", "view_once_viewer", "account_info", "account_info_block", "account_info_report", "account_info_report_as_guest_user", "album_media_menu_report", "iab_menu_report", "extension_menu_report", "comment_actions_bottom_sheet", "payment_transaction_report"];
    /** 1:1 spam banners */
    readonly spamBanner: readonly ["1_1_spam_banner_block", "1_1_spam_banner_report", "1_1_old_spam_banner_block", "one_to_one_spam_banner_block_server_flagged_suspicious", "user_initiated_chat_suspicious_banner_block", "user_initiated_chat_suspicious_banner_safety_tools_block", "user_initiated_chat_suspicious_banner_safety_tools_report", "dependant_chat_request_banner_decline_report_upsell", "dependant_unknown_conversation_trust_signals_block"];
    /** FMX safety cards */
    readonly fmxCard: readonly ["chat_fmx_card_block", "chat_fmx_card_block_suspicious", "chat_fmx_card_block_server_flagged_suspicious", "chat_fmx_card_report_as_guest_user", "chat_fmx_card_safety_tools_block", "chat_fmx_card_safety_tools_block_suspicious", "chat_fmx_card_safety_tools_report", "chat_fmx_card_safety_tools_report_suspicious", "user_initiated_chat_fmx_card_safety_tools_block", "user_initiated_chat_fmx_card_safety_tools_report", "trust_question_bottomsheet_block_server_flagged_suspicious"];
    /** On-device scam alerts */
    readonly scamAlert: readonly ["odml_scam_alert_blocked_composer_block", "odml_scam_alert_bottom_sheet_block", "odml_scam_alert_bottom_sheet_trust", "odml_scam_alert_fmx_card_block", "odml_scam_alert_fmx_card_trust", "odml_scam_alert_suspicious_banner_block", "odml_scam_alert_suspicious_banner_trust"];
    /** Group / community */
    readonly group: readonly ["group_info", "group_info_report", "group_info_leave_report_upsell", "group_spam_banner_exit", "group_spam_banner_exit_group_history", "group_spam_banner_report", "left_group_spam_banner_report", "group_safety_check_bottom_sheet", "group_fmx_card_leave", "group_fmx_card_leave_non_suspicious", "group_chatlist_leave_report_upsell", "group_chatlist_swipe_leave_report_upsell", "group_overflow_menu_leave_report_upsell", "community_home", "community_announcement_group_suspicious_banner_exit_dialog", "community_home_suspicious_banner_exit_dialog", "overflow_menu_community_report"];
    /** Calls */
    readonly call: readonly ["call_log", "call_log_block", "call_detail_overflow_report", "call_detail_safety_tools_block", "call_detail_safety_tools_report", "call_spam_dialog_block", "call_spam_dialog_report", "guest_call_report", "guest_call_participant_report"];
    /** Channels / status / events */
    readonly channel: readonly ["newsletter_info_report", "newsletter_question_response_report", "channel_status_report", "status_post_report", "status_question_answer", "wamo_channel_report", "event_home_report", "event_info_report"];
    /** Business (Coexistence) */
    readonly business: readonly ["biz_account_info_block", "biz_block_header_chat", "biz_block_list", "biz_call_log_block", "biz_overflow_menu_block", "biz_spam_banner_block", "ent_client", "frx"];
};
/** The full set of every known `spam_flow` string (97), flattened from `REPORT_FLOW_SURFACES`. */
declare const ALL_REPORT_FLOWS: ReadonlySet<string>;
/** A message to hand over as evidence. Taken from what this client sent or received (`ReportStore`). */
interface ReportedMessage {
    id: string;
    /** Unix seconds. */
    t: number;
    fromMe: boolean;
    /** The sender inside a group. */
    participant?: string;
    /** The chat the message belongs to. */
    chat: string;
    /** Decoded message (as in the `message` event). */
    message: Record<string, unknown>;
    /** Our own jid, used for the reporting key of messages we received. */
    meId?: string;
    /** What the server attached to a message we received: its `reporting_tag` and the sender's token. */
    reporting?: {
        tag?: Uint8Array;
        token?: Uint8Array;
        version?: number;
    };
    /** WhatsApp's internal message-type int, emitted as `<raw local_message_type>` when known (the app sends
     * it; the mapping is internal, so it is omitted rather than guessed when absent). */
    localMessageType?: number;
}
interface ReportOptions {
    /** Where the report comes from; see `REPORT_FLOWS`. Defaults per kind. */
    flow?: string;
    /** Evidence (up to 210). Without any, the server only gets the chat. */
    messages?: ReportedMessage[];
    /** Whether the chat is in the address book (user) or we are a member (group); sent as `is_known_chat`. */
    isKnownChat?: boolean;
    /** 24 characters; WhatsApp's own trace id. Optional. */
    wiTraceId?: string;
    /** Group / channel name (required by the server for those). */
    subject?: string;
    /** Groups: the user who added us. */
    source?: string;
}
type ReportKind = 'user' | 'group' | 'newsletter' | 'status';
/**
 * One report as the app sends it: `iq set xmlns=spam` with a single `spam_list` (the reasons in the app are only the
 * entry point, `spam_flow`). Blocking, leaving a group or deleting the chat are separate actions.
 */
declare function buildReport(kind: ReportKind, jid: string, id: string, o?: ReportOptions): BinaryNode;
/** Remembers recent messages (sent and received) so they can be attached to a report. In memory only. */
declare class ReportStore {
    #private;
    private readonly perChat;
    constructor(perChat?: number);
    add(m: ReportedMessage): void;
    /** The latest messages of a chat; `fromOthers` skips our own. */
    recent(chat: string, n?: number, fromOthers?: boolean): ReportedMessage[];
}

interface PaymentRequestInput {
    /** Amount in thousandths of the currency unit (12.50 EUR = 12500). Positive whole number. */
    amount1000: number;
    /** ISO 4217 code, e.g. `EUR`. */
    currency: string;
    /** Who is asked to pay (JID). Defaults to the chat. */
    from?: string;
    /** Text shown with the request. */
    note?: string;
    /** Unix seconds after which the request expires. */
    expiry?: number;
}
/** Payments account settings: passkey protection, account recovery check, UPI onboarding (India). */
declare class Payments {
    private readonly mex;
    constructor(mex: MexFn);
    hasPasskey: () => Promise<unknown>;
    enrollChallenge: () => Promise<unknown>;
    enrollVerify: (credentialId: string, attestationObject: string, clientDataJson: string) => Promise<unknown>;
    registerFinish: (credentialId: string, attestationObject: string, clientDataJson: string) => Promise<unknown>;
    authChallenge: (credentialId: string) => Promise<unknown>;
    toggleOn: () => Promise<unknown>;
    toggleOff: () => Promise<unknown>;
    toggleChallenge: (credentialId: string) => Promise<unknown>;
    toggleCleanup: () => Promise<unknown>;
    cleanup: () => Promise<unknown>;
    isRecoverable: () => Promise<unknown>;
    upiSendOtp: (phoneNumber: string) => Promise<unknown>;
    upiVerifyOtp: (phoneNumber: string, otp: string) => Promise<unknown>;
}

declare const WAM_EVENTS: Record<string, {
    id: number;
    weight: number;
    props: Record<string, number>;
}>;
declare const WAM_GLOBALS: Record<string, number>;

type WamValue = number | string | boolean | null;
interface WamEvent {
    /** Name from `WAM_EVENTS`, e.g. `WebcSocketConnect`. */
    name: string;
    /** Property name -> value (enums are their numeric value, booleans become 0/1). */
    props?: Record<string, WamValue>;
    /** Global attribute name (see `WAM_GLOBALS`) -> value. */
    globals?: Record<string, WamValue>;
}
/**
 * Encode stats events into the WAM wire format sent in `iq set w:stats <add t=...>`.
 * `sequence` is a counter that goes up with every flushed buffer (16 bit).
 */
declare function encodeWam(events: WamEvent[], sequence?: number, protocolVersion?: number): Buffer;

interface ClientOptions {
    /** Directory for credentials and Signal state. Default `./auth`. */
    authDir?: string;
    /** Protocol logger; by default a new one that records everything under `./logs`. */
    logger?: ProtocolLogger;
    /** Override the WhatsApp Web client version / browser identity. */
    config?: Partial<ClientConfig>;
    /** Link with a pairing code instead of a QR: the phone number (digits, with country code) of the account. */
    pairWithPhoneNumber?: string;
    /**
     * Use this code instead of a random one (only with `pairWithPhoneNumber`): exactly 8 characters from the
     * Crockford alphabet `123456789ABCDEFGHJKLMNPQRSTVWXYZ` (no `0`, `I`, `O`, `U`), case-insensitive - it is
     * uppercased before use. Throws immediately (in the constructor) if it is not that shape.
     *
     * A pairing code is short-lived (minutes) and typed by hand on the phone either way, not a durable secret -
     * but it is what proves that request is the account owner's own pairing attempt, so pick one only you know,
     * the same way you would a random one; do not reuse a code anyone else could guess or has seen.
     */
    customPairingCode?: string;
    /**
     * Join one call link as a call-link guest instead of a WhatsApp account: no QR, no phone pairing.
     * The client registers a throwaway identity for `inviteCode` (a bare token or a full
     * `https://call.whatsapp.com/...` URL, same as `joinCallLink`) via `guest_reg` (see `guest.ts`)
     * before its first connection, then logs in with that identity (`ClientPayload.accountType = GUEST`,
     * `username` the lid `guest_reg` returned) — the same steps a browser does when a call link is
     * opened while logged out. Once `ready()` resolves, `me`/`me.lid` is that assigned lid and
     * `joinCallLink()` (relay, roster, media — audioFile/videoFile/localAudio included — and
     * `endCall()`) works exactly as it does for a paired account joining its own room; see "Joining as
     * a guest" in the README. `authDir`/`autoRecover` and chat/message/group features do not apply.
     */
    guest?: GuestRegOptions;
    /** Reconnect automatically after a drop (default true). */
    autoReconnect?: boolean;
    /**
     * Throttle outgoing messages like a person would (rate caps, random gaps, a pause before new chats, a limit on
     * identical texts). `true` for the defaults, or your own limits. Off by default.
     */
    antiban?: boolean | Partial<AntiBanConfig>;
    /**
     * Heal by itself (default true): a message that stays unreadable after the sender's retries is asked for again
     * from the phone (arrives as `message.resent`), and `downloadMedia` with a key asks the phone to upload expired
     * media again. Turn it off to handle `message.undecryptable` yourself.
     */
    autoRecover?: boolean;
    /**
     * Extra hostnames `downloadMedia` may also fetch from, tried after the official host once a message's
     * `directPath`/`url` is on it (e.g. a self-hosted relay mirroring WhatsApp's media CDN). Each one is used
     * verbatim, with the same HTTPS-only, no-credentials, no-custom-port checks as the official host - this
     * does not relax those checks, it only widens which exact hostnames may be tried.
     */
    additionalMediaHosts?: string[];
}
/**
 * The connection in one event: where it is (`state`) and what just happened. `qr` and `pairingCode` appear while
 * the account is being linked, `newLogin` once it was, `reason` / `code` / `willReconnect` / `loggedOut` on a close.
 */
interface ConnectionUpdate {
    state: 'connecting' | 'open' | 'close';
    qr?: string;
    pairingCode?: string;
    newLogin?: boolean;
    /** `close` only. */
    reason?: string;
    code?: number;
    willReconnect?: boolean;
    /** The account was logged out on the phone: delete the auth folder and link again. */
    loggedOut?: boolean;
}
/** Everything a consumer can listen for. Payloads are plain data. */
type ClientEvents = {
    /** Connection state changes, QR codes and pairing codes in one place (the individual events below still fire). */
    connection: ConnectionUpdate;
    /** A QR code to scan (Linked devices > Link a device). Refreshed until it is scanned. */
    qr: {
        qr: string;
    };
    /** The 8-character code to type into WhatsApp > Linked devices > Link with phone number (pairing-code mode). */
    'pairing-code': {
        code: string;
    };
    /** Pairing finished; the connection restarts with the new identity. */
    paired: {
        id: string;
        lid?: string;
    };
    /** Logged in, pre-keys in place, ready to send and receive. */
    open: {
        id: string;
    };
    /** Socket closed. */
    close: {
        code?: number;
        reason: string;
        willReconnect: boolean;
    };
    /** A decrypted incoming message. */
    message: DecodedMessage;
    /** Raw app-state change from the phone (mute, pin, archive, contact, settings, labels, ...). */
    'app-state': AppStateEvent;
    /** A chat was muted / archived / pinned / read / deleted on another device. */
    'chat.update': ChatUpdate;
    /** A contact's saved name changed. */
    'contact.update': ContactUpdate;
    /**
     * The custom chat labels or their chat memberships changed (edited on another device or by us, or rebuilt
     * from a snapshot). Carries the whole read model, as `getChatLabels()` would return it.
     */
    'labels.update': ChatLabelsView;
    /** Delivery / read / played receipts for messages we sent. */
    receipt: ReceiptEvent;
    /** Online/offline and typing indicators (after `subscribePresence`, or in open chats). */
    presence: PresenceEvent;
    /** An incoming (or ended) call. Decline with `rejectCall`. */
    call: CallEvent;
    /** A channel status (or a reaction / edit / revoke of one) pushed by the server. */
    'channel.status': ChannelStatusEvent;
    /** A chunk of chat history announced by the phone after linking (chats, messages, push names). */
    history: HistoryChunk;
    /** A message could not be decrypted and the sender's retries ran out (before any automatic request to the phone). */
    'message.undecryptable': {
        key: MessageKey;
    };
    /**
     * A message with no content for this device, e.g. a view-once photo (only the phone can open those), or a
     * Meta AI reply that cannot be opened (`reason: 'bot'`: the secret of the message it answers is unknown here,
     * e.g. after a restart, or authentication failed). The bot case fires once per stanza and cannot be asked for again.
     */
    'message.unavailable': {
        key: MessageKey;
        reason: string;
        kind?: string;
        timestamp?: number;
        pushName?: string;
    };
    /** A message the phone sent again after `requestPlaceholderResend` (the key, the content and the time). */
    'message.resent': {
        key: MessageKey;
        message: Record<string, unknown>;
        timestamp?: number;
    };
    /**
     * The phone answered `requestFullHistorySync`: `responseCode` says whether it will share (`REQUEST_SUCCESS`)
     * or why not. The history itself follows as ordinary `history` chunks.
     */
    'history.full-sync-response': FullHistorySyncResponse;
    /**
     * A group member shared the group's recent history with us (a `messageHistoryBundle`, sent after we were added).
     * Downloaded, decrypted and checked (sender is a member allowed to share, group and ids match, limits); entries that
     * failed a check are listed in `skipped`. Nothing is stored for you. A bundle that is refused as a whole only logs.
     */
    'history.group': GroupHistoryEvent;
    /** A group changed (members, subject, settings). */
    'group.update': GroupNotification;
    /** Any server notification, parsed or not (account_sync, devices, picture, ...). */
    notification: {
        type: string;
        node: BinaryNode;
    };
    /** A contact's security code changed (they reinstalled WhatsApp or linked a new primary device). */
    'identity.changed': {
        jid: string;
    };
    /** A contact's profile photo changed, or was removed. */
    'contact.picture': PictureUpdate;
    /** A contact's About/status text changed. */
    'contact.about': AboutUpdate;
    /** A contact changed their default disappearing-messages timer. */
    'contact.disappearing-mode': DisappearingModeChanged;
    /** A contact's profile changed, their phone number changed, or the server asks for a full re-sync. */
    'contact.change': ContactChange;
    /** Our own profile photo changed from another linked device - the server gives no detail beyond
     * "go check it", not whether it was set or removed. */
    'self.picture': {
        timestamp?: number;
    };
    /** Our own privacy settings changed from another linked device - `{ category: value }`, refetched
     * fresh rather than trusting whatever the notification claims changed. */
    'self.privacy': Record<string, string>;
    /** Our own blocklist changed from another linked device or a server-side migration - the only way
     * such a change is ever pushed live (a direct fetch only sees the current list, not a change). */
    'contact.blocklist': BlocklistChange;
    /** A device was linked to or removed from an account: our own (the `<devices>` of `account_sync`) or a
     * contact's (a top-level `devices` notification). The live signal behind a companion being added or
     * logged out. */
    'devices.update': DeviceListUpdate;
    /** A business contact's verified name changed (name, trust level, or certificate serial). */
    'contact.business': BusinessVerifiedName;
    /** Right after connecting, how much the server is about to redeliver while we were offline. */
    'offline.preview': {
        total: number;
        appDataChanges: number;
        messages: number;
        notifications: number;
        receipts: number;
    };
    /** The offline redelivery from `offline.preview` has finished catching up. */
    'offline.completed': {
        count: number;
    };
    /** Live counters (forwards, reactions, poll votes) for recent channel posts. */
    'newsletter.live-update': NewsletterLiveUpdate;
    /** A delivery/read/played receipt named a message id we never sent - a known scam technique: a
     * fabricated tick staged to make a conversation look more credible than it is. */
    'fake-chat': FakeChatDetected;
};
declare class Client {
    #private;
    readonly logger: ProtocolLogger;
    constructor(options?: ClientOptions);
    /** The outgoing-message limiter, when the `antiban` option is on. */
    readonly antiban?: AntiBan;
    on: <K extends keyof ClientEvents>(event: K, listener: (p: ClientEvents[K]) => void) => Unsubscribe;
    events: <K extends keyof ClientEvents>(event: K, signal?: AbortSignal) => AsyncGenerator<ClientEvents[K], any, any>;
    /** The paired identity, once linked. */
    get me(): {
        id: string;
        lid?: string;
        name?: string;
    } | undefined;
    /** Connect (and pair if this device is not linked yet). Resolves when the socket is started. */
    connect(): Promise<void>;
    /** Resolves once logged in and ready. */
    ready(): Promise<void>;
    /** Next id for a stanza built by hand (`request`/`sendCallAndWait`), e.g. `callSig.buildLinkJoin`. */
    nextId(): Promise<string>;
    /** Send a `<call>` stanza and wait for the server's matching `<ack class="call">` (20 s timeout by default). */
    sendCallAndWait(node: BinaryNode, timeoutMs?: number): Promise<BinaryNode>;
    /** Send text, optionally as a reply (`quoted`) and/or with @mentions. Returns the message id. */
    sendText(to: string, text: string, opts?: TextOptions): Promise<string>;
    /** Forward a received message (its WAProto content) to another chat. */
    forwardMessage(to: string, message: Record<string, unknown>, score?: number): Promise<string>;
    /**
     * Send anything with one call: `client.send(jid, { text: 'hi' })`, `{ image }`, `{ video }`, `{ audio, voiceNote }`,
     * `{ document, mimetype }`, `{ sticker }`, `{ poll }`, `{ location }`, `{ contacts }`, `{ react }`, `{ edit, text }`,
     * `{ revoke }`, `{ forward }`, `{ text, buttons }`, `{ text, sections, buttonText }`. Media can be bytes, a file
     * path or URL (`{ url }`) or a stream. Returns the message id.
     */
    send: (to: string, content: MessageContent, options?: SendContentOptions) => Promise<string>;
    /** Send a raw stanza (an `iq`) and wait for its answer: the escape hatch for anything not wrapped yet. */
    request: (node: BinaryNode) => Promise<BinaryNode>;
    /** Send a raw stanza as-is, with no `id` added and no answer awaited (for stanzas such as `chatstate` and `ib`). */
    sendNode: (node: BinaryNode) => Promise<void>;
    /** Run any WhatsApp Web GraphQL (`w:mex`) query by id, e.g. the ones listed in baron-baileys-v2. */
    mex: <T = unknown>(queryId: string, variables: unknown, dataPath?: string) => Promise<T>;
    /** Send a raw WAProto `Message` object. */
    sendMessage(to: string, message: Record<string, unknown>, opts?: SendOptions): Promise<string>;
    /**
     * Send different raw WAProto message content to admins and non-admins in a group.
     * The participant roles are read from the group metadata.
     */
    sendSplitGroupMessage(groupJid: string, options?: AdminSplitSendOptions): Promise<{
        msgId: string;
        admins: number;
        adminTargets: number;
        nonAdmins: number;
    } | undefined>;
    /**
     * Inject a message into this client's own `message` event exactly as if it had really arrived from
     * `from` - entirely local, no network traffic, nothing sent or received for real. Ported from a known
     * WhatsApp mod feature ("Fake real-time chat"/"Modify Chat"): type something yourself and have your
     * own chat view show it as if the other person sent it. The result needs no special handling on your
     * side - a genuinely received message already reads as `fromMe: false` by default (see `serialize()`),
     * so building and emitting a normal-looking incoming message is the entire trick.
     *
     * It always tells the server the message arrived and was read, so the fake is indistinguishable from a
     * real receive on the wire: the delivery receipt a real arrival sends (double tick) and then the read
     * receipt (blue ticks / `t`). These are real `<receipt>`s to `from` for the fabricated id - they only
     * mean anything against a target whose message id this really is (your own test account, a device you
     * control); a peer that never sent this id ignores them. Fired detached, so the method stays synchronous.
     *
     * A string is wrapped the way a real client would: a plain line becomes a bare `conversation`, but a
     * line that contains a link becomes an `extendedTextMessage` (the shape a real send with a link uses).
     * Either way it carries a `messageContextInfo` with `deviceListMetadata`, so the stored/emitted proto
     * matches a genuine receive rather than a bare `{ conversation }`. The id is in the incoming-message
     * format (random uppercase hex), not our own `3EB0…` send id, and `pushName` sets the sender's display
     * name. Pass a full content object to bypass all of this.
     *
     * Not for groups, same restriction the original mod enforces: a fabricated `participant` can collide
     * with real membership-list validation if this ever gets mixed into real group state.
     */
    simulateIncomingMessage(from: string, content: string | Record<string, unknown>, opts?: {
        pushName?: string;
    }): DecodedMessage;
    /**
     * Send the delivery then the read receipt for a fabricated incoming message. Its own method so a test can
     * observe which id the simulation addresses without a live connection.
     * @internal
     */
    sendSimulatedReceipts(from: string, id: string): Promise<void>;
    /** React to a message with an emoji (empty string removes the reaction). */
    react(key: MessageKey, emoji: string): Promise<string>;
    /** Edit the text of one of our own messages. */
    edit(key: MessageKey, newText: string): Promise<string>;
    /** Delete a message for everyone. */
    revoke(key: MessageKey): Promise<string>;
    /** Encrypt, upload and send an image / video / audio / document / sticker. `data` is bytes, a local path
     * (`{ path }`), an `http(s)` URL (`{ url }`) or a stream (`{ stream }`); see `MediaSource`. */
    sendMedia(to: string, type: MediaType, data: MediaSource, opts?: MediaOptions & TextOptions, 
    /** Wrap the built media message in a FutureProofMessage field (audio / lottie sticker, sticker reaction). */
    fpWrapper?: 'audioStickerMessage' | 'lottieStickerMessage' | 'associatedChildMessage'): Promise<string>;
    sendImage: (to: string, data: MediaSource, opts?: MediaOptions & TextOptions) => Promise<string>;
    sendVideo: (to: string, data: MediaSource, opts?: MediaOptions & TextOptions) => Promise<string>;
    sendAudio: (to: string, data: MediaSource, opts?: MediaOptions & TextOptions) => Promise<string>;
    sendDocument: (to: string, data: MediaSource, opts?: MediaOptions & TextOptions) => Promise<string>;
    /**
     * `data` may be any image or short animation (PNG, JPEG, GIF, MP4, ...): it is converted to a WhatsApp sticker
     * WebP for you (needs `ffmpeg`); pass a WebP to skip conversion, or `stickerConvert: false` to force it.
     * `stickerMetadata` embeds pack attribution (WhatsApp's own EXIF convention) so the app shows "Added by X".
     */
    sendSticker(to: string, data: MediaSource, opts?: MediaOptions & TextOptions & {
        stickerMetadata?: StickerMetadata;
        stickerConvert?: StickerConvertOptions | false;
    }): Promise<string>;
    /**
     * Send an audio sticker: an (animated) sticker with a sound. On the wire it is a `stickerMessage` that
     * carries the uploaded sound as its nested `audioMessage`, wrapped in `audioStickerMessage` - exactly the
     * shape WhatsApp sends. `data.sticker` is the WebP; `data.audio` the sound (e.g. Opus/OGG).
     */
    sendAudioSticker(to: string, data: {
        sticker: MediaSource;
        audio: MediaSource;
    }, opts?: MediaOptions & TextOptions & {
        stickerMetadata?: StickerMetadata;
        stickerConvert?: StickerConvertOptions | false;
        emojis?: string;
        seconds?: number;
    }): Promise<string>;
    /**
     * React to a message with a sticker ("sticker annotation"): the sticker is wrapped in
     * `associatedChildMessage` and tied to `parentKey` via `messageContextInfo.messageAssociation`.
     */
    stickerReact(to: string, parentKey: MessageKey, sticker: MediaSource, opts?: MediaOptions & TextOptions & {
        stickerMetadata?: StickerMetadata;
        stickerConvert?: StickerConvertOptions | false;
    }): Promise<string>;
    /** Send a Lottie (animated) sticker: a sticker wrapped in `lottieStickerMessage`. */
    sendLottieSticker(to: string, data: MediaSource, opts?: MediaOptions & TextOptions & {
        stickerMetadata?: StickerMetadata;
        stickerConvert?: StickerConvertOptions | false;
    }): Promise<string>;
    /**
     * Set a custom image as a chat's wallpaper (group or 1:1), via a `CHAT_THEME_SETTING` protocol message.
     * `image` is any image source; it is encrypted and uploaded like a normal image. `dimLevel` (0..1, default 0)
     * darkens it behind the messages. Returns the sent message id.
     *
     * The wallpaper image is encrypted with WhatsApp's `WhatsApp Chat Wallpaper Keys` HKDF derivation and uploaded
     * on the `chat-wallpaper-image` media path, exactly as the app does. `hkdfLabel` (default `'Chat Wallpaper'`)
     * overrides the label word if a future build ever changes it.
     */
    setChatWallpaper(jid: string, image: MediaSource, opts?: {
        dimLevel?: number;
        hkdfLabel?: string;
        settingTimestampMs?: number;
        messageId?: string;
    }): Promise<string>;
    /**
     * Set a solid-colour background for a chat (group or 1:1). Colours are ARGB integers (e.g. `0xFFFF0000` for
     * opaque red); `darkArgb` defaults to `lightArgb`. Optional doodle overlay with its own colours.
     */
    setChatThemeColor(jid: string, opts: {
        lightArgb: number;
        darkArgb?: number;
        doodle?: boolean;
        doodleLightArgb?: number;
        doodleDarkArgb?: number;
        settingTimestampMs?: number;
        messageId?: string;
    }): Promise<string>;
    /**
     * Apply one of WhatsApp's preset chat themes to a chat (group or 1:1) by its id (see `CHAT_THEME_IDS`),
     * e.g. `'Emerald@Minimal'`.
     */
    setChatTheme(jid: string, colorSchemeId: ChatThemeId | (string & {}), opts?: {
        settingTimestampMs?: number;
        messageId?: string;
    }): Promise<string>;
    /** Clear a chat's custom theme / wallpaper, returning it to the default. */
    clearChatTheme(jid: string, opts?: {
        settingTimestampMs?: number;
        messageId?: string;
    }): Promise<string>;
    /** Download and decrypt the media of a received message (`event.message`). */
    downloadMedia(message: Record<string, unknown>, opts?: {
        key?: MessageKey;
    }): Promise<Buffer>;
    /**
     * Download, decrypt and validate the group history a member shared with us (`message.messageHistoryBundle` of
     * a received message, normally handled for you and delivered as `history.group`). Rejects with a
     * `GroupHistoryRejectedError` (`reason` says why) for a bundle that is not for us, not from a member allowed to
     * share, or malformed; entries that fail a per-message check are left out and listed in `skipped`.
     */
    readGroupHistory(m: Pick<DecodedMessage, 'id' | 'from' | 'participant' | 'timestamp' | 'message'>): Promise<GroupHistoryEvent>;
    /** Download a message's own thumbnail (a link preview's picture, or a media message's small preview) -
     * independent of, and usually much smaller than, its main attachment. Most link-preview thumbnails are
     * unencrypted. */
    downloadThumbnail(message: Record<string, unknown>): Promise<Buffer>;
    /** Look up a sticker pack's metadata and stickers by id (`stickerPackMessage.stickerPackId`). */
    fetchStickerPack: (packId: string) => Promise<StickerPackInfo>;
    /** Download one sticker from a pack returned by `fetchStickerPack`. Most packs are encrypted like any
     * other sticker; an item with no `mediaKey` at all is treated as unencrypted, but only when a hash to
     * verify it against is actually present - never silently, unauthenticated. */
    downloadStickerPackItem(item: StickerPackItem): Promise<Buffer>;
    /** Delete an uploaded media blob from the server (e.g. right after a send you want to undo). Only removes
     * the upload itself; a message that already points at it still fails to load afterwards. Pass the one
     * `Quoted` (`{ key, message }`) a *sent* message's event already gives you as one piece (e.g. the id
     * `sendImage` returned, paired with the content you sent) - a bare `directPath`/hash lifted out of
     * someone *else's* received message, with an unrelated `key.fromMe: true` tacked on, must not be able to
     * delete media that was never ours to remove; requiring the matched pair makes that far harder to do by
     * accident than two independent parameters would. */
    deleteMedia({ key, message }: Quoted): Promise<void>;
    /**
     * Send a sticker pack: WebP stickers (512x512, up to 60), a WebP cover and a JPEG thumbnail. The recipient
     * can add the whole pack to their stickers.
     */
    sendStickerPack(to: string, pack: {
        name: string;
        publisher: string;
        stickers: (Omit<StickerInput, 'data'> & {
            data: MediaSource;
        })[];
        /** WebP cover (the pack's tray icon). */
        cover: MediaSource;
        /** JPEG preview shown in the chat. */
        thumbnail: MediaSource;
        packId?: string;
        description?: string;
        caption?: string;
    }): Promise<string>;
    /**
     * Send an event card (invitation with name, time, place and an optional call link) to a chat or group.
     * Guests answer it; their answers arrive as messages with an `eventResponse` field.
     */
    sendEvent(to: string, o: EventOptions): Promise<string>;
    /**
     * Edit an event card's details. `key` is the card's key and `creator` who sent it (the card must have been
     * received here, because its secret is needed). The delivery stanza for this needs `type="event"`, `edit="1"`
     * and a `<meta event_type="edit"/>` child - omitting any of them is accepted by the server but the WhatsApp
     * app silently ignores the edit. The sender derives all three from the `EVENT_EDIT` envelope itself, on the
     * first send and on a retry resend alike.
     */
    editEvent(key: MessageKey, creator: string, o: EventOptions): Promise<string>;
    /**
     * Comment on a post in a Community Announcement Group (an announcement under a community). `parent` is the post's
     * key; it must have been received here (its secret is needed). Comments arrive as `addon` on the message.
     */
    sendComment(parent: MessageKey, text: string): Promise<string>;
    /**
     * Answer an event card: going, not going or maybe. `key` is the card's key and `creator` who sent it
     * (the card must have been seen by this client, because its secret is needed).
     */
    respondToEvent(key: MessageKey, creator: string, response: EventResponseType, extraGuestCount?: number): Promise<string>;
    /**
     * Ask the phone for older messages of a chat, starting before `oldest` (the oldest message you have).
     * The answer arrives as a `history` event.
     */
    fetchMessageHistory: (count: number, oldest: MessageKey, oldestTimestampMs: number) => Promise<string>;
    /**
     * Ask the phone for a full history sync (as after linking), optionally bounded to a time window:
     * `fromTimestamp` (unix seconds) and/or `durationDays`; leave both out (or 0) to let the phone decide.
     * Resolves with the request id, which the phone's answer echoes in `history.full-sync-response`
     * (`responseCode`); pass your own `requestId` to know it before sending, as the answer can beat this
     * promise. The history itself arrives as ordinary `history` chunks if the phone agrees.
     */
    requestFullHistorySync(opts?: FullHistorySyncOptions): Promise<string>;
    /**
     * Ask the phone to send a message again that arrived undecryptable ("Waiting for this message").
     * The answer arrives as a `message.resent` event.
     */
    requestPlaceholderResend: (key: MessageKey) => Promise<string>;
    /**
     * Ask the phone that sent a media message to upload it again (the file expired on WhatsApp's servers).
     * Returns the message with the new `directPath`, ready for `downloadMedia`. Its media is marked as
     * re-uploaded, so the original `fileEncSha256` (which describes the expired upload) is no longer enforced;
     * the media-key MAC and `fileSha256` still are.
     */
    updateMediaMessage(key: MessageKey, message: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
    /** Mark messages as read (`read-self` keeps read receipts private). */
    markRead(keys: MessageKey[], type?: ReceiptType): Promise<void>;
    /** Show "typing…" / "recording…" / stop in a chat. */
    sendChatState(to: string, state: ChatState): Promise<void>;
    /** Go online/offline. Needs the account's display name (`setName`). */
    sendPresence(type: 'available' | 'unavailable'): Promise<void>;
    /** Resolve once the phone has shared the app-state keys (needed for chat actions); false on timeout. */
    waitForAppState(timeoutMs?: number): Promise<boolean>;
    /**
     * Fetch the app-state collections again (chats, contacts, settings synced from the phone). With `fromScratch`
     * the local copy is dropped first and the full state is downloaded; use it when chat actions stop sticking.
     */
    resyncAppState(collections?: readonly string[], o?: {
        fromScratch?: boolean;
    }): Promise<void>;
    /**
     * Set the cover photo of a business profile: uploads the JPEG (unencrypted, to the profile-picture service) and
     * points the profile at it. Returns the photo's id, which \`business.removeCoverPhoto\` takes.
     */
    setBusinessCoverPhoto(jpeg: Uint8Array): Promise<string>;
    /**
     * Make a new signed pre-key and tell the server (WhatsApp Web does this about every four weeks, and so does
     * this client after connecting). The old key stays on disk, so messages already on the way still decrypt.
     * Returns the new key id.
     */
    rotateSignedPreKey(): Promise<number>;
    /** Server-side information: experiment flags, reachout timelock, the new-chat limit, passive mode. */
    readonly server: ServerInfo;
    /** The server's clock in unix seconds (our clock corrected by the offset seen at login). */
    serverTime: () => number;
    /** The AI bots WhatsApp offers this account (Meta AI and others), by section. */
    listBots: () => Promise<BotDirectory>;
    /** One bot's own profile: name/description/category, suggested prompts and slash commands (`BotEntry.personaId`). */
    fetchBotProfile(jid: string, personaId: string): Promise<BotProfile | undefined>;
    /** Group management: `client.groups.create(...)`, `.updateParticipants(...)`, `.metadata(...)`, ... */
    readonly groups: Groups;
    /** Archive / unarchive a chat on all devices. */
    archiveChat: (jid: string, archived?: boolean, last?: RangeMessage[]) => Promise<void>;
    /** Mute until the given unix-millisecond time (`-1` = forever), or `null` to unmute. */
    muteChat: (jid: string, untilMs: number | null) => Promise<void>;
    pinChat: (jid: string, pinned?: boolean) => Promise<void>;
    /** Lock a chat behind the phone's screen lock (or unlock it). */
    lockChat: (jid: string, locked?: boolean) => Promise<void>;
    /** The list of favourite chats: pass every JID that should be a favourite (an empty list clears it). */
    setFavorites: (jids: string[]) => Promise<void>;
    /** Hide a contact's statuses (or show them again). */
    muteContactStatus: (jid: string, muted?: boolean) => Promise<void>;
    /** Business quick replies ("/shortcut"): create or change one, or delete it with the timestamp it was made with. */
    setQuickReply: (q: Parameters<typeof quickReply$1>[0]) => Promise<void>;
    /** Order of the labels in the list (numeric label ids). */
    reorderLabels: (ids: number[]) => Promise<void>;
    /** Settings of the whole account kept in app state: previews off, relay all calls, private processing. */
    setLinkPreviewsDisabled: (disabled?: boolean) => Promise<void>;
    setRelayAllCalls: (enabled?: boolean) => Promise<void>;
    setPrivateProcessing: (enabled?: boolean) => Promise<void>;
    /** Mark a chat read / unread on all devices. */
    markChatRead: (jid: string, read?: boolean, last?: RangeMessage[]) => Promise<void>;
    starMessage: (key: MessageKey, starred?: boolean) => Promise<void>;
    deleteChat: (jid: string, last?: RangeMessage[]) => Promise<void>;
    clearChat: (jid: string, last?: RangeMessage[]) => Promise<void>;
    deleteMessageForMe: (key: MessageKey, timestamp: number, deleteMedia?: boolean) => Promise<void>;
    /** Save a contact in the phone's address book, or remove it with `null`. */
    saveContact: (jid: string, c: {
        fullName?: string;
        firstName?: string;
    } | null) => Promise<void>;
    /**
     * Change the account's display name (push name): announces it to the server right away
     * (`<presence name="...">`, as WA Web's `WAWebPushNameBridge` does), syncs it to app state so other
     * devices see it too, and remembers it locally for presence stanzas this client builds afterward.
     */
    updateProfileName(name: string): Promise<void>;
    addLabel: (l: LabelEdit) => Promise<void>;
    /** Create a custom chat list (a filter pill in the chat list). `id` is the account-wide upsert key. */
    customChatList: (id: string, name: string, extra?: Parameters<typeof customChatList>[2]) => Promise<void>;
    labelChat: (jid: string, labelId: string, labeled?: boolean) => Promise<void>;
    /**
     * Tie several chats to labels (or take them off) in ONE app-state patch, instead of one patch per chat.
     * Two changes for the same chat and label are rejected before anything is sent. If the connection drops
     * mid-send the patch may or may not have reached the phone: read `getChatLabels()` back (after a
     * `resyncAppState(['regular'])`) before retrying.
     */
    labelChats: (changes: readonly ChatLabelChange[]) => Promise<void>;
    /**
     * The custom chat labels and which chats carry them, as last synced from the phone. Persisted next to the
     * app-state collection, so it survives restarts. Check `syncState` first: `uninitialized` means no
     * trustworthy copy exists yet (call `rebuildChatLabels()`), `partial` that a rebuild did not finish or the
     * collection failed its integrity check, `synced` that the lists are current. Needs a live connection,
     * like the other app-state calls.
     */
    getChatLabels(): ChatLabelsView;
    /** Download the `regular` app-state collection from scratch and return the rebuilt chat labels. */
    rebuildChatLabels(): Promise<ChatLabelsView>;
    labelMessage: (jid: string, labelId: string, messageId: string, labeled?: boolean) => Promise<void>;
    /** Default disappearing-messages timer for a 1:1 chat, in seconds (0 = off). */
    setChatEphemeral: (jid: string, seconds: number) => Promise<void>;
    /** Communities: create, link sub-groups, deactivate (members/settings: use `groups` with the community JID). */
    readonly communities: Communities;
    /** Channels: `client.newsletters.metadata('invite', code)`, `.follow(jid)`, ... (posting: `sendText(jid, ...)`). */
    readonly newsletters: Newsletters;
    /** Usernames: `client.usernames.check('name')`, `.set(...)`, `.mine()`. */
    readonly usernames: Usernames;
    /** The account: `client.account.trustedDevices()`, `.removeDevice(jid)`, linked profiles. See also `logout()`. */
    readonly account: Account;
    /** More privacy: settings by feature, allow / block lists, text status, who is online, reminders, push settings. */
    readonly privacy: Privacy;
    /** Run a business: products, catalog and collections, broadcast lists and their quota. */
    readonly business: Business;
    readonly calendar: Events;
    /** Which phone numbers are registered on WhatsApp? */
    onWhatsApp(...numbers: string[]): Promise<WhatsAppLookup[]>;
    /** Look up an account by username (`@name`). */
    findUserByUsername(username: string, pin?: string): Promise<{
        jid: string;
        exists: boolean;
    } | null>;
    /** Profile "About" text of users. */
    fetchStatus(...jids: string[]): Promise<StatusInfo[]>;
    /** Resolve a `wa.me/message/<code>` "click to chat" link to the business account and pre-filled text it opens. */
    resolveBusinessMessageLink: (link: string) => Promise<BusinessMessageLinkTarget>;
    /** Resolve a `wa.me/qr/<code>` contact-share link to the account it points at. */
    resolveContactQRLink: (link: string) => Promise<ContactQRLinkTarget>;
    /** Our own `wa.me/qr/<code>` contact-share link; `revoke: true` issues a fresh one. */
    getContactQRLink: (revoke?: boolean) => Promise<string>;
    /** The usernames some contacts have set. */
    contactUsernames(...jids: string[]): Promise<{
        jid: string;
        username: string;
    }[]>;
    /** LIDs for phone-number JIDs. */
    lidsFor(...jids: string[]): Promise<{
        pn: string;
        lid: string;
    }[]>;
    /**
     * The 60-digit numeric security code WhatsApp Web shows for comparing your and `peerJid`'s complete
     * identity-key sets out of band (the idea behind Signal's safety number): read the same digits off both
     * devices and compare them by some channel other than this connection to catch a swapped identity
     * independently of the server - a check `assertSessions`'s own ADV verification cannot make, since that
     * trusts the server's signed chain in the first place. `version` (`V4`, LID-based, by default; `V3` is
     * phone-number based) must match on both ends or the digits never agree. `peerJid` must be given in its
     * phone-number form (LID resolution for the other side is looked up here). A point-in-time snapshot: wrong
     * again once either side's identity or device list changes - recompute rather than cache it for long.
     */
    securityCode(peerJid: string, version?: SecurityCodeVersion): Promise<string>;
    profilePictureUrl: (jid: string, type?: "preview" | "image") => Promise<string | undefined>;
    /** Set our own "About" text, and optionally an emoji/an expiry newer clients show above it. */
    updateProfileStatus: (text: string, o?: StatusOptions) => Promise<void>;
    fetchBlocklist: () => Promise<string[]>;
    /** Block a contact; `entryPoint` / `reason` are what the app reports with it (see `contacts.BlockOptions`). */
    blockUser(jid: string, o?: BlockOptions): Promise<void>;
    unblockUser(jid: string): Promise<void>;
    fetchPrivacySettings: () => Promise<Record<string, string>>;
    updatePrivacy: (name: PrivacyCategory, value: PrivacyValue) => Promise<void>;
    /** Post a text status/story visible to `recipients` (the audience must be given explicitly). */
    sendStatusText(text: string, recipients: string[], privacy?: 'contacts' | 'allowlist' | 'denylist'): Promise<string>;
    /** Public business profile of an account (null if it is not a business). */
    getBusinessProfile: (jid: string) => Promise<BusinessProfile | null>;
    /** Edit our own business profile (WhatsApp Business accounts only). */
    updateBusinessProfile: (u: BusinessProfileUpdate) => Promise<BinaryNode>;
    getCatalog: (jid?: string, limit?: number, cursor?: string) => Promise<{
        products: Product[];
        nextPageCursor?: string;
    }>;
    getCollections: (jid?: string, limit?: number) => Promise<{
        id?: string;
        name?: string;
        products: Product[];
    }[]>;
    /**
     * Read a placed order's line items and totals. `jid`/`orderId`/`token` come from the `orderMessage` the
     * customer's "Review and pay" tap sent (`.sellerJid`/`.orderId`/`.token`).
     */
    getOrder: (jid: string, orderId: string, token: string) => Promise<Order>;
    /** Buttons / list message (native flow). Build buttons with `quickReply`, `urlButton`, `singleSelect`, ... from the package. */
    sendInteractive(to: string, o: InteractiveOptions): Promise<string>;
    /** Who may see our statuses (the "Status privacy" screen). */
    setStatusPrivacy: (audience: StatusAudience, jids?: string[]) => Promise<void>;
    /** Read the current "Status privacy" lists back from the server. */
    fetchStatusPrivacy: () => Promise<StatusPrivacy[]>;
    /** Group permission "Add other members": everyone or only admins. */
    setGroupMemberAddMode: (jid: string, mode: "admin_add" | "all_member_add") => Promise<void>;
    /** Group permission "Send message history" (members may send past messages to new members). */
    setGroupShareHistory: (jid: string, mode: "all_member_share" | "admin_share") => Promise<unknown>;
    /**
     * Whether a new/non-admin member of a group can see messages sent before they joined
     * (`group_history_toggle` app-state action; distinct from {@link setGroupShareHistory}, which says who
     * may send that history once this is on). Needs a live connection, like the other app-state calls.
     */
    setGroupHistoryEnabled: (jid: string, enabled?: boolean) => Promise<void>;
    /** Our "member tag" in a group (shown next to the name; empty string removes it). */
    setMemberLabel(groupJid: string, label: string): Promise<string>;
    /** Send a poll (2-12 options). Votes arrive encrypted as `pollUpdateMessage`. */
    /** Resolve with the next received message for which `match` is true, or `undefined` after `timeoutMs`. */
    waitForMessage(match?: (m: DecodedMessage) => boolean, timeoutMs?: number): Promise<DecodedMessage | undefined>;
    /** Pin a message in its chat for `seconds` (default 24 hours; 7 days = 604800, 30 days = 2592000). */
    pinMessage(key: MessageKey, seconds?: number): Promise<string>;
    unpinMessage(key: MessageKey): Promise<string>;
    /**
     * Send an album: two to ten pictures and videos that WhatsApp shows as one block. Every item is a picture
     * (`image`) or a video (`video`) with an optional `caption`. Returns the id of the album message.
     */
    sendAlbum(to: string, items: {
        image?: MediaSource;
        video?: MediaSource;
        caption?: string;
        mimetype?: string;
    }[], o?: {
        delayMs?: number;
    }): Promise<string>;
    sendPoll(to: string, name: string, values: string[], selectableCount?: number): Promise<string>;
    /**
     * Post to a channel and optionally label the post ("AI content", "paid partnership").
     * Returns the message id and the post's server number.
     */
    postToChannel(channel: string, message: Record<string, unknown> | string, labels?: {
        aiContent?: boolean;
        paidPartnership?: boolean;
    }, opts?: SendOptions): Promise<{
        id: string;
        serverId?: string;
    }>;
    /**
     * Post a channel status (shows in followers' Status tray, distinct from `postToChannel`'s permanent
     * feed post).
     */
    postChannelStatus(channel: string, text: string, opts?: SendOptions): Promise<{
        id: string;
        serverId?: string;
    }>;
    /**
     * Post an image/video/audio channel status. Uploads to the same `/newsletter/newsletter-image`-style
     * path `sendMedia` uses for normal channel posts, but with `media_id`/`server_thumb_gen` on the query
     * string - that's what makes the server's response carry a `handle`, which becomes the `<status>`
     * stanza's own `media_id` attribute (confirmed against WA Web's own upload).
     */
    postChannelStatusMedia(channel: string, type: MediaType, data: MediaSource, opts?: MediaOptions & SendOptions): Promise<{
        id: string;
        serverId?: string;
    }>;
    /**
     * Post a text status to a group. Pictures, videos and voice notes: `sendImage(group, data, { groupStatus: true })`,
     * `sendVideo`, `sendAudio(..., { ptt: true, groupStatus: true })`.
     */
    sendGroupStatusText(group: string, text: string, o?: {
        backgroundArgb?: number;
        textArgb?: number;
        font?: string;
    }): Promise<string>;
    /** Calls this client knows about (placed or received), by call id. */
    get calls(): ReadonlyMap<string, CallState>;
    /**
     * Place a voice (or video) call and let the callee's devices ring. Resolves with the call once the server accepted
     * the offer; follow it through the `call` events (`preaccept` = ringing, `accept`, `reject`, `terminate`).
     * Media is not connected here: without it the callee can answer but hears nothing, and the call ends.
     */
    startCall(to: string, o?: {
        video?: boolean;
        audioIn?: Int16Array;
        recordTo?: string;
        /** Video calls: H.264 access units to send, looped (see `splitAnnexB`). */
        videoFrames?: Uint8Array[];
        recordVideoTo?: string;
        /** Use this machine's microphone and speaker. */
        localAudio?: LocalAudioOptions;
        videoFps?: number;
    } & CallFileOptions): Promise<CallState>;
    /**
     * Answer an incoming call: decrypt the call key from the offer, tell the caller we are ringing and answering, and
     * connect the media. `audioIn` is spoken into the call, `recordTo` saves what the caller says (16 kHz mono WAV).
     */
    acceptCall(callId: string, o?: {
        audioIn?: Int16Array;
        recordTo?: string;
        videoFrames?: Uint8Array[];
        recordVideoTo?: string;
        /** Use this machine's microphone and speaker. */
        localAudio?: LocalAudioOptions;
        videoFps?: number;
    } & CallFileOptions): Promise<CallState>;
    /** Create a call link (a "room") that others can join: `https://call.whatsapp.com/{voice|video}/{token}`. */
    createCallLink(media?: CallLinkMedia): Promise<CallLink>;
    /**
     * Open a room: create a call link, join it as its owner and let people in by a rule (`admit`: everybody, only
     * guests without a WhatsApp account, nobody automatically, or your own function). People open the link in a browser.
     * The returned room tells you who asks, who is let in, who is inside and who leaves (see \`RoomEvents\`).
     */
    createRoom(o?: RoomOptions & GroupMediaOptions & CallFileOptions): Promise<Room>;
    /** Who made a call link and whether joiners have to be let in. `link` is the token or the whole URL. */
    queryCallLink(link: string, media?: CallLinkMedia): Promise<CallLinkPreview>;
    /**
     * Start a group call: an ad-hoc call with at least two other people, or one bound to an existing group
     * (`o.group`, at least one other member). Everyone's devices ring. The shared media key is generated here and sent
     * to every device that connects.
     */
    startGroupCall(targets: string[], o?: {
        group?: string;
        video?: boolean;
    } & GroupMediaOptions & CallFileOptions): Promise<CallState>;
    /**
     * Invite a user who is not yet in this group call's roster. The current roster travels with the offer, as
     * the app does, so the invitee is admitted straight into the live call rather than just answering this one
     * device's offer. Use `ringParticipant` for someone already in the roster but disconnected.
     */
    inviteParticipant(callId: string, target: string): Promise<void>;
    /** Re-ring a disconnected participant who is already in this group call's roster. */
    ringParticipant(callId: string, target: string): Promise<void>;
    /**
     * Join a call link ("room"). When the creator wants to approve joiners the call waits in the waiting room
     * (`status` `ringing`, `waiting` true) and goes on once the creator lets us in.
     */
    joinCallLink(link: string, media?: CallLinkMedia, o?: GroupMediaOptions & CallFileOptions): Promise<CallState>;
    /** Turn our camera on in a running call: asks the other side and sends once they accept. */
    enableCamera(callId: string, o?: {
        videoFrames?: Uint8Array[];
        videoFps?: number;
    } & CallFileOptions): Promise<void>;
    /** Turn our camera off; the call goes on with sound. */
    disableCamera(callId: string): Promise<void>;
    /** The other side asked to turn video on (see `call` events with `videoState` 11): accept, optionally sending our own picture. */
    acceptVideoUpgrade(callId: string, o?: {
        videoFrames?: Uint8Array[];
        videoFps?: number;
    } & CallFileOptions): Promise<void>;
    /** Refuse the other side's request to turn video on. */
    rejectVideoUpgrade(callId: string): Promise<void>;
    /** Tell a group call whether our microphone counts as muted (the sound we send is not changed). */
    setMuteState(callId: string, muted: boolean): Promise<void>;
    /** Raise (or lower) the hand in a group call. */
    raiseHand(callId: string, raised?: boolean): Promise<void>;
    /**
     * Tell the group call that we start or stop sharing a screen. This is the signal only: the picture itself is
     * not sent. Others report it as \`screenShare\` on the call event.
     */
    setScreenShare(callId: string, started: boolean, shareId?: number): Promise<void>;
    /** React with an emoji in a group call (the empty string takes it back). */
    sendReaction(callId: string, emoji: string): Promise<void>;
    /** Creator of a call link: require approval for joiners (or not). */
    setApprovalRequired(callId: string, enabled: boolean): Promise<void>;
    /** Creator of a call link: let a waiting person in, or turn them away. */
    answerWaitingRoom(callId: string, user: string, admit?: boolean): Promise<void>;
    /**
     * Play audio into a running call: an audio file path (mp3, ogg, wav, m4a, ...; needs ffmpeg) or 16 kHz mono PCM.
     * By default it is queued after what is still playing; with `replace` the current audio is dropped first, so this is
     * "change the music". The call must have its media path up (status `connected`). Returns the seconds now queued.
     */
    playInCall(callId: string, source: string | Int16Array, o?: {
        replace?: boolean;
        maxSeconds?: number;
    }): Promise<number>;
    /** Set how loud this call's outgoing audio is: 0 (silent) to 2 (twice as loud, peaks are clipped), 1 = unchanged. Works at once, also for queued audio. */
    setCallVolume(callId: string, gain: number): void;
    /** The outgoing volume of a call (1 = unchanged), or undefined when it has no media path. */
    callVolume(callId: string): number | undefined;
    /** Pause a running call's media: the queued audio is held (the call carries silence) and the picture freezes. */
    pauseMedia(callId: string): void;
    /** Go on after `pauseMedia`, exactly where it stopped. */
    resumeMedia(callId: string): void;
    /** Is the media of this call paused? undefined when the call has no media path. */
    isMediaPaused(callId: string): boolean | undefined;
    /** Silence a running call (drops the audio that is still queued). The call itself goes on. */
    stopAudio(callId: string): void;
    /** Seconds of audio still queued in a call (0 when silent), or undefined when the call has no media path. */
    queuedAudioSeconds(callId: string): number | undefined;
    /** Hang up a call we placed or answered (also cancels one that is still ringing). */
    endCall(callId: string): Promise<void>;
    /** Up to three reply buttons under a text (`buttonsMessage`). The tap arrives as a `message` event; see `parseButtonReply`. */
    sendButtons(to: string, o: ButtonsOptions): Promise<string>;
    /** A "choose from a list" message (`listMessage`). */
    sendList(to: string, o: ListOptions): Promise<string>;
    /** Template buttons: quick replies, a link and a phone number (`templateMessage`). */
    sendTemplate(to: string, o: TemplateOptions): Promise<string>;
    /** Answer a buttons message; the tapped button's id and text come from the received message. */
    replyToButtons: (to: string, id: string, displayText: string) => Promise<string>;
    replyToList: (to: string, rowId: string, title: string, description?: string) => Promise<string>;
    replyToTemplate: (to: string, id: string, displayText: string, index?: number) => Promise<string>;
    replyToNativeFlow: (to: string, name: string, params: Record<string, unknown>, bodyText?: string) => Promise<string>;
    /** A Meta AI style answer with text, code, table, LaTeX, map and images. */
    sendRichResponse(to: string, o: RichResponseOptions): Promise<string>;
    /**
     * Raw HTML as a Meta AI answer (experimental on WhatsApp's side). Rendered as markup and not sanitised: pass only
     * HTML you wrote, never received or generated text. Calling this method is the opt-in.
     */
    sendHtml: (to: string, html: string) => Promise<string>;
    /**
     * Report a user to WhatsApp, as "Report" in the contact menu does. The latest 5 messages of the chat go along as
     * evidence unless you pass `messages` or `withMessages: false`. `block: true` blocks the contact afterwards
     * ("Block contact and delete chat" additionally with `deleteChat: true`).
     */
    reportUser(jid: string, o?: ReportOptions & {
        block?: boolean;
        deleteChat?: boolean;
        withMessages?: boolean;
    }): Promise<{
        reportId?: string;
        blocked: boolean;
        response: BinaryNode;
    }>;
    /**
     * Report a group. `leave: true` leaves it afterwards ("Exit group and report"). The group name is looked up when
     * you do not give `subject`.
     */
    reportGroup(group: string, o?: ReportOptions & {
        leave?: boolean;
        withMessages?: boolean;
    }): Promise<{
        reportId?: string;
        left: boolean;
    }>;
    /** Report a channel (`unfollow: true` leaves it afterwards). */
    reportChannel(channel: string, o?: ReportOptions & {
        unfollow?: boolean;
        withMessages?: boolean;
    }): Promise<{
        reportId?: string;
    }>;
    /** Tell a group's admins about a message (it shows in their "reported messages"). */
    reportToAdmins(group: string, messageId: string): Promise<void>;
    /** Group setting: may members report messages to the admins? */
    setMemberReportsAllowed(group: string, allow: boolean): Promise<void>;
    /** Ask a contact to pay (`amount1000` is thousandths of the currency unit). */
    requestPayment: (to: string, p: PaymentRequestInput) => Promise<string>;
    /** Answer a payment request with a payment note. */
    sendPaymentNote: (to: string, request: MessageKey, o?: {
        note?: string;
        transactionData?: string;
    }) => Promise<string>;
    declinePaymentRequest: (to: string, request: MessageKey) => Promise<string>;
    cancelPaymentRequest: (to: string, request: MessageKey) => Promise<string>;
    /** Payments account settings (passkey, recovery check, UPI onboarding). */
    readonly payments: Payments;
    /** Report usage-statistics events (WAM) the way WhatsApp Web does. `name`s are in `WAM_EVENTS`. */
    sendWam(events: WamEvent[]): Promise<void>;
    /** Send a quiz: a single-choice poll with a right answer (`correctAnswer` must be one of `values`). */
    sendQuiz(to: string, name: string, values: string[], correctAnswer: string): Promise<string>;
    /**
     * Channel poll or quiz whose options are images (`images[i]` belongs to `values[i]`). Like the phone, every option
     * image goes out first as its own post pointing at the poll's id, then the poll itself.
     */
    sendImagePoll(to: string, name: string, values: string[], images: MediaSource[], o?: {
        correctAnswer?: string;
    }): Promise<string>;
    /** Send a question (the audience answers in a box). */
    sendQuestion(to: string, text: string): Promise<string>;
    sendQuestionImage: (to: string, data: MediaSource, question: string, opts?: MediaOptions) => Promise<string>;
    /** Send a video with a song attached (the app's "music" post; the video is what plays). */
    sendMusic: (to: string, video: MediaSource, music: MusicInfo, opts?: MediaOptions) => Promise<string>;
    sendLocation(to: string, latitude: number, longitude: number, o?: {
        name?: string;
        address?: string;
    }): Promise<string>;
    sendContact(to: string, name: string, phoneE164: string): Promise<string>;
    /** Decline an incoming call (`call.callId`, `call.creator ?? call.from`). */
    rejectCall(callId: string, callCreator: string): Promise<void>;
    /** Set our own profile picture (square JPEG), or a group's when `jid` is given. */
    updateProfilePicture: (jpeg: Uint8Array, jid?: string) => Promise<void>;
    removeProfilePicture: (jid?: string) => Promise<void>;
    /** Remember the account's display name (used for presence). */
    setName(name: string): void;
    /** Get presence updates for a contact. Re-sent automatically after a reconnect (the server forgets it otherwise). */
    subscribePresence(jid: string): Promise<void>;
    /** Stop getting presence updates for a contact subscribed to with `subscribePresence`. */
    unsubscribePresence(jid: string): Promise<void>;
    /**
     * Log this device out of the account: tell WhatsApp to unlink it, then close. The phone shows the device gone from
     * "Linked devices". `deleteAuth` also erases the saved login (credentials, Signal keys, app-state) from `authDir`;
     * without it the files stay, but they no longer work.
     */
    logout(o?: {
        deleteAuth?: boolean;
    }): Promise<void>;
    /** Close the connection and stop reconnecting. */
    close(reason?: string): void;
}

interface DecodedJid {
    user: string;
    server: string;
    device: number;
    domainType: number;
}
/** `user[:device]@server` -> parts. Group ("g.us") and other non-user servers decode as well. */
declare function jidDecode(jid: string): DecodedJid;
declare const jidEncode: (user: string | number | null, server: string, device?: number) => string;
/** The JID without its device part (`4915...:12@s.whatsapp.net` becomes `4915...@s.whatsapp.net`). */
declare function jidNormalizedUser(jid: string | undefined): string;
declare const areJidsSameUser: (a: string | undefined, b: string | undefined) => boolean;
declare const isJidGroup: (jid: string | undefined) => boolean;
declare const isJidUser: (jid: string | undefined) => boolean;
declare const isLidUser: (jid: string | undefined) => boolean;
declare const isJidBroadcast: (jid: string | undefined) => boolean;
declare const isJidStatusBroadcast: (jid: string | undefined) => boolean;
declare const isJidNewsletter: (jid: string | undefined) => boolean;

/** What kind of message `message` is: `conversation`, `imageMessage`, `extendedTextMessage`, ... */
declare function getContentType(content: Record<string, unknown> | undefined | null): string | undefined;
/** Look through the wrappers (ephemeral, view-once, edited, document with caption, ...) to the real content. */
declare function normalizeMessageContent(content: Record<string, unknown> | undefined | null): Record<string, unknown> | undefined;
/** True if a received message is an audio sticker (`audioStickerMessage` wrapping a `stickerMessage`). */
declare const isAudioSticker: (content: Record<string, unknown> | undefined | null) => boolean;
/** True if a received message is a Lottie (animated) sticker (`lottieStickerMessage`). */
declare const isLottieSticker: (content: Record<string, unknown> | undefined | null) => boolean;
/**
 * The sound of a received audio sticker, ready to hand to `downloadMedia` (`{ audioMessage }`), or undefined
 * if the message is not an audio sticker or carries no sound.
 */
declare function audioStickerSound(content: Record<string, unknown> | undefined | null): {
    audioMessage: Record<string, unknown>;
} | undefined;
/**
 * The message a sticker reaction ("sticker annotation") was sent against, from
 * `messageContextInfo.messageAssociation`, or undefined if this is not a sticker reaction.
 */
declare function stickerReactionParentKey(content: Record<string, unknown> | undefined | null): {
    remoteJid?: string;
    fromMe?: boolean;
    id?: string;
} | undefined;
/** The text of a message, whatever kind carries it. */
declare function messageText(content: Record<string, unknown> | undefined | null): string | undefined;

/** The message a received message answers to. */
interface QuotedMessage {
    id: string;
    chat: string;
    sender: string;
    fromMe: boolean;
    /** `conversation`, `imageMessage`, ... */
    type: string | undefined;
    text: string;
    mimetype?: string;
    /** The WAProto content of the quoted message. */
    message: Record<string, unknown>;
    /** Use as `reply` target or to `client.react` / `client.revoke` it. */
    key: MessageKey;
    download(): Promise<Buffer>;
}
/**
 * A received message, ready to use: who wrote it, where, what it says, what it answers to, and the usual
 * answers (`reply`, `react`, `delete`, `download`) bound to the chat it came from.
 */
interface Message {
    /** The event as `client.on('message')` delivers it. */
    raw: DecodedMessage;
    id: string;
    /** The chat: a user, a group (`@g.us`) or a channel. */
    chat: string;
    /** Who wrote it (inside a group: the member). Always the phone-number JID when it is known. */
    sender: string;
    /** The sender's phone-number JID (`<n>@s.whatsapp.net`), when known. */
    senderJid: string | undefined;
    /** The sender's LID (`<n>@lid`), when known. */
    senderLid: string | undefined;
    pushName: string;
    fromMe: boolean;
    isGroup: boolean;
    /** Seconds since 1970, when WhatsApp gave one. */
    timestamp: number | undefined;
    /** `conversation`, `extendedTextMessage`, `imageMessage`, `pollCreationMessage`, ... */
    type: string | undefined;
    /** The content with wrappers (disappearing, view once, edited) taken off. */
    content: Record<string, unknown> | undefined;
    /** Text, caption, or the id of a tapped button / chosen list row. Empty when there is none. */
    text: string;
    mimetype: string | undefined;
    /** Image, video, audio, document or sticker (something `download()` can fetch). */
    isMedia: boolean;
    mentionedJids: string[];
    quoted: QuotedMessage | undefined;
    /** `{ key, message }`: what `send(..., { quoted })` wants. */
    key: MessageKey;
    asQuoted: Quoted;
    reply(content: string | MessageContent, options?: SendContentOptions): Promise<string>;
    react(emoji: string): Promise<string>;
    /** Delete for everyone (own messages, or any in a group where we are admin). */
    delete(): Promise<string>;
    markRead(): Promise<void>;
    download(): Promise<Buffer>;
    forward(to: string): Promise<string>;
}
/** Is this JID one of ours (phone number or LID, any device)? */
declare function isMe(client: Pick<Client, 'me'>, jid: string | undefined): boolean;
/**
 * Turn a received message into a `Message`.
 *
 * A message we typed on the phone to someone else arrives wrapped in `deviceSentMessage`: the stanza's `from` is our own
 * account and the real chat is `destinationJid`. It is unwrapped (exactly once) so `chat`, `text` and `reply()` work as
 * expected, but only when the stanza really comes from one of our own devices: `from` / `participant` are set by the
 * server, while the wrapper is part of the payload and anyone can put it into a message they send us.
 */
declare function serialize(client: Client, raw: DecodedMessage): Message;

/** A group, with the people who may do things in it. */
interface GroupInfo {
    id: string;
    subject: string;
    size: number;
    /** Admins and the creator, in every form the group lists them (phone number and LID). */
    admins: string[];
    participants: {
        id: string;
        phoneNumber?: string;
        lid?: string;
        admin: 'admin' | 'superadmin' | null;
    }[];
    /** Only admins may write. */
    announce: boolean;
}
/** Group info with a short memory, so a busy group costs one query a minute, not one per command. */
declare class GroupCache {
    #private;
    private readonly client;
    constructor(client: Client);
    get(id: string): Promise<GroupInfo>;
    /** Forget a group (its members changed). */
    forget(id: string): void;
}
/** Is `jid` one of the group's admins? (Phone-number and LID forms both count.) */
declare const isGroupAdmin: (group: GroupInfo | undefined, jid: string | undefined) => boolean;

interface MediaRetryResult {
    /** `SUCCESS`, `NOT_FOUND`, `DECRYPTION_ERROR` or `GENERAL_ERROR`. */
    result: string;
    directPath?: string;
    /** `MediaRetryNotification.messageSecret` (field 4), when the phone populated it. WhatsApp Web does not use
     * it to decrypt the re-upload (the original `mediaKey` still does that); surfaced verbatim for callers that
     * inspect or persist notification fields. Secret material: do not log it. */
    messageSecret?: Uint8Array;
}

/**
 * A small in-memory store for bots that want to look things up: the latest messages of each chat, push names,
 * and which chats exist. It listens to a client's events; nothing is written to disk.
 *
 *   const store = new MemoryStore().bind(client)
 *   store.messages(chatJid, 20)
 */
declare class MemoryStore {
    #private;
    /** Limits: messages kept per chat, chats kept (least recently active are dropped), names kept. */
    constructor(o?: {
        perChat?: number;
        maxChats?: number;
        maxNames?: number;
    });
    /** Start listening to `client`. Returns the store, so it chains. */
    bind(client: Client): this;
    /** Stop listening. */
    unbind(): void;
    add(m: DecodedMessage): void;
    /** One message of a chat, by id. */
    message(chat: string, id: string): DecodedMessage | undefined;
    /** The last `limit` messages of a chat, oldest first. */
    messages(chat: string, limit?: number): DecodedMessage[];
    /** The name a person or chat showed up with. */
    name(jid: string): string | undefined;
    /** Chats we have seen a message of, most recent first. */
    chats(): {
        jid: string;
        lastSeen: number;
    }[];
}

export { ALL_REPORT_FLOWS, ANTIBAN_DEFAULTS, type AbProps, type AdminSplitSendOptions, AntiBan, type AntiBanConfig, AntiBanError, AppStateCollection, type AppStateKeyLookup, type AppStateMac, type AppStateMutation, type AppStateResult, type AuthStore, type BinaryNode, type BotDirectory, type BotEntry, type BotProfile, type BotSection, type BroadcastQuota, Browsers, type ButtonReply, type ButtonsOptions, CHAT_LIST_TYPES, CHAT_THEME_IDS, type CallFileOptions, type ChatLabel, type ChatLabelChange, type ChatLabelMembership, type ChatLabelsSyncState, type ChatLabelsView, type ChatListType, type ChatThemeId, Client, type ClientEvents, type ClientOptions, ConnectionClosedError, type ConnectionUpdate, DEFAULT_HISTORY_SYNC, DEVICE_PROFILES, type DecryptedMessage, type EncryptedMessage, type EventOptions, type EventResponseType, type FakeChatDetected, type FakeMsg, FrameDecoder, type FullHistorySyncResponse, type FullHistorySyncResponseCode, GroupCache, type GroupHistoryAssociated, type GroupHistoryEvent, type GroupHistoryMessage, type GroupHistoryMetadata, GroupHistoryRejectedError, type GroupHistoryRejection, type GroupHistorySkipReason, type GroupHistorySkipped, type GroupInfo, HISTORY_SYNC_FLAGS, type HistorySyncFlag, type InteractiveOptions, type LabelEdit, type LinkPreview, type LinkPreviewOptions, type ListOptions, type ListSection, type Listener, type LocalAudioOptions, type MediaFileOptions, type MediaRetryResult, type MediaSource, MemoryAuthStore, MemorySignalStorage, MemoryStore, type Message, type MessageContent, type MessageIdDevice, type MessageKey, type NativeButton, NoiseTransport, NoiseXxHandshake, type Order, type OrderProduct$1 as OrderProduct, PLATFORM_TYPES, type PaymentRequestInput, type PlatformType, type PreKeyBundleInput, type ProductInput, ProtocolLogger, type ProtocolLoggerOptions, type Quoted, type QuotedMessage, RELEASE_CHANNELS, REPORT_FLOWS, REPORT_FLOW_SURFACES, type ReleaseChannel, type ReportOptions, ReportStore, type ReportedMessage, type RetentionOptions, type RichResponseOptions, Room, type RoomAdmit, type RoomEvents, type RoomOptions, type RoomPerson, type SecurityCodeVersion, type SendContentOptions, type SessionInfo, SignalCipher, type SignalStorage, type StickerConvertOptions, type StickerInput, type StickerMetadata, type TemplateOptions, type TextOptions, TypedEmitter, USER_AGENT_PLATFORMS, type Unsubscribe, type UserAgentPlatform, type VideoFileOptions, WAM_EVENTS, WAM_GLOBALS, WEB_SUB_PLATFORMS, type WamEvent, type WamValue, type WebSubPlatform, addStickerMetadata, areJidsSameUser, audioStickerSound, buildReport, callButton, compressSession, connHeader, copyButton, createSignalCipher, decodeAudioFile, decodeNode, decodeVideoFile, deviceOf, deviceProfile, encodeFrame, encodeNode, encodeWam, ensureStickerWebp, fetchLinkPreview, findUrl, getContentType, getFakeMsg, getStickerMetadata, isAudioSticker, isGroupAdmin, isJidBroadcast, isJidGroup, isJidNewsletter, isJidStatusBroadcast, isJidUser, isLidUser, isLottieSticker, isMe, isWebp, jidDecode, jidEncode, jidNormalizedUser, linkPreviewMessage, listSessions, messageText, migrateFlatSessions, newAppStateCollection, newIdentityKeyPair, newPreKeys, newSignedPreKey, normalizeMessageContent, parseButtonReply, pollOptionHash, pruneSessions, quickReply, restoreAppStateCollection, richResponse, serialize, singleSelect, splitAnnexB, startXxHandshake, stickerReactionParentKey, toStickerWebp, tokenizeCode, urlButton, vcardFor, writeWav };
