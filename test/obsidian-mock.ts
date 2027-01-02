// Minimal stand-in for the "obsidian" module so the sync engine can run under
// vitest. Only what SyncEngine touches is implemented.

export class TFile {
  constructor(
    public path: string,
    public stat: { mtime: number; size: number; ctime: number }
  ) {}
}

export class TFolder {
  constructor(public path: string) {}
}

export class Notice {
  constructor(public message?: string) {}
}

// The interface language; tests that need another use setLang from src/i18n.
export const getLanguage = () => "en";

export const Platform = { isMobile: false };

// Mirrors Obsidian's normalizePath: forward slashes, collapse repeats, trim edges.
export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}

export function debounce<T extends (...args: unknown[]) => unknown>(fn: T): T {
  return fn;
}

// Real HTTP via fetch, shaped like Obsidian's requestUrl. Lets e2e tests run
// the real ApiClient against a live dev server; unit tests use FakeApi and
// never call this.
export async function requestUrl(opts: {
  url: string;
  method?: string;
  contentType?: string;
  body?: string | ArrayBuffer;
  headers?: Record<string, string>;
  throw?: boolean;
}): Promise<{ status: number; text: string; json: unknown; arrayBuffer: ArrayBuffer }> {
  const res = await fetch(opts.url, {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.contentType ? { "Content-Type": opts.contentType } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body,
  });
  const arrayBuffer = await res.arrayBuffer();
  const text = new TextDecoder().decode(arrayBuffer);
  return {
    status: res.status,
    text,
    arrayBuffer,
    get json() {
      return JSON.parse(text);
    },
  };
}

export class Vault {}
export class App {}
export class PluginSettingTab {}
export class Setting {}
export class Modal {
  titleEl = { setText: (_: string) => {} };
  contentEl = { createEl: () => ({}), createDiv: () => ({ createEl: () => ({}) }), empty: () => {} };
  constructor(public app?: unknown) {}
  open(): void {}
  close(): void {}
}
export class Plugin {}

let clock = 1000;
function tick(): number {
  return (clock += 1);
}

interface Stored {
  bytes: Uint8Array;
  mtime: number;
}

// In-memory vault + fileManager pair, duck-typed to the App surface the
// engine uses. Cast to App at the call site.
export class FakeApp {
  vault: FakeVault;
  fileManager: {
    renameFile: (file: TFile, newPath: string) => Promise<void>;
    trashFile: (file: TFile | TFolder) => Promise<void>;
  };

  constructor() {
    this.vault = new FakeVault();
    this.fileManager = {
      // Real Obsidian opens a dialog here, or rewrites links in other notes: the
      // sync must never ask it to.
      renameFile: async (file: TFile) => { throw new Error(`fileManager.renameFile(${file.path}): the sync must use vault.rename`); },
      trashFile: async (file: TFile | TFolder) => this.vault.trash(file, true),
    };
  }
}

export class FakeVault {
  files = new Map<string, Stored>();
  folders = new Set<string>();
  // On disk but not in Obsidian's index (getFiles doesn't list them).
  unindexed = new Set<string>();
  unindexedText = new Map<string, string>(); // what such a file holds
  // Real Obsidian: the vault API neither sees nor overwrites files in a hidden
  // (dot) folder; creating one that is already on disk fails like this.
  hiddenFilesRefuse = false;
  // Windows and Android storage (and macOS by default): "a.md" and "A.md" are
  // one file on disk, while Obsidian's index only answers to the exact spelling.
  caseInsensitive = false;
  // Seen on Android: the storage answers exists() by exact name, yet creating
  // a file whose name differs from an indexed one only in letter case is
  // still refused with "File already exists.".
  createFoldsCase = false;
  adapter = {
    exists: async (path: string) => this.onDisk(path),
    stat: async (path: string) => {
      if (this.files.has(path) || this.unindexed.has(path)) return { type: "file", mtime: 1, ctime: 1, size: 1 };
      return this.onDisk(path) ? { type: "folder", mtime: 1, ctime: 1, size: 0 } : null;
    },
    readBinary: async (path: string) => {
      if (!this.unindexed.has(path)) throw new Error(`ENOENT: ${path}`);
      return new TextEncoder().encode(this.unindexedText.get(path) ?? "").buffer as ArrayBuffer;
    },
    remove: async (path: string) => {
      if (!this.unindexed.delete(path)) throw new Error(`ENOENT: ${path}`);
      this.unindexedText.delete(path);
    },
    // Obsidian notices a file that gets a new name, and lists it from then on.
    rename: async (path: string, to: string) => {
      if (!this.unindexed.has(path)) throw new Error(`ENOENT: ${path}`);
      if (this.onDisk(to)) throw new Error("Destination file already exists!");
      this.write(to, this.unindexedText.get(path) ?? "");
      this.unindexed.delete(path);
      this.unindexedText.delete(path);
    },
    list: async (path: string) => {
      const inside = (p: string) => p.startsWith(path + "/");
      return {
        files: [...this.files.keys(), ...this.unindexed].filter(inside),
        folders: this.getAllLoadedFiles().filter((f) => f instanceof TFolder && inside(f.path)).map((f) => f.path),
      };
    },
  };
  private handles = new Map<string, TFile>();

  getAbstractFileByPath(path: string): TFile | TFolder | null {
    const stored = this.files.get(path);
    if (stored) {
      let handle = this.handles.get(path);
      if (!handle) {
        handle = new TFile(path, { mtime: stored.mtime, size: stored.bytes.byteLength, ctime: stored.mtime });
        this.handles.set(path, handle);
      }
      handle.stat = { mtime: stored.mtime, size: stored.bytes.byteLength, ctime: handle.stat.ctime };
      return handle;
    }
    if (this.folders.has(path) || [...this.files.keys()].some((p) => p.startsWith(path + "/"))) return new TFolder(path);
    return null;
  }

  getAllLoadedFiles(): (TFile | TFolder)[] {
    const dirs = new Set(this.folders);
    for (const p of this.files.keys()) p.split("/").slice(0, -1).forEach((_, i, all) => dirs.add(all.slice(0, i + 1).join("/")));
    return [...this.getFiles(), ...[...dirs].map((d) => new TFolder(d))];
  }

  getFiles(): TFile[] {
    return [...this.files.keys()].map((p) => this.getAbstractFileByPath(p) as TFile);
  }

  async readBinary(file: TFile): Promise<ArrayBuffer> {
    const stored = this.files.get(file.path);
    if (!stored) throw new Error(`readBinary: no such file ${file.path}`);
    return stored.bytes.buffer.slice(stored.bytes.byteOffset, stored.bytes.byteOffset + stored.bytes.byteLength);
  }

  async createBinary(path: string, data: ArrayBuffer): Promise<TFile> {
    if (this.files.has(path)) throw new Error(`createBinary: ${path} already exists`);
    if (this.unindexed.has(path)) throw new Error("File already exists.");
    if (this.hiddenFilesRefuse && path.split("/").some((s) => s.startsWith("."))) throw new Error("File already exists.");
    if (this.caseInsensitive && this.onDisk(path)) throw new Error("File already exists.");
    if (this.createFoldsCase && this.getAllLoadedFiles().some((f) => f.path.toLowerCase() === path.toLowerCase())) {
      throw new Error("File already exists.");
    }
    // Like the real thing: creating is where the name is validated.
    if (/[\\:*?"<>|]/.test(path)) throw new Error(`createBinary: file name cannot contain * " \\ / < > : | ?`);
    this.files.set(path, { bytes: new Uint8Array(data.slice(0)), mtime: tick() });
    return this.getAbstractFileByPath(path) as TFile;
  }

  async modifyBinary(file: TFile, data: ArrayBuffer): Promise<void> {
    if (!this.files.has(file.path)) throw new Error(`modifyBinary: no such file ${file.path}`);
    this.files.set(file.path, { bytes: new Uint8Array(data.slice(0)), mtime: tick() });
  }

  // Android's storage refuses to rename a file to the same name in other
  // letter case: "Destination file already exists!".
  renameRefusesCaseChange = false;

  async rename(file: TFile | TFolder, newPath: string): Promise<void> {
    if (this.renameRefusesCaseChange && file.path !== newPath && file.path.toLowerCase() === newPath.toLowerCase()) {
      throw new Error("Destination file already exists!");
    }
    const dir = (p: string) => p.split("/").slice(0, -1).join("/");
    if (file instanceof TFolder) {
      if (this.folders.delete(file.path)) this.folders.add(newPath);
      for (const p of [...this.files.keys()]) if (p.startsWith(file.path + "/")) this._rename(p, newPath + p.slice(file.path.length), true);
      return;
    }
    // Real storage that ignores case moves the file but leaves the folder's
    // own name as it was, while Obsidian's index says otherwise.
    const from = dir(file.path), to = dir(newPath);
    if (this.caseInsensitive && from !== to && from.toLowerCase() === to.toLowerCase()) {
      throw new Error(`rename: ${file.path} -> ${newPath} doesn't change the folder's name on disk`);
    }
    if (this.files.has(newPath) || this.unindexed.has(newPath)) throw new Error("Destination file already exists!");
    this._rename(file.path, newPath);
  }

  async trash(file: TFile | TFolder, _system: boolean): Promise<void> {
    if (file instanceof TFolder) { // with everything in it, like the real one
      const inside = (p: string) => p === file.path || p.startsWith(file.path + "/");
      for (const set of [this.files, this.folders, this.unindexed]) for (const p of [...set.keys()]) if (inside(p)) set.delete(p);
      return;
    }
    this.files.delete(file.path);
    this.handles.delete(file.path);
  }

  private onDisk(path: string): boolean {
    const fold = (p: string) => (this.caseInsensitive ? p.toLowerCase() : p);
    const wanted = fold(path);
    const dirs = [...this.files.keys()].flatMap((p) => p.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/")));
    return [...this.files.keys(), ...this.unindexed, ...this.folders, ...dirs].some((p) => fold(p) === wanted);
  }

  async createFolder(path: string): Promise<void> {
    if (this.caseInsensitive && this.onDisk(path)) throw new Error("Folder already exists.");
    this.folders.add(path);
  }

  on(): void {
    // events unused in tests
  }

  // --- test conveniences ---

  write(path: string, text: string): void {
    this.files.set(path, { bytes: new TextEncoder().encode(text), mtime: tick() });
  }

  read(path: string): string | null {
    const stored = this.files.get(path);
    return stored ? new TextDecoder().decode(stored.bytes) : null;
  }

  delete(path: string): void {
    this.files.delete(path);
    this.handles.delete(path);
  }

  _rename(from: string, to: string, keepMtime = false): void {
    const stored = this.files.get(from);
    if (!stored) throw new Error(`rename: no such file ${from}`);
    this.files.delete(from);
    this.handles.delete(from);
    this.files.set(to, { ...stored, mtime: keepMtime ? stored.mtime : tick() });
  }

  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [path, stored] of this.files) out[path] = new TextDecoder().decode(stored.bytes);
    return out;
  }
}

// Node test env has no `window`; the plugin uses window.setTimeout & co.
// per Obsidian's popout-window guidance.
if (typeof (globalThis as Record<string, unknown>).window === "undefined") {
  (globalThis as Record<string, unknown>).window = globalThis;
}
