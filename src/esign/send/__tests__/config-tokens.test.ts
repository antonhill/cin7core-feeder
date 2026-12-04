import { describe, expect, it } from "vitest";
import { readEsignConfig } from "@/esign/send/config";
import { hashSigningToken, newSigningToken, signingLink } from "@/esign/send/tokens";

describe("readEsignConfig", () => {
  it("is off and refuses-by-default with an empty environment", () => {
    const c = readEsignConfig({});
    expect(c).toMatchObject({ enabled: false, deployEnv: "unknown", sandboxInstanceId: null, sandboxAttestation: null, signingAppOrigin: null, requestTtlDays: 7 });
    expect(c.recipientAllowlist.size).toBe(0);
  });

  it("only 'true' enables", () => {
    expect(readEsignConfig({ ESIGN_ENABLED: "1" }).enabled).toBe(false);
    expect(readEsignConfig({ ESIGN_ENABLED: "TRUE" }).enabled).toBe(false);
    expect(readEsignConfig({ ESIGN_ENABLED: "true" }).enabled).toBe(true);
  });

  it("accepts only a bare https origin for the signing app", () => {
    expect(readEsignConfig({ ESIGN_SIGNING_APP_ORIGIN: "https://sign.example.test" }).signingAppOrigin).toBe("https://sign.example.test");
    for (const bad of ["http://sign.example.test", "https://sign.example.test/path", "https://u:p@sign.example.test", "https://sign.example.test/?x=1", "javascript:alert(1)", "not a url"]) {
      expect(readEsignConfig({ ESIGN_SIGNING_APP_ORIGIN: bad }).signingAppOrigin).toBeNull();
    }
  });

  it("normalises the allow-list and drops malformed entries; bounds the TTL", () => {
    const c = readEsignConfig({ ESIGN_RECIPIENT_ALLOWLIST: " A@B.CO ,bad, c@d.za,", ESIGN_REQUEST_TTL_DAYS: "45" });
    expect([...c.recipientAllowlist]).toEqual(["a@b.co", "c@d.za"]);
    expect(c.requestTtlDays).toBe(7);
    expect(readEsignConfig({ ESIGN_REQUEST_TTL_DAYS: "3" }).requestTtlDays).toBe(3);
  });
});

describe("signing tokens", () => {
  it("are 32 random bytes in base64url, stored only as a SHA-256 hex digest", () => {
    const t = newSigningToken();
    expect(Buffer.from(t.token, "base64url")).toHaveLength(32);
    expect(t.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(t.sha256).toBe(hashSigningToken(t.token));
    expect(t.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(newSigningToken().token).not.toBe(t.token);
  });

  it("builds the link on the signing-app origin under /s/", () => {
    expect(signingLink("https://sign.example.test", "abc_-1")).toBe("https://sign.example.test/s/abc_-1");
  });
});

describe("owner attestation format", () => {
  it("needs a dated reference of at least 12 characters", () => {
    expect(readEsignConfig({ ESIGN_SANDBOX_ATTESTATION: "x" }).sandboxAttestation).toBeNull();
    expect(readEsignConfig({ ESIGN_SANDBOX_ATTESTATION: "owner says ok" }).sandboxAttestation).toBeNull();
    expect(readEsignConfig({ ESIGN_SANDBOX_ATTESTATION: "owner-attestation-2026-12-03" }).sandboxAttestation).toBe("owner-attestation-2026-12-03");
  });
});
