import { describe, expect, it } from "vitest";
import { linkOnServer } from "../src/api";

describe("linkOnServer", () => {
  it("points a site link at the mirror in use", () => {
    expect(linkOnServer("https://obsyncian.com/p/kms", "https://ru.obsyncian.com")).toBe("https://ru.obsyncian.com/p/kms");
    expect(linkOnServer("https://obsyncian.com/p/kms", "https://rus.obsyncian.com/")).toBe("https://rus.obsyncian.com/p/kms");
  });
  it("leaves the link alone on the main server and for other hosts", () => {
    expect(linkOnServer("https://obsyncian.com/p/kms", "https://obsyncian.com")).toBe("https://obsyncian.com/p/kms");
    expect(linkOnServer("https://obsyncian.com/p/kms", "https://sync.example.org")).toBe("https://obsyncian.com/p/kms");
    expect(linkOnServer("https://docs.mysite.org/x", "https://ru.obsyncian.com")).toBe("https://docs.mysite.org/x");
    expect(linkOnServer("not a url", "https://ru.obsyncian.com")).toBe("not a url");
  });
});
