import { describe, expect, it } from "vitest";
import { redactPaths } from "../src/util";

describe("redactPaths", () => {
  it("removes paths the file system puts inside an error's own text", () => {
    expect(redactPaths("push <file>: Error: ENOENT: no such file or directory, open 'C:\\Users\\Someone\\Vault\\Course Notes\\README.md'"))
      .toBe("push <file>: Error: ENOENT: no such file or directory, open '<file>'");
    expect(redactPaths("Error: EPERM, rename '/Users/someone/Vault/Bob's diary.md' -> '/Users/someone/Vault/b.md'"))
      .toBe("Error: EPERM, rename '<file>' -> '<file>'");
    expect(redactPaths('Error: "Secret plan.md" already exists')).toBe('Error: "<file>" already exists');
    expect(redactPaths("Error: cannot read /storage/emulated/0/My Vault/a b.md")).toBe("Error: cannot read <file>");
    expect(redactPaths("Error: D:\\Notes\\x.md is locked\nnext line")).toBe("Error: <file>\nnext line");
  });

  it("leaves the technical parts alone", () => {
    for (const line of [
      "Error: No response after 10s (GET /v1/vaults/72/changes) — is the server reachable?",
      "1 sync attempt(s) in the last day couldn't reach rus.obsyncian.com. Last: no connection",
      "pull abc: can't stat it back, won't retry",
      "global code@capacitor://localhost:1:28",
      "Error: the field 'invalid_type' is not allowed",
    ]) expect(redactPaths(line)).toBe(line);
  });
});
