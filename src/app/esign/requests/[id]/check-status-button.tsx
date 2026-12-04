"use client";

import { useState, useTransition } from "react";
import { reconcileEsignRequestAction } from "@/app/esign/actions";

/** For a request whose send was not confirmed: one provider lookup by its external id (PR4 flow). */
export function CheckStatusButton({ requestId }: { requestId: string }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => start(async () => setResult(await reconcileEsignRequestAction(requestId)))}
        className="self-start rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-800 disabled:opacity-50"
      >
        {pending ? "Checking…" : "Check status with the provider"}
      </button>
      {result && (
        <p role="status" className={result.ok ? "text-sm text-emerald-700" : "text-sm text-red-700"}>
          {result.message}
        </p>
      )}
    </div>
  );
}
