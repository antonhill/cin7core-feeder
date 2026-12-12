"use client";

import { pageContainerClass } from "@/app/PageContainer";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ModuleHeader } from "@/app/ModuleHeader";
import { SOLUTION_BUILDER_MODULE } from "@/app/module-nav";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { Select } from "@/components/ui/Select";
import { Status } from "@/components/ui/Status";
import { TOPIGS_GROWER_INPUT } from "@/newquip/grower/fixture";
import {
  createProductAction, discardProductDraftAction, loadBuilderAction, publishProductVersionAction, publishRuleVersionAction, retireProductVersionAction, retireRuleVersionAction,
  saveProductDraftAction, saveRuleSetDraftAction, seedGrowerBuilderAction, testRuleSetAction, submitTemplateForReviewAction, returnTemplateToDraftAction, approveAndPublishTemplateAction, retireTemplateVersionAction, copyTemplateVersionAction, type BuilderView, type RuleTestResult,
} from "./actions";

// Product catalogue and rules (Phase 1A). Estimators draft, a Manager publishes. A published version is frozen: changing a product or rule opens the NEXT draft version, so a quotation
// that was approved against an earlier version never changes.

type Parent = NonNullable<BuilderView["products"]>[number];
type Version = Parent["versions"][number];
interface Comp { id: string; sku: string; description: string; qty: string; unit: "each" | "metre" }
const tone = (s: string) => (s === "PUBLISHED" ? "success" : s === "RETIRED" ? "neutral" : "warning") as "success" | "neutral" | "warning";
const blankComp = (n: number): Comp => ({ id: `c${n}`, sku: "", description: "", qty: "1", unit: "each" });
const toComps = (v: Version | undefined): Comp[] => ((v?.content as Array<{ id: string; sku: string | null; description: string; qtyPerUnit: number | null; unit?: "each" | "metre" }>) ?? []).map((c) => ({ id: c.id, sku: c.sku ?? "", description: c.description, qty: c.qtyPerUnit == null ? "" : String(c.qtyPerUnit), unit: c.unit ?? "each" }));
const toContent = (cs: Comp[]) => cs.map((c) => ({ id: c.id.trim(), sku: c.sku.trim() || null, description: c.description.trim(), identity: c.sku.trim() ? "source_backed" : "unidentified", quantityStatus: c.qty.trim() ? "source_fixed" : "requires_validation", qtyPerUnit: c.qty.trim() ? Number(c.qty) : null, unit: c.unit, evidence: "Entered in the product catalogue" }));

export default function BuilderPage() {
  const [data, setData] = useState<BuilderView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<string | "new" | null>(null);
  const [key, setKey] = useState(""); const [name, setName] = useState(""); const [kind, setKind] = useState("PACKAGE");
  const [comps, setComps] = useState<Comp[]>([blankComp(1)]); const [reason, setReason] = useState("");
  const [ruleSetId, setRuleSetId] = useState(""); const [ruleJson, setRuleJson] = useState(""); const [ruleReason, setRuleReason] = useState("");
  const [testVersion, setTestVersion] = useState(""); const [cfg, setCfg] = useState(JSON.stringify(TOPIGS_GROWER_INPUT, null, 2)); const [result, setResult] = useState<RuleTestResult | null>(null);

  const load = useCallback(() => { loadBuilderAction().then((r) => (r.ok && r.data ? (setData(r.data), setError(null)) : setError(r.error ?? "Unable to load"))); }, []);
  useEffect(load, [load]);
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done: string, after?: () => void) => {
    setBusy(true); setNote(null); setError(null);
    const r = await fn(); setBusy(false);
    if (!r.ok) { setError(r.error ?? "Failed"); return; }
    setNote(done); load(); after?.();
  };
  const product = data?.products?.find((p) => p.id === sel) ?? null;
  const open = (p: Parent | "new") => {
    setNote(null); setError(null); setReason("");
    if (p === "new") { setSel("new"); setKey(""); setName(""); setKind("PACKAGE"); setComps([blankComp(1)]); return; }
    setSel(p.id); setName(p.name); setKey(p.key); setKind(p.kind ?? "PACKAGE"); setComps(toComps(p.versions[0]));
  };
  const upd = (i: number, patch: Partial<Comp>) => setComps(comps.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const canAuthor = !!data?.canAuthor; const canPublish = !!data?.canPublish;
  const unavailable = data && (data.products === null || data.ruleSets === null || data.templates === null);
  const ruleVersions = (data?.ruleSets ?? []).flatMap((r) => r.versions.map((v) => ({ r, v })));

  const VersionRow = ({ v, publish, retire }: { v: Version; publish: (id: string) => Promise<{ ok: boolean; error?: string }>; retire: (id: string) => Promise<{ ok: boolean; error?: string }> }) => (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium">v{v.version}</span><Status tone={tone(v.status)}>{v.status.toLowerCase()}</Status>
      <span className="text-xs text-slate-600">{v.status === "PUBLISHED" || v.status === "RETIRED" ? `published by ${v.publishedByEmail ?? "-"}${v.contentHash ? ` · ${v.contentHash.slice(0, 10)}` : ""}` : `draft by ${v.createdByEmail}`}</span>
      {canPublish && v.status === "DRAFT" && <Button size="sm" disabled={busy} onClick={() => run(() => publish(v.id), `Published version ${v.version}.`)}>Publish</Button>}
      {canPublish && v.status === "PUBLISHED" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => retire(v.id), `Retired version ${v.version}.`)}>Retire</Button>}
    </li>
  );

  return (
    <main className={pageContainerClass("form", "compact")}>
      <ModuleHeader variant="workspace" module={SOLUTION_BUILDER_MODULE}>Product catalogue and rules</ModuleHeader>
      <p className="mt-2 text-sm text-slate-600">Products, packages and quantity rules are versioned. A published version is frozen: changing one opens the next draft, and a quotation approved against an earlier version never changes. Estimators draft; a Manager publishes.</p>
      <div className="mt-2"><Link className="text-sm text-slate-700 underline" href="/newquip-grower">Back to Solution Builder</Link></div>
      {unavailable && <div className="mt-4"><Alert tone="warning">The catalogue activates once the builder database migrations (0135 to 0138) have been applied.</Alert></div>}

      {error && <div className="mt-4"><Alert tone="danger">{error}</Alert></div>}
      {note && <div className="mt-4"><Alert tone="success">{note}</Alert></div>}

      {canPublish && !unavailable && (data?.products?.length ?? 0) === 0 && (
        <div className="mt-4"><Alert tone="info">The catalogue is empty. <Button size="sm" disabled={busy} onClick={() => run(seedGrowerBuilderAction, "Loaded the existing Grower House products and rules as drafts. Review, then publish.")}>Load the existing Grower House definitions</Button></Alert></div>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Panel>
          <PanelTitle>Products and packages</PanelTitle>
          <ul className="mt-2 space-y-1">
            {(data?.products ?? []).map((p) => (
              <li key={p.id}><button type="button" onClick={() => open(p)} className={`w-full rounded-md border px-3 py-2 text-left text-sm ${sel === p.id ? "border-primary bg-primary-subtle" : "border-slate-200 bg-white hover:bg-slate-50"}`}>
                <span className="block font-medium">{p.name}</span><span className="block text-xs text-slate-600">{p.kind?.toLowerCase()}, version {p.versions[0]?.version ?? "-"}, {p.versions[0]?.status.toLowerCase()}</span></button></li>
            ))}
          </ul>
          {canAuthor && !unavailable && <div className="mt-3"><Button size="sm" onClick={() => open("new")}>New product or package</Button></div>}
        </Panel>

        <Panel>
          {sel === null ? <p className="text-sm text-slate-600">Select a product, or create a new one.</p> : (
            <div className="space-y-3">
              <PanelTitle>{sel === "new" ? "New product or package" : `${product?.name ?? ""} - edit as a new version`}</PanelTitle>
              <div className="grid gap-3 sm:grid-cols-3">
                <Input label="Key (permanent)" value={key} onChange={(e) => setKey(e.target.value)} disabled={sel !== "new"} helperText="Lowercase letters, digits, hyphens" />
                <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} disabled={sel !== "new"} />
                <Select label="Kind" value={kind} onChange={(e) => setKind(e.target.value)} disabled={sel !== "new"}><option value="ITEM">Single item</option><option value="PACKAGE">Package (bill of materials)</option></Select>
              </div>
              <div className="space-y-2">
                {comps.map((c, i) => (
                  <div key={i} className="grid grid-cols-[8rem_1fr_5rem_6rem_auto] items-end gap-2">
                    <Input label="Cin7 SKU" hideLabel={i !== 0} value={c.sku} onChange={(e) => upd(i, { sku: e.target.value })} disabled={!canAuthor} />
                    <Input label="Description" hideLabel={i !== 0} value={c.description} onChange={(e) => upd(i, { description: e.target.value })} disabled={!canAuthor} />
                    <Input label="Qty per unit" hideLabel={i !== 0} value={c.qty} inputMode="decimal" onChange={(e) => upd(i, { qty: e.target.value })} disabled={!canAuthor} />
                    <Select label="Unit" hideLabel={i !== 0} value={c.unit} onChange={(e) => upd(i, { unit: e.target.value as "each" | "metre" })} disabled={!canAuthor}><option value="each">each</option><option value="metre">metre</option></Select>
                    {canAuthor && <Button size="sm" variant="secondary" disabled={comps.length <= 1} onClick={() => setComps(comps.filter((_, j) => j !== i))}>Remove</Button>}
                  </div>
                ))}
                {canAuthor && <Button size="sm" variant="secondary" onClick={() => setComps([...comps, blankComp(comps.length + 1)])}>Add component</Button>}
              </div>
              <p className="text-xs text-slate-600">A component with no SKU or no quantity stays a draft: it cannot be published until it is confirmed.</p>
              {canAuthor && (
                <div className="space-y-2">
                  <Input label="Reason for this version" value={reason} onChange={(e) => setReason(e.target.value)} />
                  <Button disabled={busy} onClick={() => run(() => (sel === "new"
                    ? createProductAction({ key, name, kind, components: toContent(comps), reason })
                    : saveProductDraftAction({ productId: sel, components: toContent(comps), reason })), sel === "new" ? "Created the product as a draft." : "Saved the draft.", () => sel === "new" && setSel(null))}>Save draft</Button>
                </div>
              )}
              {product && <ul className="space-y-1 border-t border-slate-200 pt-3">{product.versions.map((v) => <VersionRow key={v.id} v={v} publish={publishProductVersionAction} retire={retireProductVersionAction} />)}
                {canAuthor && product.versions[0]?.status === "DRAFT" && product.versions[0].version > 1 && <li><Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => discardProductDraftAction(product.versions[0].id), "Discarded the draft.")}>Discard open draft</Button></li>}</ul>}
            </div>
          )}
        </Panel>
      </div>

      <Panel className="mt-4">
        <PanelTitle>Quantity rules</PanelTitle>
        <p className="mt-1 text-sm text-slate-600">Rules are data, not code: each rule uses a fixed set of building blocks. Test a version against a sample configuration before it is published. Nothing here is priced or sent anywhere.</p>
        <ul className="mt-2 space-y-2">
          {(data?.ruleSets ?? []).map((r) => (
            <li key={r.id}><div className="text-sm font-medium">{r.name}</div><ul className="ml-3 space-y-1">{r.versions.map((v) => <VersionRow key={v.id} v={v} publish={publishRuleVersionAction} retire={retireRuleVersionAction} />)}</ul></li>
          ))}
          {data && (data.ruleSets?.length ?? 0) === 0 && !unavailable && <li className="text-sm text-slate-600">No rule sets yet.</li>}
        </ul>
        {canAuthor && (data?.ruleSets?.length ?? 0) > 0 && (
          <div className="mt-3 space-y-2 border-t border-slate-200 pt-3">
            <Select label="Edit rules as a new draft" value={ruleSetId} onChange={(e) => { setRuleSetId(e.target.value); const rs = data?.ruleSets?.find((r) => r.id === e.target.value); setRuleJson(rs ? JSON.stringify(rs.versions[0]?.content ?? [], null, 2) : ""); }}>
              <option value="">Choose a rule set</option>{(data?.ruleSets ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            {ruleSetId && (<>
              <label className="block text-sm font-medium text-slate-700">Rules (validated on save; only the supported rule building blocks are accepted)<textarea className="mt-1 h-48 w-full rounded-md border border-slate-300 p-2 font-mono text-xs" value={ruleJson} onChange={(e) => setRuleJson(e.target.value)} /></label>
              <Input label="Reason for this version" value={ruleReason} onChange={(e) => setRuleReason(e.target.value)} />
              <Button size="sm" disabled={busy} onClick={() => { let parsed: unknown = null; try { parsed = JSON.parse(ruleJson); } catch { setError("The rules are not valid JSON."); return; } void run(() => saveRuleSetDraftAction({ ruleSetId, rules: parsed, reason: ruleReason }), "Saved the rules as a draft. Test it, then a Manager can publish."); }}>Save rule draft</Button>
            </>)}
          </div>
        )}
        {ruleVersions.length > 0 && (
          <div className="mt-3 space-y-2 border-t border-slate-200 pt-3">
            <Select label="Rule set version to test" value={testVersion} onChange={(e) => setTestVersion(e.target.value)}>
              <option value="">Choose a version</option>{ruleVersions.map(({ r, v }) => <option key={v.id} value={v.id}>{r.name} v{v.version} ({v.status.toLowerCase()})</option>)}
            </Select>
            <label className="block text-sm font-medium text-slate-700">Sample configuration (JSON)<textarea className="mt-1 h-40 w-full rounded-md border border-slate-300 p-2 font-mono text-xs" value={cfg} onChange={(e) => setCfg(e.target.value)} /></label>
            <Button size="sm" disabled={busy || !testVersion} onClick={async () => {
              setBusy(true); setError(null); setResult(null);
              let parsed: unknown = null; try { parsed = JSON.parse(cfg); } catch { setBusy(false); setError("The sample configuration is not valid JSON."); return; }
              const r = await testRuleSetAction({ versionId: testVersion, configuration: parsed }); setBusy(false);
              if (!r.ok || !r.data) { setError(r.error ?? "Test failed"); return; }
              setResult(r.data);
            }}>Run test</Button>
            {result && (
              <div className="text-sm">
                {!result.valid && <Alert tone="danger">{result.issues.join(" ")}</Alert>}
                {result.valid && <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200"><table className="w-full table-fixed border-collapse text-left text-xs">
                  <colgroup><col /><col className="w-40" /><col className="w-24" /><col className="w-24" /></colgroup>
                  <thead className="bg-slate-100 text-xs font-semibold text-slate-800"><tr><th scope="col" className="px-3 py-2">Item</th><th scope="col" className="px-3 py-2">Basis</th><th scope="col" className="border-l border-slate-200 px-3 py-2 text-right">Per room</th><th scope="col" className="px-3 py-2 text-right">Project</th></tr></thead>
                  <tbody>{result.lines.map((l) => <tr key={l.itemKey} className="border-b border-slate-200"><td className="px-3 py-2 text-slate-800">{l.label}</td><td className="px-3 py-2 text-slate-700">{l.basis.replace(/_/g, " ")}</td><td className="border-l border-slate-200 bg-primary-subtle/70 px-3 py-2 text-right tabular-nums">{l.quantityPerRoom ?? "-"}</td><td className="bg-primary-subtle/70 px-3 py-2 text-right tabular-nums">{l.projectQuantity ?? "-"}</td></tr>)}</tbody></table></div>}
              </div>
            )}
          </div>
        )}
      </Panel>

      <Panel className="mt-4">
        <PanelTitle>Quote templates</PanelTitle>
        <p className="mt-1 text-sm text-slate-600">A template version moves draft, review, published, retired. It is reviewed before it is published; a Manager approves and publishes. Publishing freezes the exact rule set and product versions it uses. Copying starts a new template with its source recorded.</p>
        <ul className="mt-2 space-y-2">
          {(data?.templates ?? []).map((t) => (
            <li key={t.id}><div className="text-sm font-medium">{t.name}</div>
              <ul className="ml-3 space-y-1">{t.versions.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">v{v.version}</span><Status tone={v.status === "PUBLISHED" ? "success" : v.status === "RETIRED" ? "neutral" : "warning"}>{v.status.toLowerCase()}</Status>
                  <span className="text-xs text-slate-600">{v.status === "PUBLISHED" || v.status === "RETIRED" ? `approved by ${v.approvedByEmail ?? "-"}${v.contentHash ? ` · ${v.contentHash.slice(0, 10)}` : ""}` : v.status === "REVIEW" ? `submitted by ${v.submittedByEmail ?? "-"}` : `draft by ${v.createdByEmail}`}</span>
                  {canAuthor && v.status === "DRAFT" && <Button size="sm" disabled={busy} onClick={() => run(() => submitTemplateForReviewAction(v.id), "Submitted for review.")}>Submit for review</Button>}
                  {canPublish && v.status === "REVIEW" && <><Button size="sm" disabled={busy} onClick={() => run(async () => { const r = await approveAndPublishTemplateAction(v.id); if (!r.ok && /reason for approving your own/i.test(r.error ?? "")) { const why = window.prompt("You submitted this version. Why is it being approved by you?"); return why ? approveAndPublishTemplateAction(v.id, why) : r; } return r; }, "Approved and published.")}>Approve and publish</Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => { const n = window.prompt("Why is it being returned to draft?"); if (n) void run(() => returnTemplateToDraftAction(v.id, n), "Returned to draft."); }}>Return to draft</Button></>}
                  {canPublish && v.status === "PUBLISHED" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => retireTemplateVersionAction(v.id), "Retired.")}>Retire</Button>}
                  {canAuthor && <Button size="sm" variant="secondary" disabled={busy} onClick={() => { const k = window.prompt("Key for the copy (lowercase, hyphens)", `${t.key}-copy`); if (k) void run(() => copyTemplateVersionAction({ versionId: v.id, key: k, name: `${t.name} (copy)`, reason: `Copied from ${t.name} v${v.version}` }), "Copied into a new draft template."); }}>Copy</Button>}
                </li>))}</ul></li>
          ))}
          {data && (data.templates?.length ?? 0) === 0 && !unavailable && <li className="text-sm text-slate-600">No templates yet.</li>}
        </ul>
      </Panel>
    </main>
  );
}
