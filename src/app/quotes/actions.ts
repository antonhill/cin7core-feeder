"use server";

import { createServiceRoleClient } from "@/supabase/server";
import { requireModuleAccess, requireModuleWrite } from "@/lib/authorization";
import { QUOTES_MODULE } from "@/app/module-nav";
import { isNewquipPocOrg, NEWQUIP_POC_CIN7_INSTANCE_ID } from "@/newquip/access";
import { SETTLING_MESSAGE, hasSettled } from "@/lib/projects/posting-staleness";
import { newquipQuoteSubmitGate, toolboxQuoteWritesEnabled } from "@/newquip/toolbox-quote-write";
import { resolveQuoteLines, productSkusFor, type QuoteLineDraft } from "@/lib/quote-build";
import { loadCin7Credentials } from "@/cin7/load-credentials";
import { guardProductionCin7Write } from "@/lib/cin7-control/production-write-guard";
import { TOOLBOX_QUOTE_SUBMIT_ACTION, toolboxQuoteSubmitPayload } from "@/lib/cin7-control/toolbox-quote-payload";
import { enterWritePermit } from "@/lib/cin7-control/production-write-permit";
import { fetchCustomerDefaults, type Cin7CustomerDefaults } from "@/cin7/customers";
import { fetchProductTierPrices } from "@/cin7/products";
import {
  createSaleQuote,
  findSaleByExternalId,
  SaleQuoteCreateError,
  type SaleQuoteLineInput,
  type SaleQuoteChargeInput,
} from "@/cin7/sale-quote-write";
import {
  claimQuoteCreation,
  settleQuoteCreation,
  releaseQuoteCreation,
  markQuoteCreationAmbiguous,
  discardQuoteClaim,
  readQuoteClaim,
  QUOTE_CLAIM_TTL_SECONDS,
} from "@/lib/quote-submit";
import {
  fetchAllLocations,
  fetchAllPriceTiers,
  fetchAllCompanyContacts,
  fetchAllTaxRules,
  type Cin7PriceTier,
  type Cin7TaxRule,
} from "@/cin7/reference-lookups";

// Draft CRUD for the Quotation + Margin module.
//
// Cost integrity (brief: "Never trust client-calculated financial totals"): the client sends only
// the commercial inputs (product, qty, price, discount, tax mode). This layer sources each product's
// cost from the org's own synced Cin7 Average Cost (products.average_cost) and recomputes every
// margin + the footer via the pure engine — the client's numbers are never persisted.
//
// Auth: reads use requireModuleAccess('/quotes'); mutations use requireModuleWrite('/quotes')
// (module access + a writing plan — the recorded decision; no AAL2). Writes go through the
// service-role client, same convention as every other write table in this app (RLS has no client
// write policy).

export interface QuoteActionResult<T> {
  ok: boolean;
  error?: string;
  data?: T;
}

/** A line as submitted by the builder (inputs only — cost + computed figures are server-owned). */
export type QuoteLineDraftInput = QuoteLineDraft;

export interface QuoteDraftInput {
  /** Present = update that draft; absent = create a new draft. */
  quoteId?: string;
  instanceId: string;
  customerName?: string;
  cin7CustomerId?: string;
  priceTier?: string;
  salesRep?: string;
  location?: string;
  taxInclusive?: boolean;
  notes?: string;
  lines: QuoteLineDraftInput[];
}

export interface QuoteSummary {
  id: string;
  instanceId: string;
  status: string;
  customerName: string | null;
  currency: string;
  subtotalExTax: number;
  totalIncTax: number;
  overallMarginPct: number | null;
  excludedFromMarginCount: number;
  cin7QuoteNumber: string | null;
  updatedAt: string;
}

export interface QuoteLineDetail extends QuoteLineDraftInput {
  lineNumber: number;
  averageCost: number | null;
  revenueExTax: number;
  estimatedCost: number | null;
  estimatedGp: number | null;
  marginPct: number | null;
}

export interface QuoteDetail extends QuoteSummary {
  cin7CustomerId: string | null;
  priceTier: string | null;
  salesRep: string | null;
  location: string | null;
  taxInclusive: boolean;
  notes: string | null;
  taxTotal: number;
  estimatedCost: number;
  estimatedGp: number;
  marginRevenueExTax: number;
  costedLineCount: number;
  /** 'overall' = margin covers everything; 'products_only' = a charge was deliberately excluded. */
  marginScope: string;
  cin7SaleId: string | null;
  createdByEmail: string | null;
  lines: QuoteLineDetail[];
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : "Unknown error";
}

export interface QuoteProductHit {
  sku: string;
  name: string;
  averageCost: number | null;
  /** This product's synced price per tier, keyed by tier_code ("Tier1".."Tier10"). Drives the auto unit price. */
  tierPrices: Record<string, number>;
  /** Cin7 Service-type item — not a stock product; the builder adds it as a CHARGE, not a product line. */
  isService: boolean;
}

/**
 * Search the org's synced product catalogue for the builder's line picker. Returns SKU, name and
 * the Cin7 Average Cost (the quote's cost basis) so the builder can show a live margin the moment a
 * product is chosen — a fast local read, no live Cin7 call during interactive building. The query is
 * sanitised to a safe charset before going into the PostgREST or() filter (no filter injection).
 */
export async function searchQuoteProductsAction(query: string): Promise<QuoteActionResult<QuoteProductHit[]>> {
  try {
    const { orgId } = await requireModuleAccess(QUOTES_MODULE.href, { toolbox: true });
    const safe = (query ?? "").replace(/[^\w\s-]/g, "").trim();
    if (safe.length < 2) return { ok: true, data: [] };
    const db = createServiceRoleClient();
    const like = `%${safe}%`;
    const { data, error } = await db
      .from("products")
      .select("sku, name, average_cost, cin7_type")
      .eq("org_id", orgId)
      .eq("active", true)
      .or(`sku.ilike.${like},name.ilike.${like}`)
      .order("sku", { ascending: true })
      .limit(20);
    if (error) throw new Error(error.message);

    // Attach each product's synced tier prices (price_tiers.tier_code = "Tier1".."Tier10")
    // so the builder can auto-fill the unit price from the chosen tier without a Cin7 call.
    const skus = (data ?? []).map((p) => p.sku);
    const pricesBySku = new Map<string, Record<string, number>>();
    if (skus.length > 0) {
      const { data: tiers, error: tErr } = await db
        .from("price_tiers")
        .select("product_sku, tier_code, amount")
        .eq("org_id", orgId)
        .in("product_sku", skus);
      if (tErr) throw new Error(tErr.message);
      for (const t of tiers ?? []) {
        const m = pricesBySku.get(t.product_sku) ?? {};
        m[t.tier_code] = Number(t.amount);
        pricesBySku.set(t.product_sku, m);
      }
    }

    const hits: QuoteProductHit[] = (data ?? []).map((p) => ({
      sku: p.sku,
      name: p.name,
      averageCost: p.average_cost == null ? null : Number(p.average_cost),
      tierPrices: pricesBySku.get(p.sku) ?? {},
      isService: p.cin7_type === "Service",
    }));
    return { ok: true, data: hits };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

/**
 * Live-fetch a product's current tier prices from Cin7 when it's added to a quote — always current,
 * unlike the synced price_tiers (which only holds non-zero tiers from the last import). Keyed
 * "Tier1".."Tier10". Read-only.
 */
export async function getProductTierPricesAction(instanceId: string, sku: string): Promise<QuoteActionResult<Record<string, number>>> {
  if (!instanceId || !sku) return { ok: false, error: "Missing instance or SKU." };
  try {
    const { orgId } = await requireModuleAccess(QUOTES_MODULE.href, { toolbox: true });
    const db = createServiceRoleClient();
    const creds = await loadCin7Credentials(db, orgId, instanceId);
    const prices = await fetchProductTierPrices(creds, sku);
    return { ok: true, data: prices };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export interface QuoteCustomerHit {
  name: string;
  /** The customer's Cin7 defaults — used to pre-fill the quote when the customer is chosen. */
  priceTier: string | null;
  salesRep: string | null;
  location: string | null;
  taxRule: string | null;
}

/**
 * Search the org's synced customers for the quote's customer picker (no free-typing — a customer
 * that doesn't match Cin7 fails on submit). Returns the customer's own default price tier / sales
 * rep / location so the builder can pre-fill them. Fast local read of the synced `customers` table.
 */
export async function searchQuoteCustomersAction(query: string): Promise<QuoteActionResult<QuoteCustomerHit[]>> {
  try {
    const { orgId } = await requireModuleAccess(QUOTES_MODULE.href, { toolbox: true });
    const safe = (query ?? "").replace(/[^\w\s.&'-]/g, "").trim();
    if (safe.length < 2) return { ok: true, data: [] };
    const db = createServiceRoleClient();
    const { data, error } = await db
      .from("customers")
      .select("name, price_tier, sales_representative, location, tax_rule")
      .eq("org_id", orgId)
      .ilike("name", `%${safe}%`)
      .order("name", { ascending: true })
      .limit(20);
    if (error) throw new Error(error.message);
    const hits: QuoteCustomerHit[] = (data ?? []).map((c) => ({
      name: c.name,
      priceTier: c.price_tier ?? null,
      salesRep: c.sales_representative ?? null,
      location: c.location ?? null,
      taxRule: c.tax_rule ?? null,
    }));
    return { ok: true, data: hits };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export type QuoteCustomerResolved = Cin7CustomerDefaults;

/**
 * Live-fetch the picked customer's CURRENT Cin7 sale defaults (tax rule / price tier / sales rep /
 * location) so the builder isn't bound to the last Migrate pull. One targeted Cin7 lookup by name.
 */
export async function resolveQuoteCustomerAction(
  instanceId: string,
  customerName: string,
): Promise<QuoteActionResult<QuoteCustomerResolved | null>> {
  if (!instanceId || !customerName) return { ok: false, error: "Choose an instance and a customer." };
  try {
    const { orgId } = await requireModuleAccess(QUOTES_MODULE.href, { toolbox: true });
    const db = createServiceRoleClient();
    const creds = await loadCin7Credentials(db, orgId, instanceId);
    const defaults = await fetchCustomerDefaults(creds, customerName);
    return { ok: true, data: defaults };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export interface QuoteReferenceData {
  locations: string[];
  priceTiers: Cin7PriceTier[];
  salesReps: string[];
  taxRules: Cin7TaxRule[];
}

/**
 * Load the pick-lists the builder's Location / Price tier / Sales rep selectors need, LIVE from the
 * chosen instance's Cin7 reference books (locations `/ref/location`, tiers `/ref/priceTier`, reps
 * `/me/contacts`). Fetched once when an instance is selected; the lists are small. loadCin7Credentials
 * scopes by (instance, org) and throws otherwise, so it doubles as the instance-belongs-to-org check.
 */
export async function loadQuoteReferenceDataAction(instanceId: string): Promise<QuoteActionResult<QuoteReferenceData>> {
  if (!instanceId) return { ok: false, error: "Choose a Cin7 instance." };
  try {
    const { orgId } = await requireModuleAccess(QUOTES_MODULE.href, { toolbox: true });
    const db = createServiceRoleClient();
    const creds = await loadCin7Credentials(db, orgId, instanceId);
    const [locations, priceTiers, salesReps, taxRules] = await Promise.all([
      fetchAllLocations(creds).then((ls) => ls.map((l) => l.name)),
      fetchAllPriceTiers(creds),
      fetchAllCompanyContacts(creds),
      fetchAllTaxRules(creds),
    ]);
    const uniqueSorted = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));
    return { ok: true, data: { locations: uniqueSorted(locations), priceTiers, salesReps, taxRules } };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

/** List this org's quotes, newest first; optionally scoped to one instance. Read-only. */
export async function listQuotesAction(instanceId?: string): Promise<QuoteActionResult<QuoteSummary[]>> {
  try {
    const { orgId } = await requireModuleAccess(QUOTES_MODULE.href, { toolbox: true });
    const db = createServiceRoleClient();
    let q = db
      .from("quotes")
      .select(
        "id, instance_id, status, customer_name, currency, subtotal_ex_tax, total_inc_tax, overall_margin_pct, excluded_from_margin_count, cin7_quote_number, updated_at",
      )
      .eq("org_id", orgId)
      .order("updated_at", { ascending: false });
    if (instanceId) q = q.eq("instance_id", instanceId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const rows: QuoteSummary[] = (data ?? []).map((r) => ({
      id: r.id,
      instanceId: r.instance_id,
      status: r.status,
      customerName: r.customer_name,
      currency: r.currency,
      subtotalExTax: Number(r.subtotal_ex_tax),
      totalIncTax: Number(r.total_inc_tax),
      overallMarginPct: r.overall_margin_pct == null ? null : Number(r.overall_margin_pct),
      excludedFromMarginCount: Number(r.excluded_from_margin_count),
      cin7QuoteNumber: r.cin7_quote_number,
      updatedAt: r.updated_at,
    }));
    return { ok: true, data: rows };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

/** Load one quote (header + lines) belonging to this org. Read-only. */
export async function getQuoteAction(quoteId: string): Promise<QuoteActionResult<QuoteDetail>> {
  if (!quoteId) return { ok: false, error: "Missing quote id." };
  try {
    const { orgId } = await requireModuleAccess(QUOTES_MODULE.href, { toolbox: true });
    const db = createServiceRoleClient();
    const { data: h, error: hErr } = await db.from("quotes").select("*").eq("org_id", orgId).eq("id", quoteId).maybeSingle();
    if (hErr) throw new Error(hErr.message);
    if (!h) return { ok: false, error: "Quote not found." };

    const { data: lineRows, error: lErr } = await db
      .from("quote_lines")
      .select("*")
      .eq("quote_id", quoteId)
      .order("line_number", { ascending: true });
    if (lErr) throw new Error(lErr.message);

    const lines: QuoteLineDetail[] = (lineRows ?? []).map((l) => ({
      lineType: l.line_type === "charge" ? "charge" : "product",
      cin7ProductId: l.cin7_product_id,
      productSku: l.product_sku,
      productName: l.product_name,
      quantity: Number(l.quantity),
      unitPrice: Number(l.unit_price),
      discountPct: Number(l.discount_pct),
      taxRatePct: Number(l.tax_rate_pct),
      lineNumber: Number(l.line_number),
      averageCost: l.average_cost == null ? null : Number(l.average_cost),
      marginIncluded: Boolean(l.margin_included),
      revenueExTax: Number(l.revenue_ex_tax),
      estimatedCost: l.estimated_cost == null ? null : Number(l.estimated_cost),
      estimatedGp: l.estimated_gp == null ? null : Number(l.estimated_gp),
      marginPct: l.margin_pct == null ? null : Number(l.margin_pct),
    }));

    return {
      ok: true,
      data: {
        id: h.id,
        instanceId: h.instance_id,
        status: h.status,
        customerName: h.customer_name,
        cin7CustomerId: h.cin7_customer_id,
        priceTier: h.price_tier,
        salesRep: h.sales_rep,
        location: h.location,
        currency: h.currency,
        taxInclusive: Boolean(h.tax_inclusive),
        notes: h.notes,
        subtotalExTax: Number(h.subtotal_ex_tax),
        taxTotal: Number(h.tax_total),
        totalIncTax: Number(h.total_inc_tax),
        estimatedCost: Number(h.estimated_cost),
        estimatedGp: Number(h.estimated_gp),
        marginRevenueExTax: Number(h.margin_revenue_ex_tax),
        overallMarginPct: h.overall_margin_pct == null ? null : Number(h.overall_margin_pct),
        costedLineCount: Number(h.costed_line_count),
        excludedFromMarginCount: Number(h.excluded_from_margin_count),
        marginScope: h.margin_scope ?? "overall",
        cin7SaleId: h.cin7_sale_id,
        cin7QuoteNumber: h.cin7_quote_number,
        createdByEmail: h.created_by_email,
        updatedAt: h.updated_at,
        lines,
      },
    };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

/**
 * Create or update a DRAFT quote. Sources cost server-side, recomputes all margins + totals, and
 * replaces the quote's lines. A quote already submitted to Cin7 is frozen — it can't be edited here.
 */
export async function saveQuoteAction(input: QuoteDraftInput): Promise<QuoteActionResult<{ quoteId: string }>> {
  try {
    if (!input?.instanceId) return { ok: false, error: "Choose a Cin7 instance." };
    const { orgId, email } = await requireModuleWrite(QUOTES_MODULE.href, { toolbox: true });
    const db = createServiceRoleClient();

    // The instance must belong to THIS org — never trust a client-supplied instance id.
    const { data: inst, error: instErr } = await db
      .from("cin7_instances")
      .select("id")
      .eq("id", input.instanceId)
      .eq("org_id", orgId)
      .maybeSingle();
    if (instErr) throw new Error(instErr.message);
    if (!inst) return { ok: false, error: "That instance doesn't belong to your organization." };

    // Including a charge in the margin requires a valid, non-negative estimated cost (brief §4) —
    // never silently infer 0. The UI enforces this too, but the server is authoritative.
    for (const l of input.lines ?? []) {
      if (l.lineType === "charge" && l.marginIncluded === true) {
        const cost = Number(l.estimatedCost);
        if (l.estimatedCost == null || !Number.isFinite(cost)) {
          return { ok: false, error: "Enter an estimated shipping cost before including shipping in margin." };
        }
        if (cost < 0) return { ok: false, error: "Estimated cost can't be negative." };
      }
    }

    // Source cost server-side from the org's synced Cin7 Average Cost. Never from the client.
    const skus = productSkusFor(input.lines);
    const costBySku = new Map<string, number | null>();
    if (skus.length > 0) {
      const { data: prods, error: pErr } = await db
        .from("products")
        .select("sku, average_cost")
        .eq("org_id", orgId)
        .in("sku", skus);
      if (pErr) throw new Error(pErr.message);
      for (const p of prods ?? []) {
        costBySku.set(String(p.sku).trim(), p.average_cost == null ? null : Number(p.average_cost));
      }
    }

    const { lines, totals } = resolveQuoteLines(input.lines ?? [], costBySku, {
      taxInclusive: input.taxInclusive === true,
    });

    // The headline margin is 'products_only' when a revenue-bearing charge is deliberately excluded,
    // otherwise 'overall' — drives the summary label ("Estimated margin (shipping excluded)").
    const marginScope = (input.lines ?? []).some(
      (l) => l.lineType === "charge" && l.marginIncluded !== true && (Number(l.unitPrice) || 0) > 0,
    )
      ? "products_only"
      : "overall";

    const nowIso = new Date().toISOString();
    const header = {
      org_id: orgId,
      instance_id: input.instanceId,
      margin_scope: marginScope,
      customer_name: input.customerName ?? null,
      cin7_customer_id: input.cin7CustomerId ?? null,
      price_tier: input.priceTier ?? null,
      sales_rep: input.salesRep ?? null,
      location: input.location ?? null,
      tax_inclusive: input.taxInclusive === true,
      notes: input.notes ?? null,
      subtotal_ex_tax: totals.subtotalExTax,
      tax_total: totals.taxTotal,
      total_inc_tax: totals.totalIncTax,
      estimated_cost: totals.estimatedCost,
      estimated_gp: totals.estimatedGP,
      margin_revenue_ex_tax: totals.marginRevenueExTax,
      overall_margin_pct: totals.overallMarginPct,
      costed_line_count: totals.costedLineCount,
      excluded_from_margin_count: totals.excludedFromMarginCount,
      updated_at: nowIso,
    };

    let quoteId = input.quoteId ?? "";

    if (quoteId) {
      // Update: the quote must exist, belong to this org, and still be an editable draft.
      const { data: existing, error: exErr } = await db
        .from("quotes")
        .select("id, status, customer_name, instance_id")
        .eq("org_id", orgId)
        .eq("id", quoteId)
        .maybeSingle();
      if (exErr) throw new Error(exErr.message);
      if (!existing) return { ok: false, error: "Quote not found." };
      if (existing.status !== "draft") {
        return { ok: false, error: "This quote has been submitted to Cin7 and can no longer be edited." };
      }
      // Recovery finds an earlier attempt by customer and instance, so neither may change while one is unresolved.
      if (existing.customer_name !== header.customer_name || existing.instance_id !== header.instance_id) {
        const { data: claims, error: cErr } = await db.from("quote_creation_claims").select("status").eq("org_id", orgId).eq("idempotency_key", quoteId);
        if (cErr) throw new Error(cErr.message);
        if (claims?.length) return { ok: false, error: "An earlier Cin7 attempt is unresolved. Submit without changing the customer or instance first." };
      }
      const { data: saved, error: upErr } = await db.from("quotes").update(header).eq("org_id", orgId).eq("id", quoteId).eq("status", "draft").select("id");
      if (upErr) throw new Error(upErr.message);
      // A submit took the quote between the read and this write: its lines must not be replaced.
      if (!saved?.length) return { ok: false, error: "This quote is being submitted to Cin7 and can no longer be edited. Nothing was saved." };
    } else {
      const { data: created, error: insErr } = await db
        .from("quotes")
        .insert({ ...header, status: "draft", created_by_email: email })
        .select("id")
        .single();
      if (insErr) throw new Error(insErr.message);
      quoteId = created.id;
    }

    // A submit may have taken the quote since the header update: its lines must then stay as they are. (Not atomic with the replacement below; that needs a database function.)
    if (input.quoteId) {
      const { data: still, error: stErr } = await db.from("quotes").select("status").eq("org_id", orgId).eq("id", quoteId).maybeSingle();
      if (stErr) throw new Error(stErr.message);
      if (still?.status !== "draft") return { ok: false, error: "This quote is being submitted to Cin7, so its lines were not changed. Check it before editing again." };
    }

    // Replace-all lines: a draft editor sends the full current line set each save.
    const { error: delErr } = await db.from("quote_lines").delete().eq("quote_id", quoteId);
    if (delErr) throw new Error(delErr.message);
    if (lines.length > 0) {
      const cost_snapshot_at = nowIso;
      const rows = lines.map((l) => ({ ...l, quote_id: quoteId, org_id: orgId, cost_snapshot_at }));
      const { error: linesErr } = await db.from("quote_lines").insert(rows);
      if (linesErr) throw new Error(linesErr.message);
    }

    return { ok: true, data: { quoteId } };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export interface SubmitQuoteResult {
  cin7SaleId: string;
  cin7QuoteNumber: string | null;
  warning?: string;
}

/** Every stored value the Cin7 payload is built from (ids and timestamps excluded), for "did it change since it was read?". */
function sentContent(q: Record<string, unknown>, lines: ReadonlyArray<Record<string, unknown>>): string {
  const pick = (row: Record<string, unknown>, keys: string[]) => keys.map((k) => row[k] ?? null);
  return JSON.stringify([
    pick(q, ["instance_id", "customer_name", "location", "tax_inclusive", "price_tier", "sales_rep", "notes", "overall_margin_pct", "margin_scope", "estimated_gp", "margin_revenue_ex_tax"]),
    lines.map((l) => pick(l, ["line_type", "product_sku", "product_name", "quantity", "unit_price", "discount_pct"])),
  ]);
}

/**
 * Create the quote in Cin7 Core (the money path). Mirrors the PO/Stock-Transfer safety pattern:
 * a fail-closed idempotency claim (quote_creation_claim) guards against duplicate creates, an
 * ExternalID (QUOTE-<id>) enables reconciliation, and an ambiguous (network) outcome is never
 * blindly retried — the next attempt reconciles by ExternalID first. The customer's tax rule is
 * taken LIVE from Cin7 at submit. Charge lines (e.g. Freight) are sent as Cin7 AdditionalCharges with the same tax rule.
 */
export async function submitQuoteAction(quoteId: string, productionConfirmationId?: string): Promise<QuoteActionResult<SubmitQuoteResult>> {
  if (!quoteId) return { ok: false, error: "Missing quote id." };
  try {
    const { orgId, userId, email } = await requireModuleWrite(QUOTES_MODULE.href, { toolbox: true });
    // NewQuip POC: creating Cin7 quotations from this Toolbox is controlled by its OWN switch (NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED, src/newquip/toolbox-quote-write.ts), independent of the
    // NewQuip Grower Cin7 write switch. Default OFF: refused on the server, by the organisation's immutable id, BEFORE anything is read or sent to Cin7; it does not depend on the UI.
    // Reading and saving drafts is unaffected, and every other organisation behaves exactly as before.
    const newquip = isNewquipPocOrg(orgId);
    if (newquip && !toolboxQuoteWritesEnabled(process.env)) {
      const off = newquipQuoteSubmitGate(process.env, NEWQUIP_POC_CIN7_INSTANCE_ID);
      return { ok: false, error: off.ok ? "Creating Cin7 quotations from the Toolbox is not enabled for this organization yet. Nothing was sent to Cin7." : off.error };
    }
    const db = createServiceRoleClient();

    const { data: q, error: qErr } = await db.from("quotes").select("*").eq("org_id", orgId).eq("id", quoteId).maybeSingle();
    if (qErr) throw new Error(qErr.message);
    if (!q) return { ok: false, error: "Quote not found." };
    if (q.status === "submitted" && q.cin7_sale_id) {
      return { ok: true, data: { cin7SaleId: q.cin7_sale_id, cin7QuoteNumber: q.cin7_quote_number } };
    }
    // 'submitting' is retried only once the earlier attempt has settled (below).
    if (!["draft", "failed", "submitting"].includes(q.status)) {
      return { ok: false, error: `This quote can't be submitted (status: ${q.status}).` };
    }
    if (newquip) {
      // The switch is on: the quotation must target the NewQuip POC Cin7 instance (never another instance, whatever id the saved quote carries).
      const g = newquipQuoteSubmitGate(process.env, q.instance_id);
      if (!g.ok) return { ok: false, error: g.error };
    }
    if (!q.customer_name) return { ok: false, error: "Choose a customer before submitting." };
    if (!q.location) return { ok: false, error: "Choose a location before submitting." };

    const { data: lineRows, error: lErr } = await db.from("quote_lines").select("*").eq("quote_id", quoteId).order("line_number");
    if (lErr) throw new Error(lErr.message);
    const productLines = (lineRows ?? []).filter((l) => l.line_type !== "charge" && l.product_sku);
    const chargeLines = (lineRows ?? []).filter((l) => l.line_type === "charge");
    if (productLines.length === 0) return { ok: false, error: "Add at least one product line before submitting." };
    if (newquip) {
      // PRODUCTION control (default OFF): in an unrestricted Production the NewQuip company needs the separate switch, the exact allowlist entry, the matching Cin7 company, a single active
      // instance and a single-use Manager confirmation of THIS write. It also stops the Cin7 gateway itself, so the Toolbox quote switch above can never open it on its own.
      const pg = await guardProductionCin7Write(db, process.env, { orgId, instanceId: q.instance_id, action: TOOLBOX_QUOTE_SUBMIT_ACTION, payload: toolboxQuoteSubmitPayload({ quoteId, instanceId: q.instance_id, customer: q.customer_name, location: q.location }, lineRows ?? []), confirmationId: productionConfirmationId ?? null, actor: { userId, email: email ?? "unknown" } });
      if (!pg.ok) return { ok: false, error: pg.error };
      if (pg.permit) enterWritePermit(pg.permit);
    }

    const instanceId = q.instance_id;
    const creds = await loadCin7Credentials(db, orgId, instanceId);

    const externalId = `QUOTE-${quoteId}`;
    const setStatus = (status: string, extra: Record<string, unknown> = {}) =>
      db.from("quotes").update({ status, updated_at: new Date().toISOString(), ...extra }).eq("org_id", orgId).eq("id", quoteId);
    const linkSubmitted = (saleId: string, quoteNumber: string | null) =>
      setStatus("submitted", { cin7_sale_id: saleId, cin7_quote_number: quoteNumber, external_id: externalId });

    const alreadyCreated = async (saleId: string, quoteNumber: string | null) => {
      await linkSubmitted(saleId, quoteNumber);
      return { ok: true as const, data: { cin7SaleId: saleId, cin7QuoteNumber: quoteNumber } };
    };
    const inProgress = { ok: false as const, error: "A submission for this quote is already in progress." };
    const guardUnavailable = { ok: false as const, error: "Couldn't secure the submit guard — please try again in a moment." };

    // Read before claiming: claiming silently takes over an expired claim, which may belong to an attempt that did reach Cin7.
    const prior = await readQuoteClaim(db, orgId, instanceId, quoteId);
    if (prior === "unavailable") return guardUnavailable;
    if (prior?.status === "completed" && prior.cin7SaleId) return alreadyCreated(prior.cin7SaleId, prior.quoteNumber);
    if (prior?.status === "pending" && Date.now() - Date.parse(prior.createdAt) < QUOTE_CLAIM_TTL_SECONDS * 1000) return inProgress;
    if (q.status === "submitting" && !hasSettled(Date.parse(prior?.createdAt ?? q.updated_at ?? ""))) return inProgress;

    // Null when the customer can no longer be found by this name (renamed or removed in Cin7).
    const custDefaults = await fetchCustomerDefaults(creds, q.customer_name);

    if (prior || q.status !== "draft") {
      // An earlier attempt's outcome is not known — search by our ExternalID before creating anything.
      // From the ORIGINAL attempt (less an hour for clock skew), however late this retry is.
      const attemptedAt = Date.parse(prior?.createdAt ?? q.updated_at ?? "");
      if (!Number.isFinite(attemptedAt)) return { ok: false, error: "Couldn't read the earlier attempt — please try again in a moment." };
      // The sale may carry another customer name: renamed in Cin7, or a draft that was edited after the attempt. Then search every customer.
      const searchCustomer = !custDefaults || q.status === "draft" ? null : q.customer_name;
      const found = await findSaleByExternalId(creds, searchCustomer, externalId, new Date(attemptedAt - 60 * 60 * 1000).toISOString(), new Date(attemptedAt).toISOString().slice(0, 10));
      if (found === "incomplete") {
        return { ok: false, error: `Too many sales to check automatically, so nothing was re-sent. Check Cin7 for reference ${externalId} before doing anything else.` };
      }
      if (found) {
        const settled = await settleQuoteCreation(db, orgId, instanceId, quoteId, found.saleId, found.quoteNumber);
        if (!settled) await markQuoteCreationAmbiguous(db, orgId, instanceId, quoteId);
        await linkSubmitted(found.saleId, found.quoteNumber);
        return {
          ok: true,
          data: {
            cin7SaleId: found.saleId,
            cin7QuoteNumber: found.quoteNumber,
            warning: "Recovered a sale created during an earlier network error — please verify its lines in Cin7.",
          },
        };
      }
      if (!hasSettled(attemptedAt)) return { ok: false, error: SETTLING_MESSAGE };
      // No sale exists → discard the old claim so a fresh one can be taken.
      if (prior && !(await discardQuoteClaim(db, orgId, instanceId, quoteId, prior))) {
        return { ok: false, error: "Another retry is already handling this quote — reload it in a moment." };
      }
    }

    // Cin7 requires TaxRule on the header + each line — taken LIVE from the customer now.
    const taxRule = custDefaults?.taxRule ?? null;
    if (!taxRule) return { ok: false, error: `Customer "${q.customer_name}" has no tax rule in Cin7 — set one there, then submit.` };
    // Cin7 uses the Tax amount we send on each line (it doesn't derive it from TaxRule), so resolve
    // the rule's rate and compute per-line tax below.
    const taxRules = await fetchAllTaxRules(creds);
    const taxRatePct = taxRules.find((t) => t.name === taxRule)?.rate ?? 0;

    // Write the estimated margin into the Sale's internal Note (not customer-facing), appended to
    // any note the user entered on the quote, so the commercial basis travels with the Cin7 sale.
    const fmtR = (n: unknown) => `R${Number(n ?? 0).toFixed(2)}`;
    const marginPct = q.overall_margin_pct == null ? "N/A" : `${Number(q.overall_margin_pct).toFixed(1)}%`;
    const scopeNote = q.margin_scope === "products_only" ? " (products only — charges excluded)" : "";
    const marginSummary = `Toolbox estimated margin: ${marginPct}${scopeNote} — est. GP ${fmtR(q.estimated_gp)} on ${fmtR(q.margin_revenue_ex_tax)} ex-VAT revenue.`;
    const note = [String(q.notes ?? "").trim(), marginSummary].filter(Boolean).join("\n");

    const header = {
      customer: q.customer_name,
      location: q.location,
      saleOrderDate: new Date().toISOString().slice(0, 10),
      taxInclusive: Boolean(q.tax_inclusive),
      taxRule,
      priceTier: q.price_tier,
      salesRep: q.sales_rep,
      externalId,
      note,
    };
    const lines: SaleQuoteLineInput[] = productLines.map((l) => ({
      productSku: String(l.product_sku),
      productName: l.product_name,
      quantity: Number(l.quantity),
      unitPrice: Number(l.unit_price),
      discountPct: Number(l.discount_pct),
      taxRule,
      taxRatePct,
    }));
    const charges: SaleQuoteChargeInput[] = chargeLines.map((l) => ({
      description: (l.product_name && String(l.product_name).trim()) || "Additional charge",
      quantity: Number(l.quantity),
      unitPrice: Number(l.unit_price),
      discountPct: Number(l.discount_pct),
      taxRule,
      taxRatePct,
    }));

    const claim = await claimQuoteCreation(db, orgId, instanceId, quoteId);
    if (!claim.claimed) {
      if (claim.existingStatus === "completed" && claim.cin7SaleId) return alreadyCreated(claim.cin7SaleId, claim.quoteNumber);
      if (claim.existingStatus === "guard_unavailable") return guardUnavailable;
      return inProgress;
    }

    await setStatus("submitting");
    // A save can slip in between the reads above and 'submitting': everything that goes to Cin7 must still be what the quote holds.
    const { data: now, error: nowErr } = await db.from("quotes").select("*").eq("org_id", orgId).eq("id", quoteId).maybeSingle();
    const { data: nowLines, error: nowLinesErr } = await db.from("quote_lines").select("*").eq("quote_id", quoteId).order("line_number");
    if (nowErr || nowLinesErr || !now || sentContent(now, nowLines ?? []) !== sentContent(q, lineRows ?? [])) {
      await releaseQuoteCreation(db, orgId, instanceId, quoteId);
      await setStatus("draft");
      return { ok: false, error: "The quote changed while submitting. Nothing was sent; submit again." };
    }
    try {
      const result = await createSaleQuote(creds, header, lines, charges, custDefaults?.revenueAccount ?? null);
      const settled = await settleQuoteCreation(db, orgId, instanceId, quoteId, result.saleId, result.quoteNumber);
      if (!settled) await markQuoteCreationAmbiguous(db, orgId, instanceId, quoteId);
      await linkSubmitted(result.saleId, result.quoteNumber);
      return { ok: true, data: { cin7SaleId: result.saleId, cin7QuoteNumber: result.quoteNumber } };
    } catch (e) {
      if (e instanceof SaleQuoteCreateError) {
        if (e.stage === "header" && !e.ambiguous) {
          await releaseQuoteCreation(db, orgId, instanceId, quoteId);
          await setStatus("draft");
          return { ok: false, error: e.message };
        }
        if (e.ambiguous) {
          await markQuoteCreationAmbiguous(db, orgId, instanceId, quoteId);
          await setStatus("failed");
          return {
            ok: false,
            error: `Submit outcome unknown. A sale may have been created — re-submit to reconcile, or check Cin7 for reference ${externalId}.`,
          };
        }
        // stage 'lines', definite: the header exists but lines failed → link it (no duplicate on retry) + warn.
        if (e.saleId) {
          const settled = await settleQuoteCreation(db, orgId, instanceId, quoteId, e.saleId, e.quoteNumber ?? null);
          if (!settled) await markQuoteCreationAmbiguous(db, orgId, instanceId, quoteId);
          await linkSubmitted(e.saleId, e.quoteNumber ?? null);
          return {
            ok: true,
            data: {
              cin7SaleId: e.saleId,
              cin7QuoteNumber: e.quoteNumber ?? null,
              warning: `The sale was created (${e.quoteNumber ?? e.saleId}) but adding the lines failed: ${e.message}. Add/verify the lines in Cin7.`,
            },
          };
        }
        await setStatus("failed");
        return { ok: false, error: e.message };
      }
      await setStatus("failed");
      return { ok: false, error: errMsg(e) };
    }
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

/** Delete a DRAFT quote (and its lines, via cascade). A submitted quote can't be deleted here. */
export async function deleteQuoteAction(quoteId: string): Promise<QuoteActionResult<null>> {
  if (!quoteId) return { ok: false, error: "Missing quote id." };
  try {
    const { orgId } = await requireModuleWrite(QUOTES_MODULE.href, { toolbox: true });
    const db = createServiceRoleClient();
    const { data: existing, error: exErr } = await db
      .from("quotes")
      .select("id, status")
      .eq("org_id", orgId)
      .eq("id", quoteId)
      .maybeSingle();
    if (exErr) throw new Error(exErr.message);
    if (!existing) return { ok: false, error: "Quote not found." };
    if (existing.status !== "draft") {
      return { ok: false, error: "This quote has been submitted to Cin7 and can no longer be deleted here." };
    }
    const { error: delErr } = await db.from("quotes").delete().eq("org_id", orgId).eq("id", quoteId);
    if (delErr) throw new Error(delErr.message);
    return { ok: true, data: null };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}
