"use client";

import { useActionState } from "react";
import { cancelEsignRequestAction } from "@/app/esign/actions";

export function CancelForm({ requestId }: { requestId: string }) {
  const [state, action, pending] = useActionState(cancelEsignRequestAction, null);
  return (
    <form action={action} className="flex flex-col gap-3 rounded-md border border-slate-200 p-4">
      <input type="hidden" name="requestId" value={requestId} />
      <p className="text-sm text-slate-700">Cancelling stops the signing link immediately. It cannot be undone; send a new request instead.</p>
      <label className="flex items-center gap-2 text-sm text-slate-800">
        <input type="checkbox" name="confirm" value="yes" required />
        I understand the customer will no longer be able to sign this quote.
      </label>
      <button type="submit" disabled={pending} className="self-start rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-800 disabled:opacity-50">
        {pending ? "Cancelling…" : "Cancel request"}
      </button>
      {state && (
        <p role="status" className={state.ok ? "text-sm text-emerald-700" : "text-sm text-red-700"}>
          {state.message}
        </p>
      )}
    </form>
  );
}
