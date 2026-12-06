import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api";
import {
  INSTALL_ID_RE,
  TELEGRAM_CODE_RE,
  clampSyncInterval,
  createVaultErrorMessage,
  deviceLabel,
  newInstallId,
  parseExcludes,
  planNotice,
  plansUrl,
} from "../src/settings";

describe("plan notice", () => {
  it("shows the trial's end while it runs, and nothing on a paid plan", () => {
    const notice = planNotice("2026-12-05T19:31:37Z", false, "en-US");
    expect(notice?.name).toBe("Free trial");
    expect(notice?.desc).toContain("December");
    expect(planNotice(null, false)).toBeNull();
    expect(planNotice("not a date", false)).toBeNull();
  });

  it("says sync is paused once the server refuses it, trial or not", () => {
    expect(planNotice(null, true)?.name).toBe("Sync is paused");
    expect(planNotice("2026-12-05T19:31:37Z", true)?.name).toBe("Sync is paused");
  });

  it("links the account page on whichever server is configured", () => {
    expect(plansUrl("https://obsyncian.com")).toBe("https://obsyncian.com/account#upgrade");
    expect(plansUrl("http://localhost:3000/")).toBe("http://localhost:3000/account#upgrade");
  });
});

describe("TELEGRAM_CODE_RE", () => {
  // The whole point: these are the values that used to be pasted into the
  // email flow's "Login code" box, where they turned into a 400 about a
  // missing email param.
  it("matches the codes the bot issues", () => {
    for (const code of ["K3-482910", "1Q-123456", "A-000000", "ZZZZZZ-999999", "1q-123456"]) {
      expect(TELEGRAM_CODE_RE.test(code)).toBe(true);
    }
  });

  it("leaves a bare email code alone", () => {
    for (const code of ["123456", "", "12345", "1234567"]) {
      expect(TELEGRAM_CODE_RE.test(code)).toBe(false);
    }
  });

  it("rejects near-misses rather than hijacking the email flow", () => {
    for (const code of ["K3-48291", "K3-4829100", "-123456", "K3_482910", "K3-12345a", "K3-123456-7"]) {
      expect(TELEGRAM_CODE_RE.test(code)).toBe(false);
    }
  });
});

describe("clampSyncInterval", () => {
  it("clamps to the supported range and rounds", () => {
    expect(clampSyncInterval(5)).toBe(15);
    expect(clampSyncInterval(10_000)).toBe(3600);
    expect(clampSyncInterval(42.4)).toBe(42);
  });

  it("falls back to the default when given a non-number", () => {
    expect(clampSyncInterval(Number.NaN)).toBe(300);
  });
});

describe("parseExcludes", () => {
  it("splits on newlines and commas, trimming blanks", () => {
    expect(parseExcludes(" a, b\n\n c ,")).toEqual(["a", "b", "c"]);
    expect(parseExcludes("")).toEqual([]);
  });
});

describe("createVaultErrorMessage", () => {
  it("points a vault-limit refusal at the existing-vault picker", () => {
    const msg = createVaultErrorMessage(
      new ApiError(403, "vault_limit_reached", "Your plan allows 3 synced vault(s).")
    );
    expect(msg).toContain("Sync a vault you already have");
    expect(msg).not.toContain("Error:");
  });

  it("passes any other error through", () => {
    expect(createVaultErrorMessage(new Error("boom"))).toBe("Syncian: Error: boom");
  });
});

describe("device naming", () => {
  it("keeps two installs with the same vault folder name apart", () => {
    const a = deviceLabel(false, "Lime Event", newInstallId());
    let b = deviceLabel(false, "Lime Event", newInstallId());
    // 36^4 ids: retry the rare collision rather than flake.
    while (b === a) b = deviceLabel(false, "Lime Event", newInstallId());
    expect(a).not.toBe(b);
    expect(a).toMatch(/^Desktop · Lime Event · [0-9A-Z]{4}$/);
  });

  it("generates ids the stored-id check accepts", () => {
    for (let i = 0; i < 50; i++) expect(INSTALL_ID_RE.test(newInstallId())).toBe(true);
  });

  it("labels mobile installs", () => {
    expect(deviceLabel(true, "Notes", "7KQ2")).toBe("Mobile · Notes · 7KQ2");
  });
});
