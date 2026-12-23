import { describe, expect, it } from "vitest";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

// Dragging a folder in Obsidian rewrites the links inside the notes that point
// into it, so a moved note is no longer byte for byte what was synced. It was
// then sent as a deletion plus a new file, and another device's edits to the
// old note brought the old path back next to the new one.
const note = (n: number, link: string, extra = "") =>
  `# Note ${n}\n\nSee [[${link}]] for details.\n\nFirst line of ${n}\nSecond line of ${n}\nThird line of ${n}\n${extra}`;

async function setup(count = 6) {
  const server = new FakeApi();
  const computer = makeClient(server);
  const phone = makeClient(server);
  for (let i = 1; i <= count; i++) computer.vault.write(`Docs/n${i}.md`, note(i, `Docs/n${(i % count) + 1}`));
  await computer.engine.sync();
  await phone.engine.sync();
  return { server, computer, phone, count };
}

// What the computer does: move the folder, links rewritten.
function reorganise(computer: ReturnType<typeof makeClient>, count: number) {
  for (let i = 1; i <= count; i++) {
    computer.vault._rename(`Docs/n${i}.md`, `Archive/Docs/n${i}.md`);
    computer.vault.write(`Archive/Docs/n${i}.md`, note(i, `Archive/Docs/n${(i % count) + 1}`));
  }
}

const live = (server: FakeApi) => [...server.entries.values()].filter((e) => !e.deleted).length;
const settle = async (...clients: ReturnType<typeof makeClient>[]) => {
  for (let i = 0; i < 3; i++) for (const c of clients) await c.engine.sync();
};

describe("notes moved and changed on one device while another edited them", () => {
  it("stay one note each, with the phone's edit merged into the moved copy", async () => {
    const { server, computer, phone, count } = await setup();
    reorganise(computer, count);
    phone.vault.write("Docs/n1.md", note(1, "Docs/n2", "Added on the phone\n"));
    phone.vault.write("Docs/n2.md", "Phone intro\n" + note(2, "Docs/n3"));

    await settle(computer, phone);

    for (const device of [computer, phone]) {
      expect(Object.keys(device.vault.snapshot()).filter((p) => p.startsWith("Docs/"))).toEqual([]);
      expect(Object.keys(device.vault.snapshot())).toHaveLength(count);
      expect(device.vault.read("Archive/Docs/n1.md")).toContain("Added on the phone");
      expect(device.vault.read("Archive/Docs/n1.md")).toContain("[[Archive/Docs/n2]]");
      expect(device.vault.read("Archive/Docs/n2.md")).toContain("Phone intro");
    }
    expect(live(server)).toBe(count);
  });

  it("do not come back at their old paths when the phone changed the same lines", async () => {
    const { server, computer, phone, count } = await setup();
    reorganise(computer, count);
    phone.vault.write("Docs/n1.md", note(1, "Docs/n1-renamed-on-phone"));

    await settle(computer, phone);

    for (const device of [computer, phone]) {
      expect(Object.keys(device.vault.snapshot()).filter((p) => p.startsWith("Docs/n1"))).toEqual([]);
      // One note per original, the clashing line kept in some form rather than dropped.
      expect(Object.keys(device.vault.snapshot()).filter((p) => p.startsWith("Archive/Docs/n1")).length).toBeGreaterThanOrEqual(1);
    }
    expect(live(server)).toBeLessThanOrEqual(count + 1); // at most the one conflict copy
    expect(computer.vault.snapshot()).toEqual(phone.vault.snapshot());
  });

  it("are not mistaken for unrelated new notes", async () => {
    const { computer, phone } = await setup();
    computer.vault._rename("Docs/n1.md", "Elsewhere/Quarterly plan.md");
    computer.vault.write("Elsewhere/Quarterly plan.md", "Totally\ndifferent\ntext\nabout\nsomething\nelse\n");
    await settle(computer, phone);

    // Nothing shares enough: old gone, new created, as before.
    expect(phone.vault.read("Docs/n1.md")).toBeNull();
    expect(phone.vault.read("Elsewhere/Quarterly plan.md")).toContain("Totally");
  });

  it("keep the file's history: the move is one change to one file", async () => {
    const { server, computer, count } = await setup();
    const idsBefore = [...server.entries.keys()].sort();
    reorganise(computer, count);
    await computer.engine.sync();
    expect([...server.entries.keys()].sort()).toEqual(idsBefore);
    expect([...server.entries.values()].every((e) => e.version >= 2 && !e.deleted)).toBe(true);
  });

  it("leave tiny notes with different names alone", async () => {
    const { computer, phone } = await setup();
    computer.vault.write("Tiny.md", "x\ny\n");
    await settle(computer, phone);
    computer.vault._rename("Tiny.md", "Other tiny.md");
    computer.vault.write("Other tiny.md", "x\ny\nz\n");
    await settle(computer, phone);
    expect(phone.vault.read("Tiny.md")).toBeNull();
    expect(phone.vault.read("Other tiny.md")).toBe("x\ny\nz\n");
  });
});
