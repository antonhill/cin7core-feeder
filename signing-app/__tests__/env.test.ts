import { describe, expect, it } from "vitest";
import { readEnv, readRegion } from "../lib/env";

const base = { ESIGN_TOOLBOX_ORIGIN: "https://toolbox.example.test", ESIGN_SIGNING_APP_KEY_ID: "k1", ESIGN_SIGNING_APP_KEY: Buffer.alloc(32, 1).toString("base64url"), ESIGN_DOCUSEAL_REGION: "com" };

describe("readEnv", () => {
  it("reads the three required values; the bypass is optional", () => {
    expect(readEnv(base)).toMatchObject({ region: "com", toolboxOrigin: "https://toolbox.example.test", keyId: "k1", toolboxBypass: null });
    expect(readEnv({ ...base, ESIGN_TOOLBOX_BYPASS: "a".repeat(32) })?.toolboxBypass).toBe("a".repeat(32));
  });
  it.each([
    ["an http origin", { ESIGN_TOOLBOX_ORIGIN: "http://toolbox.example.test" }],
    ["an origin with a path", { ESIGN_TOOLBOX_ORIGIN: "https://toolbox.example.test/x" }],
    ["a short key", { ESIGN_SIGNING_APP_KEY: Buffer.alloc(31).toString("base64url") }],
    ["a bad key id", { ESIGN_SIGNING_APP_KEY_ID: "k 1" }],
    ["a malformed bypass secret", { ESIGN_TOOLBOX_BYPASS: "short" }],
    ["no region", { ESIGN_DOCUSEAL_REGION: undefined }],
    ["an empty region", { ESIGN_DOCUSEAL_REGION: "" }],
    ["an unknown region", { ESIGN_DOCUSEAL_REGION: "us" }],
    ["a region with the wrong case", { ESIGN_DOCUSEAL_REGION: "EU" }],
    ["a region given as a host", { ESIGN_DOCUSEAL_REGION: "docuseal.eu" }],
  ])("fails closed on %s", (_l, over) => {
    expect(readEnv({ ...base, ...over })).toBeNull();
  });
});

describe("readRegion (explicit region selection)", () => {
  it("accepts exactly com or eu", () => {
    expect(readRegion({ ESIGN_DOCUSEAL_REGION: "com" })).toBe("com");
    expect(readRegion({ ESIGN_DOCUSEAL_REGION: "eu" })).toBe("eu");
    expect(readEnv({ ...base, ESIGN_DOCUSEAL_REGION: "eu" })?.region).toBe("eu");
  });
  it.each([undefined, "", " eu", "EU", "us", "docuseal.eu", "com,eu"])("fails closed on %j", (v) => {
    expect(readRegion({ ESIGN_DOCUSEAL_REGION: v })).toBeNull();
  });
});
