"use client";

import { useActionState } from "react";
import { reconcileOrgNowAction } from "@/app/esign/actions";

export function ReconcileButton() {
  const [state, action, pending] = useActionState(reconcileOrgNowAction, null);
  return (
    <form action={action} className="mt-10 flex flex-col gap-2 border-t border-slate-200 pt-6">
      <p className="text-sm text-slate-600">Confirm unconfirmed sends, apply signing outcomes, expire overdue requests.</p>
      <button type="submit" disabled={pending} className="self-start rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-800 disabled:opacity-50">
        {pending ? "Reconciling…" : "Reconcile now"}
      </button>
      {state && (
        <p role="status" className={state.ok ? "text-sm text-emerald-700" : "text-sm text-red-700"}>
          {state.message}
        </p>
      )}
    </form>
  );
}
