"use client";

import { useId, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Status } from "@/components/ui/Status";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { CatalogueProduct } from "@/lib/projects/catalogue-search";
import { searchVariationProductsAction } from "../variation-billing-actions";

// Searchable Cin7 product selector for a variation's physical scope. Search by SKU or description over the synced catalogue; picking a result fills
// the identifying details (the server re-reads them from the catalogue and refuses anything not in it). Stock is informational only: "?" = unknown,
// never zero, and an out-of-stock product can still be chosen. A variation with no products is a service-only variation.
export interface PickedProduct { sku: string; description: string; quantity: string; /** Cin7 product type from the catalogue (informational). */ type?: string; /** The quantity depends on the layout: no formula, a manager confirms it per quotation. */ confirm?: boolean }

export function VariationProductPicker({ picked, onChange, disabled, quantityLabel = "Quantity", withConfirm = false, extra, searchAction }: {
  /** Override the catalogue search (the Sale mapping picker uses the Manager-role search). Defaults to the variation (org owner/admin) search. */
  searchAction?: (q: string) => Promise<{ ok: boolean; error?: string; data?: import("@/lib/projects/catalogue-search").CatalogueResult }>;
  picked: PickedProduct[]; onChange: (p: PickedProduct[]) => void; disabled?: boolean;
  /** Label of the quantity box (package mapping uses "SKU units per 1 quoted unit"). */
  quantityLabel?: string;
  /** Package mapping: the quantity is a rate per quoted unit and may be left for a manager to confirm (layout-dependent). Every selected product is a sellable SKU: stock or Cin7 assembly. */
  withConfirm?: boolean;
  /** Optional per-line note, e.g. the converted quantity. */
  extra?: (p: PickedProduct) => string | null;
}) {
  const uid = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CatalogueProduct[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const search = async () => {
    setBusy(true); setError(null);
    const r = await (searchAction ?? searchVariationProductsAction)(query);
    if (r.ok && r.data) { setResults(r.data.products); setNote(r.data.detail); } else { setResults(null); setError(r.error ?? "Search failed."); }
    setBusy(false);
  };
  const add = (p: CatalogueProduct) => { if (!picked.some((x) => x.sku === p.sku)) onChange([...picked, { sku: p.sku, description: p.name, quantity: "1", type: p.type }]); };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Input label="Search Cin7 products (SKU or description)" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !busy) void search(); }} />
        <Button size="sm" variant="secondary" disabled={busy || disabled || query.trim().length < 2} aria-describedby={`${uid}-why`} onClick={search}>{busy ? "Searching…" : "Search"}</Button>
      </div>
      <p id={`${uid}-why`} className="text-xs text-slate-600">{disabled ? "Another action is in progress." : busy ? "" : query.trim().length < 2 ? "Type at least 2 characters to search." : ""}</p>
      {error && <Alert tone="danger">{error}</Alert>}
      {note && results && <p className="text-xs text-slate-600">{note}</p>}
      {results && results.length > 0 && (
        <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded border border-slate-200 text-sm">
          {results.map((p) => (
            <li key={p.sku} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="font-mono">{p.sku}</span><span className="text-slate-700">{p.name}</span>
              <Status tone={p.stocked ? "neutral" : "warning"}>{p.type}</Status>
              {!p.active && <Status tone="danger">inactive</Status>}
              <span className="text-xs text-slate-600">stock {p.available === null ? "?" : p.available}</span>
              {(() => { const why = disabled ? "Another action is in progress." : !p.stocked ? "Cannot be added: not a stocked product." : !p.active ? "Cannot be added: inactive in Cin7." : null; return (
                <>
                  {why && <span id={`${uid}-${p.sku}-why`} className="ml-auto text-xs text-slate-700">{why}</span>}
                  <Button size="sm" variant="secondary" className={why ? "" : "ml-auto"} disabled={disabled || !p.stocked || !p.active || picked.some((x) => x.sku === p.sku)} aria-describedby={why ? `${uid}-${p.sku}-why` : undefined} onClick={() => add(p)}>{picked.some((x) => x.sku === p.sku) ? "Added" : "Add"}</Button>
                </>); })()}
            </li>
          ))}
        </ul>
      )}
      {picked.length === 0 ? (
        <p className="text-xs text-slate-600">{withConfirm ? "No products selected yet." : "No products selected: this will be a service-only variation (no stock SKU is invented)."}</p>
      ) : (
        <ul className="space-y-2">
          {picked.map((p, i) => (
            <li key={p.sku} className="flex flex-wrap items-end gap-2">
              <div className="min-w-48"><div className="font-mono text-sm">{p.sku}{p.type && <span className="ml-2 font-sans text-xs text-slate-600">{p.type}</span>}</div><div className="text-xs text-slate-600">{p.description}</div></div>
              <Input label={quantityLabel} value={p.quantity} inputMode="decimal" disabled={p.confirm} onChange={(e) => onChange(picked.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
              {withConfirm && (
                <label className="flex items-center gap-1 pb-2 text-xs text-slate-600"><input type="checkbox" checked={p.confirm ?? false} onChange={(e) => onChange(picked.map((x, j) => (j === i ? { ...x, confirm: e.target.checked } : x)))} /> Quantity depends on the layout: a manager confirms it per quotation</label>
              )}
              {extra && <span className="pb-2 text-xs text-slate-600">{extra(p)}</span>}
              <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onChange(picked.filter((_, j) => j !== i))}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
