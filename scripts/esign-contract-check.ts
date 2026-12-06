// Live DocuSeal TEST-MODE contract check for the e-sign provider adapter (design §4.3, gate G1).
//
//   npx tsx --env-file=<file outside the repo> scripts/esign-contract-check.ts [--create-2fa-for-human]
//
// Env (server-side names first, Phase 0 names accepted as a local-run fallback):
//   DOCUSEAL_API_BASE                                   https://api.docuseal.com | https://api.docuseal.eu
//   DOCUSEAL_API_KEY        | DOCUSEAL_TEST_API_KEY     TEST-mode key only
//   DOCUSEAL_WEBHOOK_SECRET | DOCUSEAL_WEBHOOK_HMAC_SECRET
//   ESIGN_CONTRACT_RECIPIENT | POC_TEST_SIGNER_EMAIL    must be @sparkconsulting.co.za
//   ESIGN_CONTRACT_READ_IDS (optional)                  comma-separated existing submission ids to
//                                                       read (GET only) for evidence/2FA checks
//
// Prints ONLY check names, PASS/FAIL/UNVERIFIED/INFO, ids and booleans. Never keys, secrets,
// signing slugs, embed or file URLs, e-mail addresses, IPs or PDF bytes. Refuses to create
// anything unless the key proves to be a test-mode key. Archives everything it creates, except
// the single submission made by --create-2fa-for-human, which is left for a human to sign.
// The document is a synthetic PDF generated below with fictitious content.
import * as nodeModule from "node:module";
import { randomUUID } from "node:crypto";
import path from "node:path";

// `server-only` is resolved by Next's bundler; outside it, map it to Next's own empty module.
// `module.registerHooks` needs Node >= 22.15 (not yet in the repo's @types/node 20 typings).
type ResolveNext = (spec: string, ctx: unknown) => unknown;
const registerHooks = (nodeModule as unknown as { registerHooks?: (h: { resolve: (spec: string, ctx: unknown, next: ResolveNext) => unknown }) => void }).registerHooks;
if (!registerHooks) throw new Error("Node >= 22.15 is required (module.registerHooks)");
const serverOnlyEmpty = nodeModule.createRequire(path.join(process.cwd(), "package.json")).resolve("next/dist/compiled/server-only/empty.js");
registerHooks({ resolve: (spec, ctx, next) => next(spec === "server-only" ? serverOnlyEmpty : spec, ctx) });

type Result = "PASS" | "FAIL" | "UNVERIFIED" | "INFO";
const results: { name: string; result: Result }[] = [];
function report(name: string, result: Result, details: Record<string, string | number | boolean | null> = {}) {
  results.push({ name, result });
  const d = Object.entries(details).map(([k, v]) => `${k}=${v}`).join(" ");
  console.log(`${result.padEnd(10)} ${name}${d ? `  ${d}` : ""}`);
}
const check = (name: string, ok: boolean, details: Record<string, string | number | boolean | null> = {}) => report(name, ok ? "PASS" : "FAIL", details);

/** A one-page synthetic PDF with fictitious content (never a real document). */
function syntheticPdf(label: string): Buffer {
  const text = ["SYNTHETIC TEST DOCUMENT - NOT A REAL QUOTATION", "Fictitious Example Trading (Pty) Ltd", `Contract check ${label}`, "Total: 0.00 (fictitious)"];
  const content = text.map((t, i) => `BT /F1 12 Tf 72 ${720 - i * 20} Td (${t.replace(/[()\\]/g, "")}) Tj ET`).join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

async function main() {
  const env = process.env;
  const apiBase = env.DOCUSEAL_API_BASE;
  const apiKey = env.DOCUSEAL_API_KEY ?? env.DOCUSEAL_TEST_API_KEY;
  const webhookSecret = env.DOCUSEAL_WEBHOOK_SECRET ?? env.DOCUSEAL_WEBHOOK_HMAC_SECRET;
  const recipient = env.ESIGN_CONTRACT_RECIPIENT ?? env.POC_TEST_SIGNER_EMAIL;
  if (!apiBase || !apiKey || !webhookSecret || !recipient) {
    console.log("SKIPPED    contract check: required env vars are not set");
    return;
  }
  if (!/^[A-Za-z0-9._%+-]+@sparkconsulting\.co\.za$/i.test(recipient.trim())) {
    console.log("STOP       recipient is not a @sparkconsulting.co.za test mailbox; nothing was sent");
    process.exitCode = 2;
    return;
  }

  // The script is the provider CONTRACT test, so it may use the DocuSeal client for raw checks
  // the neutral interface deliberately hides (boundary test exempts exactly this file).
  const { createSigningProvider } = await import("../src/esign/registry");
  const { missingCapabilities } = await import("../src/esign/provider");
  const { DocusealClient } = await import("../src/esign/docuseal/client");
  const { buildCreateBody } = await import("../src/esign/docuseal/adapter");
  const { embedRegionFor } = await import("../src/esign/docuseal/embed-regions");
  const { docusealSubmissionSchema, docusealSubmitterListSchema, docusealCreateResponseSchema, docusealDocumentsSchema } = await import("../src/esign/docuseal/types");
  const { computeSignature } = await import("../src/esign/docuseal/webhook-signature");
  type Ref = import("../src/esign/provider").EnvelopeRef;

  const provider = createSigningProvider("docuseal", { DOCUSEAL_API_BASE: apiBase, DOCUSEAL_API_KEY: apiKey, DOCUSEAL_WEBHOOK_SECRET: webhookSecret });
  const raw = new DocusealClient({ apiBase, apiKey });
  check("capabilities_all_true", missingCapabilities(provider.capabilities).length === 0);

  // ---- O1: test-mode markers. Nothing is created unless they are present.
  // Heuristic only (catches an accidentally configured live key); see TestModeMarkers.
  const markers = await provider.detectTestModeMarkers();
  check("test_mode_markers_present", markers.result === "test_markers_present", { signals: markers.signals.length, heuristic: markers.heuristic });
  if (markers.result !== "test_markers_present") {
    console.log("STOP       key not proven to be a test-mode key; nothing was created");
    process.exitCode = 1;
    return;
  }

  // ---- webhook secret wiring (pure): accepts its own signature, rejects another secret's.
  const body = Buffer.from(JSON.stringify({ event_type: "form.viewed", timestamp: new Date().toISOString(), data: { id: 1 } }));
  const now = new Date();
  const ts = Math.floor(now.getTime() / 1000);
  const ok = provider.verifyWebhook(body, new Headers({ "X-Docuseal-Signature": `${ts}.${computeSignature(body, webhookSecret, ts)}` }), now);
  const bad = provider.verifyWebhook(body, new Headers({ "X-Docuseal-Signature": `${ts}.${computeSignature(body, "whsec_not_the_configured_secret", ts)}` }), now);
  check("webhook_secret_wiring", ok.ok && !bad.ok);

  const created: Ref[] = [];
  const externalId = randomUUID();
  const metadata = { org_id: "contract-check-org", request_id: externalId };
  const input = {
    externalId,
    metadata,
    title: `Toolbox contract check ${externalId.slice(0, 8)}`,
    document: { name: "synthetic-contract-check.pdf", pdf: syntheticPdf(externalId.slice(0, 8)) },
    signer: { name: "Contract Check Signer", email: recipient.trim() },
    fields: [
      { kind: "signature" as const, label: "Customer signature", required: true, page: 1, x: 0.55, y: 0.82, w: 0.35, h: 0.06 },
      { kind: "date" as const, label: "Signed on", required: true, page: 1, x: 0.55, y: 0.9, w: 0.2, h: 0.03 },
    ],
    expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
    providerEmail: false as const,
    signerVerification: "email_otp" as const,
  };

  try {
    // ---- create A through the adapter
    const a = await provider.createEnvelope(input);
    created.push(a);
    check("create_envelope", /^\d+$/.test(a.envelopeId), { submission: a.envelopeId, submitter: a.signerId });

    // ---- get
    const snap = await provider.getEnvelope(a);
    check("get_envelope_status_pending", snap.status === "pending", { status: snap.status });
    check("get_external_id_echoed", snap.externalId === externalId);
    check("get_metadata_echoed", snap.metadata.org_id === metadata.org_id && snap.metadata.request_id === metadata.request_id);
    check("get_expiry_set", snap.expiresAt !== null && Math.abs(Date.parse(snap.expiresAt) - input.expiresAt.getTime()) < 2000);
    check("get_completion_source_unknown_before_completion", snap.completionSource === "unknown");
    check("get_no_provider_email_event", !snap.events.some((e) => e.type === "provider_email_sent"), { events: snap.events.length });

    const rawA = await raw.request("GET", `/submissions/${a.envelopeId}`, docusealSubmissionSchema);
    const prefs = (rawA.submitters[0].preferences ?? {}) as Record<string, unknown>;
    check("provider_email_off_on_submitter", prefs.send_email === false);
    check("email_2fa_required_on_submitter", prefs.require_email_2fa === true);
    check("submission_source_api", rawA.source === "api", { source: rawA.source ?? null });
    check("sent_at_null", rawA.submitters[0].status !== "sent", { submitterStatus: rawA.submitters[0].status ?? null });

    // ---- findByExternalId: one match, then prove non-idempotent create gives two
    const one = await provider.findByExternalId(externalId);
    check("find_by_external_id_single", one.length === 1 && one[0].ref.envelopeId === a.envelopeId, { matches: one.length });

    const rawBody = buildCreateBody(input);
    DocusealClient.assertSafeCreateBody(rawBody);
    const rawB = await raw.request("POST", "/submissions/pdf", docusealCreateResponseSchema, { body: rawBody });
    const b: Ref = { provider: "docuseal", envelopeId: String(rawB.id), signerId: String(rawB.submitters[0].id) };
    created.push(b);
    check("create_response_is_single_object", typeof rawB.id === "number" && rawB.submitters.length === 1);
    const two = await provider.findByExternalId(externalId);
    check("duplicate_create_not_idempotent", a.envelopeId !== b.envelopeId);
    check("find_by_external_id_returns_all", two.length === 2 && two[0].ref.envelopeId === a.envelopeId && two[1].ref.envelopeId === b.envelopeId, { matches: two.length, earliestFirst: two[0]?.ref.envelopeId === a.envelopeId });

    const prefix = externalId.slice(0, 18);
    const rawPrefix = await raw.request("GET", "/submitters", docusealSubmitterListSchema, { query: { external_id: prefix, limit: "100" } });
    report("server_external_id_filter_on_prefix", "INFO", { serverMatches: rawPrefix.data.length });
    check("find_by_external_id_exact_only", (await provider.findByExternalId(prefix)).length === 0);

    // ---- embed descriptor: built URL equals the provider's own embed_src (compared, never printed)
    const embed = await provider.getEmbed(b, { primary: "#0b6e4f", primaryText: "#ffffff" });
    check("embed_src_matches_provider", typeof rawB.submitters[0].embed_src === "string" && embed.attributes["data-src"] === rawB.submitters[0].embed_src);
    check("embed_element_and_script", embed.element === "docuseal-form" && embed.scriptSrc === embedRegionFor(raw.appHost)?.scriptSrc);

    // ---- documents: list and download (host allow-list, no redirect, PDF magic)
    const docs = await raw.request("GET", `/submissions/${a.envelopeId}/documents`, docusealDocumentsSchema, { query: { merge: "true" } });
    check("documents_listed", docs.documents.length === 1, { count: docs.documents.length });
    const docHostAllowed = docs.documents.every((d) => new URL(d.url).hostname === raw.appHost && new URL(d.url).protocol === "https:");
    check("documents_host_allow_listed", docHostAllowed);
    const pdf = await raw.downloadPdf(docs.documents[0].url);
    check("document_download_no_redirect_is_pdf", pdf.subarray(0, 5).toString("latin1") === "%PDF-", { bytes: pdf.length });
    check("pending_has_no_audit_log", !rawA.audit_log_url);

    // ---- archive (and repeat), then re-read
    await provider.archiveEnvelope(a);
    const afterArchive = await provider.getEnvelope(a);
    check("archive_sets_archived", afterArchive.archived && afterArchive.status === "archived", { status: afterArchive.status });
    let secondArchive = "ok";
    try {
      await provider.archiveEnvelope(a);
    } catch (e) {
      secondArchive = e instanceof Error ? e.message.replace(/\d+/g, "#").slice(0, 80) : "error";
    }
    report("archive_repeat_behaviour", "INFO", { result: secondArchive });
    const stillFound = await provider.findByExternalId(externalId);
    check("find_by_external_id_includes_archived", stillFound.length === 2 && stillFound.some((s) => s.ref.envelopeId === a.envelopeId && s.archived), { matches: stillFound.length, archivedFlagged: stillFound.filter((s) => s.archived).length });
  } finally {
    for (const r of created) {
      try {
        const s = await provider.getEnvelope(r);
        if (!s.archived) await provider.archiveEnvelope(r);
        report("cleanup_archived", "INFO", { submission: r.envelopeId });
      } catch {
        report("cleanup_archived", "FAIL", { submission: r.envelopeId });
      }
    }
  }

  // ---- audit log / evidence: read-only on existing completed test submissions
  const readIds = (env.ESIGN_CONTRACT_READ_IDS ?? "").split(",").map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
  for (const id of readIds) {
    const s = await raw.request("GET", `/submissions/${id}`, docusealSubmissionSchema);
    const ref: Ref = { provider: "docuseal", envelopeId: id, signerId: String(s.submitters[0].id) };
    const snap = await provider.getEnvelope(ref);
    const otp = snap.events.find((e) => e.type === "otp_verified");
    report(`read_${id}_snapshot`, "INFO", {
      status: snap.status,
      archived: snap.archived,
      eventsSource: snap.completionSource,
      otpSentEvent: snap.events.some((e) => e.type === "otp_sent"),
      otpVerifiedEvent: Boolean(otp),
      otpVerifiedHasTimestamp: Boolean(otp && !Number.isNaN(Date.parse(otp.at))),
      twoFaConfigured: ((s.submitters[0].preferences ?? {}) as Record<string, unknown>).require_email_2fa === true,
    });
    if (snap.status !== "completed") continue;
    const ev = await provider.fetchEvidence(ref);
    // Real DocuSeal completed PDFs must pass the strict signed-PDF parser.
    check(`read_${id}_signature_valid`, ev.signatureValid);
    report(`read_${id}_evidence`, "INFO", {
      completionSource: ev.completionSource,
      signatureValid: ev.signatureValid,
      originalHashHex: ev.originalSha256FromProvider !== null && /^[0-9a-f]{64}$/.test(ev.originalSha256FromProvider),
      auditBound: ev.originalSha256FromProvider !== null,
      verificationMethod: ev.signerVerification.method,
      passedAtPresent: ev.signerVerification.passedAt !== null,
      ipPresent: ev.signerSession.ip !== null,
      uaPresent: ev.signerSession.userAgent !== null,
      viewed: ev.signerSession.viewed,
      started: ev.signerSession.started,
      completed: ev.signerSession.completed,
      testModeStamp: ev.providerTestModeStamp,
      signedBytes: ev.signedPdf.length,
      auditBytes: ev.auditLog.length,
    });
  }

  // ---- O15 fixture: ONE submission with email 2FA, left unarchived for a human to sign in the browser.
  if (process.argv.includes("--create-2fa-for-human")) {
    const id2 = randomUUID();
    const r = await provider.createEnvelope({ ...input, externalId: id2, metadata: { org_id: "contract-check-org", request_id: id2, purpose: "o15-human-sign" }, title: `Toolbox O15 2FA check ${id2.slice(0, 8)}`, document: { name: "synthetic-o15.pdf", pdf: syntheticPdf(id2.slice(0, 8)) }, expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000) });
    report("o15_submission_created_for_human_signing", "INFO", { submission: r.envelopeId, submitter: r.signerId, archived: false });
  }

  const failed = results.filter((r) => r.result === "FAIL").length;
  console.log(`SUMMARY    pass=${results.filter((r) => r.result === "PASS").length} fail=${failed} info=${results.filter((r) => r.result === "INFO").length}`);
  if (failed) process.exitCode = 1;
}

main().catch((e: unknown) => {
  // Errors from the client are already redacted; print only the class and message.
  console.log(`ERROR      ${e instanceof Error ? `${e.name}: ${e.message}` : "unknown error"}`);
  process.exitCode = 1;
});
