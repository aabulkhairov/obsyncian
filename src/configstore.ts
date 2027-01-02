import { DataAdapter, normalizePath } from "obsidian";
import { FOLDERS_DIR } from "./folders";

export interface ConfigFile {
  path: string; // vault-relative, e.g. ".obsidian/plugins/calendar/main.js"
  mtime: number;
  size: number;
}

// The config track syncs the vault's hidden `.obsidian/` folder (plugins,
// themes, snippets, settings) — files that Vault.getFiles() never returns and
// vault.createBinary() can't write. It goes straight through the DataAdapter,
// the same low-level surface AdapterBaseStore already uses.
export interface ConfigStore {
  // Is this path part of the config folder AND not on the exclude list? The
  // sync engine calls this to route reads/writes/deletes for incoming changes.
  owns(path: string): boolean;
  // A hidden top-level folder that is not this device's own settings folder:
  // another device keeps its settings elsewhere (Obsidian's "Override config
  // folder", e.g. ".obsidian_mob" on a phone). Obsidian's vault API cannot
  // write into it and nothing there is meant for this device.
  // Synced only when the person picked that folder (see hiddenFolderName).
  foreignConfig(path: string): boolean;
  list(): Promise<ConfigFile[]>;
  // Everything in one picked hidden folder; empty when it isn't there.
  listHidden(folder: string): Promise<ConfigFile[]>;
  read(path: string): Promise<ArrayBuffer>;
  write(path: string, data: ArrayBuffer): Promise<void>;
  remove(path: string): Promise<void>;
  stat(path: string): Promise<{ mtime: number; size: number } | null>;
}

// Folders nobody can pick: Git's own data breaks when its files arrive one by
// one, and .trash is what was deleted on this device only.
// Syncian keeps its own list of folders in the last one.
const NEVER_HIDDEN = [".git", ".trash", FOLDERS_DIR];

// What the person typed (or a folder found on disk) as the name of a hidden
// folder to sync, or null when it can't be one: only a folder at the top of
// the vault, and no settings folder, which has an option of its own.
export function hiddenFolderName(input: string, configDir: string): string | null {
  let name = input.trim().replace(/^(\.?\/)+|\/+$/g, "").normalize("NFC");
  if (!name) return null;
  if (!name.startsWith(".")) name = `.${name}`;
  if (/[\\/,\n]/.test(name) || /^\.+$/.test(name)) return null;
  const lower = name.toLowerCase();
  if (NEVER_HIDDEN.includes(lower) || lower.startsWith(".obsidian") || lower === configDir.toLowerCase()) return null;
  return name;
}

// Inside a picked folder, what stays on this device all the same: a nested Git
// repository, Finder's litter, and Syncian's own folder should the picked one
// turn out to be some device's settings (it holds that device's login).
export function neverSyncedHidden(path: string): boolean {
  const parts = path.split("/");
  return parts.includes(".git") || parts[parts.length - 1] === ".DS_Store" || /\/plugins\/obsyncian(\/|$)/.test(path);
}

export class AdapterConfigStore implements ConfigStore {
  private readonly root: string;
  private readonly excludes: string[];

  constructor(
    private adapter: DataAdapter,
    configDir: string,
    // Absolute vault-relative prefixes to never sync: the plugin's own folder
    // (its data.json holds this device's apiToken/passphrase, and each device
    // has a distinct token), and the device-specific workspace layout files.
    excludes: string[]
  ) {
    this.root = normalizePath(configDir);
    this.excludes = excludes.map((p) => normalizePath(p));
  }

  owns(path: string): boolean {
    const p = normalizePath(path);
    if (p !== this.root && !p.startsWith(this.root + "/")) return false;
    return !this.isExcluded(p);
  }

  foreignConfig(path: string): boolean {
    const p = normalizePath(path);
    return p.startsWith(".") && p !== this.root && !p.startsWith(this.root + "/");
  }

  private isExcluded(p: string): boolean {
    return this.excludes.some((ex) => p === ex || p.startsWith(ex + "/"));
  }

  async list(): Promise<ConfigFile[]> {
    const out: ConfigFile[] = [];
    await this.walk(this.root, out);
    return out;
  }

  async listHidden(folder: string): Promise<ConfigFile[]> {
    const out: ConfigFile[] = [];
    await this.walk(normalizePath(folder), out, neverSyncedHidden);
    return out;
  }

  // Hidden folders at the top of this vault that can be picked for syncing.
  async findHidden(vaultRoot: string): Promise<string[]> {
    const { folders } = await this.adapter.list(vaultRoot);
    return folders
      .map((f) => f.replace(/^\/+/, ""))
      .filter((f) => f.startsWith(".") && hiddenFolderName(f, this.root) !== null)
      .sort();
  }

  private async walk(dir: string, out: ConfigFile[], skip: (path: string) => boolean = () => false): Promise<void> {
    if (!(await this.adapter.exists(dir))) return;
    const listing = await this.adapter.list(dir);
    for (const file of listing.files) {
      if (this.isExcluded(file) || skip(file)) continue;
      const st = await this.adapter.stat(file);
      if (st) out.push({ path: file, mtime: st.mtime, size: st.size });
    }
    for (const sub of listing.folders) {
      if (this.isExcluded(sub) || skip(sub)) continue;
      await this.walk(sub, out, skip);
    }
  }

  read(path: string): Promise<ArrayBuffer> {
    return this.adapter.readBinary(path);
  }

  async write(path: string, data: ArrayBuffer): Promise<void> {
    const p = normalizePath(path);
    await this.ensureParent(p);
    await this.adapter.writeBinary(p, data);
  }

  // Build every missing directory in the path, top-down. writeBinary throws
  // ("File name cannot contain …") if any parent is missing, and adapter.mkdir
  // isn't reliably recursive — so create one level at a time, like the vault's
  // ensureFolder. e.g. writing ".obsidian/plugins/dataview/main.js" creates
  // ".obsidian/plugins/dataview" (its ancestors already exist).
  private async ensureParent(path: string): Promise<void> {
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (!dir) return;
    const parts = dir.split("/");
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!(await this.adapter.exists(current))) {
        try {
          await this.adapter.mkdir(current);
        } catch {
          // raced with another create; fine
        }
      }
    }
  }

  async remove(path: string): Promise<void> {
    if (await this.adapter.exists(path)) await this.adapter.remove(path);
  }

  async stat(path: string): Promise<{ mtime: number; size: number } | null> {
    const st = await this.adapter.stat(path);
    return st ? { mtime: st.mtime, size: st.size } : null;
  }
}
