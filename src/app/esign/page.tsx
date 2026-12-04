import Link from "next/link";
import { notFound, unstable_rethrow } from "next/navigation";
import { requireEsignAccess } from "@/esign/send/access";
import { canWrite, listOrgRequests, LIST_LIMIT, type RequestSummary } from "@/esign/requests/server";
import { describeState, formatWhen, TONE_CLASSES } from "@/esign/requests/status";

// E-sign request list (design record §11 PR8). Read gate: any member of an opted-in org. Anyone who
// fails it gets a plain 404, so the page does not reveal that e-sign exists. Not in MODULES or nav (§7).
export const dynamic = "force-dynamic";

export default async function EsignRequestsPage() {
  let current;
  try {
    current = await requireEsignAccess("read");
  } catch (e) {
    unstable_rethrow(e);
    notFound();
  }
  let rows: RequestSummary[] | null = null;
  try {
    rows = await listOrgRequests(current);
  } catch (e) {
    unstable_rethrow(e);
    console.error("[esign] request list failed");
  }
  const writer = await canWrite(current).catch(() => false);
  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-12">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <h1 className="text-xl font-semibold text-slate-900">Quotes sent for signature</h1>
        {writer && (
          <Link href="/esign/send" className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white">
            Send a quote
          </Link>
        )}
      </div>
      <p className="mt-2 text-sm text-slate-600">Sandbox pilot. Test-mode signatures are not legal acceptance.</p>
      {rows === null ? (
        <p role="alert" className="mt-8 text-sm text-red-700">The requests could not be loaded. Try again shortly.</p>
      ) : rows.length === 0 ? (
        <p className="mt-8 text-sm text-slate-600">No quotes have been sent for signature yet.</p>
      ) : (
        <div className="mt-8 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th scope="col" className="py-2 pr-4 font-medium">Quote</th>
                <th scope="col" className="py-2 pr-4 font-medium">Recipient</th>
                <th scope="col" className="py-2 pr-4 font-medium">Status</th>
                <th scope="col" className="py-2 pr-4 font-medium">Sent</th>
                <th scope="col" className="py-2 pr-4 font-medium">Expires</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = describeState(r.state);
                return (
                  <tr key={r.id} className="border-b border-slate-100 align-top">
                    <td className="py-3 pr-4">
                      <Link href={`/esign/requests/${r.id}`} className="font-medium text-slate-900 underline underline-offset-2">
                        {r.orderNumber}
                      </Link>
                      {r.providerMode === "test" && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">TEST</span>}
                    </td>
                    <td className="py-3 pr-4 text-slate-700">
                      {r.recipientEmail}
                      {r.recipientSource === "manual" && <span className="ml-2 text-xs text-amber-800">manual address</span>}
                    </td>
                    <td className="py-3 pr-4">
                      <span className={`rounded px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[s.tone]}`}>{s.label}</span>
                      {r.lateCompletion && <span className="ml-2 text-xs text-amber-800">late completion</span>}
                    </td>
                    <td className="py-3 pr-4 text-slate-700">{formatWhen(r.sentAt)}</td>
                    <td className="py-3 pr-4 text-slate-700">{formatWhen(r.expiresAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === LIST_LIMIT && <p className="mt-3 text-xs text-slate-500">Showing the latest {LIST_LIMIT} requests.</p>}
        </div>
      )}
    </main>
  );
}
