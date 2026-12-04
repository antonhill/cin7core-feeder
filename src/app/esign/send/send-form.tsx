"use client";

import { useActionState, useState } from "react";
import { sendQuoteForSignatureAction } from "@/app/esign/actions";

const field = "mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm";
const label = "text-sm font-medium text-slate-800";

export function SendForm({ instances }: { instances: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(sendQuoteForSignatureAction, null);
  const [pdfSource, setPdfSource] = useState<"cin7_attachment" | "upload">("cin7_attachment");
  return (
    <form action={action} className="mt-8 flex flex-col gap-5">
      <label className={label}>
        Cin7 instance
        <select name="instanceId" required className={field} defaultValue={instances.length === 1 ? instances[0].id : ""}>
          <option value="" disabled>
            Choose an instance
          </option>
          {instances.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        Cin7 sale ID
        <input name="saleId" required className={field} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" />
      </label>
      <fieldset className="flex flex-col gap-3">
        <legend className={label}>Recipient</legend>
        <input name="recipientEmail" type="email" required className={field} placeholder="Email address" autoComplete="off" />
        <input name="recipientName" className={field} placeholder="Name (optional)" autoComplete="off" />
        <div className="flex gap-6 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" name="recipientSource" value="cin7_contact" defaultChecked /> The quote&apos;s Cin7 contact
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="recipientSource" value="manual" /> Other address (recorded as manual)
          </label>
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-3">
        <legend className={label}>Quotation PDF</legend>
        <div className="flex gap-6 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" name="pdfSource" value="cin7_attachment" checked={pdfSource === "cin7_attachment"} onChange={() => setPdfSource("cin7_attachment")} /> The sale&apos;s PDF attachment
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="pdfSource" value="upload" checked={pdfSource === "upload"} onChange={() => setPdfSource("upload")} /> Upload the Cin7-printed PDF
          </label>
        </div>
        {pdfSource === "cin7_attachment" ? (
          <input name="attachmentId" className={field} placeholder="Attachment ID (only if the sale has several PDFs)" autoComplete="off" />
        ) : (
          <>
            <input name="pdf" type="file" accept="application/pdf" required className="text-sm" />
            <textarea name="uploadReason" required minLength={3} maxLength={500} className={field} placeholder="Why the Cin7 attachment is not used" />
          </>
        )}
      </fieldset>
      <button type="submit" disabled={pending} className="self-start rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
        {pending ? "Checking and sending…" : "Send for signature"}
      </button>
      {state && (
        <p role="status" className={state.ok ? "text-sm text-emerald-700" : "text-sm text-red-700"}>
          {state.message}
        </p>
      )}
    </form>
  );
}
