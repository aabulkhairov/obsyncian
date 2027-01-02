import { describe, expect, it } from "vitest";
import { connectUrl, isLinkToken, qrPath } from "../src/devicelink";

const token = "a1B2".repeat(8);

describe("connecting a device by a code", () => {
  it("keeps the token after the #, on the server this device uses", () => {
    expect(connectUrl("https://ru.obsyncian.com/", token, "ru")).toBe(`https://ru.obsyncian.com/connect?lang=ru#${token}`);
    expect(new URL(connectUrl("https://obsyncian.com", token, "de")).search).toBe("?lang=en");
  });

  it("takes nothing but a whole token", () => {
    expect(isLinkToken(token)).toBe(true);
    for (const bad of [undefined, "", token.slice(1), `${token}x`, `${token.slice(1)}/`]) expect(isLinkToken(bad)).toBe(false);
  });

  it("draws a code with an empty border", () => {
    const { size, d } = qrPath("https://obsyncian.com/connect");
    const at = [...d.matchAll(/M(\d+) (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(Math.min(...at.flat())).toBe(4);
    expect(Math.max(...at.flat())).toBe(size - 5);
  });
});
