import { beforeEach, describe, expect, it, vi } from "vitest";
import { REQUIRED_CAPABILITIES } from "@/esign/provider";

const calls: string[] = [];
const state = { providerThrows: false, attachments: [] as Array<Record<string, string | undefined>> };

vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => { throw new Error("tests pass a db"); } }));
vi.mock("@/cin7/load-credentials", () => ({
  loadCin7Credentials: async (_db: unknown, orgId: string, instanceId: string) => {
    calls.push(`creds:${orgId}:${instanceId}`);
    return { accountId: "a", applicationKey: "k", baseUrl: "https://inventory.dearsystems.com/ExternalApi/v2" };
  },
}));
vi.mock("@/cin7/sales", () => ({
  fetchSaleDetail: async (_c: unknown, saleId: string) => {
    calls.push(`sale:${saleId}`);
    return { ID: saleId };
  },
}));
vi.mock("@/cin7/sale-attachments", () => ({
  fetchSaleAttachments: async () => {
    calls.push("attachments");
    return state.attachments;
  },
  isPdfAttachment: (a: { ContentType?: string }) => /pdf/i.test(a.ContentType ?? ""),
  downloadSaleAttachment: async (url: string) => {
    calls.push(`download:${new URL(url).hostname}`);
    return { bytes: new Uint8Array([37, 80, 68, 70]), contentType: "application/pdf", host: "x" };
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => ({ ok: true }) }));
vi.mock("@/esign/registry", () => ({
  createSigningProvider: () => {
    if (state.providerThrows) throw new Error("DocuSeal is not configured");
    return {
      id: "docuseal",
      capabilities: Object.fromEntries(REQUIRED_CAPABILITIES.map((k) => [k, true])),
      detectTestModeMarkers: async () => ({ result: "test_markers_present", heuristic: true, signals: [] }),
      createEnvelope: async () => {
        calls.push("create");
        throw new Error("not in this test");
      },
    };
  },
}));
// The quote checks are PR2's, tested there: here they BLOCK so the test stops before any claim.
vi.mock("@/esign/quote/validate", () => ({ validateQuote: () => ({ verdict: "BLOCKED", checks: [{ name: "quote_status", status: "FAIL", reason: "X" }], snapshot: null }) }));

import { buildSendDeps, instanceBelongsToOrg, reconcileForOrg, sendForOrg } from "@/esign/send/server";
import type { ParsedSendForm } from "@/esign/send/form";

const ORG = "11111111-1111-4111-8111-111111111111";
const INST = "22222222-2222-4222-8222-222222222222";
const OTHER_INST = "99999999-9999-4999-8999-999999999999";
const SALE = "33333333-3333-4333-8333-333333333333";
const current = { userId: "u1", orgId: ORG, email: null };
const ENV = {
  ESIGN_ENABLED: "true",
  VERCEL_ENV: "preview",
  ESIGN_SANDBOX_CIN7_INSTANCE_ID: INST,
  ESIGN_RECIPIENT_ALLOWLIST: "testing@sparkconsulting.co.za",
  ESIGN_SANDBOX_ATTESTATION: "owner-attestation-2026-12-04",
  ESIGN_SIGNING_APP_ORIGIN: "https://sign.example.test",
  ESIGN_PROVIDER_MODE: "test",
};

/** cin7_instances rows the fake db knows: [org, instance, active]. */
function fakeDb(rows: Array<[string, string, boolean]>) {
  return {
    from: (t: string) => {
      const f: Record<string, unknown> = {};
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => ((f[c] = v), q),
        maybeSingle: async () => {
          calls.push(`select:${t}`);
          const hit = rows.find(([o, i, a]) => o === f.org_id && i === f.id && a === f.active);
          return { data: hit ? { id: hit[1] } : null, error: null };
        },
      };
      return q;
    },
  } as never;
}

const form = (over: Partial<ParsedSendForm> = {}): ParsedSendForm => ({
  instanceId: INST,
  saleId: SALE,
  recipient: { email: "testing@sparkconsulting.co.za", name: null, source: "manual" },
  pdf: { source: "cin7_attachment", attachmentId: null },
  ...over,
});

describe("e-sign server wiring", () => {
  beforeEach(() => {
    calls.length = 0;
    state.providerThrows = false;
    state.attachments = [];
  });

  it("instanceBelongsToOrg: only an active instance of this org", async () => {
    const db = fakeDb([[ORG, INST, true], ["other-org", OTHER_INST, true]]);
    expect(await instanceBelongsToOrg(db, ORG, INST)).toBe(true);
    expect(await instanceBelongsToOrg(db, ORG, OTHER_INST)).toBe(false);
    expect(await instanceBelongsToOrg(fakeDb([[ORG, INST, false]]), ORG, INST)).toBe(false);
  });

  it("another org's instance is refused before credentials, Cin7 or the provider are touched", async () => {
    const out = await sendForOrg(current, form({ instanceId: OTHER_INST }), ENV, fakeDb([["other-org", OTHER_INST, true]]));
    expect(out).toEqual({ status: "refused", stage: "guard", codes: ["INSTANCE_NOT_IN_ORG"] });
    expect(calls).toEqual(["select:cin7_instances"]);
  });

  it("an org's own non-sandbox instance is refused by the guards before any credential is decrypted", async () => {
    const out = await sendForOrg(current, form({ instanceId: OTHER_INST }), ENV, fakeDb([[ORG, OTHER_INST, true]]));
    expect(out).toMatchObject({ status: "refused", stage: "guard", codes: ["NOT_SANDBOX_INSTANCE"] });
    expect(calls.some((c) => c.startsWith("creds:"))).toBe(false);
  });

  it("an unconfigured provider is a generic guard refusal", async () => {
    state.providerThrows = true;
    expect(await sendForOrg(current, form(), ENV, fakeDb([[ORG, INST, true]]))).toEqual({ status: "refused", stage: "guard", codes: ["PROVIDER_NOT_CONFIGURED"] });
    expect(await reconcileForOrg(current, "44444444-4444-4444-8444-444444444444", ENV, fakeDb([]))).toEqual({ status: "refused", stage: "guard", codes: ["PROVIDER_NOT_CONFIGURED"] });
  });

  it("the sandbox instance: credentials by (org, instance), a fresh GET /sale, and no create when the quote is blocked", async () => {
    const out = await sendForOrg(current, form(), ENV, fakeDb([[ORG, INST, true]]));
    expect(out).toMatchObject({ status: "refused", stage: "quote" });
    expect(calls).toEqual(["select:cin7_instances", `creds:${ORG}:${INST}`, `sale:${SALE}`]);
  });

  it("provider mode is 'test' only when ESIGN_PROVIDER_MODE=test; anything else is live and refused", async () => {
    expect(buildSendDeps(fakeDb([]), ORG, ENV).providerMode).toBe("test");
    expect(buildSendDeps(fakeDb([]), ORG, { ...ENV, ESIGN_PROVIDER_MODE: "TEST" }).providerMode).toBe("live");
    const out = await sendForOrg(current, form(), { ...ENV, ESIGN_PROVIDER_MODE: undefined }, fakeDb([[ORG, INST, true]]));
    expect(out).toEqual({ status: "refused", stage: "guard", codes: ["PROVIDER_MODE_NOT_TEST"] });
  });

  it("Cin7 adapters: credentials loaded once; every attachment row kept (so PDF ambiguity counts all); downloads via PR2's checked downloader", async () => {
    state.attachments = [
      { ID: "a1", ContentType: "application/pdf", DownloadUrl: "https://inventory.dearsystems.com/a1" },
      { ID: "a2", ContentType: "image/png", DownloadUrl: "https://inventory.dearsystems.com/a2" },
      { ContentType: "application/pdf", DownloadUrl: "https://inventory.dearsystems.com/none" },
      { ID: "a3", ContentType: "application/pdf" },
    ];
    const deps = buildSendDeps(fakeDb([]), ORG, ENV);
    await deps.cin7.getSale(INST, SALE);
    expect(await deps.cin7.listAttachments(INST, SALE)).toEqual([
      { id: "a1", isPdf: true, downloadUrl: "https://inventory.dearsystems.com/a1" },
      { id: "a2", isPdf: false, downloadUrl: "https://inventory.dearsystems.com/a2" },
      { id: "", isPdf: true, downloadUrl: "https://inventory.dearsystems.com/none" },
      { id: "a3", isPdf: true, downloadUrl: "" },
    ]);
    expect(await deps.cin7.download("https://inventory.dearsystems.com/a1")).toEqual(new Uint8Array([37, 80, 68, 70]));
    expect(calls.filter((c) => c.startsWith("creds:"))).toHaveLength(1);
    expect(calls).toContain("download:inventory.dearsystems.com");
  });

  it("an upload over the cap is refused without reading its bytes", async () => {
    let read = false;
    const file = { size: 8 * 1024 * 1024 + 1, arrayBuffer: async () => ((read = true), new ArrayBuffer(1)) } as unknown as File;
    const out = await sendForOrg(current, form({ pdf: { source: "upload", file, reason: "missing" } }), ENV, fakeDb([[ORG, INST, true]]));
    expect(out).toEqual({ status: "refused", stage: "pdf", codes: ["UPLOAD_TOO_LARGE"] });
    expect(read).toBe(false);
  });
});
