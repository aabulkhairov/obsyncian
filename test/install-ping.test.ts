import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api";

afterEach(() => vi.unstubAllGlobals());

describe("install ping", () => {
  it("posts only the anonymous fields, without a login token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    });
    const api = new ApiClient(() => "https://obsyncian.com", () => "secret-token");

    await api.reportInstall({ install_id: "K3QZ", version: "1.0.48", platform: "mobile", lang: "ru" });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://obsyncian.com/v1/installs");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ install_id: "K3QZ", version: "1.0.48", platform: "mobile", lang: "ru" });
    expect(JSON.stringify(calls[0].init.headers)).not.toContain("secret-token");
  });
});
