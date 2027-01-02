import { requestUrl } from "obsidian";

export interface VaultInfo {
  id: number;
  name: string;
  latest_revision: number;
  key_check: string | null;
  role?: "owner" | "shared";
  owner_identity?: string | null;
  // Being copied into an encrypted vault right now (frozen for writes).
  encrypting?: boolean;
}

// Shared vaults are labeled with their owner so two people's "Notes"
// vaults stay distinguishable: `@alice — Notes`.
export function vaultLabel(v: VaultInfo): string {
  return v.role === "shared" && v.owner_identity ? `${v.owner_identity} — ${v.name}` : v.name;
}

// The server never rejects a duplicate name (createVault just makes another
// row) — this is how the client warns before adding to the mess. Matches
// case/whitespace-insensitively since that's how a person actually compares
// two vault names.
export function findVaultByName(vaults: VaultInfo[], name: string): VaultInfo | undefined {
  const target = name.trim().toLowerCase();
  return vaults.find((v) => v.name.trim().toLowerCase() === target);
}

export interface ChangeRecord {
  file_id: string;
  encrypted_path: string;
  size: number;
  version: number;
  revision: number;
  ciphertext_hash: string | null;
  deleted: boolean;
}

export interface ChangesPage {
  latest_revision: number;
  changes: ChangeRecord[];
  has_more: boolean;
  // Everything below is absent on servers that predate it.
  // The oldest sync protocol among the devices syncing this vault — anything
  // an older plugin would mishandle is held back until it reaches ours.
  min_protocol?: number;
  // The server has the batch endpoints, taking up to this many items each.
  batch_limit?: number;
  // Echo on the following pages of a first-ever pull — see ApiClient.changes.
  skip_deleted_through?: number;
}

export interface CommitPayload {
  file_id: string;
  base_version: number;
  encrypted_path: string;
  path_token?: string;
  size?: number;
  ciphertext_hash?: string;
  blob_key?: string;
  deleted?: boolean;
}

// What a file held until superseded_at, when it was replaced or deleted.
export interface FileVersion {
  id: number;
  size: number;
  superseded_at: string;
  ciphertext_hash: string | null; // null for versions from before 2027
}

export interface DeletedVersion extends FileVersion {
  file_id: string;
  encrypted_path: string;
}

export interface VaultDeletionPreview {
  name: string;
  files: number;
  size: number;
  collaborators: number;
  published_sites: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    // Extra fields some errors carry next to code/message — publish's
    // missing_uploads lists the digests that never reached storage.
    public details: Record<string, unknown> = {},
    // The whole parsed error response, for codes that carry more than a
    // message (vault_replaced names the vault that replaced this one).
    public body?: unknown
  ) {
    super(message);
  }
}

// --- Obsyncian Publish (server: V1::PublishSitesController & co.) ---------

// PublishSite#as_api_json. Site CRUD and the final commit both answer with
// it, so there is one shape to parse.
export interface PublishSiteInfo {
  id: number;
  vault_id: number;
  slug: string;
  title: string;
  description: string | null;
  author_label: string | null;
  visibility: "public" | "gated";
  status: "draft" | "live" | "disabled";
  locale: "en" | "ru";
  robots: "index" | "noindex";
  revision: number;
  page_count: number;
  object_count: number;
  total_bytes: number;
  url: string;
  last_published_at: string | null;
  // Private sites only matter here: readers waiting for a yes, readers let
  // in, and the owner's web page for deciding (absent on older servers).
  access?: { pending: number; approved: number; manage_url: string };
}

// What the author can set. visibility "gated" is shown as "Private": only
// readers the author approves (on obsyncian.com or in the Telegram bot) can
// read it.
export interface PublishSiteParams {
  visibility?: "public" | "gated";
  slug?: string;
  title?: string;
  description?: string;
  author_label?: string;
  locale?: "en" | "ru";
  robots?: "index" | "noindex";
  status?: "draft" | "live";
}

// One binary object a snapshot needs (PublishPlan#normalize).
export interface PublishObjectInput {
  digest: string; // sha256 of the plaintext bytes
  byte_size: number;
  content_type: string;
  // "block": a diagram drawn while publishing (Mermaid SVG, board scene).
  kind: "asset" | "block";
  source_path?: string;
  width?: number;
  height?: number;
}

export interface PublishPlanResult {
  snapshot: string;
  known: string[];
  uploads: { digest: string; put_url: string; expires_in: number }[];
  bytes_remaining: number;
}

// One page of a snapshot (PublishSnapshot#normalize). `public` is the note's
// own `public: true` frontmatter: on a Private site it opens that note to
// everyone, no access request needed. Left out otherwise. `access` is its
// `access:` property (see accessLabels), left out when it has none.
export interface PublishPageInput {
  path: string;
  slug: string;
  title: string;
  nav_title?: string;
  nav_section?: string;
  position: number;
  parent_path?: string;
  excerpt?: string;
  source_modified_at?: string;
  content_markdown: string;
  public?: true;
  access?: string[];
}

export interface PublishCommitBody {
  snapshot: string;
  pages: PublishPageInput[];
  final: boolean;
  home_path?: string;
  // PUBLISH.md, rewritten (see PublishManifest.landing); "" clears it.
  landing_markdown?: string;
  cover_digest?: string;
}

export type PublishCommitResult =
  | { snapshot: string; final: false; staged: number }
  | (PublishSiteInfo & { published: true });

// Announced on every authenticated request so the server knows what this
// plugin can receive. 2: handles a change that moves a file and alters its
// content at once — what makes in-place renames safe to send to it.
export const SYNC_PROTOCOL = "3";

const REQUEST_TIMEOUT_MS = 10_000;
// A batch is up to batch_limit files' worth of work for the server (it checks
// each upload against storage), so it gets longer than a single call.
const BATCH_TIMEOUT_MS = 60_000;
// The final publish commit checks every new upload against storage, one
// request each, before it swaps the site over.
const PUBLISH_FINAL_TIMEOUT_MS = 180_000;
// Blob PUT/GET carry actual file bytes (up to the 250 MB plan cap), so the
// allowance grows with the size: this much flat, plus time to move the bytes
// at a slow mobile uplink. A flat cap either cuts off big files on a slow
// connection — which then restart from zero every cycle, forever — or lets a
// dead transfer of a small one hang for minutes.
const BLOB_TIMEOUT_MS = 120_000;
const BLOB_MIN_BYTES_PER_SEC = 32 * 1024;

function blobTimeout(bytes: number): number {
  return BLOB_TIMEOUT_MS + Math.ceil(bytes / BLOB_MIN_BYTES_PER_SEC) * 1000;
}

// R2 now and then answers a transfer with a 5xx or 429 that clears within
// seconds (seen in production as "Blob upload failed: HTTP 503"). A presigned
// URL stays valid well past these delays, so the same request is simply sent
// again; only a status that is still bad after the last try reaches the caller.
const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);
export const TRANSIENT_RETRY_DELAYS_MS = [1000, 3000];

// Our own API's reads get the same treatment for a gateway error: the proxy in
// front of the server now and then answers 502 for one request that never
// reached the server, and that alone used to fail the whole sync. Not 429 or
// 500 (the server's own answers, which asking again doesn't improve), and
// never a write: a gateway error doesn't say whether the write went through.
const GATEWAY_STATUSES = new Set([502, 503, 504]);

export async function retryTransient<T extends { status: number }>(
  send: () => Promise<T>, delaysMs: number[] = TRANSIENT_RETRY_DELAYS_MS, transient: ReadonlySet<number> = TRANSIENT_STATUSES
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await send();
    if (!transient.has(res.status) || attempt >= delaysMs.length) return res;
    await new Promise((resolve) => window.setTimeout(resolve, delaysMs[attempt]));
  }
}

export type BatchItemError = { error: { code: string; message: string } };

// The connection itself went away mid-request — the device slept, Wi-Fi
// dropped, the network changed — as opposed to the server answering with an
// error. Nothing about the file or the vault is wrong; the same request will
// work once the device is back online, so callers treat it as "not yet"
// rather than as a failure. (Chromium reports these as net::ERR_* messages,
// Node and other runtimes with their own wording; on Android, requestUrl
// surfaces okhttp's Java exceptions — "Request Failed. NoRouteToHostException
// Host unreachable" — and on iOS, NSURLError descriptions.)
const CONNECTION_LOSS = new RegExp([
  "net::ERR_(NETWORK_IO_SUSPENDED|INTERNET_DISCONNECTED|NETWORK_CHANGED|CONNECTION_(RESET|CLOSED|ABORTED|REFUSED|TIMED_OUT|FAILED)",
  "|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ADDRESS_UNREACHABLE|TIMED_OUT|PROXY_CONNECTION_FAILED|SOCKET_NOT_CONNECTED|EMPTY_RESPONSE)",
  "|Failed to fetch|NetworkError|Network request failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|socket hang up",
  "|NoRouteToHostException|UnknownHostException|ConnectException|SocketTimeoutException|SocketException|unexpected end of stream",
  "|Software caused connection abort",
  // The handshake was cut off. One refused over a certificate names it instead,
  // and stays an error: trying again wouldn't help.
  "|SSLHandshakeException connection closed",
  "|network connection was lost|Internet connection appears to be offline|hostname could not be found|The request timed out",
].join(""), "i");

export function isConnectionLoss(e: unknown): boolean {
  if (e instanceof ApiError) return e.code === "timeout";
  return CONNECTION_LOSS.test(e instanceof Error ? e.message : String(e));
}

// For sync, a gateway error from our API is the same "not yet": the proxy in
// front of the server answered in its place, so nothing is wrong with the
// files in the request, and a write may or may not have gone through. An error
// the server itself explains has its own code; storage errors have theirs.
export function isInterruption(e: unknown): boolean {
  if (e instanceof ApiError && e.code === "http_error" && GATEWAY_STATUSES.has(e.status)) return true;
  return isConnectionLoss(e);
}

// A transfer link is only good for a quarter of an hour. When the device sleeps
// between getting one and using it, or a long queue of big files gets to it
// late, storage answers 403. Nothing is wrong with the file: a new link works.
export function isExpiredLink(e: unknown): boolean {
  return e instanceof ApiError && e.status === 403 && (e.code === "blob_get_failed" || e.code === "blob_put_failed");
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label = ""): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      // Naming the request is what makes remote timeout reports actionable:
      // "sync failed after 10s" alone can't distinguish a dead network from
      // one endpoint being strangled by a local proxy/antivirus.
      () => reject(new ApiError(0, "timeout", `No response after ${ms / 1000}s${label ? ` (${label})` : ""} — is the server reachable?`)),
      ms
    );
    promise.then(
      (v) => { window.clearTimeout(timer); resolve(v); },
      (e: unknown) => { window.clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); }
    );
  });
}

// Russia blocks obsyncian.com on many networks, and a person there gets a
// login code by email or Telegram and then a plugin that never connects. The
// mirror proxies the same API from another address, so when the default
// server can't be reached at all, the request goes there instead, and the
// mirror is remembered for this device. An answer from the server, even an
// error, means it is reachable: only a failed connection or no answer at all
// switches. Someone who typed their own server address is left alone.
export const DEFAULT_SERVER_URL = "https://obsyncian.com";
export const MIRROR_SERVER_URL = "https://ru.obsyncian.com";

// A link the server gave out with its main address, rewritten to the address
// of the server this device talks to when that is one of our mirrors
// (ru.obsyncian.com, rus.obsyncian.com). Anything else is left alone: other
// hosts, custom domains and people running their own server.
export function linkOnServer(link: string, serverUrl: string): string {
  try {
    const server = new URL(serverUrl);
    const target = new URL(link);
    const mirror = server.hostname.endsWith(".obsyncian.com") && server.hostname !== "www.obsyncian.com";
    if (!mirror || (target.hostname !== "obsyncian.com" && target.hostname !== "www.obsyncian.com")) return link;
    target.hostname = server.hostname;
    return target.toString();
  } catch {
    return link;
  }
}

const stripSlash = (url: string) => url.trim().replace(/\/+$/, "");

export function isUnreachable(e: unknown): boolean {
  return !(e instanceof ApiError) || e.status === 0;
}

export class ApiClient {
  constructor(
    private baseUrl: () => string,
    private token: () => string,
    // Called once the mirror answered where the default server didn't, so
    // the caller can save it as this device's server.
    private onMirror: (url: string) => void = () => {},
    // "1.0.53; android", so the server knows which version each device runs.
    private clientInfo: () => string = () => "",
    // False when the person chose a server themselves: Worldwide, Russia or
    // their own. Only Automatic may switch to the mirror on its own.
    private autoMirror: () => boolean = () => true
  ) {}

  // The one anonymous "installed" ping (see ObsyncPlugin#reportInstallOnce).
  reportInstall(payload: { install_id: string; version: string; platform: "desktop" | "mobile"; lang: string }): Promise<void> {
    return this.req("POST", "/v1/installs", payload, false, 5_000);
  }

  // plugin_version: the newest release, from servers that say.
  config(): Promise<{ telegram_bot: string | null; telegram_login: boolean; plugin_version?: string }> {
    return this.req("GET", "/v1/config", undefined, false);
  }

  requestCode(email: string): Promise<void> {
    return this.req("POST", "/v1/auth/request_code", { email }, false);
  }

  verify(email: string, code: string, deviceName: string): Promise<{ token: string; email: string; identity: string }> {
    return this.req("POST", "/v1/auth/verify", { email, code, device_name: deviceName }, false);
  }

  verifyTelegram(code: string, deviceName: string): Promise<{ token: string; email: string | null; identity: string }> {
    return this.req("POST", "/v1/auth/telegram/verify", { code, device_name: deviceName }, false);
  }

  // A one-time link that connects another device (see devicelink.ts), what
  // one leads to, and using it.
  createDeviceLink(vaultId: string): Promise<{ link_token: string; expires_in: number }> {
    return this.req("POST", `/v1/vaults/${vaultId}/device_link`, {});
  }

  previewDeviceLink(token: string): Promise<{ identity: string; vault: VaultInfo }> {
    return this.req("POST", "/v1/auth/link/preview", { link_token: token }, false);
  }

  redeemDeviceLink(token: string, deviceName: string): Promise<{ token: string; email: string | null; identity: string; vault: VaultInfo }> {
    return this.req("POST", "/v1/auth/link", { link_token: token, device_name: deviceName }, false);
  }

  // Ends this device's login on the server, which frees its device slot.
  logout(): Promise<void> {
    return this.req("DELETE", "/v1/auth/session", undefined, true, 5_000);
  }

  me(): Promise<{ email: string; plan: string; storage_used: number; storage_limit: number; sync_entitled?: boolean; trial_until?: string | null }> {
    return this.req("GET", "/v1/me");
  }

  listVaults(): Promise<{ vaults: VaultInfo[] }> {
    return this.req("GET", "/v1/vaults");
  }

  createVault(name: string, keyCheck?: string): Promise<VaultInfo> {
    return this.req("POST", "/v1/vaults", { name, key_check: keyCheck });
  }

  // What deleting the vault would erase. 404 when this account doesn't own
  // it: only the owner can delete a shared vault.
  vaultDeletionPreview(vaultId: string): Promise<VaultDeletionPreview> {
    return this.req("GET", `/v1/vaults/${vaultId}/deletion_preview`);
  }

  // Erases the vault and all its files and history from the server. The
  // server refuses (confirm_name_mismatch) unless confirmName is the
  // vault's exact name.
  deleteVault(vaultId: string, confirmName: string): Promise<void> {
    return this.req("DELETE", `/v1/vaults/${vaultId}`, { confirm_name: confirmName });
  }

  // `fresh`: this device has nothing yet, so the server may leave out files
  // that were already deleted before it arrived; it answers with
  // skip_deleted_through, to be passed back for the rest of that pull.
  changes(vaultId: string, since: number, opts: { fresh?: boolean; skipDeletedThrough?: number } = {}): Promise<ChangesPage> {
    const extra =
      opts.skipDeletedThrough !== undefined ? `&skip_deleted_through=${opts.skipDeletedThrough}`
        : opts.fresh ? "&fresh=1"
        : "";
    return this.req("GET", `/v1/vaults/${vaultId}/changes?since=${since}${extra}`);
  }

  // Encrypting a vault or changing its passphrase (see encrypt.ts): start
  // returns the empty encrypted vault to copy into; finish switches over to
  // it and deletes the source; cancel deletes the copy instead.
  startEncryption(vaultId: string, keyCheck: string): Promise<{ vault: VaultInfo }> {
    return this.req("POST", `/v1/vaults/${vaultId}/encryption`, { key_check: keyCheck });
  }

  finishEncryption(vaultId: string): Promise<{ vault: VaultInfo }> {
    return this.req("POST", `/v1/vaults/${vaultId}/encryption/finish`, {}, true, BATCH_TIMEOUT_MS);
  }

  cancelEncryption(vaultId: string): Promise<void> {
    return this.req("DELETE", `/v1/vaults/${vaultId}/encryption`);
  }

  presignUpload(vaultId: string, size: number): Promise<{ blob_key: string; put_url: string }> {
    return this.req("POST", `/v1/vaults/${vaultId}/uploads`, { size });
  }

  commit(vaultId: string, payload: CommitPayload): Promise<ChangeRecord & { latest_revision: number }> {
    return this.req("POST", `/v1/vaults/${vaultId}/commit`, payload);
  }

  // Batch forms of the two calls above: one answer per item, in order, each
  // either the result or its own error.
  presignUploads(vaultId: string, sizes: number[]): Promise<{ uploads: ({ blob_key: string; put_url: string } | BatchItemError)[] }> {
    return this.req("POST", `/v1/vaults/${vaultId}/uploads/batch`, { sizes }, true, BATCH_TIMEOUT_MS);
  }

  commitBatch(vaultId: string, commits: CommitPayload[]): Promise<{ results: ({ change: ChangeRecord } | BatchItemError)[]; latest_revision: number }> {
    return this.req("POST", `/v1/vaults/${vaultId}/commits`, { commits }, true, BATCH_TIMEOUT_MS);
  }

  presignDownloads(vaultId: string, fileIds: string[]): Promise<{ downloads: { file_id: string; get_url: string }[] }> {
    return this.req("POST", `/v1/vaults/${vaultId}/downloads`, { file_ids: fileIds });
  }

  // Earlier contents of a file, newest first, and the last content of every
  // deleted one. `before`: the last id of the previous page.
  fileVersions(vaultId: string, fileId: string, before?: number): Promise<{ versions: FileVersion[]; has_more: boolean }> {
    return this.req("GET", `/v1/vaults/${vaultId}/versions?file_id=${encodeURIComponent(fileId)}${before ? `&before=${before}` : ""}`);
  }

  deletedFiles(vaultId: string, before?: number): Promise<{ versions: DeletedVersion[]; has_more: boolean }> {
    return this.req("GET", `/v1/vaults/${vaultId}/deleted_files${before ? `?before=${before}` : ""}`);
  }

  versionDownload(vaultId: string, id: number): Promise<{ get_url: string }> {
    return this.req("POST", `/v1/vaults/${vaultId}/versions/${id}/download`, {});
  }

  // The server names a site by its own address, obsyncian.com. Someone using
  // the ru.obsyncian.com mirror can't open that one, so links shown, copied
  // and opened in the plugin use the address of the server in use.
  private onThisServer<T extends PublishSiteInfo>(site: T): T {
    const url = linkOnServer(site.url, this.baseUrl());
    const access = site.access ? { ...site.access, manage_url: linkOnServer(site.access.manage_url, this.baseUrl()) } : site.access;
    return { ...site, url, access };
  }

  async listPublishSites(): Promise<{ sites: PublishSiteInfo[] }> {
    const res = await this.req<{ sites: PublishSiteInfo[] }>("GET", "/v1/publish/sites");
    return { ...res, sites: res.sites.map((s) => this.onThisServer(s)) };
  }

  async createPublishSite(vaultId: string, params: PublishSiteParams): Promise<PublishSiteInfo> {
    return this.onThisServer(await this.req<PublishSiteInfo>("POST", "/v1/publish/sites", { vault_id: vaultId, ...params }));
  }

  async updatePublishSite(siteId: number, params: PublishSiteParams): Promise<PublishSiteInfo> {
    return this.onThisServer(await this.req<PublishSiteInfo>("PATCH", `/v1/publish/sites/${siteId}`, params));
  }

  deletePublishSite(siteId: number): Promise<void> {
    return this.req("DELETE", `/v1/publish/sites/${siteId}`);
  }

  publishPlan(siteId: number, snapshot: string, objects: PublishObjectInput[]): Promise<PublishPlanResult> {
    return this.req("POST", `/v1/publish/sites/${siteId}/plan`, { snapshot, objects }, true, BATCH_TIMEOUT_MS);
  }

  // The final call also confirms every new upload against storage before it
  // promotes, so it gets the longer allowance too.
  async publishCommit(siteId: number, body: PublishCommitBody): Promise<PublishCommitResult> {
    const res = await this.req<PublishCommitResult>("POST", `/v1/publish/sites/${siteId}/commit`, body, true, body.final ? PUBLISH_FINAL_TIMEOUT_MS : BATCH_TIMEOUT_MS);
    return "published" in res && res.published ? this.onThisServer(res) : res;
  }

  reportError(payload: { message: string; context: string; plugin_version: string; platform: string; problems?: unknown[] }): Promise<void> {
    return this.req("POST", "/v1/errors", payload);
  }

  // How many deletions this device is holding back (0: none any more), so the
  // server can tell the person if they aren't looking at this device.
  reportHeldDeletions(count: number): Promise<void> {
    return this.req("PUT", "/v1/held_deletions", { count });
  }

  // Blob transfers go straight to R2, not through the API server. requestUrl,
  // as Obsidian's review asks, can't be cancelled: a timed-out transfer is
  // abandoned rather than aborted. Each upload gets a fresh presigned key, so
  // a straggler can't overwrite a newer one — it only costs bandwidth.
  async putBlob(url: string, data: ArrayBuffer): Promise<void> {
    const res = await retryTransient(() => withTimeout(
      requestUrl({ url, method: "PUT", contentType: "application/octet-stream", body: data, throw: false }),
      blobTimeout(data.byteLength), "blob upload"
    ));
    if (res.status >= 400) throw new ApiError(res.status, "blob_put_failed", `Blob upload failed: HTTP ${res.status}`);
  }

  // A published object, unlike a sync blob, is served to readers as-is, so it
  // is stored with its real type: an SVG labelled octet-stream doesn't render
  // in an <img>, and a PDF would download instead of opening. The presigned
  // URL signs the length, not the type, so the type is ours to choose.
  async putPublishObject(url: string, data: ArrayBuffer, contentType: string): Promise<void> {
    const res = await retryTransient(() => withTimeout(
      requestUrl({ url, method: "PUT", contentType, body: data, throw: false }),
      blobTimeout(data.byteLength), "publish upload"
    ));
    if (res.status >= 400) throw new ApiError(res.status, "blob_put_failed", `Upload failed: HTTP ${res.status}`);
  }

  // `size` (the change's recorded size) only scales the timeout.
  async getBlob(url: string, size = 0): Promise<ArrayBuffer> {
    const res = await retryTransient(() => withTimeout(requestUrl({ url, throw: false }), blobTimeout(size), "blob download"));
    if (res.status >= 400) throw new ApiError(res.status, "blob_get_failed", `Blob download failed: HTTP ${res.status}`);
    return res.arrayBuffer;
  }

  private async req<T>(method: string, path: string, body?: unknown, auth = true, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const base = stripSlash(this.baseUrl());
    try {
      return await this.send<T>(base, method, path, body, auth, timeoutMs);
    } catch (e) {
      if (!this.autoMirror() || base !== DEFAULT_SERVER_URL || !isUnreachable(e)) throw e;
      let result: T;
      try {
        result = await this.send<T>(MIRROR_SERVER_URL, method, path, body, auth, timeoutMs);
      } catch (mirrorError) {
        // The mirror answered with an error: it is reachable, so it's the one
        // to use, and its error is the real one. Unreachable too: offline.
        if (isUnreachable(mirrorError)) throw e;
        this.onMirror(MIRROR_SERVER_URL);
        throw mirrorError;
      }
      this.onMirror(MIRROR_SERVER_URL);
      return result;
    }
  }

  private async send<T>(base: string, method: string, path: string, body: unknown, auth: boolean, timeoutMs: number): Promise<T> {
    const request = () => withTimeout(
      requestUrl({
        url: base + path,
        method,
        contentType: body === undefined ? undefined : "application/json",
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: auth ? { Authorization: `Bearer ${this.token()}`, "X-Obsyncian-Protocol": SYNC_PROTOCOL, ...(this.clientInfo() ? { "X-Obsyncian-Client": this.clientInfo() } : {}) } : {},
        throw: false,
      }),
      timeoutMs,
      `${method} ${path.split("?")[0]}`
    );
    const res = method === "GET" ? await retryTransient(request, TRANSIENT_RETRY_DELAYS_MS, GATEWAY_STATUSES) : await request();
    if (res.status >= 400) {
      let code = "http_error";
      let message = `HTTP ${res.status}`;
      let details: Record<string, unknown> = {};
      let parsed: { error?: { code?: string; message?: string } & Record<string, unknown> } | undefined;
      try {
        parsed = res.json as typeof parsed;
        const err = parsed?.error;
        if (err) {
          const { code: c, message: m, ...rest } = err;
          code = c ?? code;
          message = m ?? message;
          details = rest;
        }
      } catch {
        // non-JSON error body
      }
      throw new ApiError(res.status, code, message, details, parsed);
    }
    try {
      return res.json as T;
    } catch {
      return undefined as T;
    }
  }
}
