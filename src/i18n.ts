// The plugin's own interface in the language Obsidian is set to. The English
// text in the code is the key: t("Sync now") looks it up in src/locales and
// falls back to the English itself, for English and for any language there is
// no table for.
//
// ru.ts defines the keys; the other tables must have exactly the same ones,
// so a string added or reworded without its translations fails the build.
//
// Never translated: anything sent to the server (error reports, device names),
// the per-file error lines support reads, and names of files Syncian creates.
import { getLanguage } from "obsidian";
import { de } from "./locales/de";
import { fr } from "./locales/fr";
import { ru } from "./locales/ru";

export type Lang = "en" | "ru" | "de" | "fr";
export type AnyKey = keyof typeof ru;
// "{n} file|{n} files": the English singular and plural, split by a bar.
// The tables give as many forms as their language has.
export type PluralKey = Extract<AnyKey, `${string}{n}${string}|${string}{n}${string}`>;
export type Key = Exclude<AnyKey, PluralKey>;
type Vars = Record<string, string | number>;

const TABLES: Record<Exclude<Lang, "en">, Record<AnyKey, string>> = { ru, de, fr };

// Which form of a "one|few|many" entry each plural category takes.
const FORMS: Record<Lang, Partial<Record<Intl.LDMLPluralRule, number>>> = {
  en: { one: 0, other: 1 },
  de: { one: 0, other: 1 },
  fr: { one: 0, many: 1, other: 1 },
  ru: { one: 0, few: 1, many: 2, other: 1 },
};

let lang: Lang | null = null;

// Obsidian applies a language change only after a restart, so asking once is enough.
export function currentLang(): Lang {
  if (lang === null) {
    const code = getLanguage().toLowerCase().split("-")[0];
    lang = code in TABLES ? (code as Lang) : "en";
  }
  return lang;
}

// For tests; null asks Obsidian again.
export function setLang(value: Lang | null): void {
  lang = value;
}

function lookup(key: AnyKey): string {
  const l = currentLang();
  return l === "en" ? key : TABLES[l][key];
}

function fill(text: string, vars: Vars): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

export function t(key: Key, vars: Vars = {}): string {
  return fill(lookup(key), vars);
}

export function tn(key: PluralKey, n: number, vars: Vars = {}): string {
  const l = currentLang();
  const forms = lookup(key).split("|");
  const form = FORMS[l][new Intl.PluralRules(l).select(n)] ?? forms.length - 1;
  return fill(forms[form], { ...vars, n });
}

// For dates and numbers: the interface's language, or the system's own when
// the interface is in English (which many people keep on a non-English system).
export function uiLocale(): string | undefined {
  const l = currentLang();
  return l === "en" ? undefined : l;
}

// "1.5" as this language writes it.
export function localDecimal(fixed: string): string {
  return currentLang() === "en" ? fixed : fixed.replace(".", ",");
}

// Errors are thrown, and reported, in English, whether by the server or here.
// These are the ones a person can do something about, translated when shown.
const KNOWN_ERRORS = [
  "Invalid email address.",
  "Invalid or expired code.",
  "Too many requests; try again shortly.",
  "No response after {seconds}s ({request}) — is the server reachable?",
  "Your plan allows {n} synced vault(s).",
  "Your plan allows {n} published site(s).",
  "Type the vault's name to confirm the deletion.",
  "This vault is already being encrypted from another device.",
  "Wrong encryption passphrase for this vault.",
  "This vault is encrypted — enter its passphrase in Settings → Syncian.",
  "{n} file(s) didn't make it into the encrypted vault; try again.",
  "this vault isn't on your account any more.",
  "only the vault's owner can change its encryption.",
  "this vault is already being encrypted from another device.",
  "sync needs an active plan first.",
  "The server didn't confirm the publication.",
  "The file arrived damaged on the way. Try again.",
  "This code has expired or was already used. Make a new one on your other device.",
] as const satisfies readonly Key[];

export function errorText(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  if (currentLang() === "en") return message;
  for (const key of KNOWN_ERRORS) {
    const vars = matchTemplate(key, message);
    if (vars) return t(key, vars);
  }
  return message;
}

// The values of a template's {placeholders} in a message made from it.
function matchTemplate(template: string, message: string): Vars | null {
  const names: string[] = [];
  const pattern = template
    .replace(/[.*+?^$()|[\]\\]/g, "\\$&")
    .replace(/\{(\w+)\}/g, (_, name: string) => {
      names.push(name);
      return "(.+?)";
    });
  const match = new RegExp(`^${pattern}$`).exec(message);
  return match && Object.fromEntries(names.map((name, i) => [name, match[i + 1]]));
}
