import Link from "next/link";
import { notFound, unstable_rethrow } from "next/navigation";
import { requireEsignAccess } from "@/esign/send/access";
import { createSessionClient } from "@/supabase/server-session";
import { SendForm } from "./send-form";
import { ReconcileButton } from "./reconcile-button";

// The "Reconcile now" action runs here: one poller batch is time-budgeted to ~200 s, under the
// 360 s lease (src/esign/poller/engine.ts).
export const maxDuration = 300;

// Sandbox-pilot send form (design record §5.1). Deliberately not in MODULES, the tour or any nav:
// e-sign is hidden by default (§7). Anyone who fails the write gate gets a plain 404, so the page
// does not reveal that e-sign exists. The request list and status pages are /esign (PR8).
export default async function EsignSendPage() {
  let orgId: string;
  try {
    orgId = (await requireEsignAccess("write")).orgId;
  } catch (e) {
    unstable_rethrow(e);
    notFound();
  }
  const db = await createSessionClient();
  const { data } = await db.from("cin7_instances").select("id, name").eq("org_id", orgId).eq("active", true).order("name");
  const instances = (data ?? []) as { id: string; name: string }[];
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12">
      <Link href="/esign" className="text-sm text-slate-600 underline underline-offset-2">
        All requests
      </Link>
      <h1 className="text-xl font-semibold text-slate-900">Send a quote for signature</h1>
      <p className="mt-2 text-sm text-slate-600">
        Sandbox pilot. Sends only from the Spark Demo instance to allow-listed test addresses. The quote and its PDF are
        re-checked against Cin7 before anything is sent.
      </p>
      <SendForm instances={instances} />
      <ReconcileButton />
    </main>
  );
}
