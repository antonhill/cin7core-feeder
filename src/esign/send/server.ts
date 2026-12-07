import "server-only";
// Production wiring for the send flow (design record §5.1; PR4 review MUSTs 1-5, 7). The flow itself
// (flow.ts) is provider-neutral and fully injected; this file is the one place that names the real
// Cin7 reads, PDF checks, hashes, storage, email and signing provider.
//
// Tenancy: every function takes the CurrentOrg returned by requireEsignAccess("write"). Nothing
// here accepts an org or actor id from the browser.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CurrentOrg } from "@/lib/current-org";
import { createServiceRoleClient } from "@/supabase/server";
import { loadCin7Credentials } from "@/cin7/load-credentials";
import { fetchSaleDetail } from "@/cin7/sales";
import { downloadSaleAttachment, fetchSaleAttachments, isPdfAttachment } from "@/cin7/sale-attachments";
import type { Cin7Credentials } from "@/cin7/types";
import { sendEmail } from "@/lib/email/resend";
import { createSigningProvider } from "@/esign/registry";
import { validateQuote } from "@/esign/quote/validate";
import { inspectPdf } from "@/esign/quote/pdf-hygiene";
import { matchQuotePdf } from "@/esign/quote/pdf-match";
import { commercialHash, pdfSha256 } from "@/esign/quote/canonical-hash";
import { readEsignConfig } from "@/esign/send/config";
import { newSigningToken } from "@/esign/send/tokens";
import { supabaseEsignSendRepo } from "@/esign/send/repo";
import { reconcileUnconfirmed, sendQuoteForSignature, type SendDeps, type SendOutcome } from "@/esign/send/flow";
import { UPLOAD_MAX_BYTES, type ParsedSendForm } from "@/esign/send/form";

type Env = Record<string, string | undefined>;

/** True only for an ACTIVE instance owned by this org. Reads no credential column. */
export async function instanceBelongsToOrg(db: SupabaseClient, orgId: string, instanceId: string): Promise<boolean> {
  const { data, error } = await db.from("cin7_instances").select("id").eq("id", instanceId).eq("org_id", orgId).eq("active", true).maybeSingle();
  return !error && !!data;
}

/**
 * Builds the flow's dependencies for one org. Cin7 credentials are loaded lazily, at most once, by
 * (orgId, instanceId) through loadCin7Credentials, so the static sandbox guards (which refuse any
 * instance other than Spark Demo) run before anything is decrypted. The provider mode is
 * ESIGN_PROVIDER_MODE; anything but "test" is "live", which the pilot flow refuses.
 */
export function buildSendDeps(db: SupabaseClient, orgId: string, env: Env = process.env): SendDeps {
  const credsByInstance = new Map<string, Promise<Cin7Credentials>>();
  const creds = (instanceId: string) => {
    let p = credsByInstance.get(instanceId);
    if (!p) {
      p = loadCin7Credentials(db, orgId, instanceId);
      credsByInstance.set(instanceId, p);
    }
    return p;
  };
  return {
    config: readEsignConfig(env),
    provider: createSigningProvider("docuseal", env),
    providerMode: env.ESIGN_PROVIDER_MODE === "test" ? "test" : "live",
    cin7: {
      async getSale(instanceId, saleId) {
        return fetchSaleDetail(await creds(instanceId), saleId);
      },
      async listAttachments(instanceId, saleId) {
        const rows = await fetchSaleAttachments(await creds(instanceId), saleId);
        // Every row is kept, so auto-selection counts every PDF (a PDF without an ID or URL still
        // makes the choice ambiguous); a row without a URL fails PR2's URL check if chosen.
        return rows.map((a) => ({ id: a.ID ?? "", isPdf: isPdfAttachment(a), downloadUrl: a.DownloadUrl ?? "" }));
      },
      // Host allow-list, same-host redirects only, size and time limits, %PDF- check (PR2).
      async download(url) {
        return (await downloadSaleAttachment(url)).bytes;
      },
    },
    validate: validateQuote,
    inspect: (bytes) => inspectPdf(bytes),
    match: matchQuotePdf,
    hashes: { commercial: commercialHash, pdf: pdfSha256 },
    repo: supabaseEsignSendRepo(db),
    email: { send: (m) => sendEmail(m) },
    newToken: newSigningToken,
    now: () => new Date(),
  };
}

const refusedInstance: SendOutcome = { status: "refused", stage: "guard", codes: ["INSTANCE_NOT_IN_ORG"] };
const notConfigured: SendOutcome = { status: "refused", stage: "guard", codes: ["PROVIDER_NOT_CONFIGURED"] };

/** One send for the caller's org. The upload is size-checked before its bytes are read. */
export async function sendForOrg(current: CurrentOrg, form: ParsedSendForm, env: Env = process.env, db: SupabaseClient = createServiceRoleClient()): Promise<SendOutcome> {
  if (!(await instanceBelongsToOrg(db, current.orgId, form.instanceId))) return refusedInstance;
  let deps: SendDeps;
  try {
    deps = buildSendDeps(db, current.orgId, env);
  } catch {
    return notConfigured;
  }
  let pdf: Parameters<typeof sendQuoteForSignature>[1]["pdf"];
  if (form.pdf.source === "upload") {
    if (form.pdf.file.size > UPLOAD_MAX_BYTES) return { status: "refused", stage: "pdf", codes: ["UPLOAD_TOO_LARGE"] };
    const bytes = new Uint8Array(await form.pdf.file.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > UPLOAD_MAX_BYTES) return { status: "refused", stage: "pdf", codes: ["UPLOAD_TOO_LARGE"] };
    pdf = { source: "upload", bytes, reason: form.pdf.reason };
  } else {
    pdf = form.pdf;
  }
  return sendQuoteForSignature(deps, {
    orgId: current.orgId,
    actorUserId: current.userId,
    instanceId: form.instanceId,
    saleId: form.saleId,
    recipient: form.recipient,
    pdf,
  });
}

/** "Reconcile now" for one request of the caller's org: ids only; the flow loads the org-scoped row. */
export async function reconcileForOrg(current: CurrentOrg, requestId: string, env: Env = process.env, db: SupabaseClient = createServiceRoleClient()): Promise<SendOutcome> {
  let deps: SendDeps;
  try {
    deps = buildSendDeps(db, current.orgId, env);
  } catch {
    return notConfigured;
  }
  return reconcileUnconfirmed(deps, { orgId: current.orgId, requestId });
}
