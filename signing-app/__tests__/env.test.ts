import { describe, expect, it } from "vitest";
import { readEnv } from "../lib/env";

const base = { ESIGN_TOOLBOX_ORIGIN: "https://toolbox.example.test", ESIGN_SIGNING_APP_KEY_ID: "k1", ESIGN_SIGNING_APP_KEY: Buffer.alloc(32, 1).toString("base64url") };

describe("readEnv", () => {
  it("reads the three required values; the bypass is optional", () => {
    expect(readEnv(base)).toMatchObject({ toolboxOrigin: "https://toolbox.example.test", keyId: "k1", toolboxBypass: null });
    expect(readEnv({ ...base, ESIGN_TOOLBOX_BYPASS: "a".repeat(32) })?.toolboxBypass).toBe("a".repeat(32));
  });
  it.each([
    ["an http origin", { ESIGN_TOOLBOX_ORIGIN: "http://toolbox.example.test" }],
    ["an origin with a path", { ESIGN_TOOLBOX_ORIGIN: "https://toolbox.example.test/x" }],
    ["a short key", { ESIGN_SIGNING_APP_KEY: Buffer.alloc(31).toString("base64url") }],
    ["a bad key id", { ESIGN_SIGNING_APP_KEY_ID: "k 1" }],
    ["a malformed bypass secret", { ESIGN_TOOLBOX_BYPASS: "short" }],
  ])("fails closed on %s", (_l, over) => {
    expect(readEnv({ ...base, ...over })).toBeNull();
  });
});
