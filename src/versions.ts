import { type App, TFile, normalizePath } from "obsidian";
import { ApiError, type ApiClient, type FileVersion } from "./api";
import type { Codec } from "./codec";
import type { ConfigStore } from "./configstore";
import { FOLDERS_PATH } from "./folders";
import type { SyncState } from "./sync";
import { dirname, sha256Hex, stampedPath } from "./util";

export interface DeletedFile {
  path: string;
  version: FileVersion;
}

export interface VersionsHost {
  app: App;
  api: Pick<ApiClient, "fileVersions" | "deletedFiles" | "versionDownload" | "getBlob">;
  configStore: Pick<ConfigStore, "owns" | "foreignConfig">;
  vaultId(): string;
  state(): SyncState;
  codec(): Promise<Codec>;
  sync(): Promise<unknown>;
}

// Earlier versions and deleted files, as the server keeps them for 30 days.
// Everything is decrypted here. Restoring is writing a file: the next sync
// takes it to the other devices like any edit.
export class FileVersions {
  constructor(private host: VersionsHost) {}

  // Undefined for a file that isn't synced (yet).
  fileId(path: string): string | undefined {
    return Object.entries(this.host.state().files).find(([, e]) => e.path === path && !e.pathLost)?.[0];
  }

  of(fileId: string, before?: number): Promise<{ versions: FileVersion[]; has_more: boolean }> {
    return this.host.api.fileVersions(this.host.vaultId(), fileId, before);
  }

  // One page; `before` for the next one is the last id the server sent, which
  // may belong to a file left out here (settings, hidden folders).
  async deleted(before?: number): Promise<{ files: DeletedFile[]; before: number | undefined }> {
    const { versions, has_more } = await this.host.api.deletedFiles(this.host.vaultId(), before);
    const codec = await this.host.codec();
    const files: DeletedFile[] = [];
    for (const version of versions) {
      let path: string;
      try { path = normalizePath(await codec.decodePath(version.encrypted_path)); } catch { continue; }
      if (path === FOLDERS_PATH || this.host.configStore.owns(path) || this.host.configStore.foreignConfig(path)) continue;
      files.push({ path, version });
    }
    return { files, before: has_more ? versions[versions.length - 1].id : undefined };
  }

  async content(version: FileVersion): Promise<ArrayBuffer> {
    const { get_url } = await this.host.api.versionDownload(this.host.vaultId(), version.id);
    const bytes = await this.host.api.getBlob(get_url, version.size);
    if (version.ciphertext_hash && (await sha256Hex(bytes)) !== version.ciphertext_hash) {
      throw new ApiError(0, "damaged", "The file arrived damaged on the way. Try again.");
    }
    return (await this.host.codec()).decodeContent(bytes);
  }

  // Puts `bytes` in place of the file and returns where they went. What is
  // there now must first be on the server, so that this can be undone the same
  // way; when it can't get there, the version is saved next to the file.
  async restore(path: string, bytes: ArrayBuffer, version: FileVersion): Promise<string> {
    const { vault } = this.host.app;
    const file = vault.getAbstractFileByPath(path);
    if (!file) return this.create(path, bytes);
    if (!(file instanceof TFile)) return this.saveCopy(path, bytes, version);
    if (!(await this.isSynced(file))) await this.host.sync();
    if (!(await this.isSynced(file))) return this.saveCopy(path, bytes, version);
    await vault.modifyBinary(file, bytes);
    return path;
  }

  // Next to the original, under a name with the version's date.
  async saveCopy(path: string, bytes: ArrayBuffer, version: FileVersion): Promise<string> {
    const at = new Date(version.superseded_at);
    let copy = stampedPath(path, "version", at);
    for (let n = 2; this.host.app.vault.getAbstractFileByPath(copy); n++) copy = stampedPath(path, "version", at, n);
    return this.create(copy, bytes);
  }

  private async isSynced(file: TFile): Promise<boolean> {
    const id = this.fileId(file.path);
    const entry = id ? this.host.state().files[id] : undefined;
    return !!entry && entry.localHash === (await sha256Hex(await this.host.app.vault.readBinary(file)));
  }

  private async create(path: string, bytes: ArrayBuffer): Promise<string> {
    const { vault } = this.host.app;
    const parts = dirname(path).split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (!vault.getAbstractFileByPath(dir)) await vault.createFolder(dir);
    }
    await vault.createBinary(path, bytes);
    return path;
  }
}
