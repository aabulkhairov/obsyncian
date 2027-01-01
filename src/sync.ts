import { App, Notice, Platform, TFile, TFolder, normalizePath } from "obsidian";
import { ApiClient, ApiError, ChangeRecord, CommitPayload, isExpiredLink, isInterruption, type VaultInfo } from "./api";
import { BaseStore } from "./basestore";
import { ConfigFile, ConfigStore, neverSyncedHidden } from "./configstore";
import { Codec } from "./codec";
import { isMergeablePath, merge3Markers, mergeJson, mergeUnion, tryDecodeUtf8 } from "./merge";
import { classify, pathTraits, type Problem, type ProblemCode, type Stage } from "./diagnose";
import { t, tn } from "./i18n";
import type { ChangeKind, SyncChange } from "./journal";
import { conflictPath, creatableName, dirname, hasForbiddenNameChars, sha256Hex, windowsUnsafeName } from "./util";

export interface IndexEntry {
  path: string;
  version: number;
  localHash: string; // hash of plaintext on disk at last sync
  remoteHash: string | null; // server-side ciphertext_hash at last sync
  mtime: number;
  size: number;
  // Set while the file has been renamed on this device but the server hasn't
  // been told yet: `path` is where it is now, `serverPath` where the server
  // still thinks it is. Cleared by the rename commit.
  serverPath?: string;
  // The server's path, when this device holds the same file under different
  // letter case ("Photo/a.md" there, "photo/a.md" here) on storage that treats
  // the two as one. `path` stays the local spelling; commits keep the server's,
  // so the devices don't rename each other back and forth.
  serverSpelling?: string;
  // The server told us (path_taken) that another file owns this entry's path,
  // and that other file is in our index too — two ids for one path, left over
  // from before the server enforced one. This one stops being pushed to.
  pathLost?: boolean;
}

export interface SyncState {
  cursor: number;
  files: Record<string, IndexEntry>; // keyed by file_id
  lastSyncAt?: number; // epoch ms of the last successful sync
  // Which vault this index was built against. The index is only meaningful
  // for that vault, so switching vaults must clear it — but re-linking the
  // SAME vault (log out -> log back in, unlink -> relink) must NOT. Without
  // an entry, pull replays from cursor 0 against files that are still on
  // disk, and tryMerge never even runs (it needs the entry and its shadow
  // base), so every file that isn't byte-identical to the server comes back
  // as a conflict copy. See ObsyncPlugin.adoptVault.
  vaultId?: string;
  // Remote changes the pull has moved past without applying them (blob
  // download failed, write threw). The cursor can't stay behind for them —
  // one permanently bad change would make every cycle re-list everything
  // after it — so they are parked here and retried until they apply or a
  // newer change to the same file replaces them. Keyed by file_id.
  pending?: Record<string, PendingChange>;
  // Files the server has that this device can't hold under their name (a name
  // Obsidian won't create, or one Windows can't), by file_id. Kept so the
  // sidebar keeps listing them; each leaves when the file is renamed, deleted
  // or becomes writable.
  unwritable?: Record<string, { code: ProblemCode; path: string }>;
  // The server's latest word on whether renames may be sent as path changes
  // (ChangesPage.in_place_renames). False until it says so — plugins released
  // before this one mishandle a rename that arrives together with an edit, so
  // while any of them still syncs the vault a rename stays delete + create.
  renamesOk?: boolean;
  // Hidden folders whose files the pulls so far included. One that is picked
  // later needs the feed read again from the start.
  hiddenPulled?: string[];
}

export interface PendingChange {
  change: ChangeRecord;
  attempts: number;
  nextAt: number; // epoch ms before which this isn't retried (backoff)
  // Why it failed, kept so the sidebar can keep listing it between retries.
  problem?: Problem;
}

export function emptySyncState(): SyncState {
  return { cursor: 0, files: {} };
}

// Re-point `state` at `vaultId`, in place. Returns true when the existing
// index belongs to that vault and was kept, false when it was a different
// vault (or an index from before vaultId was tracked) and got cleared — the
// caller then also drops the shadow bases, which are indexed the same way.
export function adoptVaultState(state: SyncState, vaultId: string): boolean {
  if (vaultId && state.vaultId === vaultId) return true;
  // Assigned field by field, not via Object.assign(emptySyncState()) — that
  // leaves optional keys the fresh state doesn't mention (lastSyncAt) in
  // place, so the sidebar would report the *previous* vault's last sync.
  state.cursor = 0;
  state.files = {};
  state.lastSyncAt = undefined;
  state.pending = undefined;
  state.unwritable = undefined;
  state.renamesOk = undefined;
  state.hiddenPulled = undefined;
  state.vaultId = vaultId || undefined;
  return false;
}

// Points this device's index at `vaultId`, the encrypted copy that replaced
// the vault it was built against. File ids carry over, so entries (and the
// shadow bases keyed by them) stay. With `index` — the copying device, which
// knows exactly what it uploaded — that index is taken as is. Without, every
// entry keeps its path and its local hash but forgets the old vault's
// version and ciphertext: the next pull downloads each file once, finds it
// identical, and records the copy's version; a file edited here meanwhile
// still merges against its base.
export function moveStateToVault(state: SyncState, vaultId: string, index?: Record<string, IndexEntry>, cursor = 0): void {
  state.vaultId = vaultId;
  state.cursor = cursor;
  state.pending = undefined;
  state.renamesOk = undefined;
  if (index) {
    state.files = index;
    return;
  }
  for (const [id, e] of Object.entries(state.files)) {
    state.files[id] = { path: e.path, version: 0, localHash: e.localHash, remoteHash: null, mtime: e.mtime, size: e.size };
  }
}

export interface SyncReport {
  pulled: number;
  pushed: number;
  deletedLocal: number;
  deletedRemote: number;
  conflicts: number;
  merged: number; // concurrent edits resolved by a clean 3-way merge
  renamed: number; // local renames/moves sent as such (no re-upload)
  // The files behind the counters above, by name: for the history on this
  // device only (see journal.ts), never for a report that leaves it.
  changes: SyncChange[];
  errors: string[];
  // The same errors with every file path replaced by "<file>": the only form
  // that may leave the device (anonymous error reports). Note names are as
  // private as note contents.
  reportable: string[];
  // What failed this cycle, classified (see diagnose.ts).
  problems: Problem[];
  // Plugin, theme and settings files written here from another device this
  // cycle. Obsidian doesn't pick those up on its own.
  configApplied: number;
  // Files whose push lost a race to another device (version_conflict,
  // path_taken). Not errors: the next cycle pulls the other side, merges and
  // pushes again.
  deferred: string[];
  // The server no longer has this vault: it was deleted from another device
  // or the bot, or its cloud copy was removed after the plan lapsed. Nothing
  // on this device is touched; the plugin stops syncing it and says so.
  vaultGone: boolean;
  // The account has no active plan (server said payment_required). Like
  // quotaBlocked this is a billing state, not a bug: it must pause sync
  // rather than retry, or every cycle re-reports the same rejection — the
  // quota_exceeded storm of 1.0.14 is exactly that mistake.
  paymentRequired: boolean;
  // The vault owner ran out of storage mid-push (server said quota_exceeded).
  // Account-level, so the push halts and the plugin pauses auto-sync until the
  // user pays and manually re-syncs — see SyncEngine.push and main's syncNow.
  quotaBlocked: boolean;
  // Remote files this device can never write: their names contain
  // characters Obsidian forbids (created outside Obsidian on the source
  // device). Skipped up front — no download, no per-cycle error spam.
  unwritablePaths: string[];
  // Server files this device can't hold because another synced file has the
  // same name in different letter case.
  caseClashes: string[];
  // Indexed files missing from this device that were NOT deleted on the
  // server because there are suspiciously many of them — see the guard in
  // push(). 0 when nothing is held.
  heldDeletions: number;
  // Why heldDeletions is what it is, as counts (no names): sent once to the
  // error channel so a support case doesn't have to start from a screenshot.
  heldDiagnostic?: string;
  // Transfers cut short because the connection went away (the device slept,
  // the network dropped). Not errors: each is picked up again on the next
  // sync, which the plugin starts as soon as the device is back online.
  interrupted: number;
  // The whole cycle couldn't reach the server at all; why, as the error said
  // it (never contains file names: it's from the first request of a cycle).
  offline: boolean;
  offlineReason?: string;
  // The server no longer accepts this device's login (401): it was signed
  // out — e.g. by another device logging in under the same name. Retrying
  // can't help; the plugin asks the user to log in again.
  signedOut: boolean;
  // Another device is copying this vault into an encrypted one, and the
  // server refuses writes until that's done (vault_encrypting). Local
  // changes simply wait; nothing here is an error.
  vaultFrozen: boolean;
  // The vault was replaced by an encrypted copy (vault_replaced): the copy,
  // for the plugin to switch to. The cycle stops here.
  vaultReplaced: VaultInfo | null;
}

// A synced file missing from this device whose deletion waits for an answer.
export interface HeldFile {
  fileId: string;
  path: string;
}

// Counts a change and remembers which file it was.
function note(report: SyncReport, kind: ChangeKind, path: string, from?: string): void {
  report[kind]++;
  report.changes.push(from !== undefined && from !== path ? { kind, path, from } : { kind, path });
}

// How overlapping edits (same lines changed on two devices) are resolved:
// "merge" keeps a single file with inline conflict markers; "conflictFile"
// keeps the local file and parks the remote version in a "(conflict …)" copy.
export type ConflictMode = "merge" | "conflictFile";

interface SyncCallbacks {
  onStatus(text: string): void;
  saveState(): Promise<void>;
  // What a cycle changed, also when it was cut short or failed halfway.
  recordChanges?(changes: SyncChange[]): Promise<void>;
  excludes(): string[]; // folder prefixes to skip, e.g. ["Private", "Attachments/Huge"]
  syncConfig(): boolean; // sync the .obsidian config folder (plugins/themes/settings)?
  hiddenFolders(): string[]; // other hidden top-level folders to sync, e.g. [".beresta"]
  conflictMode(): ConflictMode; // how to resolve overlapping concurrent edits
}

// A rule is a folder path from the vault root ("Private", "Work/Drafts"), or
// "**/name" for a folder of that name at any depth ("**/node_modules").
export function isExcluded(path: string, excludes: string[]): boolean {
  return excludes.some((prefix) => {
    const clean = prefix.replace(/\/+$/, "");
    if (clean.startsWith("**/")) {
      const name = clean.slice(3);
      // A folder, so the last segment (the file's own name) doesn't count.
      return name !== "" && !name.includes("/") && path.split("/").slice(0, -1).includes(name);
    }
    return clean !== "" && (path === clean || path.startsWith(clean + "/"));
  });
}

function isJsonPath(path: string): boolean {
  return path.toLowerCase().endsWith(".json");
}

// Files that ship as part of a plugin or theme rather than being written by
// the user.
function isBundledCodePath(path: string): boolean {
  return path.includes("/plugins/") || path.includes("/themes/");
}

const MAX_FILE_SIZE = 200 * 1024 * 1024;
// A single oversized file: skip just it and keep syncing the rest. It'll
// keep failing every cycle until the file itself changes or the owner's plan
// does, so don't re-attempt it in between (that'd be pure waste and, left
// unchecked, a self-sustaining hammer on the server). quota_exceeded is NOT
// here: it's account-level, not per-file, so it halts the whole push instead
// — see the catch in push().
const PERMANENT_ERROR_CODES = new Set(["file_too_large"]);
const DOWNLOAD_BATCH = 100; // matches server MAX_BATCH in downloads_controller.rb
const DOWNLOAD_CONCURRENCY = 8;
const PUSH_CONCURRENCY = 6;
const PROGRESS_BAR_WIDTH = 10;
// How often (in processed items) pull/push force a real event-loop yield so
// the status bar/sidebar actually repaints mid-run — see the comments at
// each call site for why this is needed at all.
const PROGRESS_YIELD_EVERY = 25;
// A push batch closes at the server's batch_limit files or this many bytes,
// whichever comes first; the pull applies a page in slices of the same size.
// Either way it's the most file content held in memory at once (a single
// larger file still goes through, on its own).
const PUSH_BATCH_BYTES = 32 * 1024 * 1024;
const PULL_SLICE_BYTES = 32 * 1024 * 1024;
// Files per group when the server has no batch endpoints and each file is
// still its own presign + commit.
const UNBATCHED_GROUP = 20;
const OWN_CHANGE_TTL_MS = 60_000;
// Backoff for a parked remote change that keeps failing: the first retry is
// on the very next cycle (a network blip heals at once), then 1 min doubling
// up to an hour, so a permanently bad one doesn't report an error per cycle.
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 3_600_000;
// How often a stuck version conflict may trigger a re-read of the whole
// change feed (see SyncEngine.pull).
const RESCAN_MIN_INTERVAL_MS = 10 * 60_000;
// Mass-deletion guard: when at least this many indexed files, and more than a
// third of the index, are missing locally, push refuses to delete them on the
// server until the user confirms. "Missing" is all the engine can see — it
// can't tell a deliberate cleanup from a vault folder that failed to load.
const MASS_DELETE_MIN = 10;

// How the missing files spread over the vault's top-level folders, as
// counts against folder numbers rather than names (names are private):
// "1 folder holds 812, 2 folders hold 21, root 0" tells a lost folder from a
// scattered cleanup without saying which folder.
export function topFolders(paths: string[]): string {
  const counts = new Map<string, number>();
  let root = 0;
  for (const p of paths) {
    const i = p.indexOf("/");
    if (i < 0) root++;
    else counts.set(p.slice(0, i), (counts.get(p.slice(0, i)) ?? 0) + 1);
  }
  const sizes = [...counts.values()].sort((a, b) => b - a);
  const shown = sizes.slice(0, 5).join("+") || "none";
  return `${counts.size} folder(s) [${shown}${sizes.length > 5 ? "+…" : ""}], root ${root}`;
}

interface PushJob {
  path: string;
  config: boolean; // lives in .obsidian, not the vault tree
  fileId: string;
  entry: IndexEntry | undefined;
  mtime: number;
  size: number;
  localHash: string;
  bytes: ArrayBuffer;
  rename: boolean; // content unchanged — only the path moves
}

interface PushRun {
  report: SyncReport;
  jobs: PushJob[];
  bytes: number;
  // Flipped the moment any file hits quota_exceeded — an account-level limit,
  // so every remaining push would fail the same way.
  halted: boolean;
}

type Outcome<T> = { ok: T } | { err: unknown };

function itemOutcome<I extends object, T>(item: I | { error: { code: string; message: string } } | undefined, pick: (item: I) => T): Outcome<T> {
  if (!item) return { err: new Error("no answer from the server for this file") };
  if ("error" in item) return { err: new ApiError(0, item.error.code, item.error.message) };
  return { ok: pick(item) };
}

export async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// Spellings that storage ignoring letter case (Windows, Android, a default
// Mac) holds as one file.
// Pairing a moved-and-changed note by similarity stops being cheap past this.
const MAX_SIMILARITY_PAIRS = 250_000;
const MIN_LINES_TO_PAIR = 4;
const extensionOf = (path: string) => path.slice(path.lastIndexOf(".") + 1).toLowerCase();

const foldCase = (path: string) => path.normalize("NFC").toLowerCase();

// Thrown by applyRemoteChange when a change couldn't be applied for a reason
// that's already been reported (or needs no report) — park and retry it.
class RetryLater extends Error {}

// Consecutive runs of changes whose blobs add up to at most `limit` bytes (a
// single larger change gets a slice to itself).
// Records an error in full for this device's own display, and path-free for
// anything that gets reported off the device.
function recordError(report: SyncReport, message: string, path?: string, stage: Stage = "other", foreign = false): Problem {
  report.errors.push(message);
  report.reportable.push(path ? message.split(path).join("<file>") : message);
  const traits = path ? pathTraits(path, foreign) : null;
  const problem: Problem = { stage, code: classify(message, traits), traits, path };
  report.problems.push(problem);
  return problem;
}

function slicesBySize(changes: ChangeRecord[], limit: number): ChangeRecord[][] {
  const slices: ChangeRecord[][] = [];
  let current: ChangeRecord[] = [];
  let bytes = 0;
  for (const change of changes) {
    const size = change.deleted ? 0 : change.size;
    if (current.length && bytes + size > limit) {
      slices.push(current);
      current = [];
      bytes = 0;
    }
    current.push(change);
    bytes += size;
  }
  if (current.length) slices.push(current);
  return slices;
}

export function progressText(prefix: string, current: number, total: number): string {
  if (total <= 0) return prefix;
  const pct = Math.min(100, Math.round((current / total) * 100));
  const filled = Math.round((PROGRESS_BAR_WIDTH * pct) / 100);
  const bar = "▰".repeat(filled) + "▱".repeat(PROGRESS_BAR_WIDTH - filled);
  return `${prefix} ${bar} ${current}/${total}`;
}

// A plain `await Promise.resolve()` only flushes the microtask queue, which
// isn't enough to let Obsidian's renderer actually paint a DOM update — a
// real macrotask boundary (setTimeout) is what's needed. window.setTimeout,
// not the bare global, so it resolves against the right window when the
// vault is open in a popout.
function yieldToRenderer(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

// One pull+push cycle over the whole vault. No CRDTs: concurrent edits to a
// text file are resolved with a 3-way merge against the shadow base
// (last-synced plaintext) — see merge3Markers for how far that goes; only
// what can't be merged at all produces a "(conflict …)" copy where both
// versions survive. A local rename keeps the file's identity: it is detected
// by content before the pull and committed as a path change, no re-upload.
export class SyncEngine {
  private running = false;
  private codec!: Codec;
  // Paths that just hit a permanent per-file limit, keyed to the exact
  // size+mtime that failed — deliberately in-memory only (not persisted):
  // it resets on plugin reload/Obsidian restart, which is enough of a
  // periodic retry to notice a plan upgrade without re-hammering the
  // server every cycle in between. clearBlocked() forces an earlier retry
  // (e.g. right after the user upgrades) without waiting for a restart.
  private blocked = new Map<string, { size: number; mtime: number; code: string }>();
  // The user's answer to a held mass deletion, consumed by the next cycle.
  private heldDecision: "delete" | "restore" | null = null;
  // The files "delete" was said about: those the person was shown, and no
  // others, even if more have gone missing since.
  private answeredDeletes = new Set<string>();
  private confirmedDeletes = new Set<string>(); // the same, in the cycle under way
  // What the guard in push() is holding, as of the last check. Unlike
  // report.heldDeletions it survives a cycle that never got that far
  // (offline), so the question stays on screen until it's answered.
  held: HeldFile[] = [];
  private hidden: string[] = []; // hidden folders synced in this cycle
  // path -> file_id of entries with an un-pushed local rename (serverPath
  // set), rebuilt each cycle. Lets the pull notice in O(1) that a different
  // file has just landed on a path such an entry is holding.
  private standingRenames = new Map<string, string>();
  // The server's batch_limit as of this cycle's pull; 0 = no batch endpoints.
  private batchLimit = 0;
  // Revisions this device committed itself. The change signal announces
  // every commit to every device, the committer included.
  private ownRevisions = new Set<number>();
  // Uploads whose commit got no answer (the connection dropped mid-request).
  // The server may well have applied one; if so it comes back on the next
  // pull looking like another device's edit, and merging "theirs" into what
  // was typed since put conflict markers around a device's own text. Kept by
  // file id until that pull, and recognised there by the uploaded hash.
  private unconfirmed = new Map<string, { hash: string; job: PushJob }>();
  // file_id -> the base version the last push sent and the server rejected
  // as stale (version_conflict). Normally the next pull brings the newer
  // version and the conflict resolves itself; one still at the same version
  // after that pull is stuck (see pull).
  private conflicted = new Map<string, number>();
  // Paths where a file this device had no record of was refused as a new
  // file because the server already has one there (path_taken). Normally the
  // next pull delivers that file and the two are matched up; a path still
  // without a record after that pull is stuck the same way (see pull).
  private refusedNew = new Set<string>();
  private lastRescanAt = 0;
  // Downloads this cycle that a lost connection cut off (see applyTracked).
  private interruptedIds = new Set<string>();
  // What the engine itself did to the vault, so the plugin can tell its own
  // writes from the user's when a file event fires. path -> resulting mtime,
  // or null for "we removed it / moved it away".
  // Folders this device's files were moved out of, or deleted from, because
  // another device did so: removed after the pull if nothing is left in them.
  private vacated = new Set<string>();
  private ownChanges = new Map<string, { mtime: number | null; at: number }>();

  constructor(
    private app: App,
    private api: ApiClient,
    // Resolved at the start of every cycle: throws while the E2EE vault is
    // locked (no/wrong passphrase), which aborts the sync loudly.
    private codecProvider: () => Promise<Codec>,
    private vaultId: () => string,
    private state: SyncState,
    private base: BaseStore,
    private configStore: ConfigStore,
    private cb: SyncCallbacks
  ) {}

  get busy(): boolean {
    return this.running;
  }

  // Everything this device currently can't sync, with the reason: changes
  // parked for retry and files the server refuses. Unlike the last cycle's
  // report this stays put between retries, so the sidebar can keep saying so.
  problems(): Problem[] {
    const out: Problem[] = [];
    for (const [fileId, p] of Object.entries(this.state.pending ?? {})) {
      if (p.problem) out.push({ ...p.problem, fileId });
    }
    for (const [fileId, u] of Object.entries(this.state.unwritable ?? {})) {
      out.push({ stage: "apply", code: u.code, traits: pathTraits(u.path), path: u.path, fileId });
    }
    for (const [path, b] of this.blocked) {
      const traits = pathTraits(path, this.configStore.foreignConfig(path));
      out.push({ stage: "push", code: b.code === "file_too_large" ? "too_large" : classify(b.code, traits), traits, path });
    }
    return out;
  }

  // Forces the next cycle to retry every permanently-blocked file, even if
  // it hasn't changed — used when the user explicitly asks to sync (e.g.
  // right after upgrading their plan), so they don't have to edit the file
  // or restart Obsidian just to prove the limit is gone.
  clearBlocked(): void {
    this.blocked.clear();
    for (const p of Object.values(this.state.pending ?? {})) p.nextAt = 0;
  }

  // Was the commit that produced this revision ours? (See ChangeSignal.)
  isOwnRevision(revision: number): boolean {
    return this.ownRevisions.has(revision);
  }

  // Did the engine itself leave `path` in this state? `mtime` is the file's
  // current mtime, or null if it no longer exists at that path.
  isOwnChange(path: string, mtime: number | null): boolean {
    const own = this.ownChanges.get(path);
    return own !== undefined && own.mtime === mtime;
  }

  private noteOwnChange(path: string, mtime: number | null): void {
    const now = Date.now();
    if (this.ownChanges.size > 5000) {
      for (const [p, c] of this.ownChanges) if (now - c.at > OWN_CHANGE_TTL_MS) this.ownChanges.delete(p);
    }
    this.ownChanges.set(path, { mtime, at: now });
  }

  // Answers a held mass deletion (this.held) for the next cycle:
  // "delete" lets the deletion of those files through to the server, "restore"
  // re-downloads the missing files instead. Which files is settled here, not
  // when the cycle starts: one already running may find more.
  resolveHeldDeletions(decision: "delete" | "restore"): void {
    this.heldDecision = decision;
    this.answeredDeletes = new Set(decision === "delete" ? this.held.map((f) => f.fileId) : []);
  }

  async sync(): Promise<SyncReport | null> {
    if (this.running) return null;
    this.running = true;
    const report: SyncReport = { pulled: 0, pushed: 0, deletedLocal: 0, deletedRemote: 0, conflicts: 0, merged: 0, renamed: 0, changes: [], errors: [], reportable: [], problems: [], configApplied: 0, deferred: [], unwritablePaths: [], caseClashes: [], quotaBlocked: false, paymentRequired: false, vaultGone: false, heldDeletions: 0, interrupted: 0, offline: false, signedOut: false, vaultFrozen: false, vaultReplaced: null };
    this.interruptedIds.clear();
    const decision = this.heldDecision;
    this.heldDecision = null;
    this.confirmedDeletes = this.answeredDeletes;
    this.answeredDeletes = new Set();
    this.hidden = [...this.cb.hiddenFolders()]; // one answer for the whole cycle
    try {
      this.codec = await this.codecProvider();
      await this.detectLocalRenames();
      if (decision === "restore") await this.queueMissingForRestore();
      this.cb.onStatus(t("pulling…"));
      await this.pull(report);
      await this.removeVacatedFolders();
      this.cb.onStatus(t("checking for changes…"));
      await this.push(report);
      // Once the account is over quota every further push fails identically,
      // so don't even attempt the config pass — the vault push already flagged
      // it and that's enough to pause the plugin.
      if (this.cb.syncConfig() && !report.quotaBlocked && !report.vaultFrozen) await this.pushConfig(report);
      if (!report.quotaBlocked && !report.vaultFrozen) await this.pushHidden(report);
      this.state.lastSyncAt = Date.now();
      await this.cb.saveState();
      const at = new Date().toTimeString().slice(0, 5);
      // Flip `running` false *before* announcing the terminal status — the
      // sidebar re-renders in response to onStatus, reading `busy` at that
      // exact moment. Doing this after (as the old `finally` block did) let
      // a render land showing "synced HH:MM" (implying done) with the
      // button still saying "Syncing…" (still busy) — an inconsistent
      // snapshot that stuck until some unrelated later render corrected it.
      this.running = false;
      this.cb.onStatus(
        report.errors.length ? t("errors ({n})", { n: report.errors.length })
          : report.interrupted ? t("connection lost — {n} to finish next sync", { n: report.interrupted })
          : report.heldDeletions ? tn("{n} deletion on hold|{n} deletions on hold", report.heldDeletions)
          : this.problems().length ? `${t("synced {time}", { time: at })} · ${t("{n} not synced", { n: this.problems().length })}`
          : t("synced {time}", { time: at })
      );
      return report;
    } catch (e) {
      // No active plan: stop the cycle quietly. pull() calls /changes before
      // anything else, so this lands on the very first request — one flag per
      // cycle instead of a rejection per file, and nothing in report.errors
      // (a billing state must never reach the error channel).
      if (e instanceof ApiError && e.code === "payment_required") {
        report.paymentRequired = true;
        this.running = false;
        this.cb.onStatus(t("plan required — paused"));
        return report;
      }
      // The vault was encrypted from another device. Not an error either:
      // the plugin follows it to the encrypted copy.
      if (e instanceof ApiError && e.code === "vault_replaced") {
        const vault = (e.body as { vault?: VaultInfo } | undefined)?.vault;
        if (vault) {
          report.vaultReplaced = vault;
          this.running = false;
          this.cb.onStatus(t("vault encrypted — passphrase needed"));
          return report;
        }
      }
      // The vault is gone from the server. Confirmed against the account's
      // vault list first, so a 404 from anything else in the cycle can never
      // be mistaken for it. The local files are left exactly as they are:
      // a missing vault is not a deletion of its notes.
      if (e instanceof ApiError && e.status === 404 && (await this.vaultIsGone())) {
        report.vaultGone = true;
        this.running = false;
        this.cb.onStatus(t("cloud copy removed — your notes are safe here"));
        return report;
      }
      // No connection at all: same as a transfer cut short, for the whole
      // cycle. Nothing is wrong; the plugin tries again once it's back.
      if (e instanceof ApiError && e.status === 401) {
        report.signedOut = true;
        this.running = false;
        this.cb.onStatus(t("signed out — log in again"));
        return report;
      }
      if (isInterruption(e)) {
        report.offline = true;
        report.offlineReason = e instanceof Error ? e.message : String(e);
        this.running = false;
        this.cb.onStatus(t("offline — will sync when the connection is back"));
        return report;
      }
      recordError(report, String(e));
      this.running = false;
      this.cb.onStatus(t("sync failed"));
      throw e;
    } finally {
      this.running = false;
      await this.cb.recordChanges?.(report.changes);
      await this.cb.saveState();
    }
  }

  // ---- pull ----------------------------------------------------------------

  private async pull(report: SyncReport): Promise<void> {
    // A hidden folder picked since the last pull: its changes so far were
    // skipped while the cursor moved past them, so read the feed again from
    // the start. What this device already has is skipped as known.
    const pulledBefore = this.state.hiddenPulled ?? [];
    if (this.hidden.some((f) => !pulledBefore.includes(f))) this.state.cursor = 0;
    const startCursor = this.state.cursor;
    // Parked changes due for a retry, snapshotted before the pull: anything
    // this pull parks (or re-parks with a newer change) is a different record
    // and waits for the next cycle rather than being tried twice in one.
    const now = Date.now();
    const due = Object.values(this.state.pending ?? {}).filter((p) => p.nextAt <= now);
    // A device with nothing at all doesn't need the vault's history of
    // deletions — ask the server to leave it out (see ApiClient.changes).
    const fresh = this.state.cursor === 0 && Object.keys(this.state.files).length === 0;
    let skipDeletedThrough: number | undefined;
    let processed = 0;
    await this.pullPages(report, startCursor, fresh, skipDeletedThrough, processed);
    if (this.hidden.length || this.state.hiddenPulled) this.state.hiddenPulled = [...this.hidden];

    // A file whose push was rejected as stale, still at that same version
    // after this pull, will be rejected forever: the newer version is behind
    // the cursor already. That happens when a pull skipped the change without
    // recording its version — the path was excluded, config sync was off, or
    // the name was unwritable here — and the file was later edited locally.
    // Re-read the feed from the start once; the up-to-date entries are
    // self-echoes, the stuck ones get pulled and merged like any remote edit.
    //
    // The same goes for a file this device has but never recorded, whose twin
    // on the server is behind the cursor: each push offers it as new, under a
    // fresh id, and is refused because the path is taken. The re-read
    // delivers the server's file, and the two are matched or merged.
    const known = this.refusedNew.size ? new Set(Object.values(this.state.files).map((e) => e.path)) : null;
    const stuck = [...this.conflicted].some(([id, v]) => (this.state.files[id]?.version ?? 0) === v)
      || [...this.refusedNew].some((path) => !known!.has(path));
    this.conflicted.clear();
    this.refusedNew.clear();
    if (stuck && now - this.lastRescanAt >= RESCAN_MIN_INTERVAL_MS) {
      this.lastRescanAt = now;
      const resume = this.state.cursor;
      this.state.cursor = 0;
      try {
        await this.pullPages(report, 0, false, undefined, 0);
      } finally {
        this.state.cursor = Math.max(this.state.cursor, resume);
      }
    }
    for (const revision of this.ownRevisions) if (revision <= this.state.cursor) this.ownRevisions.delete(revision);

    const retry = due.filter((p) => this.state.pending?.[p.change.file_id] === p).map((p) => p.change);
    if (retry.length) {
      const blobs = await this.prefetchBlobs(retry, report);
      for (const change of retry) await this.applyTracked(change, report, blobs);
      await this.cb.saveState();
    }
  }

  private async pullPages(
    report: SyncReport, startCursor: number, fresh: boolean,
    skipDeletedThrough: number | undefined, processed: number
  ): Promise<void> {
    for (;;) {
      const page = await this.api.changes(this.vaultId(), this.state.cursor, { fresh, skipDeletedThrough });
      if (fresh) skipDeletedThrough = page.skip_deleted_through;
      this.state.renamesOk = (page.min_protocol ?? 1) >= 2;
      this.batchLimit = page.batch_limit ?? 0;
      // Recomputed per page in case latest_revision creeps forward from a
      // concurrent commit mid-pull — good enough for a progress estimate.
      const total = Math.max(page.changes.length, page.latest_revision - startCursor);
      // A page is applied in slices bounded by bytes: a slice's blobs are all
      // downloaded before any is written, so a page of large attachments
      // taken whole could be gigabytes in memory.
      for (const slice of slicesBySize(page.changes, PULL_SLICE_BYTES)) {
        const blobs = await this.prefetchBlobs(slice, report);
        for (const change of slice) {
          await this.applyTracked(change, report, blobs);
          this.state.cursor = Math.max(this.state.cursor, change.revision);
          processed++;
          if (processed % 5 === 0 || processed === total) {
            this.cb.onStatus(progressText(t("pulling"), processed, total));
          }
          // Applying an already-known change (self-echo, matching hash) never
          // awaits real network/disk I/O, so a big run of them can process a
          // whole page without the event loop ever getting back to the
          // renderer — the status text updates in the DOM, but the screen
          // never repaints until something actually yields, making progress
          // look like it jumps in page-sized chunks instead of counting up
          // smoothly. A periodic real yield fixes that.
          if (processed % PROGRESS_YIELD_EVERY === 0) await yieldToRenderer();
        }
      }
      await this.cb.saveState();
      if (!page.has_more) {
        this.state.cursor = Math.max(this.state.cursor, page.latest_revision);
        break;
      }
    }
  }

  // Applies one remote change and keeps the retry queue honest: applied (or
  // legitimately skipped) clears any parked record for that file, a failure
  // parks this change. The caller advances the cursor either way.
  private async applyTracked(change: ChangeRecord, report: SyncReport, blobs: Map<string, ArrayBuffer>): Promise<void> {
    try {
      await this.applyRemoteChange(change, report, blobs);
      if (this.state.pending) delete this.state.pending[change.file_id];
    } catch (e) {
      let problem: Problem | undefined;
      if (!(e instanceof RetryLater)) {
        let path: string | undefined;
        try { path = normalizePath(await this.codec.decodePath(change.encrypted_path)); } catch { path = undefined; }
        // The name is for the person at this device; recordError strips it
        // from what is reported to us.
        problem = recordError(report, `pull ${change.file_id}: ${e}${path ? ` (${path})` : ""}`, path, "apply", path ? this.configStore.foreignConfig(path) : false);
        problem.fileId = change.file_id;
        if (!path) problem.code = "unreadable_record";
      }
      const pending = (this.state.pending ??= {});
      const prev = pending[change.file_id];
      const same = prev && prev.change.version === change.version;
      // A download cut off by a lost connection says nothing about the file:
      // it doesn't count towards the backoff, and is due again at once.
      const attempts = this.interruptedIds.has(change.file_id) ? (same ? prev.attempts : 0) : same ? prev.attempts + 1 : 1;
      const delay = attempts < 2 ? 0 : Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 2));
      pending[change.file_id] = { change, attempts, nextAt: Date.now() + delay, ...(problem ? { problem } : prev?.problem ? { problem: prev.problem } : {}) };
    }
  }

  // Finds files that were renamed or moved on this device since the last
  // sync: an indexed file that's gone, and an un-indexed file with exactly
  // its content. Nothing is sent here — the entry just follows the file and
  // remembers where the server still has it (serverPath); pushFile commits
  // the move. Running before the pull matters: a remote edit to the file then
  // lands at its new local path instead of resurrecting the old one.
  //
  // Only while the server says every device on the vault can take a rename
  // (state.renamesOk, as of the previous cycle's pull); otherwise the push
  // sees a deleted file and a new one, exactly as older plugins send it.
  private async detectLocalRenames(): Promise<void> {
    const excludes = this.cb.excludes();
    const indexed = new Set<string>();
    const gone = new Map<number, [string, IndexEntry][]>(); // by size: only hash what could match
    for (const [id, entry] of Object.entries(this.state.files)) {
      indexed.add(entry.path);
      if (entry.size < 0 || this.viaAdapter(entry.path) || isExcluded(entry.path, excludes)) continue;
      if (this.app.vault.getAbstractFileByPath(entry.path) instanceof TFile) continue;
      const list = gone.get(entry.size);
      if (list) list.push([id, entry]);
      else gone.set(entry.size, [[id, entry]]);
    }
    if (gone.size) await this.followCaseChanges(gone, indexed, excludes);
    if (gone.size && this.state.renamesOk) {
      const fresh: TFile[] = []; // not on the index and not an exact copy of anything that went missing
      for (const file of this.app.vault.getFiles()) {
        if (indexed.has(file.path) || isExcluded(file.path, excludes)) continue;
        const { size } = file.stat;
        const candidates = gone.get(size);
        const hash = candidates?.length ? await sha256Hex(await this.app.vault.readBinary(file)) : null;
        const at = hash === null ? -1 : candidates!.findIndex(([, entry]) => entry.localHash === hash);
        if (at < 0) {
          fresh.push(file);
          continue;
        }
        const [[id, entry]] = candidates!.splice(at, 1);
        this.followMove(id, entry, file);
        indexed.add(file.path);
      }
      await this.pairMovedAndEdited(gone, fresh, indexed);
    }
    this.standingRenames.clear();
    for (const [id, entry] of Object.entries(this.state.files)) {
      if (entry.serverPath !== undefined) this.standingRenames.set(entry.path, id);
    }
  }

  // Only the letter case of a name changed, the file's own or a folder's: the
  // same file whatever its content, so it isn't left to the comparison of
  // contents, which a short note edited right after the rename fails. Taken as
  // a deletion plus a new file it would stay under its old name on the other
  // devices and never get an edit again. While renames can't be sent, the
  // server and the other devices simply keep the old spelling.
  private async followCaseChanges(gone: Map<number, [string, IndexEntry][]>, indexed: Set<string>, excludes: string[]): Promise<void> {
    const lost = new Map<string, [string, IndexEntry][]>();
    for (const item of [...gone.values()].flat()) {
      const key = foldCase(item[1].path);
      lost.set(key, [...(lost.get(key) ?? []), item]);
    }
    for (const file of this.app.vault.getFiles()) {
      if (indexed.has(file.path) || isExcluded(file.path, excludes)) continue;
      const key = foldCase(file.path);
      const twins = lost.get(key);
      if (twins?.length !== 1) continue; // none, or no telling which
      lost.delete(key);
      const [id, entry] = twins[0];
      if (this.state.renamesOk) this.followMove(id, entry, file);
      else this.respell(id, entry, file.path);
      indexed.add(file.path);
      const left = gone.get(entry.size)!.filter(([other]) => other !== id);
      if (left.length) gone.set(entry.size, left);
      else gone.delete(entry.size);
    }
  }

  // The file is spelled `path` here; the server keeps its own spelling.
  private respell(id: string, entry: IndexEntry, path: string): void {
    const { serverSpelling, ...kept } = entry;
    const atServer = serverSpelling ?? entry.path;
    this.updateEntry(id, entry.serverPath === undefined && atServer !== path ? { ...kept, path, serverSpelling: atServer } : { ...kept, path });
  }

  // The other device changed only the letter case of a folder. On storage that
  // ignores case, moving the files one by one leaves the folder itself under
  // its old name while Obsidian lists them under the new one, so the folder is
  // renamed, and everything in it follows.
  private async followFolderCase(from: string, to: string): Promise<void> {
    const old = from.split("/").slice(0, -1);
    const wanted = to.split("/").slice(0, -1);
    for (let i = 0; i < Math.min(old.length, wanted.length); i++) {
      if (old[i] === wanted[i]) continue;
      if (foldCase(old[i]) !== foldCase(wanted[i])) return;
      const source = [...wanted.slice(0, i), old[i]].join("/");
      const target = wanted.slice(0, i + 1).join("/");
      const folder = this.app.vault.getAbstractFileByPath(source);
      // Both there: storage that tells them apart, so files do move one by one.
      if (!(folder instanceof TFolder) || this.app.vault.getAbstractFileByPath(target)) return;
      try {
        await this.app.vault.rename(folder, target);
      } catch {
        return; // refused (Obsidian on a phone): the file is handled on its own
      }
      for (const [id, entry] of Object.entries(this.state.files)) {
        if (!entry.path.startsWith(source + "/")) continue;
        const path = target + entry.path.slice(source.length);
        if (this.standingRenames.get(entry.path) === id) {
          this.standingRenames.delete(entry.path);
          this.standingRenames.set(path, id);
        }
        this.noteOwnChange(entry.path, null);
        this.respell(id, entry, path);
        this.noteOwnWrite(path);
      }
    }
  }

  // The server wants this file where another synced file with the very same
  // content sits, one that is itself due elsewhere: another device renamed
  // their folder and took the copies for one another (up to 1.0.68). Neither
  // could ever move, each one's place being taken. The files are alike, so the
  // two entries trade paths and nothing on disk is touched. Each path keeps
  // its own mtime and size, so an edit not sent yet is still seen as one.
  private tradePlaces(fileId: string, entry: IndexEntry, path: string): IndexEntry | null {
    const found = Object.entries(this.state.files).find(([id, e]) => id !== fileId && e.path === path);
    if (!found) return null;
    const [otherId, other] = found;
    if (other.localHash !== entry.localHash || entry.serverPath !== undefined || other.serverPath !== undefined) return null;
    if (![entry.path, path].every((p) => this.app.vault.getAbstractFileByPath(p) instanceof TFile)) return null;
    this.updateEntry(otherId, { ...other, path: entry.path, mtime: entry.mtime, size: entry.size });
    const moved = { ...entry, path, mtime: other.mtime, size: other.size };
    this.updateEntry(fileId, moved);
    return moved;
  }

  // The entry follows its file to the file's new path and remembers where the
  // server still has it.
  private followMove(id: string, entry: IndexEntry, file: TFile): void {
    const serverPath = entry.serverPath ?? entry.serverSpelling ?? entry.path;
    const { serverSpelling: _old, ...kept } = entry;
    const moved: IndexEntry = { ...kept, path: file.path, mtime: file.stat.mtime, size: file.stat.size, serverPath };
    if (serverPath === file.path) delete moved.serverPath; // moved back before we ever told anyone
    this.updateEntry(id, moved);
  }

  // A note moved AND changed: dragging a folder in Obsidian rewrites the links
  // inside every note that points into it, so the moved files no longer match
  // what we last synced byte for byte. Taken as a deletion plus new files, the
  // other device's edits to the old notes win against the deletion and bring
  // the old paths back next to the new ones. So: pair what is left by how many
  // lines it still shares with the version we last synced (the shadow base),
  // like git's rename detection. Only text notes, one for one, best match first.
  private async pairMovedAndEdited(gone: Map<number, [string, IndexEntry][]>, fresh: TFile[], indexed: Set<string>): Promise<void> {
    const lost = [...gone.values()].flat().filter(([, entry]) => isMergeablePath(entry.path));
    const found = fresh.filter((file) => isMergeablePath(file.path));
    if (!lost.length || !found.length || lost.length * found.length > MAX_SIMILARITY_PAIRS) return;

    const linesOf = (text: string) => new Set(text.split("\n").map((line) => line.trim()).filter(Boolean));
    const was = new Map<string, Set<string>>();
    for (const [id] of lost) {
      const bytes = await this.base.read(id);
      const text = bytes && tryDecodeUtf8(bytes);
      if (text) was.set(id, linesOf(text));
    }
    const now = new Map<string, Set<string>>();
    for (const file of found) {
      const text = tryDecodeUtf8(await this.app.vault.readBinary(file));
      if (text) now.set(file.path, linesOf(text));
    }

    const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    const pairs: { score: number; id: string; entry: IndexEntry; file: TFile }[] = [];
    for (const [id, entry] of lost) {
      const before = was.get(id);
      if (!before) continue;
      for (const file of found) {
        const after = now.get(file.path);
        if (!after || extensionOf(file.path) !== extensionOf(entry.path)) continue;
        let shared = 0;
        for (const line of before) if (after.has(line)) shared++;
        const score = shared / (before.size + after.size - shared || 1);
        const sameName = nameOf(file.path) === nameOf(entry.path);
        // The same name in another folder needs less in common; a stranger
        // needs most of it. Tiny notes say too little to go by.
        const small = Math.max(before.size, after.size) < MIN_LINES_TO_PAIR;
        if (score >= (small ? (sameName ? 0.5 : 2) : sameName ? 0.4 : 0.65)) pairs.push({ score, id, entry, file });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    const taken = new Set<string>();
    for (const { id, entry, file } of pairs) {
      if (taken.has(id) || taken.has(file.path) || indexed.has(file.path)) continue;
      taken.add(id);
      taken.add(file.path);
      this.followMove(id, entry, file);
      indexed.add(file.path);
    }
  }

  // A file with a different id is about to take `path`. If one of our
  // un-pushed renames was headed there, call it off: that entry goes back to
  // the path the server knows (where its file no longer is, so the push
  // deletes it remotely) and the local file is merged into the newcomer.
  private releaseStandingRename(path: string, fileId: string): void {
    const holder = this.standingRenames.get(path);
    if (!holder || holder === fileId) return;
    this.standingRenames.delete(path);
    const entry = this.state.files[holder];
    if (!entry || entry.serverPath === undefined) return;
    const { serverPath, ...rest } = entry;
    this.updateEntry(holder, { ...rest, path: serverPath });
  }

  // Indexed vault files (not config, not excluded) that aren't on disk.
  private missingEntries(): [string, IndexEntry][] {
    const excludes = this.cb.excludes();
    const out: [string, IndexEntry][] = [];
    for (const [id, entry] of Object.entries(this.state.files)) {
      if (this.viaAdapter(entry.path) || isExcluded(entry.path, excludes)) continue;
      if (!(this.app.vault.getAbstractFileByPath(entry.path) instanceof TFile)) out.push([id, entry]);
    }
    return out;
  }

  // "Restore" answer to a held mass deletion: forget the missing files and
  // park a change for each, so this cycle's pull downloads them again exactly
  // like any other change it failed to apply.
  private async queueMissingForRestore(): Promise<void> {
    const pending = (this.state.pending ??= {});
    for (const [fileId, entry] of this.missingEntries()) {
      pending[fileId] = {
        change: {
          file_id: fileId,
          encrypted_path: await this.codec.encodePath(entry.serverSpelling ?? entry.path),
          size: 0, version: entry.version, revision: 0,
          ciphertext_hash: entry.remoteHash, deleted: false,
        },
        attempts: 0,
        nextAt: 0,
      };
      delete this.state.files[fileId];
      await this.base.remove(fileId);
    }
  }

  // Presigns and downloads every blob a page's changes will actually need,
  // in batches of DOWNLOAD_BATCH with DOWNLOAD_CONCURRENCY parallel fetches —
  // instead of one presign+GET round trip per file (the old behavior), which
  // serializes the whole pull behind per-request latency. Skips anything
  // applyRemoteChange would skip anyway (self-echo, pure renames).
  private async prefetchBlobs(changes: ChangeRecord[], report: SyncReport): Promise<Map<string, ArrayBuffer>> {
    const blobs = new Map<string, ArrayBuffer>();
    const candidates = changes.filter((c) => {
      if (c.deleted) return false;
      const entry = this.state.files[c.file_id];
      if (entry && entry.version >= c.version) return false;
      if (entry && entry.remoteHash === c.ciphertext_hash) return false;
      return true;
    });

    // Filter out files this device can never write BEFORE downloading —
    // otherwise their blobs get re-fetched every single cycle (the write
    // fails, the index never advances). Decoding a path is just a small
    // AES operation; downloading a blob is real bandwidth.
    const need: ChangeRecord[] = [];
    for (const c of candidates) {
      // One record whose path can't be read (damaged, or made under another
      // key) must not stop the rest of the sync, pushing included: skip its
      // download. Applying it then fails and parks it with the usual backoff.
      let path: string;
      try { path = await this.codec.decodePath(c.encrypted_path); } catch { continue; }
      if (this.skipsHidden(normalizePath(path))) continue;
      // Config files when the toggle is off: never applied, so don't spend
      // bandwidth fetching their blobs (the change is skipped and the cursor
      // advances regardless).
      if (this.configStore.owns(path) && !this.cb.syncConfig()) continue;
      const reason = this.unwritableReason(normalizePath(path));
      if (reason) this.noteUnwritable(report, c.file_id, path, reason);
      else need.push(c);
    }
    if (!need.length) return blobs;

    const urls = new Map<string, string>();
    for (let i = 0; i < need.length; i += DOWNLOAD_BATCH) {
      const batch = need.slice(i, i + DOWNLOAD_BATCH);
      const { downloads } = await this.api.presignDownloads(this.vaultId(), batch.map((c) => c.file_id));
      for (const d of downloads) urls.set(d.file_id, d.get_url);
    }

    const sizes = new Map(need.map((c) => [c.file_id, c.size]));
    const hashes = new Map(need.map((c) => [c.file_id, c.ciphertext_hash]));
    const queue = [...urls.entries()];
    const worker = async () => {
      let item: [string, string] | undefined;
      while ((item = queue.pop())) {
        const [fileId, url] = item;
        if (offline) {
          // The connection is gone: don't start the rest only to watch each
          // fail. They're retried with everything else on the next sync.
          this.interruptedIds.add(fileId);
          report.interrupted++;
          continue;
        }
        try {
          let renewed = false;
          let bytes: ArrayBuffer;
          try {
            bytes = await this.api.getBlob(url, sizes.get(fileId));
          } catch (e) {
            if (!isExpiredLink(e)) throw e;
            renewed = true;
            const { downloads } = await this.api.presignDownloads(this.vaultId(), [fileId]);
            const link = downloads.find((d) => d.file_id === fileId);
            if (!link) {
              // Deleted since this pull began; the next one brings that.
              this.interruptedIds.add(fileId);
              report.interrupted++;
              continue;
            }
            bytes = await this.api.getBlob(link.get_url, sizes.get(fileId));
          }
          // What arrived must be what was uploaded. A proxy, captive portal
          // or filter answering 200 with a page of its own would otherwise be
          // written into the note (encrypted vaults catch it when decrypting,
          // plain ones did not).
          const expected = hashes.get(fileId);
          if (expected && (await sha256Hex(bytes)) !== expected) {
            if (renewed) {
              // A new link leads to the file as it is now, which may be a
              // newer version than this pull knows of: the next one does.
              this.interruptedIds.add(fileId);
              report.interrupted++;
              continue;
            }
            recordError(report, `download ${fileId}: the file arrived damaged or replaced on the way (checksum differs); trying again later`, undefined, "pull");
            continue;
          }
          blobs.set(fileId, bytes);
        } catch (e) {
          if (isInterruption(e)) {
            offline = true;
            this.interruptedIds.add(fileId);
            report.interrupted++;
          } else {
            recordError(report, `download ${fileId}: ${e}`, undefined, "pull");
          }
        }
      }
    };
    let offline = false;
    await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, queue.length) }, worker));
    return blobs;
  }

  private async applyRemoteChange(
    change: ChangeRecord,
    report: SyncReport,
    blobs: Map<string, ArrayBuffer>
  ): Promise<void> {
    let entry = this.state.files[change.file_id];
    // Self-echo: our own committed version coming back on the next pull.
    if (entry && entry.version >= change.version) return;

    if (change.deleted) {
      this.clearUnwritable(change.file_id);
      await this.applyRemoteDelete(change, entry, report);
      return;
    }

    // Remote paths come from another device — normalize before touching disk.
    let path = normalizePath(await this.codec.decodePath(change.encrypted_path));

    // A hidden folder not picked on this device, or another device's settings
    // folder (".obsidian_mob" on a phone that overrides the config folder).
    // Nothing for this device to do: skip it without an error.
    if (this.skipsHidden(path)) return;

    // Our own upload, committed by the server although we never heard back:
    // record it as synced. Whatever was typed since is an ordinary local
    // edit for the push that follows.
    const sent = this.unconfirmed.get(change.file_id);
    if (sent) {
      this.unconfirmed.delete(change.file_id);
      const { hash, job } = sent;
      if (hash === change.ciphertext_hash && job.path === path && (entry?.path ?? path) === path) {
        this.updateEntry(change.file_id, {
          path, version: change.version,
          localHash: job.localHash, remoteHash: change.ciphertext_hash,
          mtime: job.mtime, size: job.size,
        });
        await this.saveBase(change.file_id, path, job.bytes);
        return;
      }
    }

    // We renamed this file locally and haven't pushed that yet. If the remote
    // still has it where we left it, our rename stands and this change
    // applies at the new path; if the remote moved it as well, theirs wins.
    let standing: string | undefined;
    const serverPath = path;
    if (entry?.serverSpelling === serverPath) {
      path = entry.path;
    } else if (entry?.serverPath !== undefined) {
      if (path === entry.serverPath) {
        standing = entry.serverPath;
        path = entry.path;
      } else {
        const { serverPath: _dropped, ...rest } = entry;
        entry = rest;
        this.updateEntry(change.file_id, entry);
        this.standingRenames.delete(entry.path);
      }
    }
    // Already here under another spelling: apply to that file.
    const spellable = path === serverPath && !this.viaAdapter(path) && !isExcluded(path, this.cb.excludes());
    if (spellable) path = this.pickSpelling(change.file_id, entry, path, await this.localSpelling(path), report);
    try {
      await this.applyRemoteContent(change, entry, path, report, blobs);
    } catch (e) {
      // The storage said nothing is there by this name, yet Obsidian refused
      // to create it: its index holds the name in other letter case (seen on
      // Android). Only now trust the index alone, so storage that really
      // tells the two apart keeps both files.
      if (!spellable || path !== serverPath || !/already exists/i.test(String(e))) throw e;
      const twin = await this.localSpelling(path, true);
      if (twin === path) throw e;
      path = this.pickSpelling(change.file_id, this.state.files[change.file_id] ?? entry, path, twin, report);
      await this.applyRemoteContent(change, this.state.files[change.file_id] ?? entry, path, report, blobs);
    }
    // Every branch above rewrites the entry from scratch; the rename is still
    // un-pushed, so put the marker back.
    const after = this.state.files[change.file_id];
    if (standing !== undefined && after && after.path === path) after.serverPath = standing;
    if (after && after.path === path) {
      if (path !== serverPath && standing === undefined) after.serverSpelling = serverPath;
      else delete after.serverSpelling;
    }
  }

  // The path to apply a server change at, given where the file lives here
  // (`local`). Our own entry at that spelling means the other device changed
  // the case of the name: an ordinary rename, applied at the server's path.
  // Another synced file there is a clash, parked and listed.
  private pickSpelling(fileId: string, entry: IndexEntry | undefined, path: string, local: string, report: SyncReport): string {
    if (local === path) return path;
    // The other device changed the case of the name (a folder, usually). An
    // ordinary rename, but phones refuse it: their storage calls the new name
    // taken by the file being moved ("Destination file already exists!", on
    // every sync, for every file of the folder). There the file stays under
    // the spelling it has; the server's is remembered and sent back on push.
    if (entry?.path === local) return Platform.isMobile ? local : path;
    if (Object.entries(this.state.files).some(([id, e]) => id !== fileId && e.path === local)) {
      if (!report.caseClashes.includes(path)) report.caseClashes.push(path);
      throw new RetryLater();
    }
    return local;
  }

  // Where `path` actually lives on this device: itself, unless the storage
  // already has that file or one of its folders under different letter case.
  // `indexOnly` skips asking the storage and goes by Obsidian's index alone.
  private async localSpelling(path: string, indexOnly = false): Promise<string> {
    if (this.app.vault.getAbstractFileByPath(path)) return path;
    const parts = path.split("/");
    let resolved = "";
    for (let i = 0; i < parts.length; i++) {
      const candidate = resolved ? `${resolved}/${parts[i]}` : parts[i];
      if (!this.app.vault.getAbstractFileByPath(candidate)) {
        const onDisk = indexOnly || await this.app.vault.adapter.exists(candidate).catch(() => false);
        const wanted = foldCase(candidate);
        const twin = onDisk ? this.app.vault.getAllLoadedFiles().find((f) => foldCase(f.path) === wanted) : undefined;
        // Nothing by that name, in any case: the rest is new too.
        if (!onDisk || (indexOnly && !twin)) return [candidate, ...parts.slice(i + 1)].join("/");
        resolved = twin ? twin.path : candidate;
        continue;
      }
      resolved = candidate;
    }
    return resolved;
  }

  // A name Obsidian won't create can't be written on this device — unless the
  // file is already here under that very name (made in Finder, say, on a
  // system that allows it). Then there is nothing to create: the change is an
  // update to a file we have, and skipping it would leave the index behind the
  // server for good — every local edit rejected as stale, or, for a file not
  // indexed yet, re-uploaded under a new id each cycle and refused as a
  // duplicate path.
  private unwritableReason(path: string): ProblemCode | null {
    if (this.app.vault.getAbstractFileByPath(path) instanceof TFile) return null;
    if (hasForbiddenNameChars(path)) return "forbidden_name";
    if (Platform.isWin && windowsUnsafeName(path)) return "windows_name";
    return null;
  }

  // Skipped without an error: retrying can never work. It is listed in the
  // sidebar (kept in the state, not just this cycle's report) and counted once
  // in what is reported to us.
  private noteUnwritable(report: SyncReport, fileId: string, path: string, code: ProblemCode): void {
    if (!report.unwritablePaths.includes(path)) report.unwritablePaths.push(path);
    const known = this.state.unwritable?.[fileId];
    (this.state.unwritable ??= {})[fileId] = { code, path };
    if (known?.path === path && known.code === code) return;
    report.problems.push({ stage: "apply", code, traits: pathTraits(path), path, fileId });
  }

  private clearUnwritable(fileId: string): void {
    if (this.state.unwritable?.[fileId]) delete this.state.unwritable[fileId];
  }

  private async applyRemoteContent(
    change: ChangeRecord,
    entry: IndexEntry | undefined,
    path: string,
    report: SyncReport,
    blobs: Map<string, ArrayBuffer>
  ): Promise<void> {

    // Config files (.obsidian/…) live outside the Vault file tree and take a
    // separate adapter-based path. When the toggle is off we ignore them
    // entirely (the cursor still advances, so we don't re-see them).
    if (this.configStore.owns(path)) {
      if (this.cb.syncConfig()) await this.applyRemoteConfigChange(change, entry, path, report, blobs);
      return;
    }

    if (isExcluded(path, this.cb.excludes())) return;
    // Covers the paths prefetch already skipped, plus renames TO a
    // forbidden name (which need no blob but would still fail to write).
    const reason = this.unwritableReason(path);
    if (reason) {
      this.noteUnwritable(report, change.file_id, path, reason);
      return;
    }
    this.clearUnwritable(change.file_id);

    // A picked hidden folder: written the same way as the config folder.
    if (this.configStore.foreignConfig(path)) {
      await this.applyRemoteConfigChange(change, entry, path, report, blobs);
      return;
    }

    // Renamed on the other device, with or without a content change. Move
    // our copy first, so whatever comes next — nothing, a plain update, a
    // merge with local edits — happens at the new path instead of leaving the
    // old file behind to be re-uploaded as a new one.
    if (entry && entry.path !== path) {
      await this.followFolderCase(entry.path, path);
      entry = this.state.files[change.file_id] ?? entry;
    }
    if (entry && entry.path !== path) {
      const movedFrom = entry.path;
      const pure = entry.remoteHash === change.ciphertext_hash;
      const file = this.app.vault.getAbstractFileByPath(entry.path);
      const swapped = pure ? this.tradePlaces(change.file_id, entry, path) : null;
      if (swapped) entry = swapped;
      else if (file instanceof TFile && (pure || !this.app.vault.getAbstractFileByPath(path))) {
        const from = entry.path;
        await this.ensureFolder(path);
        // vault.rename, not fileManager.renameFile: that one rewrites links in
        // other notes, and unless "Automatically update internal links" is on,
        // opens a dialog ("Update links: Always update / Just once / Do not
        // update") and waits for a person to answer it, which stalled the whole
        // sync on "pulling…". The change we are applying already carries the
        // other device's rewritten links; doing it again here made edits that
        // clashed with them.
        await this.app.vault.rename(file, path);
        this.noteOwnChange(from, null);
        this.noteOwnWrite(path);
        this.vacated.add(dirname(from));
      }
      entry = { ...entry, path };
      if (pure) {
        this.updateEntry(change.file_id, { ...entry, version: change.version });
        note(report, "pulled", path, movedFrom);
        return;
      }
      // Version left as is: if the content below fails to apply, it's retried.
      this.updateEntry(change.file_id, entry);
    }

    // Same content at the path we already have it: a version bump with
    // nothing to do (e.g. the other device renamed it away and back).
    if (entry && entry.remoteHash === change.ciphertext_hash && entry.path === path) {
      this.updateEntry(change.file_id, { ...entry, version: change.version });
      return;
    }

    const remoteBytes = blobs.get(change.file_id);
    if (!remoteBytes) throw new RetryLater(); // presign/fetch failed — already recorded in report.errors
    const plaintext = await this.codec.decodeContent(remoteBytes);
    const localFile = this.app.vault.getAbstractFileByPath(path);
    if (!entry && localFile) this.releaseStandingRename(path, change.file_id);

    if (localFile instanceof TFile) {
      const localBytes = await this.app.vault.readBinary(localFile);
      const localHash = await sha256Hex(localBytes);
      const remotePlainHash = await sha256Hex(plaintext);

      if (localHash === remotePlainHash) {
        // Same content already present (e.g. two devices made the same edit).
        this.updateEntry(change.file_id, {
          path, version: change.version, localHash,
          remoteHash: change.ciphertext_hash,
          mtime: localFile.stat.mtime, size: localFile.stat.size,
        });
        await this.saveBase(change.file_id, path, plaintext);
        return;
      }

      const locallyModified = !entry || entry.localHash !== localHash || entry.path !== path;
      if (locallyModified && await this.resolveConcurrent(change, entry, path, localBytes, localHash, plaintext, remotePlainHash, report)) {
        return;
      }
    }

    await this.writeLocal(path, plaintext);
    const written = this.app.vault.getAbstractFileByPath(path);
    if (!(written instanceof TFile)) {
      recordError(report, `pull ${change.file_id}: wrote ${path} but can't stat it back`, path, "apply");
      return;
    }
    this.updateEntry(change.file_id, {
      path, version: change.version,
      localHash: await sha256Hex(plaintext),
      remoteHash: change.ciphertext_hash,
      mtime: written.stat.mtime, size: written.stat.size,
    });
    await this.saveBase(change.file_id, path, plaintext);
    note(report, "pulled", path);
  }

  // The local file and the incoming remote version differ, and the local one
  // isn't simply the version we last synced. Works out what to keep, in order
  // of how much we know:
  //  1. a real 3-way merge against the shadow base;
  //  2. no usable index entry, but the base on disk shows one side is just
  //     an older version of the other — take the newer, nothing to merge;
  //  3. no base at all (same path created on two devices, a re-linked
  //     vault): a union merge, if the two are recognisably the same note;
  //  4. otherwise both survive as separate files (a conflict copy).
  // Returns false when the remote version should simply replace the local
  // file, true when it has dealt with the change itself.
  private async resolveConcurrent(
    change: ChangeRecord,
    entry: IndexEntry | undefined,
    path: string,
    localBytes: ArrayBuffer,
    localHash: string,
    plaintext: ArrayBuffer,
    remotePlainHash: string,
    report: SyncReport
  ): Promise<boolean> {
    const mergeable = isMergeablePath(path);
    // Whatever happens below, the remote version becomes the synced base and
    // the local file is re-hashed (and uploaded if it differs) by the push.
    const adoptRemoteAsBase = async () => {
      this.updateEntry(change.file_id, {
        path, version: change.version,
        localHash: remotePlainHash,
        remoteHash: change.ciphertext_hash,
        mtime: 0, size: -1,
      });
      await this.saveBase(change.file_id, path, plaintext);
    };

    let merged: { bytes: ArrayBuffer; conflict: boolean; union?: boolean } | null =
      entry && mergeable ? await this.tryMerge(change.file_id, entry, localBytes, plaintext) : null;

    if (!merged && mergeable) {
      const baseBytes = await this.base.read(change.file_id);
      const baseHash = baseBytes ? await sha256Hex(baseBytes) : null;
      // The base is written right after a push or pull, the index a little
      // later; if the app died in between, the base is the truth.
      if (baseHash === localHash) return false; // local is the old version: take remote
      if (baseHash === remotePlainHash) {
        // Remote is what we last synced (our own push, even): local is newer.
        await adoptRemoteAsBase();
        return true;
      }
      const local = tryDecodeUtf8(localBytes);
      const remote = tryDecodeUtf8(plaintext);
      const union = local !== null && remote !== null ? mergeUnion(local, remote) : null;
      if (union) {
        merged = { bytes: new TextEncoder().encode(union.text).buffer as ArrayBuffer, conflict: union.overlap, union: true };
      }
    }

    // Overlapping edits honour the setting: inline in "Automatically merge",
    // a conflict copy in "Create conflict file".
    if (merged && (!merged.conflict || this.cb.conflictMode() === "merge")) {
      await this.writeLocal(path, merged.bytes);
      await adoptRemoteAsBase();
      note(report, "merged", path);
      new Notice(
        merged.union && merged.conflict
          ? `Syncian: ${t("combined two versions of {path} that had no shared history — where they differed both were kept, so check for duplicated lines.", { path })}`
          : merged.conflict
            ? `Syncian: ${t("merged concurrent edits in {path} — review the conflict markers (search “<<<<<<<”).", { path })}`
            : `Syncian: ${t("auto-merged concurrent edits in {path}.", { path })}`
      );
      return true;
    }

    // Keep the local file (it will be pushed as the next version), park the
    // remote version in a conflict copy.
    // The copy is a new file, so its name has to be one Obsidian will create
    // even when the original's isn't.
    const copy = normalizePath(creatableName(conflictPath(path)));
    await this.app.vault.createBinary(copy, plaintext);
    await adoptRemoteAsBase();
    note(report, "conflicts", path);
    new Notice(`Syncian: ${t("conflict on {path} — saved a conflict copy.", { path })}`);
    return true;
  }

  // Config files (.obsidian/…) applied through the adapter. When both sides
  // changed one: settings JSON is merged key by key (against a shadow base
  // when there is one); plugin and theme code takes the remote version, so a
  // plugin updated on two devices ends up as one consistent set of files;
  // anything else (a CSS snippet) keeps both in a conflict copy.
  private async applyRemoteConfigChange(
    change: ChangeRecord,
    entry: IndexEntry | undefined,
    path: string,
    report: SyncReport,
    blobs: Map<string, ArrayBuffer>
  ): Promise<void> {
    // Pure rename: same content, new path. Move the old file's bytes over
    // (rename blobs aren't prefetched, so we must reuse what's on disk).
    if (entry && entry.remoteHash === change.ciphertext_hash && entry.path !== path) {
      const bytes = await this.configStore.read(entry.path).catch(() => null);
      if (bytes) {
        await this.configStore.remove(entry.path);
        await this.configStore.write(path, bytes);
      }
      const st = await this.configStore.stat(path);
      this.updateEntry(change.file_id, {
        ...entry, path, version: change.version,
        mtime: st?.mtime ?? 0, size: st?.size ?? -1,
      });
      note(report, "pulled", path, entry.path);
      return;
    }

    const remoteBytes = blobs.get(change.file_id);
    if (!remoteBytes) throw new RetryLater(); // presign/fetch failed — already recorded in report.errors
    const plaintext = await this.codec.decodeContent(remoteBytes);

    let localBytes: ArrayBuffer | null = null;
    try { localBytes = await this.configStore.read(path); } catch { localBytes = null; }

    if (localBytes) {
      const localHash = await sha256Hex(localBytes);
      const remotePlainHash = await sha256Hex(plaintext);
      if (localHash === remotePlainHash) {
        const st = await this.configStore.stat(path);
        this.updateEntry(change.file_id, {
          path, version: change.version, localHash,
          remoteHash: change.ciphertext_hash,
          mtime: st?.mtime ?? 0, size: st?.size ?? -1,
        });
        await this.saveConfigBase(change.file_id, path, plaintext);
        return;
      }
      const locallyModified = !entry || entry.localHash !== localHash || entry.path !== path;
      const merged = locallyModified && isJsonPath(path)
        ? await this.mergeConfigJson(change.file_id, entry, localBytes, plaintext)
        : null;
      if (merged) {
        await this.configStore.write(path, merged);
        this.updateEntry(change.file_id, {
          path, version: change.version,
          localHash: remotePlainHash, // remote is the new synced base…
          remoteHash: change.ciphertext_hash,
          mtime: 0, size: -1, // …force the push scan to re-hash and upload the merge
        });
        await this.saveConfigBase(change.file_id, path, plaintext);
        note(report, "merged", path);
        if (this.configStore.owns(path)) report.configApplied++;
        return;
      }
      if (locallyModified && !(this.configStore.owns(path) && isBundledCodePath(path))) {
        const copy = normalizePath(conflictPath(path));
        await this.configStore.write(copy, plaintext);
        this.updateEntry(change.file_id, {
          path, version: change.version,
          localHash: remotePlainHash, // pretend remote is the synced base…
          remoteHash: change.ciphertext_hash,
          mtime: 0, size: -1, // …but force the push scan to re-hash and upload local
        });
        await this.saveConfigBase(change.file_id, path, plaintext);
        note(report, "conflicts", path);
        new Notice(`Syncian: ${t("conflict on {path} — saved a conflict copy.", { path })}`);
        return;
      }
    }

    await this.configStore.write(path, plaintext);
    const st = await this.configStore.stat(path);
    this.updateEntry(change.file_id, {
      path, version: change.version,
      localHash: await sha256Hex(plaintext),
      remoteHash: change.ciphertext_hash,
      mtime: st?.mtime ?? 0, size: st?.size ?? -1,
    });
    await this.saveConfigBase(change.file_id, path, plaintext);
    note(report, "pulled", path);
    if (this.configStore.owns(path)) report.configApplied++;
  }

  // Shadow base for settings JSON only — the one kind of config file that
  // gets merged.
  private async saveConfigBase(fileId: string, path: string, bytes: ArrayBuffer): Promise<void> {
    if (isJsonPath(path)) await this.base.write(fileId, bytes);
  }

  // Merged bytes, or null when either side isn't a JSON object.
  private async mergeConfigJson(
    fileId: string,
    entry: IndexEntry | undefined,
    localBytes: ArrayBuffer,
    remoteBytes: ArrayBuffer
  ): Promise<ArrayBuffer | null> {
    const local = tryDecodeUtf8(localBytes);
    const remote = tryDecodeUtf8(remoteBytes);
    if (local === null || remote === null) return null;
    // Only a base that is exactly what we last synced tells us who changed what.
    const baseBytes = entry ? await this.base.read(fileId) : null;
    const base = baseBytes && (await sha256Hex(baseBytes)) === entry?.localHash ? tryDecodeUtf8(baseBytes) : null;
    const merged = mergeJson(base, local, remote);
    return merged === null ? null : (new TextEncoder().encode(merged).buffer as ArrayBuffer);
  }

  // Shadow only what can ever be merged; for anything else make sure no
  // stale base survives (a rename can change a file's extension in place).
  private async saveBase(fileId: string, path: string, bytes: ArrayBuffer): Promise<void> {
    if (isMergeablePath(path)) {
      await this.base.write(fileId, bytes);
    } else {
      await this.base.remove(fileId);
    }
  }

  // Returns the merged bytes plus whether inline conflict markers were needed,
  // or null when merging is impossible at all — base missing/stale (crash,
  // plugin upgrade) or non-UTF-8 content. Overlapping edits are NOT null: they
  // merge with markers, and the caller decides (per the conflict-resolution
  // setting) whether to keep that or fall back to a conflict copy.
  private async tryMerge(
    fileId: string,
    entry: IndexEntry,
    localBytes: ArrayBuffer,
    remoteBytes: ArrayBuffer
  ): Promise<{ bytes: ArrayBuffer; conflict: boolean } | null> {
    const baseBytes = await this.base.read(fileId);
    if (!baseBytes || (await sha256Hex(baseBytes)) !== entry.localHash) return null;
    const base = tryDecodeUtf8(baseBytes);
    const local = tryDecodeUtf8(localBytes);
    const remote = tryDecodeUtf8(remoteBytes);
    if (base === null || local === null || remote === null) return null;
    const { text, conflict } = merge3Markers(base, local, remote);
    return { bytes: new TextEncoder().encode(text).buffer, conflict };
  }

  // True only when the server answers and this vault is not among the
  // account's vaults. Any failure to find out counts as "not known to be
  // gone", which falls through to an ordinary, retried error.
  private async vaultIsGone(): Promise<boolean> {
    try {
      const { vaults } = await this.api.listVaults();
      return !vaults.some((v) => String(v.id) === String(this.vaultId()));
    } catch {
      return false;
    }
  }

  private async applyRemoteDelete(change: ChangeRecord, entry: IndexEntry | undefined, report: SyncReport): Promise<void> {
    if (!entry) return;

    // Config files and picked hidden folders: delete via the adapter, and only
    // while they are synced here. Otherwise keep the file and the index entry.
    if (this.viaAdapter(entry.path)) {
      if (this.configStore.owns(entry.path) ? !this.cb.syncConfig() : this.skipsHidden(entry.path)) return;
      let localBytes: ArrayBuffer | null = null;
      try { localBytes = await this.configStore.read(entry.path); } catch { localBytes = null; }
      if (localBytes) {
        if ((await sha256Hex(localBytes)) === entry.localHash) {
          await this.configStore.remove(entry.path);
          note(report, "deletedLocal", entry.path);
        }
        // Modified locally since last sync: keep it. Dropping the index entry
        // makes the next push treat it as new (delete loses to edit).
      }
      delete this.state.files[change.file_id];
      await this.base.remove(change.file_id);
      return;
    }

    const file = this.app.vault.getAbstractFileByPath(entry.path);
    if (file instanceof TFile) {
      const localHash = await sha256Hex(await this.app.vault.readBinary(file));
      if (localHash === entry.localHash) {
        // trashFile (not Vault.trash) respects the user's deletion preference.
        await this.app.fileManager.trashFile(file);
        this.noteOwnChange(entry.path, null);
        this.vacated.add(dirname(entry.path));
        note(report, "deletedLocal", entry.path);
      }
      // Locally modified since last sync: keep the file. Dropping the index
      // entry makes the push scan treat it as brand new (delete loses to edit).
    }
    delete this.state.files[change.file_id];
    await this.base.remove(change.file_id);
  }

  // ---- push ----------------------------------------------------------------

  private async push(report: SyncReport): Promise<void> {
    // Normally one entry per path. Vaults synced before the server enforced
    // that can hold two ids for one path; every device must then push to the
    // same one or they'd keep two diverging copies alive — so: not one that
    // lost its path, then the smaller id.
    const byPath = new Map<string, [string, IndexEntry]>();
    for (const [id, entry] of Object.entries(this.state.files)) {
      const current = byPath.get(entry.path);
      const better = !current
        || (!entry.pathLost && current[1].pathLost)
        || (!entry.pathLost === !current[1].pathLost && id < current[0]);
      if (better) byPath.set(entry.path, [id, entry]);
    }

    const excludes = this.cb.excludes();
    const localFiles = this.app.vault.getFiles().filter((f) => !isExcluded(f.path, excludes));
    const seen = new Set<string>(localFiles.map((f) => f.path));

    // Drop stale entries for files that no longer exist — otherwise a
    // renamed/deleted file's block never clears.
    for (const path of this.blocked.keys()) {
      if (!seen.has(path) && !this.viaAdapter(path)) this.blocked.delete(path);
    }

    // A file the server has and we haven't managed to apply yet: uploading
    // ours under another spelling would make a second copy of it.
    const waiting = new Set<string>();
    for (const { change } of Object.values(this.state.pending ?? {})) {
      if (change.deleted) continue;
      try { waiting.add(foldCase(normalizePath(await this.codec.decodePath(change.encrypted_path)))); } catch { /* unreadable */ }
    }
    const run: PushRun = { report, jobs: [], bytes: 0, halted: false };
    let processed = 0;
    for (const file of localFiles) {
      if (run.halted) break;
      if (!byPath.has(file.path) && waiting.has(foldCase(file.path))) continue;
      try {
        // Snapshot the stat BEFORE reading. Obsidian updates TFile.stat in
        // place, so reading it after the upload would pair a newer mtime with
        // the hash of the older bytes — and the scan would then skip a save
        // that landed mid-upload until the file changed yet again.
        const { mtime, size } = file.stat;
        const job = await this.prepareJob(file.path, false, mtime, size, byPath.get(file.path), () => this.app.vault.readBinary(file));
        if (job) await this.enqueue(run, job);
      } catch (e) {
        recordError(report, `push ${file.path}: ${e}`, file.path, "push");
      }
      processed++;
      if (processed % 5 === 0 || processed === localFiles.length) {
        // "checking", not "pushing": this counts files looked at, nearly all
        // of them unchanged and skipped. What was actually sent is in the
        // report (↑ N uploaded).
        this.cb.onStatus(progressText(t("checking"), processed, localFiles.length));
      }
      // See the matching comment in pull() — unchanged files skip instantly
      // (no real I/O to await), which can starve the renderer of a chance
      // to actually paint the updated status text.
      if (processed % PROGRESS_YIELD_EVERY === 0) await yieldToRenderer();
    }
    await this.flush(run);

    // Over quota: bail before the deletion pass too. Deletes wouldn't fail on
    // quota, but the point of the halt is to stop touching the server until the
    // user has paid and explicitly re-synced.
    if (run.halted) return;

    // Anything indexed but no longer on disk was deleted locally. Excluded
    // paths are skipped — excluding a folder must not delete it remotely.
    //
    // Config entries live outside getFiles(), so they're never in `seen` —
    // without this guard the vault pass would delete every synced config
    // file on the server each cycle. Config deletions are handled by
    // pushConfig() against its own listing.
    //
    // Walks the index, not byPath: when two ids share a deleted path, both go.
    const vaultEntries = Object.entries(this.state.files)
      .filter(([, entry]) => !this.viaAdapter(entry.path) && !isExcluded(entry.path, excludes));
    //
    // getFiles() is only what Obsidian has indexed. A file can be absent from
    // it and still be right there: its name in the other Unicode form (macOS
    // and Cyrillic "й", for one), or on disk but not (yet) picked up by
    // Obsidian. Neither was deleted, so neither may be deleted remotely.
    const seenNfc = new Set([...seen].map((p) => p.normalize("NFC")));
    const gone: [string, IndexEntry][] = [];
    let otherForm = 0;
    let onDisk = 0;
    for (const item of vaultEntries) {
      const path = item[1].path;
      if (seen.has(path)) continue;
      if (seenNfc.has(path.normalize("NFC"))) { otherForm++; continue; }
      if (await this.app.vault.adapter.exists(path).catch(() => false)) { onDisk++; continue; }
      gone.push(item);
    }
    const confirmed = gone.filter(([id]) => this.confirmedDeletes.has(id));
    const missing = gone.filter(([id]) => !this.confirmedDeletes.has(id));
    await this.commitDeletes(confirmed, report);
    this.held = [];
    if (missing.length >= MASS_DELETE_MIN && missing.length * 3 > vaultEntries.length - confirmed.length) {
      this.held = missing.map(([fileId, entry]) => ({ fileId, path: entry.path }));
      report.heldDeletions = missing.length;
      report.heldDiagnostic = `held ${missing.length} deletions: ${vaultEntries.length - confirmed.length} indexed, ${localFiles.length} files visible to Obsidian, ` +
        `${otherForm} matched in another Unicode form, ${onDisk} on disk but not indexed, ${missing.length} not on disk; ` +
        `missing by top folder: ${topFolders(missing.map(([, e]) => e.path))}`;
      return;
    }
    await this.commitDeletes(missing, report);
  }

  // Decides what, if anything, one local file needs: nothing (unchanged, too
  // big, blocked), an upload, or — content untouched but moved — a rename.
  private async prepareJob(
    path: string,
    config: boolean,
    mtime: number,
    size: number,
    indexed: [string, IndexEntry] | undefined,
    read: () => Promise<ArrayBuffer>
  ): Promise<PushJob | null> {
    if (size > MAX_FILE_SIZE) return null;
    const block = this.blocked.get(path);
    if (block && block.size === size && block.mtime === mtime) return null;
    const [fileId, entry] = indexed ?? [crypto.randomUUID(), undefined];
    if (entry && entry.serverPath === undefined && entry.mtime === mtime && entry.size === size) return null;

    const bytes = await read();
    const localHash = await sha256Hex(bytes);
    const unchanged = entry !== undefined && entry.localHash === localHash;
    if (unchanged && entry.serverPath === undefined) {
      // mtime churn without content change; just refresh the index.
      this.updateEntry(fileId, { ...entry, mtime, size });
      return null;
    }
    // Unchanged with a serverPath: renamed, content untouched — moved on the
    // server by a commit with no blob, which keeps the one the file has.
    return { path, config, fileId, entry, mtime, size, localHash, bytes, rename: unchanged };
  }

  // Jobs are pushed a batch at a time rather than one file at a time, and a
  // batch is bounded by bytes as well as by count: everything in it is held
  // in memory (plaintext and ciphertext) until its commit, so this is what
  // keeps a vault full of attachments from exhausting a phone.
  private async enqueue(run: PushRun, job: PushJob): Promise<void> {
    run.jobs.push(job);
    if (!job.rename) run.bytes += job.bytes.byteLength;
    if (run.jobs.length >= this.batchSize() || run.bytes >= PUSH_BATCH_BYTES) await this.flush(run);
  }

  private batchSize(): number {
    return this.batchLimit > 0 ? this.batchLimit : UNBATCHED_GROUP;
  }

  private async flush(run: PushRun): Promise<void> {
    let jobs = run.jobs;
    run.jobs = [];
    run.bytes = 0;
    if (!jobs.length) return;
    while (jobs.length) jobs = await this.pushBatch(run, jobs);
    // Persist the index after every batch, not just at the end of the cycle.
    // A commit the server has but data.json doesn't is how the next edit to
    // that file used to turn into a conflict against our own push — and on
    // mobile the app is routinely killed mid-push.
    await this.cb.saveState();
  }

  // Encrypt -> presign -> upload -> commit for one batch. Each stage answers
  // per file, so a failure takes out only its own file. Returns jobs that
  // must go round again (see the rename fallback at the end).
  private async pushBatch(run: PushRun, jobs: PushJob[]): Promise<PushJob[]> {
    const staged: { job: PushJob; payload: CommitPayload }[] = [];

    const encoded: { job: PushJob; data: ArrayBuffer; hash: string }[] = [];
    for (const job of jobs) {
      if (job.rename) continue;
      try {
        const data = await this.codec.encodeContent(job.bytes);
        encoded.push({ job, data, hash: await sha256Hex(data) });
      } catch (e) {
        this.pushFailed(run, job, e);
      }
    }
    const presigned = encoded.length ? await this.presignMany(encoded.map((e) => e.data.byteLength)) : [];
    const ready: { job: PushJob; data: ArrayBuffer; hash: string; blob_key: string; put_url: string }[] = [];
    encoded.forEach((item, i) => {
      const p = presigned[i];
      if ("err" in p) this.pushFailed(run, item.job, p.err);
      else ready.push({ ...item, ...p.ok });
    });

    await pool(ready, PUSH_CONCURRENCY, async (item) => {
      try {
        try {
          await this.api.putBlob(item.put_url, item.data);
        } catch (e) {
          if (!isExpiredLink(e)) throw e;
          const [renewed] = await this.presignMany([item.data.byteLength]);
          if ("err" in renewed) throw renewed.err;
          item.blob_key = renewed.ok.blob_key;
          await this.api.putBlob(renewed.ok.put_url, item.data);
        }
        staged.push({
          job: item.job,
          payload: {
            file_id: item.job.fileId,
            base_version: item.job.entry?.version ?? 0,
            encrypted_path: await this.codec.encodePath(item.job.entry?.serverSpelling ?? item.job.path),
            path_token: await this.codec.pathToken(item.job.entry?.serverSpelling ?? item.job.path),
            size: item.data.byteLength,
            ciphertext_hash: item.hash,
            blob_key: item.blob_key,
          },
        });
      } catch (e) {
        this.pushFailed(run, item.job, e);
      }
    });

    for (const job of jobs) {
      if (!job.rename) continue;
      staged.push({
        job,
        payload: {
          file_id: job.fileId,
          base_version: job.entry!.version,
          encrypted_path: await this.codec.encodePath(job.path),
          path_token: await this.codec.pathToken(job.path),
        },
      });
    }
    if (!staged.length) return [];

    const redo: PushJob[] = [];
    const results = await this.commitMany(staged.map((s) => s.payload));
    for (let i = 0; i < staged.length; i++) {
      const { job, payload } = staged[i];
      const result = results[i];
      if ("err" in result) {
        // A server from before in-place renames insists on a blob: upload the
        // file under its new path instead — still one file with one history,
        // just not free.
        if (!job.rename && !job.config && payload.ciphertext_hash && isInterruption(result.err)) {
          this.unconfirmed.set(job.fileId, { hash: payload.ciphertext_hash, job });
        }
        if (job.rename && result.err instanceof ApiError && result.err.code === "missing_parameter") {
          redo.push({ ...job, rename: false });
        } else {
          this.pushFailed(run, job, result.err);
        }
        continue;
      }
      if (job.rename) {
        const { serverPath: _pushed, ...rest } = job.entry!;
        this.updateEntry(job.fileId, { ...rest, version: result.ok.version, mtime: job.mtime, size: job.size });
        note(run.report, "renamed", job.path, job.entry!.serverPath);
        continue;
      }
      this.updateEntry(job.fileId, {
        path: job.path, version: result.ok.version,
        localHash: job.localHash, remoteHash: payload.ciphertext_hash ?? null,
        mtime: job.mtime, size: job.size,
        ...(job.entry?.serverSpelling ? { serverSpelling: job.entry.serverSpelling } : {}),
      });
      if (job.config) await this.saveConfigBase(job.fileId, job.path, job.bytes);
      else await this.saveBase(job.fileId, job.path, job.bytes);
      note(run.report, "pushed", job.path);
    }
    return redo;
  }

  private pushFailed(run: PushRun, job: PushJob, e: unknown): void {
    const report = run.report;
    if (isInterruption(e)) {
      // The connection went away. Stop starting new uploads (and skip the
      // deletion pass); this file is simply still changed on the next sync.
      run.halted = true;
      report.interrupted++;
    } else if (e instanceof ApiError && (e.code === "version_conflict" || e.code === "path_taken")) {
      // Another device won the race — to this file, or to a new file at
      // this path. The next cycle pulls theirs, merges, then re-pushes.
      report.deferred.push(job.path);
      if (e.code === "version_conflict") this.conflicted.set(job.fileId, job.entry?.version ?? 0);
      if (e.code === "path_taken" && job.entry) this.yieldPath(job.path, job.fileId);
      if (e.code === "path_taken" && !job.entry) this.refusedNew.add(job.path);
    } else if (e instanceof ApiError && e.code === "vault_encrypting") {
      // Another device is encrypting this vault. Stop pushing; the local
      // changes stay here and go up to the encrypted copy afterwards.
      run.halted = true;
      report.vaultFrozen = true;
    } else if (e instanceof ApiError && e.code === "quota_exceeded") {
      // The vault is out of storage. Halt the whole push and flag it —
      // the plugin pauses auto-sync and asks the user to pay, rather than
      // re-hitting (and re-reporting) the same limit on every file, every
      // cycle. Deliberately NOT recorded in report.errors: it's a billing
      // state, not a bug, so it never goes to the error channel.
      run.halted = true;
      report.quotaBlocked = true;
    } else if (e instanceof ApiError && PERMANENT_ERROR_CODES.has(e.code)) {
      // Won't succeed again until the file or the plan changes — stop
      // retrying it every cycle.
      this.blocked.set(job.path, { size: job.size, mtime: job.mtime, code: e.code });
      recordError(report, `skipped (${e.code}): ${job.path} — will retry once the file changes or you upgrade`, job.path, "push");
    } else {
      recordError(report, `push ${job.path}: ${e}`, job.path, "push");
    }
  }

  // The two server calls of a push, each as "many in, one outcome per item
  // out". With the batch endpoints that's one request; against a server
  // without them it's the per-file calls, a few at a time.
  private async presignMany(sizes: number[]): Promise<Outcome<{ blob_key: string; put_url: string }>[]> {
    if (this.batchLimit > 0) {
      try {
        const { uploads } = await this.api.presignUploads(this.vaultId(), sizes);
        return sizes.map((_, i) => itemOutcome(uploads[i], (u) => u));
      } catch (e) {
        return sizes.map(() => ({ err: e }));
      }
    }
    const out: Outcome<{ blob_key: string; put_url: string }>[] = new Array(sizes.length);
    await pool(sizes.map((size, i) => ({ size, i })), PUSH_CONCURRENCY, async ({ size, i }) => {
      try {
        out[i] = { ok: await this.api.presignUpload(this.vaultId(), size) };
      } catch (e) {
        out[i] = { err: e };
      }
    });
    return out;
  }

  private async commitMany(payloads: CommitPayload[]): Promise<Outcome<ChangeRecord>[]> {
    let out: Outcome<ChangeRecord>[] = new Array(payloads.length);
    if (this.batchLimit > 0) {
      try {
        const { results } = await this.api.commitBatch(this.vaultId(), payloads);
        out = payloads.map((_, i) => itemOutcome(results[i], (r) => r.change));
      } catch (e) {
        out = payloads.map(() => ({ err: e }));
      }
    } else {
      await pool(payloads.map((payload, i) => ({ payload, i })), PUSH_CONCURRENCY, async ({ payload, i }) => {
        try {
          out[i] = { ok: await this.api.commit(this.vaultId(), payload) };
        } catch (e) {
          out[i] = { err: e };
        }
      });
    }
    for (const result of out) if ("ok" in result) this.ownRevisions.add(result.ok.revision);
    return out;
  }

  private async commitDeletes(entries: [string, IndexEntry][], report: SyncReport): Promise<void> {
    for (let at = 0; at < entries.length; at += this.batchSize()) {
      const chunk = entries.slice(at, at + this.batchSize());
      const payloads: CommitPayload[] = [];
      for (const [fileId, entry] of chunk) {
        payloads.push({
          file_id: fileId,
          base_version: entry.version,
          encrypted_path: await this.codec.encodePath(entry.path),
          deleted: true,
        });
      }
      const results = await this.commitMany(payloads);
      for (let i = 0; i < chunk.length; i++) {
        const [fileId, entry] = chunk[i];
        const result = results[i];
        if ("err" in result) {
          if (isInterruption(result.err)) report.interrupted++;
          else if (result.err instanceof ApiError && result.err.code === "vault_encrypting") report.vaultFrozen = true;
          else recordError(report, `delete ${entry.path}: ${result.err}`, entry.path, "push");
          continue;
        }
        delete this.state.files[fileId];
        await this.base.remove(fileId);
        note(report, "deletedRemote", entry.path);
      }
    }
  }

  // path_taken on a file we already track: if the path's other owner is in
  // our index as well, stand this entry down so the next cycle pushes to that
  // one. (If it isn't, the next pull brings it and the two get merged.)
  private yieldPath(path: string, fileId: string): void {
    const entry = this.state.files[fileId];
    if (!entry) return;
    const shared = Object.entries(this.state.files).some(([id, other]) => id !== fileId && other.path === path && !other.pathLost);
    if (shared) entry.pathLost = true;
  }

  // ---- config push ---------------------------------------------------------

  // Pushes the .obsidian config folder through the adapter. Separate from
  // push() because config files aren't in getFiles(); its deletion pass is
  // scoped to config entries so it can't touch vault files (and vice-versa,
  // guarded in push()).
  private async pushConfig(report: SyncReport): Promise<void> {
    await this.pushListed(report, await this.configStore.list(), (path) => this.configStore.owns(path));
  }

  // Pushes the hidden folders picked on this device, each against its own
  // listing.
  private async pushHidden(report: SyncReport): Promise<void> {
    for (const folder of this.hidden) {
      const mine = (path: string) => path.startsWith(folder + "/") && !this.skipsHidden(path);
      let files: ConfigFile[];
      try {
        files = (await this.configStore.listHidden(folder)).filter((f) => mine(f.path));
      } catch (e) {
        // Unreadable says nothing about what was deleted: leave it all alone.
        recordError(report, `push ${folder}: ${e}`, folder, "push");
        continue;
      }
      if (!files.length) {
        // The whole folder is gone or empty here. The app that owns it may be
        // rebuilding it, or was removed from this device only, so nothing is
        // deleted elsewhere: this device just forgets what it had.
        for (const [id, entry] of Object.entries(this.state.files)) {
          if (!mine(entry.path)) continue;
          delete this.state.files[id];
          await this.base.remove(id);
        }
        continue;
      }
      await this.pushListed(report, files, mine);
      if (report.quotaBlocked || report.vaultFrozen) return;
    }
  }

  // Uploads what changed among `files` and deletes remotely what is indexed
  // but no longer there. `mine` tells which indexed paths the listing covers.
  private async pushListed(report: SyncReport, files: ConfigFile[], mine: (path: string) => boolean): Promise<void> {
    const byPath = new Map<string, [string, IndexEntry]>();
    for (const [id, entry] of Object.entries(this.state.files)) {
      if (mine(entry.path)) byPath.set(entry.path, [id, entry]);
    }
    const seen = new Set<string>(files.map((f) => f.path));
    for (const path of this.blocked.keys()) {
      if (mine(path) && !seen.has(path)) this.blocked.delete(path);
    }

    const run: PushRun = { report, jobs: [], bytes: 0, halted: false };
    for (const cf of files) {
      if (run.halted) break;
      try {
        const job = await this.prepareJob(cf.path, true, cf.mtime, cf.size, byPath.get(cf.path), () => this.configStore.read(cf.path));
        if (job) await this.enqueue(run, job);
      } catch (e) {
        recordError(report, `push ${cf.path}: ${e}`, cf.path, "push");
      }
    }
    await this.flush(run);
    if (run.halted) return; // over quota — stop, same as push()

    // Indexed but no longer on disk: deleted locally. Asked again, because
    // another program may have been replacing the file during the listing.
    const missing: [string, IndexEntry][] = [];
    for (const item of byPath.values()) {
      const { path } = item[1];
      if (!seen.has(path) && !(await this.configStore.stat(path).catch(() => null))) missing.push(item);
    }
    await this.commitDeletes(missing, report);
  }

  // Paths Obsidian's vault API neither lists nor writes: the config folder and
  // every other hidden top-level folder, picked or not.
  private viaAdapter(path: string): boolean {
    return this.configStore.owns(path) || this.configStore.foreignConfig(path);
  }

  // In a hidden folder this device doesn't sync, or a file there that never is.
  private skipsHidden(path: string): boolean {
    if (!this.configStore.foreignConfig(path)) return false;
    return !this.hidden.some((f) => path.startsWith(f + "/")) || neverSyncedHidden(path) || isExcluded(path, this.cb.excludes());
  }

  // ---- helpers ---------------------------------------------------------------

  private updateEntry(fileId: string, entry: IndexEntry): void {
    this.state.files[fileId] = entry;
  }

  private async writeLocal(path: string, data: ArrayBuffer): Promise<void> {
    await this.ensureFolder(path);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await this.app.vault.modifyBinary(existing, data);
    } else {
      await this.app.vault.createBinary(path, data);
    }
    this.noteOwnWrite(path);
  }

  private noteOwnWrite(path: string): void {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) this.noteOwnChange(path, file.stat.mtime);
  }

  // Only files are synced, so a folder moved or deleted on another device
  // arrives as its files leaving, one by one, and would stay here as an empty
  // shell. Takes away the ones this sync emptied, and the parents that leaves
  // empty; a folder that was empty already is never touched. Asks the disk
  // what is inside, as Obsidian doesn't see hidden files. To the trash, like
  // synced deletions (adapter.rmdir refuses every folder on a computer unless
  // told to take its contents along).
  private async removeVacatedFolders(): Promise<void> {
    const folders = [...this.vacated];
    this.vacated.clear();
    for (let dir of folders) {
      for (; dir; dir = dirname(dir)) {
        const folder = this.app.vault.getAbstractFileByPath(dir);
        if (!(folder instanceof TFolder)) continue; // went with an earlier one
        try {
          const inside = await this.app.vault.adapter.list(dir);
          if (inside.files.length || inside.folders.length) break;
          this.noteOwnChange(dir, null);
          await this.app.fileManager.trashFile(folder);
        } catch (e) {
          console.warn("[obsync] couldn't remove an emptied folder:", e);
          break;
        }
      }
    }
  }

  private async ensureFolder(path: string): Promise<void> {
    const dir = dirname(path);
    if (!dir) return;
    const parts = dir.split("/");
    let current = "";
    for (const part of parts) {
      current = normalizePath(current ? `${current}/${part}` : part);
      if (!this.app.vault.getAbstractFileByPath(current)) {
        try {
          await this.app.vault.createFolder(current);
        } catch {
          // raced with another create; fine
        }
      }
    }
  }
}
