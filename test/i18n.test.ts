import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../src/api";
import { problemReport, problemTitle } from "../src/diagnose";
import { errorText, setLang, t, tn } from "../src/i18n";
import { de } from "../src/locales/de";
import { fr } from "../src/locales/fr";
import { ru } from "../src/locales/ru";
import { planNotice } from "../src/settings";
import { formatBytes } from "../src/util";
import { notesText } from "../src/whatsnew";

afterEach(() => setLang(null));

const tables: Record<string, Record<string, string>> = { ru, de, fr };
const isPlural = (key: string) => /\{n\}.*\|.*\{n\}/.test(key);
const placeholders = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort();

describe("translation tables", () => {
  for (const [lang, table] of Object.entries(tables)) {
    it(`${lang}: every entry is filled in and keeps its placeholders`, () => {
      expect(Object.keys(table).sort()).toEqual(Object.keys(ru).sort());
      for (const [key, text] of Object.entries(table)) {
        expect(text.trim(), key).not.toBe("");
        const forms = isPlural(key) ? text.split("|") : [text];
        if (isPlural(key)) expect(forms.length, key).toBe(lang === "ru" ? 3 : 2);
        for (const form of forms) expect(placeholders(form), key).toEqual(placeholders(key));
      }
    });
  }

  it("has no entry the code no longer uses", () => {
    const dir = resolve(__dirname, "../src");
    const source = readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(resolve(dir, f), "utf8")).join("\n");
    const unused = Object.keys(ru).filter((key) => !source.includes(JSON.stringify(key)));
    expect(unused).toEqual([]);
  });
});

describe("t and tn", () => {
  it("gives the English itself in English", () => {
    expect(t("sync failed — {error}", { error: "boom" })).toBe("sync failed — boom");
    expect(tn("{n} file|{n} files", 1)).toBe("1 file");
    expect(tn("{n} file|{n} files", 0)).toBe("0 files");
  });

  it("picks the Russian form by number", () => {
    setLang("ru");
    const files = [1, 2, 5, 11, 21, 22, 112].map((n) => tn("{n} file|{n} files", n));
    expect(files).toEqual(["1 файл", "2 файла", "5 файлов", "11 файлов", "21 файл", "22 файла", "112 файлов"]);
  });

  it("follows French, where zero is singular and millions have a form of their own", () => {
    setLang("fr");
    expect([0, 1, 2, 1_000_000].map((n) => tn("{n} file|{n} files", n))).toEqual(["0 fichier", "1 fichier", "2 fichiers", "1000000 fichiers"]);
  });

  it("doesn't reinterpret braces inside a file name", () => {
    expect(t("conflict on {path} — saved a conflict copy.", { path: "{path} $& {n}.md" })).toBe("conflict on {path} $& {n}.md — saved a conflict copy.");
  });

  it("writes sizes and dates the local way", () => {
    expect(formatBytes(1536)).toBe("1.5 KB");
    setLang("ru");
    expect(formatBytes(1536)).toBe("1,5 КБ");
    expect(planNotice("2026-12-05T12:00:00Z", false)?.desc).toContain("декабря");
  });
});

describe("errorText", () => {
  it("translates what the server or the plugin says in English", () => {
    setLang("ru");
    expect(errorText(new ApiError(401, "invalid_code", "Invalid or expired code."))).toBe("Код неверный или устарел.");
    expect(errorText(new ApiError(0, "timeout", "No response after 10s (GET /v1/me) — is the server reachable?")))
      .toBe("Сервер не ответил за 10 с (GET /v1/me). Проверьте, доступен ли он.");
  });

  it("leaves an unknown error, and everything in English, as it is", () => {
    expect(errorText(new Error("Invalid or expired code."))).toBe("Invalid or expired code.");
    setLang("de");
    expect(errorText(new Error("EACCES: denied"))).toBe("EACCES: denied");
    expect(errorText("odd")).toBe("odd");
  });
});

describe("what stays in English, and what falls back to it", () => {
  it("keeps the support report in English", () => {
    setLang("ru");
    expect(problemTitle("too_large")).toBe("Больше допустимого размера файла на вашем тарифе");
    const report = problemReport([{ stage: "push", code: "too_large", traits: null, path: "a.mov" }], { version: "1", platform: "ios", configDir: ".obsidian" });
    expect(report).toContain("Over your plan's file size limit (too_large): 1");
  });

  it("shows release notes in English when they have no translation", () => {
    setLang("ru");
    expect(notesText({ version: "1", notes: "Hi", translations: { ru: "Привет" } })).toBe("Привет");
    expect(notesText({ version: "1", notes: "Hi", translations: { de: "Hallo" } })).toBe("Hi");
  });
});
