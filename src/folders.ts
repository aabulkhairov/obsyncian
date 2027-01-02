// The server only knows files, so a folder without any would exist on one
// device alone. The devices therefore share one small file listing them,
// encrypted and synced like a note: FOLDERS_PATH. It sits in a hidden folder,
// which plugins from before this (1.0.53 and newer) skip without a word.
//
// Listed are only folders that were empty when a device looked, and they stay
// listed until somebody deletes the folder itself. So "Inbox" keeps existing
// everywhere while its notes come and go, and a folder that was never empty
// needs no entry: its files speak for it.
export const FOLDERS_DIR = ".syncian";
export const FOLDERS_PATH = `${FOLDERS_DIR}/folders.json`;

// From this protocol on a device understands the list. Written only while
// every active device on the account does.
export const PROTOCOL_FOLDERS = 3;

export interface FolderState {
  // The list on the server, as last read or written. No fileId: none yet.
  fileId?: string;
  version: number;
  listed: string[];
  // Listed folders that have been on this device. One of these missing from
  // the disk was deleted here; one that never was just hasn't arrived.
  here: string[];
  // The feed is still being read for a list made before this device knew
  // to look; until that's done nobody can say there is none.
  searching?: boolean;
  // The list can't be read (made by a newer plugin, or damaged): folders are
  // left alone until there's one that can.
  unreadable?: boolean;
}

// The same folder whatever the letter case and Unicode form of its name.
export const folderKey = (path: string): string => path.normalize("NFC").toLowerCase();

export function encodeFolders(folders: string[]): ArrayBuffer {
  const byKey = new Map(folders.map((f) => [folderKey(f), f.normalize("NFC")]));
  const sorted = [...byKey.values()].sort((a, b) => (a < b ? -1 : 1));
  return new TextEncoder().encode(JSON.stringify({ v: 1, folders: sorted })).buffer as ArrayBuffer;
}

// Null when it isn't a list this version understands. Never an empty list
// instead: that would read as "all of them were deleted".
export function decodeFolders(bytes: ArrayBuffer): string[] | null {
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes)) as { v?: unknown; folders?: unknown };
    if (data.v !== 1 || !Array.isArray(data.folders)) return null;
    return data.folders.filter((f): f is string => typeof f === "string" && isPlainFolder(f));
  } catch {
    return null;
  }
}

// A path inside the vault, with nothing hidden on the way.
function isPlainFolder(path: string): boolean {
  return path.split("/").every((part) => part !== "" && !part.startsWith("."));
}

// What the list should become, given what this device has on disk. `present`
// maps the key of every folder here to its path, `empty` holds those without
// any synced file or subfolder.
export function nextFolders(state: FolderState, present: Map<string, string>, empty: string[], keepMissing: boolean): string[] {
  const listed = new Set(state.listed.map(folderKey));
  const gone = new Set(keepMissing ? [] : state.here.map(folderKey).filter((k) => listed.has(k) && !present.has(k)));
  const before = new Map(state.here.map((f) => [folderKey(f), f]));
  const kept = state.listed.filter((f) => !gone.has(folderKey(f))).map((f) => {
    // Renamed here in letter case only.
    const now = present.get(folderKey(f)), was = before.get(folderKey(f));
    return now !== undefined && was !== undefined && now !== was ? now : f;
  });
  return [...kept, ...empty.filter((f) => !listed.has(folderKey(f)))];
}
