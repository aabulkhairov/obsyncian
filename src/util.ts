import { localDecimal, t } from "./i18n";

export function base64Encode(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64Decode(encoded: string): ArrayBuffer {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// "Notes/Idea.md" -> "Notes/Idea (conflict 2026-07-02 1130).md"
export function conflictPath(path: string, now: Date = new Date()): string {
  return stampedPath(path, "conflict", now);
}

// "note.md" -> "note (conflict 2027-01-02 1420).md", and " 2" before the
// bracket closes for a second one of the same minute.
export function stampedPath(path: string, word: string, now: Date, nth = 1): string {
  const stamp =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}${pad(now.getMinutes())}`;
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1);
  const dir = path.slice(0, slash + 1);
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  // Storage takes names of up to 255 bytes: 127 Cyrillic letters, and the
  // stamp needs 27 of them.
  const suffix = ` (${word} ${stamp}${nth > 1 ? ` ${nth}` : ""})${ext}`;
  const room = 255 - new TextEncoder().encode(suffix).length;
  let kept = base;
  while (kept && new TextEncoder().encode(kept).length > room) kept = [...kept].slice(0, -1).join("");
  return `${dir}${kept.trimEnd()}${suffix}`;
}

export function dirname(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

// Obsidian refuses to create files whose names contain these characters
// (its own API validation, all platforms). Files like that can still exist
// in a vault — created via Finder/Explorer — and sync UP fine from where
// they live, but no other device can ever write them.
export function hasForbiddenNameChars(path: string): boolean {
  return /[\\:*?"<>|]/.test(path);
}

// The same path with the forbidden characters taken out of the file name, for
// a file this device is about to create next to one it could only inherit.
export function creatableName(path: string): string {
  const slash = path.lastIndexOf("/");
  return path.slice(0, slash + 1) + path.slice(slash + 1).replace(/[\\:*?"<>|]/g, "_");
}

// Windows cannot hold a name that ends in a dot or a space (it silently drops
// the character, and the folder or file can then no longer be opened), nor the
// device names CON, PRN, AUX, NUL, COM1–9, LPT1–9, with or without an
// extension. Android, Linux and macOS allow all of these, so a file made there
// can arrive on a Windows computer under a name it cannot create.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export function windowsUnsafeName(path: string): boolean {
  return path.split("/").some((segment) =>
    segment.length > 0 && (/[. ]$/.test(segment) || WINDOWS_RESERVED.test(segment.replace(/\..*$/, "")))
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${t("B")}`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${localDecimal(value.toFixed(1))} ${t(units[i])}`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

// A last pass over anything about to leave in an error report. A path can sit
// inside the error's own text, as the file system words it ("ENOENT: …, open
// 'C:\Users\name\…'"), with the account name and file names in it. Removes a
// quoted string that looks like a path or file name, and an unquoted absolute
// path to the end of its line (names hold spaces). The server does the same.
// No regex lookbehind: older iOS can't parse it, and the plugin wouldn't load.
const QUOTED = /(^|[^\p{L}\p{N}])(['"])(.+?)\2(?![\p{L}\p{N}])/gu;
const LOOKS_LIKE_FILE = /[/\\]|\.[A-Za-z0-9]{1,8}$/;
const ABSOLUTE_PATH = /(?:\b[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|storage|var|private|data|Volumes|mnt|media)\/).*/;

export function redactPaths(message: string): string {
  return message
    .split("\n")
    .map((line) =>
      line
        .replace(QUOTED, (whole: string, before: string, quote: string, inner: string) =>
          LOOKS_LIKE_FILE.test(inner) ? `${before}${quote}<file>${quote}` : whole
        )
        .replace(ABSOLUTE_PATH, "<file>")
    )
    .join("\n");
}
