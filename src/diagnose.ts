// What a failed file looks like, worked out on the device, so that a report
// says why it failed without saying which file it was. File names never leave
// the device: only these traits and a code do.

import { t, type Key } from "./i18n";

export type ProblemCode =
  | "exists_hidden"   // "File already exists" for a file in a hidden (dot) folder
  | "exists_other"    // "File already exists", but Obsidian doesn't list the file
  | "missing_path"    // ENOENT: a folder or file path that can't be created
  | "missing_path_windows" // ENOENT on a name Windows can't hold (long, trailing dot, reserved)
  | "too_large"       // over the plan's per-file limit
  | "forbidden_name"  // characters Obsidian won't create
  | "windows_name"    // a name Windows can't hold (ends in a dot or space, reserved)
  | "case_clash"      // two files differing only in letter case
  | "checksum"        // arrived other than as uploaded
  | "unreadable_record" // a server record this device can't decode
  | "other";

export type Stage = "pull" | "push" | "apply" | "other";

export interface PathTraits {
  hidden: boolean;          // some folder or the file starts with a dot
  foreignConfig: boolean;   // a hidden top-level folder that is not this device's settings folder
  depth: number;            // folders above the file
  length: "short" | "long" | "very_long" | "over_limit"; // <100, <200, <260, >=260 characters
  trailingDotOrSpace: boolean;
  reservedName: boolean;    // CON, NUL, COM1… (Windows)
  forbiddenChars: boolean;  // \ : * ? " < > |
  ext: "md" | "image" | "pdf" | "audio_video" | "json" | "other" | "none";
}

export interface Problem {
  stage: Stage;
  code: ProblemCode;
  traits: PathTraits | null;
  // Local only: shown in the sidebar and in a report the person copies
  // themselves. Never sent to the server.
  path?: string;
  fileId?: string;
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "bmp"]);
const AV = new Set(["mp3", "m4a", "wav", "ogg", "flac", "mp4", "mov", "webm", "mkv"]);

export function pathTraits(path: string, foreignConfig = false): PathTraits {
  const parts = path.split("/").filter((p) => p.length);
  const name = parts.at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const n = path.length;
  return {
    hidden: parts.some((p) => p.startsWith(".")),
    foreignConfig,
    depth: Math.max(0, parts.length - 1),
    length: n >= 260 ? "over_limit" : n >= 200 ? "very_long" : n >= 100 ? "long" : "short",
    trailingDotOrSpace: parts.some((p) => /[. ]$/.test(p)),
    reservedName: parts.some((p) => RESERVED.test(p.replace(/\..*$/, ""))),
    forbiddenChars: /[\\:*?"<>|]/.test(path),
    ext: !ext ? "none" : ext === "md" ? "md" : ext === "pdf" ? "pdf" : ext === "json" ? "json" : IMAGE.has(ext) ? "image" : AV.has(ext) ? "audio_video" : "other",
  };
}

// The code for an error message, given what the file looks like.
export function classify(message: string, traits: PathTraits | null): ProblemCode {
  if (/file_too_large|exceeds the limit/i.test(message)) return "too_large";
  if (/checksum differs/i.test(message)) return "checksum";
  if (/File already exists/i.test(message)) return traits?.hidden ? "exists_hidden" : "exists_other";
  if (/ENOENT|no such file or directory/i.test(message)) {
    return traits && (traits.trailingDotOrSpace || traits.reservedName || traits.length === "over_limit")
      ? "missing_path_windows" : "missing_path";
  }
  if (/cannot contain|forbidden/i.test(message)) return "forbidden_name";
  return "other";
}

// English, as i18n keys. The support report keeps them in English.
const TEXT = {
  exists_hidden: {
    title: "Hidden folder",
    hint: "These files are in a hidden folder (a name starting with a dot), which Obsidian can't write. Usually another device's settings folder: safe to ignore.",
  },
  exists_other: {
    title: "Already exists, but Obsidian doesn't list it",
    hint: "The storage says the file is there while Obsidian doesn't list it. Look for the same name in different capital letters, or a second tool copying this folder.",
  },
  missing_path: {
    title: "Folder or path can't be created",
    hint: "Obsidian couldn't create the folder or file. Check the name and the path.",
  },
  missing_path_windows: {
    title: "Name or path Windows can't hold",
    hint: "The path is very long, a name ends in a dot or space, or it is a reserved name (CON, NUL, COM1…). Rename it on the device where it lives.",
  },
  too_large: {
    title: "Over your plan's file size limit",
    hint: "These files are larger than your plan allows per file, so they stay on this device. A larger plan raises the limit, up to 250 MB per file.",
  },
  forbidden_name: {
    title: "Name Obsidian won't create",
    hint: "The name has a character Obsidian forbids (\\ : * ? \" < > |). Rename it on the device where it lives.",
  },
  windows_name: {
    title: "Name Windows can't hold",
    hint: "A folder or file name ends with a dot or a space, or is a reserved Windows name (CON, NUL, COM1…). Windows can't create it, so this computer skips it. Rename it on the device where it lives, for example remove the final dot, and it will sync.",
  },
  case_clash: {
    title: "Two files differ only in capital letters",
    hint: "This device can hold just one of each pair. Keep one and delete or rename the other.",
  },
  checksum: {
    title: "Arrived damaged",
    hint: "The download didn't match what was uploaded (a Wi-Fi sign-in page or a filter, usually). It will be fetched again.",
  },
  unreadable_record: {
    title: "Unreadable record on the server",
    hint: "One record can't be decoded here. The rest of your sync is not affected.",
  },
  other: {
    title: "Other",
    hint: "See the error line for details.",
  },
} as const satisfies Record<ProblemCode, { title: Key; hint: Key }>;

export const problemTitle = (code: ProblemCode) => t(TEXT[code].title);
export const problemHint = (code: ProblemCode) => t(TEXT[code].hint);

// What goes to the server for the problems of one cycle: counts per kind of
// problem and the traits that tell them apart. No names, no ids.
export interface ProblemSummary {
  stage: Stage;
  code: ProblemCode;
  count: number;
  traits: PathTraits | null; // those of the first file of the kind
}

export function summarize(problems: Problem[]): ProblemSummary[] {
  const out = new Map<string, ProblemSummary>();
  for (const p of problems) {
    const key = `${p.stage}|${p.code}|${p.traits?.hidden ? 1 : 0}${p.traits?.foreignConfig ? 1 : 0}`;
    const seen = out.get(key);
    if (seen) seen.count++;
    else out.set(key, { stage: p.stage, code: p.code, count: 1, traits: p.traits });
  }
  return [...out.values()];
}

// A report a person can paste to support. Includes file names: only for what
// they copy and send themselves.
export function problemReport(problems: Problem[], context: { version: string; platform: string; configDir: string }): string {
  const lines = [`Syncian ${context.version} · ${context.platform} · settings folder ${context.configDir === ".obsidian" ? ".obsidian" : "custom (" + context.configDir + ")"}`];
  if (!problems.length) lines.push("No problems.");
  const byCode = new Map<ProblemCode, Problem[]>();
  for (const p of problems) byCode.set(p.code, [...(byCode.get(p.code) ?? []), p]);
  for (const [code, list] of byCode) {
    lines.push("", `${TEXT[code].title} (${code}): ${list.length}`);
    for (const p of list.slice(0, 20)) lines.push(`  ${p.path ?? "(no name)"}`);
    if (list.length > 20) lines.push(`  …and ${list.length - 20} more`);
  }
  return lines.join("\n");
}
