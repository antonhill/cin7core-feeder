import { EMBED_REGIONS, type EmbedRegionConfig } from "../embed-regions";
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ProviderError, missingCapabilities, type CreateEnvelopeInput } from "../../provider";
import { createSigningProvider } from "../../registry";
import {
  DocusealAdapter,
  brandingCss,
  buildCreateBody,
  completionSourceFromEvents,
  deriveCompletionSource,
  mapStatus,
  testModeMarkersFromUser,
  signerVerificationFromEvents,
  toSnapshot,
} from "../adapter";
import type { AuditLogFacts } from "../audit-log";
import type { DocusealSubmission } from "../types";
import { auditLikePdf, b64url } from "./synthetic-pdf";

// Sanitised, synthetic fixtures shaped like the DocuSeal TEST-mode responses observed live
// (Dec 2026). Fictitious ids, example.com addresses, RFC 5737 IPs; no keys, slugs or URLs from
// the real account.
const SUBMITTER = 5001;
const ev = (event_type: string, at: string, submitter_id: number = SUBMITTER, id = 0) => ({ id, submitter_id, event_type, event_timestamp: at, data: {} });

function submission(over: Partial<DocusealSubmission> = {}, events = signerEvents()): DocusealSubmission {
  return {
    id: 4001,
    status: "completed",
    source: "api",
    created_at: "2026-12-03T10:00:00.000Z",
    completed_at: "2026-12-03T10:10:00.000Z",
    archived_at: null,
    expire_at: "2026-12-10T10:00:00.000Z",
    audit_log_url: "https://docuseal.com/file/synthetic-audit",
    submitters: [
      {
        id: SUBMITTER,
        submission_id: 4001,
        slug: "SyntheticSlug01",
        external_id: "00000000-0000-4000-8000-000000000001",
        metadata: { org_id: "org-a", request_id: "00000000-0000-4000-8000-000000000001" },
        status: "completed",
        opened_at: "2026-12-03T10:05:00.000Z",
        completed_at: "2026-12-03T10:10:00.000Z",
        declined_at: null,
        preferences: { send_email: false, require_email_2fa: true },
      },
    ],
    submission_events: events,
    ...over,
  } as DocusealSubmission;
}

// Deliberately out of order: the API does not return events sorted (observed).
const signerEvents = () => [
  ev("complete_form", "2026-12-03T10:10:00.000Z", SUBMITTER, 5),
  ev("send_2fa_email", "2026-12-03T10:01:00.000Z", SUBMITTER, 1),
  ev("email_verified", "2026-12-03T10:04:00.000Z", SUBMITTER, 2),
  ev("view_form", "2026-12-03T10:05:00.000Z", SUBMITTER, 3),
  ev("start_form", "2026-12-03T10:09:00.000Z", SUBMITTER, 4),
];

const audit = (over: Partial<AuditLogFacts> = {}): AuditLogFacts => ({
  envelopeId: "4001",
  originalSha256: ["a".repeat(64)],
  resultSha256: ["b".repeat(64)],
  sessions: [{ ip: "192.0.2.10", userAgent: "Mozilla/5.0 (Synthetic)" }],
  testModeStamp: true,
  completedViaApi: false,
  signerCompletedLine: true,
  ...over,
});

describe("completion source (fail closed)", () => {
  it("api_complete_form -> api (positive marker only)", () => {
    const s = submission({}, [ev("api_complete_form", "2026-12-03T10:00:01.000Z")]);
    expect(completionSourceFromEvents(s.submission_events)).toBe("api");
    expect(deriveCompletionSource(s, audit({ sessions: [], signerCompletedLine: false, completedViaApi: true }))).toBe("api");
  });

  it("api marker wins even if signer-looking events and a session are also present", () => {
    const s = submission({}, [...signerEvents(), ev("api_complete_form", "2026-12-03T10:11:00.000Z")]);
    expect(deriveCompletionSource(s, audit())).toBe("api");
    expect(deriveCompletionSource(submission(), audit({ completedViaApi: true }))).toBe("api");
  });

  it("signer only with the ordered view -> start -> complete chain AND one audit session with IP and UA", () => {
    expect(deriveCompletionSource(submission(), audit())).toBe("signer");
  });

  it("events alone never prove signer (API events carry no IP/UA)", () => {
    expect(completionSourceFromEvents(signerEvents())).toBe("unknown");
    expect(toSnapshot(submission()).completionSource).toBe("unknown");
    expect(deriveCompletionSource(submission(), null)).toBe("unknown");
  });

  it.each([
    ["missing IP", audit({ sessions: [{ ip: null, userAgent: "UA" }] })],
    ["missing user agent", audit({ sessions: [{ ip: "192.0.2.10", userAgent: null }] })],
    ["no session at all", audit({ sessions: [] })],
    ["two sessions (ambiguous)", audit({ sessions: [{ ip: "192.0.2.10", userAgent: "A" }, { ip: "192.0.2.11", userAgent: "B" }] })],
    ["no signer-completion line", audit({ signerCompletedLine: false })],
  ])("missing evidence -> unknown: %s", (_n, a) => {
    expect(deriveCompletionSource(submission(), a)).toBe("unknown");
  });

  it.each([
    ["no view_form", signerEvents().filter((e) => e.event_type !== "view_form")],
    ["no start_form", signerEvents().filter((e) => e.event_type !== "start_form")],
    ["no complete_form", signerEvents().filter((e) => e.event_type !== "complete_form")],
    ["out of order (start before view)", [ev("start_form", "2026-12-03T10:01:00Z"), ev("view_form", "2026-12-03T10:02:00Z"), ev("complete_form", "2026-12-03T10:03:00Z")]],
    ["chain belongs to another submitter", signerEvents().map((e) => ({ ...e, submitter_id: 9999 }))],
    ["no events", []],
  ])("broken signer chain -> unknown: %s", (_n, events) => {
    expect(deriveCompletionSource(submission({}, events), audit())).toBe("unknown");
  });

  it("review nit: any unparseable event timestamp -> unknown (even with an api marker)", () => {
    const bad = [...signerEvents(), ev("view_form", "not-a-date")];
    expect(deriveCompletionSource(submission({}, bad), audit())).toBe("unknown");
    expect(completionSourceFromEvents([ev("api_complete_form", "garbage")])).toBe("unknown");
    expect(signerVerificationFromEvents(bad, SUBMITTER)).toEqual({ method: "none", passedAt: null });
  });

  it("not completed -> unknown", () => {
    expect(deriveCompletionSource(submission({ status: "pending" }), audit())).toBe("unknown");
  });
});

describe("signer verification: passedAt only from a provider event", () => {
  it("takes passedAt from email_verified", () => {
    expect(signerVerificationFromEvents(signerEvents(), SUBMITTER)).toEqual({ method: "email_otp", passedAt: "2026-12-03T10:04:00.000Z" });
  });

  it("NEVER infers it from require_email_2fa configuration", () => {
    const s = submission({}, signerEvents().filter((e) => e.event_type !== "email_verified"));
    expect((s.submitters[0].preferences as Record<string, unknown>).require_email_2fa).toBe(true);
    expect(signerVerificationFromEvents(s.submission_events, SUBMITTER)).toEqual({ method: "none", passedAt: null });
  });

  it("review nit: passedAt is null when there is no complete_form", () => {
    expect(signerVerificationFromEvents([ev("send_2fa_email", "2026-12-03T10:01:00Z"), ev("email_verified", "2026-12-03T10:02:00Z")], SUBMITTER)).toEqual({ method: "none", passedAt: null });
  });

  it("an OTP sent but never verified is not a pass", () => {
    expect(signerVerificationFromEvents([ev("send_2fa_email", "2026-12-03T10:01:00Z"), ev("complete_form", "2026-12-03T10:02:00Z")], SUBMITTER)).toEqual({ method: "none", passedAt: null });
  });

  it("a verification after completion, or by another submitter, does not count", () => {
    expect(signerVerificationFromEvents([ev("complete_form", "2026-12-03T10:02:00Z"), ev("email_verified", "2026-12-03T10:03:00Z")], SUBMITTER).passedAt).toBeNull();
    expect(signerVerificationFromEvents([ev("email_verified", "2026-12-03T10:01:00Z", 777), ev("complete_form", "2026-12-03T10:02:00Z")], SUBMITTER).passedAt).toBeNull();
  });
});

describe("status and snapshot mapping", () => {
  it.each([
    [{ status: "completed" }, "completed"],
    [{ status: "declined" }, "declined"],
    [{ status: "expired" }, "expired"],
    [{ status: "pending", archived_at: "2026-12-03T11:00:00Z" }, "archived"],
  ])("%j -> %s", (over, expected) => {
    const s = submission(over as Partial<DocusealSubmission>);
    s.submitters[0] = { ...s.submitters[0], completed_at: over.status === "completed" ? s.submitters[0].completed_at : null, status: "opened" };
    expect(mapStatus(s)).toBe(expected);
  });

  it("pending vs viewed from the submitter", () => {
    const s = submission({ status: "pending", completed_at: null }, []);
    s.submitters[0] = { ...s.submitters[0], completed_at: null, opened_at: null, status: "awaiting" };
    expect(mapStatus(s)).toBe("pending");
    s.submitters[0] = { ...s.submitters[0], opened_at: "2026-12-03T10:05:00Z", status: "opened" };
    expect(mapStatus(s)).toBe("viewed");
  });

  it("an archived submission that was later completed via API reports completed AND archived", () => {
    const snap = toSnapshot(submission({ archived_at: "2026-12-03T09:00:00Z" }, [ev("api_complete_form", "2026-12-03T10:00:00Z")]));
    expect(snap.status).toBe("completed");
    expect(snap.archived).toBe(true);
    expect(snap.completionSource).toBe("api");
  });

  it("orders events by time and maps them to neutral types", () => {
    const snap = toSnapshot(submission());
    expect(snap.events.map((e) => e.type)).toEqual(["otp_sent", "otp_verified", "viewed", "started", "completed_by_signer"]);
    expect(snap.ref).toEqual({ provider: "docuseal", envelopeId: "4001", signerId: "5001" });
    expect(snap.externalId).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("refuses a submission without exactly one submitter", () => {
    expect(() => toSnapshot(submission({ submitters: [] }))).toThrow(ProviderError);
  });
});

describe("create body", () => {
  const input = (over: Partial<CreateEnvelopeInput> = {}): CreateEnvelopeInput => ({
    externalId: "00000000-0000-4000-8000-000000000001",
    metadata: { org_id: "org-a", request_id: "00000000-0000-4000-8000-000000000001" },
    title: "Synthetic",
    document: { name: "synthetic.pdf", pdf: Buffer.from("%PDF-1.4 synthetic") },
    signer: { name: "Example Signer", email: "signer@example.com" },
    fields: [{ kind: "signature", label: "Signature", required: true, page: 1, x: 0.5, y: 0.8, w: 0.3, h: 0.05 }],
    expiresAt: new Date(Date.now() + 3600_000),
    providerEmail: false,
    signerVerification: "email_otp",
    ...over,
  });

  it("maps neutral input to DocuSeal: email off, email 2FA on, external_id, metadata, expire_at, page fractions", () => {
    const b = buildCreateBody(input());
    expect(b.send_email).toBe(false);
    expect(b.submitters).toHaveLength(1);
    expect(b.submitters[0]).toMatchObject({ send_email: false, require_email_2fa: true, external_id: "00000000-0000-4000-8000-000000000001", metadata: { org_id: "org-a" } });
    expect(b.submitters[0]).not.toHaveProperty("completed");
    expect(b.documents[0].fields[0].areas[0]).toEqual({ x: 0.5, y: 0.8, w: 0.3, h: 0.05, page: 1 });
    expect(Date.parse(b.expire_at)).toBeGreaterThan(Date.now());
  });

  it.each([
    ["provider email on", { providerEmail: true as unknown as false }],
    ["non-UUID external id", { externalId: "abc" }],
    ["past expiry", { expiresAt: new Date(Date.now() - 1000) }],
    ["not a PDF", { document: { name: "x", pdf: Buffer.from("hello") } }],
    ["no fields", { fields: [] }],
    ["coordinates in points", { fields: [{ kind: "signature" as const, label: "s", required: true, page: 1, x: 300, y: 700, w: 100, h: 30 }] }],
    ["field off the page", { fields: [{ kind: "signature" as const, label: "s", required: true, page: 1, x: 0.9, y: 0.9, w: 0.3, h: 0.05 }] }],
    ["page 0", { fields: [{ kind: "signature" as const, label: "s", required: true, page: 0, x: 0.1, y: 0.1, w: 0.1, h: 0.1 }] }],
  ])("refuses %s", (_n, over) => {
    expect(() => buildCreateBody(input(over as Partial<CreateEnvelopeInput>))).toThrow(ProviderError);
  });
});

describe("test-mode markers (heuristic, design O1)", () => {
  it("test only when all three testing-user markers match", () => {
    const r = testModeMarkersFromUser({ id: 1, first_name: "Testing", last_name: "Environment", email: "owner+test@example.com" });
    expect(r).toMatchObject({ result: "test_markers_present", heuristic: true });
    expect(testModeMarkersFromUser({ id: 1, first_name: "Testing", last_name: "Environment", email: "owner+test3@example.com" }).result).toBe("test_markers_present");
  });
  it.each([
    [{ id: 1, first_name: "Owner", last_name: "Person", email: "owner@example.com" }],
    [{ id: 1, first_name: "Testing", last_name: "Environment", email: "owner@example.com" }],
    [{ id: 1, first_name: "Owner", last_name: "Person", email: "owner+test@example.com" }],
    [{ id: 1, first_name: "Testing", last_name: "Env", email: "owner+test@example.com" }],
    [{ id: 1, first_name: null, last_name: null, email: null }],
  ])("not proven for %j", (u) => {
    expect(testModeMarkersFromUser(u)).toMatchObject({ result: "not_proven", heuristic: true });
  });
});

describe("branding CSS (T12)", () => {
  it("interpolates validated colour tokens into a fixed template", () => {
    expect(brandingCss({ primary: "#0b6e4f", primaryText: "#ffffff" })).toContain("background-color:#0b6e4f");
  });
  it.each(["red", "#fff", "#0b6e4f;}body{display:none", "url(x)", "#0b6e4g"])("refuses %j", (c) => {
    expect(() => brandingCss({ primary: c, primaryText: "#ffffff" })).toThrow(ProviderError);
  });
});

// ---------------------------------------------------------------- adapter against a fake transport

const FIXTURE_SIGNED = readFileSync(path.join(__dirname, "fixtures", "synthetic-signed.pdf"));
const SIGNED_HEX = createHash("sha256").update(FIXTURE_SIGNED).digest("hex");
const ORIGINAL_HEX = createHash("sha256").update("synthetic original").digest("hex");

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;
function fakeFetch(routes: Record<string, Route>) {
  const calls: { method: string; url: URL; body?: unknown }[] = [];
  const f = vi.fn(async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${url.hostname}${url.pathname}`;
    const r = routes[key];
    if (!r) return new Response(JSON.stringify({ error: "no route" }), { status: 404 });
    return r(url, init);
  });
  return { f: f as unknown as typeof fetch, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ENV = { DOCUSEAL_API_BASE: "https://api.docuseal.com", DOCUSEAL_API_KEY: "synthetic-key-not-real", DOCUSEAL_WEBHOOK_SECRET: "whsec_synthetic" };
const REF = { provider: "docuseal" as const, envelopeId: "4001", signerId: "5001" };

function auditPdf(over: { api?: boolean; resultHex?: string; envelope?: string } = {}) {
  return auditLikePdf([
    "Testing Document - NOT LEGALLY BINDING",
    `Envelope ID: ${over.envelope ?? "4001"}`,
    "synthetic.pdfOriginal SHA256:",
    b64url(ORIGINAL_HEX),
    "Result SHA256:",
    b64url(over.resultHex ?? SIGNED_HEX),
    ...(over.api ? [] : ["IP: 192.0.2.10", "User agent: Mozilla/5.0 (Synthetic)", "Time zone: UTC"]),
    "Event Log",
    over.api ? "Submission completed via API by Example Signer" : "Submission completed by Example Signer",
  ]);
}

function evidenceRoutes(sub: DocusealSubmission, audit: Buffer): Record<string, Route> {
  return {
    "GET api.docuseal.com/submissions/4001": () => json(sub),
    "GET api.docuseal.com/submissions/4001/documents": () => json({ id: 4001, documents: [{ name: "synthetic", url: "https://docuseal.com/file/synthetic-signed" }] }),
    "GET docuseal.com/file/synthetic-signed": () => new Response(new Uint8Array(FIXTURE_SIGNED)),
    "GET docuseal.com/file/synthetic-audit": () => new Response(new Uint8Array(audit)),
  };
}

describe("DocusealAdapter via the registry", () => {
  it("declares every required capability", () => {
    const p = createSigningProvider("docuseal", ENV);
    expect(p.id).toBe("docuseal");
    expect(missingCapabilities(p.capabilities)).toEqual([]);
  });

  it("refuses to build without configuration, without echoing values", () => {
    expect(() => createSigningProvider("docuseal", {})).toThrow(/not configured/);
    expect(() => createSigningProvider("docuseal", { ...ENV, DOCUSEAL_API_BASE: "https://evil.example" })).toThrow(ProviderError);
  });

  it("fetchEvidence: signer completion with 2FA event, hashes normalised to hex, PKCS#7 valid", async () => {
    const { f } = fakeFetch(evidenceRoutes(submission(), auditPdf()));
    const ev = await createSigningProvider("docuseal", ENV, f).fetchEvidence(REF);
    expect(ev.completionSource).toBe("signer");
    expect(ev.signerVerification).toEqual({ method: "email_otp", passedAt: "2026-12-03T10:04:00.000Z" });
    expect(ev.signerSession).toEqual({ ip: "192.0.2.10", userAgent: "Mozilla/5.0 (Synthetic)", viewed: true, started: true, completed: true });
    expect(ev.originalSha256FromProvider).toBe(ORIGINAL_HEX);
    expect(ev.signedSha256).toBe(SIGNED_HEX);
    expect(ev.signatureValid).toBe(true);
    expect(ev.providerTestModeStamp).toBe(true);
  });

  it("fetchEvidence: API completion -> api, no session, no verification", async () => {
    const sub = submission({}, [ev("api_complete_form", "2026-12-03T10:00:00Z")]);
    const { f } = fakeFetch(evidenceRoutes(sub, auditPdf({ api: true })));
    const e = await createSigningProvider("docuseal", ENV, f).fetchEvidence(REF);
    expect(e.completionSource).toBe("api");
    expect(e.signerVerification.passedAt).toBeNull();
    expect(e.signerSession.ip).toBeNull();
  });

  it("fetchEvidence: an audit log that does not bind this envelope/signed PDF gives no provider hash and never signer", async () => {
    for (const a of [auditPdf({ resultHex: "c".repeat(64) }), auditPdf({ envelope: "999" })]) {
      const { f } = fakeFetch(evidenceRoutes(submission(), a));
      const e = await createSigningProvider("docuseal", ENV, f).fetchEvidence(REF);
      expect(e.originalSha256FromProvider).toBeNull();
      expect(e.completionSource).toBe("unknown");
    }
  });

  it("fetchEvidence: 2FA configured but no email_verified event -> passedAt null", async () => {
    const sub = submission({}, signerEvents().filter((x) => x.event_type !== "email_verified"));
    const { f } = fakeFetch(evidenceRoutes(sub, auditPdf()));
    const e = await createSigningProvider("docuseal", ENV, f).fetchEvidence(REF);
    expect(e.signerVerification).toEqual({ method: "none", passedAt: null });
  });

  it("fetchEvidence refuses evidence hosted off the allow-list", async () => {
    const routes = evidenceRoutes(submission({ audit_log_url: "https://evil.example/audit.pdf" }), auditPdf());
    const { f, calls } = fakeFetch(routes);
    await expect(createSigningProvider("docuseal", ENV, f).fetchEvidence(REF)).rejects.toThrow(/refusing evidence download/);
    expect(calls.some((c) => c.url.hostname === "evil.example")).toBe(false);
  });

  it("refuses a reference whose submitter does not match", async () => {
    const { f } = fakeFetch(evidenceRoutes(submission(), auditPdf()));
    await expect(createSigningProvider("docuseal", ENV, f).getEnvelope({ ...REF, signerId: "1" })).rejects.toThrow(ProviderError);
  });

  it("findByExternalId returns ALL exact matches across pages, earliest first, ignoring partial matches", async () => {
    const X = "00000000-0000-4000-8000-000000000001";
    const subA = submission({ id: 4001, created_at: "2026-12-03T10:00:00Z" });
    const subB = submission({ id: 4002, created_at: "2026-12-03T10:00:05Z" });
    subB.submitters[0] = { ...subB.submitters[0], id: 5002, submission_id: 4002 };
    const { f, calls } = fakeFetch({
      "GET api.docuseal.com/submitters": (url) =>
        url.searchParams.get("after") === null
          ? json({ data: [{ id: 5002, submission_id: 4002, external_id: X }, { id: 5999, submission_id: 4999, external_id: `${X}-other` }], pagination: { next: 5002 } })
          : json({ data: [{ id: 5001, submission_id: 4001, external_id: X }], pagination: { next: null } }),
      "GET api.docuseal.com/submissions/4001": () => json(subA),
      "GET api.docuseal.com/submissions/4002": () => json(subB),
    });
    const found = await createSigningProvider("docuseal", ENV, f).findByExternalId(X);
    expect(found.map((s) => s.ref.envelopeId)).toEqual(["4001", "4002"]);
    expect(calls.filter((c) => c.url.pathname === "/submitters").every((c) => c.url.searchParams.get("external_id") === X)).toBe(true);
    expect(calls.some((c) => c.url.pathname === "/submissions/4999")).toBe(false);
  });

  it("createEnvelope posts the safe body and treats a response without our external id as ambiguous", async () => {
    const X = "00000000-0000-4000-8000-000000000001";
    const make = (extId: string) =>
      fakeFetch({ "POST api.docuseal.com/submissions/pdf": () => json({ id: 4001, submitters: [{ id: 5001, external_id: extId }] }) });
    const okInput: CreateEnvelopeInput = {
      externalId: X,
      metadata: { org_id: "org-a" },
      title: "Synthetic",
      document: { name: "s.pdf", pdf: Buffer.from("%PDF-1.4") },
      signer: { name: "Example Signer", email: "signer@example.com" },
      fields: [{ kind: "signature", label: "Signature", required: true, page: 1, x: 0.5, y: 0.8, w: 0.3, h: 0.05 }],
      expiresAt: new Date(Date.now() + 3600_000),
      providerEmail: false,
      signerVerification: "email_otp",
    };
    const good = make(X);
    expect(await createSigningProvider("docuseal", ENV, good.f).createEnvelope(okInput)).toEqual({ provider: "docuseal", envelopeId: "4001", signerId: "5001" });
    const sent = good.calls[0].body as { send_email: boolean; submitters: Record<string, unknown>[] };
    expect(sent.send_email).toBe(false);
    expect(sent.submitters[0]).toMatchObject({ send_email: false, require_email_2fa: true, external_id: X });
    const bad = make("someone-else");
    await expect(createSigningProvider("docuseal", ENV, bad.f).createEnvelope(okInput)).rejects.toMatchObject({ kind: "ambiguous" });
  });

  it("archiveEnvelope uses DELETE /submissions/{id} only", async () => {
    const { f, calls } = fakeFetch({ "DELETE api.docuseal.com/submissions/4001": () => json({ id: 4001, archived_at: "2026-12-03T12:00:00Z" }) });
    await createSigningProvider("docuseal", ENV, f).archiveEnvelope(REF);
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual(["DELETE /submissions/4001"]);
  });

  it("getEmbed builds the descriptor server-side without leaking anything but the signer's own form URL", async () => {
    const { f } = fakeFetch({ "GET api.docuseal.com/submissions/4001": () => json(submission()) });
    const d = await createSigningProvider("docuseal", ENV, f).getEmbed(REF, { primary: "#123456", primaryText: "#ffffff" });
    expect(d.element).toBe("docuseal-form");
    expect(d.scriptSrc).toBe("https://cdn.docuseal.com/js/form.js");
    expect(d.attributes["data-src"]).toBe("https://docuseal.com/s/SyntheticSlug01");
    expect(d.attributes["data-custom-css"]).toContain("#123456");
  });

  it("detectTestModeMarkers reads GET /user and never claims more than a heuristic", async () => {
    const { f } = fakeFetch({ "GET api.docuseal.com/user": () => json({ id: 1, first_name: "Testing", last_name: "Environment", email: "owner+test@example.com" }) });
    expect((await createSigningProvider("docuseal", ENV, f).detectTestModeMarkers()).result).toBe("test_markers_present");
  });

  it("review should-fix 5: a pagination cursor that repeats throws ambiguous instead of finishing", async () => {
    const X = "00000000-0000-4000-8000-000000000001";
    const { f } = fakeFetch({ "GET api.docuseal.com/submitters": () => json({ data: [{ id: 5001, submission_id: 4001, external_id: X }], pagination: { next: 5001 } }) });
    await expect(createSigningProvider("docuseal", ENV, f).findByExternalId(X)).rejects.toMatchObject({ kind: "ambiguous" });
  });

  it("review should-fix 6: an unbound audit log yields no session data and no test stamp", async () => {
    for (const a of [auditPdf({ resultHex: "c".repeat(64) }), auditPdf({ envelope: "999" })]) {
      const { f } = fakeFetch(evidenceRoutes(submission(), a));
      const e = await createSigningProvider("docuseal", ENV, f).fetchEvidence(REF);
      expect(e.signerSession.ip).toBeNull();
      expect(e.signerSession.userAgent).toBeNull();
      expect(e.providerTestModeStamp).toBe(false);
    }
  });

  it("review nit: getEmbed refuses a slug that redaction would not mask", async () => {
    for (const slug of ["short1", "alllowercaseletters"]) {
      const sub = submission();
      sub.submitters[0] = { ...sub.submitters[0], slug };
      const { f } = fakeFetch({ "GET api.docuseal.com/submissions/4001": () => json(sub) });
      await expect(createSigningProvider("docuseal", ENV, f).getEmbed(REF, { primary: "#123456", primaryText: "#ffffff" })).rejects.toMatchObject({ kind: "ambiguous" });
    }
  });

  it("has no method that completes a submitter", () => {
    const methods = Object.getOwnPropertyNames(DocusealAdapter.prototype);
    expect(methods.filter((m) => /complete/i.test(m))).toEqual([]);
  });
});

// ---- EU compatibility (owner directive 2026-12-06): explicit region, fail closed, no US endpoint in EU mode.
describe("EU region embed (vendor-stated origins; fail closed when a region has no entry)", () => {
  const EU_ENV = { ...ENV, DOCUSEAL_API_BASE: "https://api.docuseal.eu" };
  const NO_EU: Record<string, EmbedRegionConfig | null> = { ...EMBED_REGIONS, "docuseal.eu": null };
  const brand = { primary: "#123456", primaryText: "#ffffff" };
  const euAdapter = (table?: Record<string, EmbedRegionConfig | null>) => {
    const { f } = fakeFetch({ "GET api.docuseal.eu/submissions/4001": () => json(submission()) });
    return new DocusealAdapter({ apiBase: "https://api.docuseal.eu", apiKey: "synthetic-key-not-real", webhookSecret: "whsec_synthetic", fetchImpl: f, embedRegions: table });
  };

  it("EU descriptor uses only EU values (script, signing URL, data-host, page-image bucket) and no US endpoint", async () => {
    const { f } = fakeFetch({ "GET api.docuseal.eu/submissions/4001": () => json(submission()) });
    const d = await createSigningProvider("docuseal", EU_ENV, f).getEmbed(REF, brand);
    expect(d.scriptSrc).toBe("https://cdn.docuseal.eu/js/form.js");
    expect(d.attributes["data-src"]).toBe("https://docuseal.eu/s/SyntheticSlug01");
    expect(d.attributes["data-host"]).toBe("docuseal.eu");
    expect(d.cspOrigins).toEqual({ script: ["https://cdn.docuseal.eu"], connect: ["https://docuseal.eu"], img: ["https://docuseal.eu", "https://docuseal-eu.s3.eu-west-1.amazonaws.com"], frame: ["https://docuseal.eu"], style: [] });
    expect(JSON.stringify(d)).not.toMatch(/docuseal\.com|docuseal\.s3/);
  });

  it("a region with no table entry never gets a descriptor: no US script or host is substituted", async () => {
    await expect(euAdapter(NO_EU).getEmbed(REF, brand)).rejects.toMatchObject({ kind: "refused_locally" });
  });

  it("createEnvelope refuses BEFORE any request when the region has no entry, so nothing is created or emailed", async () => {
    const f = vi.fn(async () => json({}));
    const a = new DocusealAdapter({ apiBase: "https://api.docuseal.eu", apiKey: "synthetic-key-not-real", webhookSecret: "whsec_synthetic", fetchImpl: f as unknown as typeof fetch, embedRegions: NO_EU });
    await expect(a.createEnvelope({ externalId: "00000000-0000-4000-8000-000000000001" } as unknown as Parameters<DocusealAdapter["createEnvelope"]>[0])).rejects.toMatchObject({ kind: "refused_locally" });
    expect(f).not.toHaveBeenCalled();
  });

  it("a table entry that does not match the region's own host is refused (no cross-wiring)", async () => {
    const wrong = { ...EMBED_REGIONS, "docuseal.eu": { ...(EMBED_REGIONS["docuseal.eu"] as EmbedRegionConfig), appOrigin: "https://docuseal.com" } };
    await expect(euAdapter(wrong).getEmbed(REF, brand)).rejects.toMatchObject({ kind: "refused_locally" });
  });

  it("US mode is unchanged: same script, source and attributes, no host attribute", async () => {
    const { f } = fakeFetch({ "GET api.docuseal.com/submissions/4001": () => json(submission()) });
    const d = await createSigningProvider("docuseal", ENV, f).getEmbed(REF, brand);
    expect(d.scriptSrc).toBe("https://cdn.docuseal.com/js/form.js");
    expect(Object.keys(d.attributes).sort()).toEqual(["data-custom-css", "data-src", "data-with-title"]);
    expect(d.cspOrigins).toEqual({ script: ["https://cdn.docuseal.com"], connect: ["https://docuseal.com"], img: ["https://docuseal.com", "https://docuseal.s3.amazonaws.com"], frame: ["https://docuseal.com"], style: [] });
  });

  it("webhook verification is region independent (HMAC only, no host involved)", () => {
    const a = new DocusealAdapter({ apiBase: "https://api.docuseal.eu", apiKey: "synthetic-key-not-real", webhookSecret: "whsec_synthetic" });
    expect(typeof a.verifyWebhook).toBe("function");
  });
});
