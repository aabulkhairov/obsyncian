import { describe, expect, it } from "vitest";
import { FakeApi } from "./fake-api";
import { MAX_FILE_SIZE } from "../src/sync";
import { makeClient } from "./helpers";
import { classify, pathTraits, problemReport, summarize } from "../src/diagnose";

describe("what a file looks like", () => {
  it("describes the path without naming it", () => {
    const t = pathTraits(".obsidian_mob/plugins/x/main.js", true);
    expect(t).toMatchObject({ hidden: true, foreignConfig: true, depth: 3, length: "short", ext: "other" });
    expect(pathTraits("Notes/CON.md")).toMatchObject({ reservedName: true, ext: "md" });
    expect(pathTraits("a/b./c.md")).toMatchObject({ trailingDotOrSpace: true });
    expect(pathTraits("a".repeat(270) + ".md").length).toBe("over_limit");
    expect(pathTraits("x:y.png")).toMatchObject({ forbiddenChars: true, ext: "image" });
  });

  it("names the cause of an error from its text and the file", () => {
    expect(classify("pull x: Error: File already exists.", pathTraits(".obsidian_mob/a.json"))).toBe("exists_hidden");
    expect(classify("pull x: Error: File already exists.", pathTraits("Note.md"))).toBe("exists_other");
    expect(classify("Error: ENOENT: no such file or directory, open '<file>'", pathTraits("a/b./c.md"))).toBe("missing_path_windows");
    expect(classify("ENOENT: no such file", pathTraits("a/b.md"))).toBe("missing_path");
    expect(classify("skipped (file_too_large): <file>", null)).toBe("too_large");
    expect(classify("download x: … (checksum differs)", null)).toBe("checksum");
  });

  it("sends counts and traits, never a name", () => {
    const problems = [
      { stage: "apply" as const, code: "exists_hidden" as const, traits: pathTraits(".obsidian_mob/a.json", true), path: ".obsidian_mob/a.json" },
      { stage: "apply" as const, code: "exists_hidden" as const, traits: pathTraits(".obsidian_mob/b.json", true), path: ".obsidian_mob/b.json" },
    ];
    const summary = summarize(problems);
    expect(summary).toHaveLength(1);
    expect(summary[0].count).toBe(2);
    expect(JSON.stringify(summary)).not.toContain("obsidian_mob");
    expect(problemReport(problems, { version: "1.0.54", platform: "Win32", configDir: ".obsidian" })).toContain(".obsidian_mob/a.json");
  });
});

describe("what stays unsynced", () => {
  it("is still listed on cycles where its retry isn't due", async () => {
    const server = new FakeApi();
    const a = makeClient(server);
    const b = makeClient(server);
    a.vault.write("Note.md", "hello");
    await a.engine.sync();
    b.vault.createBinary = async () => { throw new Error("File already exists."); };

    const first = await b.engine.sync();
    expect(first?.problems.map((p) => [p.stage, p.code])).toEqual([["apply", "exists_other"]]);
    for (let i = 0; i < 3; i++) await b.engine.sync();

    const later = await b.engine.sync();
    expect(later?.problems).toEqual([]); // nothing was retried this cycle…
    expect(b.engine.problems().map((p) => [p.code, p.path])).toEqual([["exists_other", "Note.md"]]); // …but it is still listed
  });

  it("lists a file over the plan limit until it changes", async () => {
    const server = new FakeApi();
    server.maxUploadSize = 5;
    const a = makeClient(server);
    a.vault.write("Big.md", "0123456789");
    await a.engine.sync();
    await a.engine.sync();
    expect(a.engine.problems().map((p) => [p.code, p.path])).toEqual([["too_large", "Big.md"]]);
  });

  it("lists a file no plan allows without reading it, and lets go once it shrinks", async () => {
    const server = new FakeApi();
    const a = makeClient(server);
    const stored = () => a.vault.getFiles().find((f) => f.path === "Film.mov")!;
    a.vault.write("Film.mov", "x");
    const read = a.vault.readBinary.bind(a.vault);
    const list = a.vault.getFiles.bind(a.vault);
    let size = MAX_FILE_SIZE + 1;
    const reads: string[] = [];
    a.vault.readBinary = async (f) => { reads.push(f.path); return read(f); };
    a.vault.getFiles = () => list().map((f) => Object.assign(f, { stat: { ...f.stat, size } }));
    expect(stored().stat.size).toBe(size);

    const report = await a.engine.sync();
    expect(report?.errors).toEqual([]);
    expect(reads).toEqual([]);
    expect(a.engine.problems().map((p) => [p.code, p.path])).toEqual([["too_large", "Film.mov"]]);

    size = MAX_FILE_SIZE; // as large as the largest plan allows
    expect((await a.engine.sync())?.pushed).toBe(1);
    expect(a.engine.problems()).toEqual([]);
  });
});
