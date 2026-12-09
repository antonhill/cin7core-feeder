"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";

/** "This document is voided in Cin7": a reason, then the server checks Cin7 before recording anything. */
export function VoidRecovery({ what, disabled, loading, onRecord }: { what: "invoice" | "Sales Order"; disabled: boolean; loading: boolean; onRecord: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer py-1.5 font-medium text-slate-600">{`${what === "invoice" ? "Invoice" : "Sales Order"} voided in Cin7?`}</summary>
      <div className="mt-1 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1"><span className="text-slate-600">Reason (required)</span><input value={reason} onChange={(e) => setReason(e.target.value)} className="h-8 w-64 rounded-md border border-slate-300 px-2" /></label>
        <Button size="sm" variant="secondary" loading={loading} disabled={disabled || !reason.trim()} onClick={() => onRecord(reason)}>Check Cin7 and record</Button>
      </div>
    </details>
  );
}
