import type { Cin7Credentials } from "@/cin7/types";
import { cin7Request } from "@/cin7/http";

/**
 * Fields Cin7's own Apiary spec (`nnhansg/dear-openapi`, `specification/
 * dearinventory.apib`, checked directly 2026-07-10 — the JS-rendered mirror
 * this project usually has to work around) documents as writable via
 * `PUT /sale`, distinct from read-only fields also present on `GET /sale`
 * (`BaseCurrency`, `CustomerCurrency`, `COGSAmount`, `Status`, every
 * `Combined*Status`, `Type`, `ServiceOnly`, `SourceChannel`) and from
 * `Quote`/`Order`/`Fulfilments`/`Invoices`/`CreditNotes`, which are nested
 * sub-resources with their own dedicated endpoints and aren't accepted here.
 */
const SALE_WRITABLE_FIELDS = [
  "ID",
  "Customer",
  "CustomerID",
  "Contact",
  "Phone",
  "Email",
  "DefaultAccount",
  "SkipQuote",
  "BillingAddress",
  "ShippingAddress",
  "ShippingNotes",
  "TaxRule",
  "Terms",
  "PriceTier",
  "ShipBy",
  "Location",
  "SaleOrderDate",
  "Note",
  "CustomerReference",
  "SalesRepresentative",
  "Carrier",
  "CurrencyRate",
  "ExternalID",
  "AdditionalAttributes",
] as const;

/**
 * Confirmed via the Apiary spec: /saleList is header-only (no line items) but
 * cheap and paginated — this is phase 1 of the sales sync (see
 * sync/sync-sales.ts). Unlike /Product or /customer/supplier (which use
 * lowercase page/limit — confirmed live for those specific endpoints),
 * /saleList's own documented query template uses capitalized Page/Limit,
 * same casing as the /ref/* reference-book endpoints — used verbatim here
 * rather than guessed.
 */
export interface Cin7SaleListEntry {
  SaleID: string;
  OrderNumber?: string;
  Status?: string;
  OrderDate?: string;
  InvoiceDate?: string | null;
  Customer?: string;
  CustomerID?: string;
  InvoiceNumber?: string | null;
  CustomerCurrency?: string;
  Updated?: string;
  CombinedInvoiceStatus?: string;
  OrderLocationID?: string;
  /** Note the internal capitalization — Cin7's own JSON key is "FulFilmentStatus", not "FulfilmentStatus". Separate concept from CombinedInvoiceStatus: whether the goods have actually gone out, not whether it's been invoiced. */
  FulFilmentStatus?: string;
  /** The shipping deadline — confirmed live, distinct from InvoiceDueDate (a payment due date, unrelated to fulfillment). Null when no deadline was set on the order. */
  ShipBy?: string | null;
  /**
   * Confirmed live 2026-07-09 (surveySaleFulfillmentFields) for the Order
   * Fulfillment Dashboard — all present on /saleList already, no new API
   * calls needed. Real observed values matched the community spec exactly
   * this time (unlike CombinedInvoiceStatus's own earlier surprise):
   * CombinedPickingStatus/CombinedPackingStatus/CombinedShippingStatus are
   * each `VOIDED`/`NOT AVAILABLE`/<verb>ED/<verb>ING/`NOT <verb>ED`/
   * `PARTIALLY <verb>ED`; CombinedPaymentStatus is `NOT REFUNDED`/`PREPAID`/
   * `PARTIALLY PAID`/`UNPAID`/`PAID`/`VOIDED`.
   */
  OrderStatus?: string;
  CombinedPickingStatus?: string;
  CombinedPackingStatus?: string;
  CombinedShippingStatus?: string;
  CombinedPaymentStatus?: string;
  CombinedTrackingNumbers?: string | null;
  Carrier?: string | null;
  /** Real amount paid so far — confirmed live, reliable enough to answer "what's been paid" directly from the list scan, no per-order detail call needed. */
  PaidAmount?: number;
  SaleInvoicesTotalAmount?: number;
}

/**
 * Fetches every sale on the account, optionally scoped to sales changed
 * since a given ISO timestamp. Paginates until a short page signals the
 * end, same pattern as fetchAllProductsWithBom. Used by both the sales sync
 * (which needs every sale regardless of invoice status, so the Order
 * Fulfillment Dashboard can see pre-invoice orders too — see
 * sync/sync-sales.ts) and the System Health scorecard.
 */
export async function fetchAllSalesList(creds: Cin7Credentials, updatedSince?: string): Promise<Cin7SaleListEntry[]> {
  // Cin7's documented max page size is 1000 (Sales confirmed 1..1000) — cuts
  // list-phase GETs ~10x; short-page termination below stays correct.
  const pageSize = 1000;
  const all: Cin7SaleListEntry[] = [];
  for (let page = 1; ; page++) {
    const query: Record<string, string | number> = { Page: page, Limit: pageSize };
    if (updatedSince) query.UpdatedSince = updatedSince;
    const response = await cin7Request<{ SaleList?: Cin7SaleListEntry[] }>(creds, "/saleList", { query });
    const sales = response.SaleList ?? [];
    all.push(...sales);
    if (sales.length < pageSize) break;
  }
  return all;
}

export interface Cin7SaleInvoiceLine {
  ProductID?: string;
  SKU?: string;
  Name?: string;
  Quantity?: number;
  Price?: number;
  Discount?: number;
  Tax?: number;
  Total?: number;
  /** Average product cost per unit — this is Cin7's own COGS basis, confirmed on the Sale Invoice Line Model. */
  AverageCost?: number;
}

export interface Cin7SaleInvoice {
  InvoiceNumber?: string;
  InvoiceDate?: string;
  /**
   * Confirmed live 2026-08-15 (probe for the LBL brief's Ready to Invoice
   * queue, docs/PROJECT-NOTES.md's Phase P1 section): real observed values
   * include AUTHORISED, DRAFT, and PAID. No VOIDED example turned up in the
   * sample, so callers should treat this as an allow-list (AUTHORISED/PAID
   * count as "really invoiced") rather than a deny-list against VOIDED —
   * an unconfirmed enum value shouldn't silently count as "final."
   */
  Status?: string;
  Lines?: Cin7SaleInvoiceLine[];
  /** Observed on the P5 proof (2026-10): the invoice's own task id, our Memo echoed back, and its ex-VAT / VAT / total amounts. */
  TaskID?: string;
  Memo?: string;
  TotalBeforeTax?: number;
  Tax?: number;
  Total?: number;
}

/** One Order line — confirmed live 2026-07-09. BackorderQuantity is what's NOT currently available to pick; Order.Lines[] itself is sometimes empty on older/legacy sales even when Fulfilments[] has real data, so its absence means "no backorder data available," not "zero backordered." */
export interface Cin7SaleOrderLine {
  ProductID?: string;
  SKU?: string;
  Name?: string;
  Quantity?: number;
  BackorderQuantity?: number;
  /** Unit price ex tax - the Advanced Sale creation read-back requires physical lines to be R0. */
  Price?: number;
  Total?: number;
}

/** An Additional Charge on the Sale ORDER (how the contract value is carried). */
export interface Cin7SaleOrderCharge {
  Description?: string;
  Quantity?: number;
  Price?: number;
  Tax?: number;
  Total?: number;
  TaxRule?: string;
}

export interface Cin7SaleOrder {
  SaleOrderNumber?: string;
  /** Observed on the P5 precheck: the Order's own status, e.g. AUTHORISED. */
  Status?: string;
  Lines?: Cin7SaleOrderLine[];
  AdditionalCharges?: Cin7SaleOrderCharge[];
  /** Order totals as Cin7 holds them. */
  TotalBeforeTax?: number;
  Tax?: number;
  Total?: number;
}

/** A Pick or Pack line — the ACTUAL quantity picked/packed so far, distinct from Order.Lines[]'s planned quantity (same "planned vs actual" split already used for Assembly Builds' OrderLines vs PickLines). Location/Bin/BatchSN confirmed present live 2026-07-09 — where a completed pick actually came from, an audit trail (not forward guidance — see report_order_fulfillment_lines' cross-reference against product_availability for "where to pick a still-outstanding line from" instead). `Box` (Pack lines only, per Cin7's own Apiary spec) is the box label a packed line was assigned to — the same label the Ship Line's `Box`/`Boxes` field must reference when marking the order shipped. */
export interface Cin7SaleFulfilmentPickPackLine {
  SKU?: string;
  Name?: string;
  Quantity?: number;
  Location?: string;
  LocationID?: string;
  BatchSN?: string;
  Box?: string;
}

export interface Cin7SaleFulfilmentPickPack {
  Status?: string;
  Lines?: Cin7SaleFulfilmentPickPackLine[];
}

export interface Cin7SaleFulfilmentShipLine {
  ID?: string;
  ShipmentDate?: string;
  Carrier?: string;
  Boxes?: string;
  TrackingNumber?: string;
  TrackingURL?: string;
  IsShipped?: boolean;
}

/**
 * Ship's own Status uses a DIFFERENT enum (`NOT AVAILABLE`/`DRAFT`/
 * `PARTIALLY AUTHORISED`/`AUTHORISED`/`VOIDED`) than the sale-level
 * `CombinedShippingStatus` field (`NOT SHIPPED`/`SHIPPING`/`SHIPPED`/...) —
 * same underlying concept, different naming at the fulfilment vs.
 * rolled-up-sale level, confirmed via Cin7's own Apiary spec. Same split
 * applies to `Pack.Status` here vs. the sale-level `CombinedPackingStatus`.
 */
export interface Cin7SaleFulfilmentShip {
  Status?: string;
  RequireBy?: string | null;
  Lines?: Cin7SaleFulfilmentShipLine[];
}

/**
 * Confirmed live 2026-07-09: Fulfilments is a genuine array — a sale can have
 * more than one (e.g. split picks), so "already picked/packed" must sum
 * across every entry, not just read index 0.
 *
 * `FulfillmentNumber`/`LinkedInvoiceNumber` confirmed live 2026-08-18 (LBL
 * fulfilment-grain probe, real "Lights by Linea" multi-fulfilment orders) —
 * present in the raw `/sale?ID=` JSON but previously undeclared here.
 * `LinkedInvoiceNumber` is a direct cross-reference to `Cin7SaleInvoice.
 * InvoiceNumber` (empty string, not null, when nothing's invoiced yet for
 * that specific fulfilment) — this is what lets invoiced quantity be
 * attributed to ONE fulfilment instead of summed across the whole sale,
 * which the probe also confirmed is necessary: the same SKU can appear in
 * more than one sibling fulfilment's Pack.Lines on the same sale (~1/3 of
 * real multi-fulfilment orders checked), so summing by SKU alone across
 * fulfilments would conflate two physically distinct pack events.
 */
export interface Cin7SaleFulfilment {
  TaskID?: string;
  FulfillmentNumber?: number;
  LinkedInvoiceNumber?: string;
  FulFilmentStatus?: string;
  Pick?: Cin7SaleFulfilmentPickPack;
  Pack?: Cin7SaleFulfilmentPickPack;
  Ship?: Cin7SaleFulfilmentShip;
}

/**
 * A file attached to the sale — confirmed live 2026-07-09 (a real order had
 * an auto-generated "Expanded Pick List" PDF here). `DownloadUrl` carries a
 * `timeStamp` query param that looks like a signed/expiring link, so this is
 * deliberately never synced/stored — always fetched fresh via
 * fetchSaleDetail at the moment a user wants to open a document, not cached
 * for later use.
 */
export interface Cin7SaleAttachment {
  ID?: string;
  ContentType?: string;
  FileName?: string;
  DownloadUrl?: string;
}

/**
 * One Quote line, as `GET /sale` returns it. Verified read-only against the Spark Demo instance
 * on 2026-12-02/03 (e-sign Phase 0: 300 sales scanned, 18 read in detail; see the e-sign design
 * record §3.3). `Discount` is a percentage. `AverageCost` is internal cost data: it is modelled
 * here only so it can be named and dropped (src/esign/quote/normalize.ts never copies it).
 */
export interface Cin7SaleQuoteLine {
  ProductID?: string;
  SKU?: string;
  Name?: string;
  Quantity?: number;
  Price?: number;
  Discount?: number;
  Tax?: number;
  TaxRule?: string;
  Total?: number;
  AverageCost?: number;
}

/** An Additional Charge on the Quote (no product): same arithmetic as a line, Description instead of SKU. */
export interface Cin7SaleQuoteCharge {
  Description?: string;
  Quantity?: number;
  Price?: number;
  Discount?: number;
  Tax?: number;
  TaxRule?: string;
  Total?: number;
}

/**
 * The sale's Quote stage. `Status` is the QUOTE's own status (e.g. AUTHORISED) and is independent
 * of the sale-level `Status`: Phase 0 saw sales already ORDERED/INVOICED/CREDITED whose
 * `Quote.Status` still read AUTHORISED, so callers must check both.
 */
export interface Cin7SaleQuote {
  Status?: string;
  Memo?: string | null;
  Lines?: Cin7SaleQuoteLine[];
  AdditionalCharges?: Cin7SaleQuoteCharge[];
  TotalBeforeTax?: number;
  Tax?: number;
  Total?: number;
  Prepayments?: unknown[];
}

export interface Cin7SaleDetail {
  ID: string;
  /** Sale-level status (e.g. ESTIMATING on a fresh quote, ORDERED, BACKORDERED, PACKED, INVOICED). Distinct from Quote.Status. */
  Status?: string;
  CustomerID?: string;
  Terms?: string | null;
  /** "Exclusive" or "Inclusive" on read (the write side takes a boolean TaxInclusive instead; see updateSaleShipBy). */
  TaxCalculation?: string;
  CustomerCurrency?: string;
  CurrencyRate?: number;
  /** Changes on non-commercial events too, so it is NOT a quote revision. */
  LastModifiedOn?: string | null;
  Quote?: Cin7SaleQuote;
  /** "Default location to pick stock from" — the only place Location is exposed; /saleList only has a Location GUID (OrderLocationID). */
  Location?: string;
  /**
   * Cin7's own docs (checked 2026-07-10): "Reference number used by
   * customer to identify this sale. Could be a purchase order number
   * generated by customer." Detail-only (like Note/COGSAmount), not on the
   * cheap /saleList scan — extracted from the same /sale?ID= call already
   * made for line detail, no extra Cin7 request.
   */
  CustomerReference?: string | null;
  /** Cost of goods recognised on this Sale so far (detail-only; 0 until fulfilment is authorised). */
  COGSAmount?: number | null;
  /**
   * Confirmed live 2026-08-16 (probeSalesRepField, real LBL sale detail
   * responses): reliably present on every sale checked, but the VALUE is
   * inconsistent — mostly a plain human name ("Wayne Roberts"), at least one
   * real example was already a bare email address
   * ("rick@lightsbylinea.com"). Not resolvable to an email on its own —
   * P4's notification feature resolves it through an explicit per-org
   * rep-name→email mapping table (`ship_by_notification_reps`) rather than
   * trusting this string directly.
   */
  SalesRepresentative?: string | null;
  /** An array because a single Sale can be invoiced more than once over its life (e.g. partial shipments) — each with its own InvoiceNumber/InvoiceDate/Lines. */
  Invoices?: Cin7SaleInvoice[];
  /** Observed on the P5 read-only precheck: "Advanced Sale" / "Simple Sale"; the sale-level tax rule name. */
  Type?: string;
  TaxRule?: string;
  /** Customer NAME and our reconciliation key, both present on /sale?ID= (ExternalID confirmed in sale-quote-write.ts). */
  Customer?: string;
  ExternalID?: string | null;
  Order?: Cin7SaleOrder;
  Fulfilments?: Cin7SaleFulfilment[];
  Attachments?: Cin7SaleAttachment[];
}

/**
 * Fetches full line-item detail (with per-line AverageCost) for one sale.
 * Confirmed via the Apiary spec: there's no bulk "all line items" endpoint —
 * this is the only way to get product/quantity/cost detail, one call per
 * sale, which is why it's the rate-limited, budget-capped phase of the sync.
 */
export async function fetchSaleDetail(creds: Cin7Credentials, saleId: string): Promise<Cin7SaleDetail> {
  return cin7Request<Cin7SaleDetail>(creds, "/sale", { query: { ID: saleId } });
}

/**
 * Updates a Sale's ShipBy date in Cin7 Core (e.g. dragging a card to a new
 * day on the shipping calendar). `PUT /sale` requires the full writable
 * field set on every call, not a partial patch — Cin7's own spec marks
 * `Location` as unconditionally required, and `Customer`/`CustomerID` as
 * required if the other isn't present — so this re-fetches the sale fresh
 * immediately beforehand and round-trips every other writable field
 * unchanged. The live GET is used rather than this app's own synced `sales`
 * table, since that table only carries what reporting needs (order number,
 * customer name, Combined*Status columns), not the full writable set
 * (BillingAddress, TaxRule, Terms, PriceTier, ...).
 */
export async function updateSaleShipBy(creds: Cin7Credentials, saleId: string, shipBy: string | null): Promise<void> {
  const current = await cin7Request<Record<string, unknown>>(creds, "/sale", { query: { ID: saleId } });

  const body: Record<string, unknown> = {};
  for (const field of SALE_WRITABLE_FIELDS) {
    if (current[field] !== undefined) body[field] = current[field];
  }
  body.ShipBy = shipBy;
  // GET returns TaxCalculation ("Inclusive"/"Exclusive"); PUT expects the boolean TaxInclusive instead — same field, different shape on read vs write.
  if (current.TaxCalculation !== undefined) body.TaxInclusive = current.TaxCalculation === "Inclusive";

  await cin7Request(creds, "/sale", { method: "PUT", body });
}

export interface Cin7Carrier {
  CarrierID: string;
  Description: string;
}

/** Every carrier this Cin7 instance already has on file (`/ref/carrier`) — used to offer a pick-list for "mark as shipped" rather than free-typing a name that might not match Cin7's own record. */
export async function fetchCarriers(creds: Cin7Credentials): Promise<Cin7Carrier[]> {
  const response = await cin7Request<{ CarrierList?: Cin7Carrier[] }>(creds, "/ref/carrier", { query: { Page: 1, Limit: 100 } });
  return response.CarrierList ?? [];
}

export interface MarkShippedInput {
  /** "YYYY-MM-DD" */
  shipmentDate: string;
  carrier: string;
  trackingNumber?: string;
}

/**
 * Marks a sale's ready-to-ship fulfilment as shipped — `POST /sale/
 * fulfilment/ship` with `Status: "AUTHORISED"`, confirmed via Cin7's own
 * Apiary spec. Cin7 rejects this unless that SAME fulfilment's own
 * `Pack.Status` is already `AUTHORISED` (fully packed) — not the sale-level
 * `CombinedPackingStatus`, a different field — so this picks the first
 * fulfilment whose Pack is authorised and whose Ship isn't already
 * authorised/partially-authorised. A sale with more than one fulfilment
 * (split shipments) ships them one at a time; call this again for the next.
 * The Ship Line's `Box` must reference the same box label(s) already
 * assigned during packing (Cin7's own constraint) — collected here from
 * that fulfilment's `Pack.Lines[].Box`, comma-joined for multiple boxes.
 */
export async function markSaleShipped(creds: Cin7Credentials, saleId: string, input: MarkShippedInput): Promise<void> {
  const sale = await cin7Request<{ Fulfilments?: Cin7SaleFulfilment[] }>(creds, "/sale", { query: { ID: saleId } });
  const fulfilments = sale.Fulfilments ?? [];
  const target = fulfilments.find(
    (f) => f.Pack?.Status === "AUTHORISED" && f.Ship?.Status !== "AUTHORISED" && f.Ship?.Status !== "PARTIALLY AUTHORISED"
  );
  if (!target?.TaskID) {
    throw new Error("No fulfilment on this sale is packed and ready to ship — Cin7 requires the Pack stage to be fully authorised first.");
  }

  const boxes = [...new Set((target.Pack?.Lines ?? []).map((line) => line.Box).filter((box): box is string => Boolean(box)))];

  await cin7Request(creds, "/sale/fulfilment/ship", {
    method: "POST",
    body: {
      TaskID: target.TaskID,
      Status: "AUTHORISED",
      Lines: [
        {
          ShipmentDate: input.shipmentDate,
          Carrier: input.carrier,
          Box: boxes.join(","),
          TrackingNumber: input.trackingNumber ?? "",
          IsShipped: true,
        },
      ],
    },
  });
}
