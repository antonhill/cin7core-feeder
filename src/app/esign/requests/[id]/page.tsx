import Link from "next/link";
import { notFound, unstable_rethrow } from "next/navigation";
import { requireEsignAccess } from "@/esign/send/access";
import { canWrite, getOrgRequest, type RequestDetail } from "@/esign/requests/server";
import { describeState, EVIDENCE_LABELS, formatWhen, isCancellable, TONE_CLASSES, UUID_RE } from "@/esign/requests/status";
import { CancelForm } from "./cancel-form";
import { CheckStatusButton } from "./check-status-button";

// One request's signing status and evidence (PR8). Read gate; another org's request, an unknown id
// and a failed gate are the same 404. Write controls are shown only to owners/admins, and the
// actions re-check the write gate themselves.
export const dynamic = "force-dynamic";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-3">
      <dt className="text-sm text-slate-500">{label}</dt>
      <dd className="text-sm text-slate-900 sm:col-span-2 break-words">{children}</dd>
    </div>
  );
}

export default async function EsignRequestPage({ params }: { params: Promise<{ id: string }> }) {
  let current;
  try {
    current = await requireEsignAccess("read");
  } catch (e) {
    unstable_rethrow(e);
    notFound();
  }
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  let req: RequestDetail | null = null;
  try {
    req = await getOrgRequest(current, id.toLowerCase());
  } catch (e) {
    unstable_rethrow(e);
    console.error("[esign] request read failed");
  }
  if (!req) notFound();
  const writer = await canWrite(current).catch(() => false);
  const s = describeState(req.state);
  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-12">
      <Link href="/esign" className="text-sm text-slate-600 underline underline-offset-2">
        All requests
      </Link>
      <h1 className="mt-4 text-xl font-semibold text-slate-900">
        Quote {req.orderNumber}
        {req.providerMode === "test" && <span className="ml-3 rounded bg-amber-100 px-2 py-0.5 align-middle text-xs text-amber-900">TEST MODE</span>}
      </h1>
      <p className="mt-3">
        <span className={`rounded px-2 py-0.5 text-sm font-medium ${TONE_CLASSES[s.tone]}`}>{s.label}</span>
        <span className="ml-3 text-sm text-slate-600">{s.help}</span>
      </p>
      {req.lateCompletion && (
        <p className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          The provider reported a signature after this request had already finished. It was not accepted.
        </p>
      )}

      <dl className="mt-8 divide-y divide-slate-100 border-y border-slate-200">
        <Row label="Recipient">
          {req.recipientName ? `${req.recipientName} <${req.recipientEmail}>` : req.recipientEmail}
          {req.recipientSource === "manual" && <span className="ml-2 text-amber-800">(entered manually, not from the Cin7 customer)</span>}
        </Row>
        <Row label="Quote PDF">{req.pdfSource === "upload" ? `Uploaded: ${req.uploadReason ?? ""}` : "Cin7 sale attachment"}</Row>
        <Row label="Created">{formatWhen(req.createdAt)}</Row>
        <Row label="Sent">{formatWhen(req.sentAt)}</Row>
        <Row label="Signed">{formatWhen(req.completedAt)}</Row>
        <Row label="Finished">{formatWhen(req.terminalAt)}</Row>
        <Row label="Expires">{formatWhen(req.expiresAt)}</Row>
        <Row label="Commercial hash">
          <code className="text-xs">{req.commercialSha256}</code>
        </Row>
        <Row label="Original PDF hash">
          <code className="text-xs">{req.originalPdfSha256}</code>
        </Row>
        <Row label="Evidence retained until">{req.legalHold ? "Legal hold" : formatWhen(req.evidenceRetainUntil)}</Row>
      </dl>

      <h2 className="mt-10 text-base font-semibold text-slate-900">Documents</h2>
      {req.documents.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">No documents stored yet.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-3">
          {req.documents.map((d) => (
            <li key={d.kind} className="text-sm">
              <a href={`/esign/requests/${req.id}/documents/${d.kind}`} className="font-medium text-slate-900 underline underline-offset-2" download>
                {EVIDENCE_LABELS[d.kind]}
              </a>
              <span className="ml-2 text-slate-500">{Math.max(1, Math.round(d.byteSize / 1024))} KB</span>
              {d.kind === "signed_pdf" && (
                <span className={`ml-2 ${d.signatureValid === true ? "text-emerald-700" : d.signatureValid === false ? "text-red-700" : "text-slate-500"}`}>
                  {d.signatureValid === true ? "signature valid" : d.signatureValid === false ? "signature NOT valid" : "signature not checked"}
                </span>
              )}
              <div className="text-xs text-slate-500">
                SHA-256 <code>{d.sha256}</code>
              </div>
            </li>
          ))}
        </ul>
      )}

      {writer && (isCancellable(req.state) || req.state === "create_unconfirmed") && (
        <section className="mt-10 flex flex-col gap-4 border-t border-slate-200 pt-6">
          <h2 className="text-base font-semibold text-slate-900">Actions</h2>
          {req.state === "create_unconfirmed" && <CheckStatusButton requestId={req.id} />}
          {isCancellable(req.state) && <CancelForm requestId={req.id} />}
        </section>
      )}
    </main>
  );
}
