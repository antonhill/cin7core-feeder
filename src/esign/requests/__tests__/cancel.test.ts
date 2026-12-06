import { describe, expect, it } from "vitest";
import type { EnvelopeSnapshot, SigningProvider } from "@/esign/provider";
import { ProviderError } from "@/esign/provider";
import type { LifecycleRequest } from "@/esign/lifecycle/apply";
import { cancelMessage, cancelRequest, type CancelDeps } from "@/esign/requests/cancel";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const RID = "22222222-2222-4222-8222-222222222222";

function req(state: string, over: Partial<LifecycleRequest> = {}): LifecycleRequest {
  return {
    id: RID, orgId: ORG, state, instanceId: "i", saleId: "s", commercialSha256: "c".repeat(64), originalPdfSha256: "o".repeat(64),
    providerMode: "test", provider: "docuseal", envelopeId: "env-1", signerId: "sig-1", requiredVerification: "email_otp",
    lateCompletionFlag: false, completedAt: null, expiresAt: new Date(Date.now() + 86400000), ...over,
  };
}

function snap(over: Partial<EnvelopeSnapshot> = {}): EnvelopeSnapshot {
  return {
    ref: { provider: "docuseal", envelopeId: "env-1", signerId: "sig-1" }, status: "pending", archived: false, externalId: RID,
    metadata: { org_id: ORG, request_id: RID }, createdAt: "2026-12-04T00:00:00Z", completedAt: null, expiresAt: null,
    completionSource: "unknown", events: [], ...over,
  };
}

function harness(opts: { row?: LifecycleRequest | null; snapshot?: EnvelopeSnapshot | Error; snapshots?: (EnvelopeSnapshot | Error)[]; casWins?: boolean; archiveFails?: boolean; revokeThrows?: boolean; reloadRow?: LifecycleRequest } = {}) {
  const log: string[] = [];
  let loads = 0;
  let reads = 0;
  const deps: CancelDeps = {
    load: async (orgId, id) => {
      log.push(`load:${orgId}:${id}`);
      loads++;
      const r = loads > 1 && opts.reloadRow ? opts.reloadRow : opts.row === undefined ? req("sent") : opts.row;
      return r && r.orgId === orgId && r.id === id ? r : null; // org-scoped like the real query
    },
    provider: {
      id: "docuseal",
      getEnvelope: async () => {
        log.push("read");
        const s = opts.snapshots ? opts.snapshots[Math.min(reads++, opts.snapshots.length - 1)] : (opts.snapshot ?? snap());
        if (s instanceof Error) throw s;
        return s;
      },
      archiveEnvelope: async () => {
        log.push("archive");
        if (opts.archiveFails) throw new ProviderError("ambiguous", "timeout");
      },
    } as unknown as SigningProvider,
    apply: async () => {
      log.push("apply");
      return { result: "unchanged", reason: "x" };
    },
    transition: async (orgId, id, from, to) => {
      log.push(`cas:${from}->${to}`);
      return opts.casWins ?? true;
    },
    revokeTokens: async () => {
      log.push("revoke");
      if (opts.revokeThrows) throw new Error("db down");
      return 1;
    },
    log: (e) => void log.push(`log:${e}`),
  };
  return { deps, log };
}

const input = { orgId: ORG, requestId: RID, actorUserId: "u1" };

describe("cancelRequest", () => {
  it.each([["sent"], ["viewed"]])("cancels %s: re-read, CAS to archived, revoke links, archive at the provider, in that order", async (state) => {
    const h = harness({ row: req(state) });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "cancelled", providerArchived: true });
    expect(h.log.filter((l) => !l.startsWith("log:") && !l.startsWith("load"))).toEqual(["read", `cas:${state}->archived`, "revoke", "read", "archive", "read"]);
  });

  it("#315: a signature that lands between the last read and the archive is caught by the post-archive read and handed to the engine (late flag + evidence copy)", async () => {
    const h = harness({ snapshots: [snap(), snap(), snap({ status: "completed", archived: true, completedAt: "2026-12-04T10:00:00Z" })] });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "cancelled", providerArchived: true });
    const steps = h.log.filter((l) => !l.startsWith("load"));
    expect(steps.slice(steps.indexOf("archive"))).toEqual(["archive", "read", "log:cancel_completed_during_archive", "apply", "log:cancelled"]);
  });

  it("review S1: a repeat cancel of an already-archived envelope that shows a completion hands it to the engine (evidence copy)", async () => {
    const h = harness({ row: req("archived"), snapshot: snap({ status: "completed", archived: true, completedAt: "2026-12-04T10:00:00Z" }) });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "already_cancelled", providerArchived: true });
    expect(h.log).toContain("log:cancel_completed_during_archive");
    expect(h.log).toContain("apply");
    expect(h.log).not.toContain("archive");
  });

  it("#315: a failed post-archive read does not undo the cancel (the completion webhook still runs the engine)", async () => {
    const h = harness({ snapshots: [snap(), snap(), new ProviderError("ambiguous", "timeout")] });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "cancelled", providerArchived: true });
    expect(h.log).toContain("log:cancel_post_archive_read_failed");
    expect(h.log).not.toContain("apply");
  });

  it("another org's request (or an unknown id) is not_found and touches nothing", async () => {
    const h = harness({ row: req("sent", { orgId: OTHER }) });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "refused", reason: "not_found" });
    expect(h.log).toEqual([`load:${ORG}:${RID}`]);
  });

  it.each([["claimed"], ["create_unconfirmed"], ["completed_pending_recheck"]])("refuses %s (a signature or envelope may exist) without any provider call", async (state) => {
    const h = harness({ row: req(state) });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "refused", reason: "in_flight" });
    expect(h.log.some((l) => ["read", "archive", "revoke"].includes(l) || l.startsWith("cas"))).toBe(false);
  });

  it.each([["accepted"], ["declined"], ["expired"], ["superseded"], ["rejected_api_completion"], ["send_failed"], ["needs_review"]])("terminal %s never changes", async (state) => {
    const h = harness({ row: req(state) });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "refused", reason: "finished" });
    expect(h.log.some((l) => l.startsWith("cas") || l === "archive")).toBe(false);
  });

  it.each([
    ["completed", snap({ status: "completed" })],
    ["declined", snap({ status: "declined" })],
    ["archived flag", snap({ archived: true })],
    ["foreign tenancy", snap({ metadata: { org_id: OTHER, request_id: RID } })],
    ["external id mismatch", snap({ externalId: "33333333-3333-4333-8333-333333333333" })],
  ])("provider shows %s: nothing is cancelled; the lifecycle engine applies the provider state", async (_n, s) => {
    const h = harness({ snapshot: s });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "refused", reason: "status_changed" });
    expect(h.log).toContain("apply");
    expect(h.log.some((l) => l.startsWith("cas") || l === "archive" || l === "revoke")).toBe(false);
  });

  it("a failed provider read refuses (never cancels blind)", async () => {
    const h = harness({ snapshot: new ProviderError("ambiguous", "timeout") });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "refused", reason: "provider_unreachable" });
    expect(h.log.some((l) => l.startsWith("cas"))).toBe(false);
  });

  it("a lost compare-and-set (webhook moved it first) revokes and archives nothing", async () => {
    const h = harness({ casWins: false });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "refused", reason: "status_changed" });
    expect(h.log).not.toContain("revoke");
    expect(h.log).not.toContain("archive");
  });

  it("a failed provider archive still leaves the request cancelled with links revoked", async () => {
    const h = harness({ archiveFails: true });
    const o = await cancelRequest(h.deps, input);
    expect(o).toEqual({ status: "cancelled", providerArchived: false });
    expect(h.log).toContain("revoke");
    expect(cancelMessage(o).message).toMatch(/could not be archived/);
  });

  it("repeating a cancel is idempotent: re-revokes and retries the archive, no CAS", async () => {
    const h = harness({ row: req("archived") });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "already_cancelled", providerArchived: true });
    expect(h.log).toContain("revoke");
    expect(h.log.some((l) => l.startsWith("cas"))).toBe(false);
    expect(h.log.filter((l) => !l.startsWith("log:") && !l.startsWith("load"))).toEqual(["revoke", "read", "archive", "read"]);
  });

  it("review 1: a signature between the first read and the CAS is never archived away; the engine flags it", async () => {
    const h = harness({ snapshots: [snap(), snap({ status: "completed" })] });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "cancelled", providerArchived: false });
    expect(h.log).toContain("apply");
    expect(h.log).not.toContain("archive");
  });

  it("review 1: a repeat cancel never archives a late-signed envelope", async () => {
    const flagged = harness({ row: req("archived", { lateCompletionFlag: true }) });
    expect(await cancelRequest(flagged.deps, input)).toEqual({ status: "already_cancelled", providerArchived: false });
    expect(flagged.log).not.toContain("archive");
    const signed = harness({ row: req("archived"), snapshot: snap({ status: "completed" }) });
    expect(await cancelRequest(signed.deps, input)).toEqual({ status: "already_cancelled", providerArchived: false });
    expect(signed.log).not.toContain("archive");
    expect(signed.log).toContain("apply");
  });

  it("review 2: a failed token revocation still attempts the provider archive", async () => {
    const h = harness({ revokeThrows: true });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "cancelled", providerArchived: true });
    expect(h.log).toContain("archive");
  });

  it("review 3: losing the CAS to a concurrent cancel reports already_cancelled", async () => {
    const h = harness({ casWins: false, reloadRow: req("archived") });
    expect(await cancelRequest(h.deps, input)).toEqual({ status: "already_cancelled", providerArchived: true });
  });

  it("log fields carry ids and outcomes only", async () => {
    const fields: Record<string, string>[] = [];
    const h = harness();
    h.deps.log = (_e, f) => void fields.push(f);
    await cancelRequest(h.deps, input);
    expect(JSON.stringify(fields)).not.toMatch(/@|env-1|sig-1/);
  });

  it("every outcome has a fixed message", () => {
    for (const reason of ["not_found", "in_flight", "finished", "status_changed", "provider_unreachable"] as const) {
      expect(cancelMessage({ status: "refused", reason }).ok).toBe(false);
    }
  });
});
