// In-memory Cin7 Core simulator for tests. It answers at the HTTP boundary (the fetch made by src/cin7/http.ts), so the real
// gateway, writers, adapters and stores run unchanged.
//
// IT MODELS OUR ASSUMPTIONS ABOUT CIN7, NOT PROVEN CIN7 BEHAVIOUR. Response shapes, how a header-only Sale reads back, what a
// voided document looks like, how ExternalID is returned and what each failure status leaves behind are inferred from this
// codebase. A passing test here says nothing about what live Cin7 does.
import { CIN7_API_ORIGIN } from "@/cin7/api-origin";

type Json = Record<string, unknown>;
export interface SimSale { ID: string; number: string; header: Json; status: string; order: Json | null; invoices: Json[] }
export type Route = "POST /sale" | "POST /sale/order" | "POST /sale/invoice";
/** lost-after: the record is stored, then the response is lost. lost-before: nothing stored, response lost. A number: that HTTP status, nothing stored. */
export type Fault = "lost-after" | "lost-before" | 400 | 429;

const sum = (xs: Json[], k: string) => Math.round(xs.reduce((n, x) => n + Number(x[k]), 0) * 100) / 100;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const lost = () => new DOMException("simulated timeout", "TimeoutError");

export class Cin7Sim {
  sales: SimSale[] = [];
  /** Every write request received, whether or not it was applied. */
  writes: Route[] = [];
  private faults = new Map<Route, Fault>();
  constructor(private customers: string[], private skus: string[]) {}

  /** Applies to the NEXT request on that route only. */
  failNext(route: Route, fault: Fault) { this.faults.set(route, fault); }
  voidSale(i = 0) { this.sales[i].status = "VOIDED"; }
  voidInvoice(sale = 0, invoice = 0) { this.sales[sale].invoices[invoice].Status = "VOIDED"; }

  fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    if (!url.href.startsWith(CIN7_API_ORIGIN)) throw new Error(`simulator: unexpected URL ${url.href}`);
    const route = `${init.method ?? "GET"} ${url.pathname.slice(new URL(CIN7_API_ORIGIN).pathname.length)}`;
    const q = url.searchParams;
    switch (route) {
      case "GET /customer": return reply({ CustomerList: this.customers.filter((n) => n === q.get("Name")).map((Name) => ({ ID: `cust-${Name}`, Name })) });
      case "GET /Product": return reply({ Products: this.skus.filter((s) => s === q.get("SKU")).map((SKU) => ({ ID: `prod-${SKU}`, SKU })) });
      // UpdatedSince is ignored; one short page.
      case "GET /saleList": return reply({ SaleList: this.sales.map((s) => ({ SaleID: s.ID, Customer: s.header.Customer, OrderDate: s.header.SaleOrderDate, Status: s.status })) });
      case "GET /sale": {
        const s = this.sales.find((x) => x.ID === q.get("ID"));
        if (!s) return reply({ error: "not found" }, 404);
        return reply({
          ID: s.ID, Status: s.status, Type: "Advanced Sale", Customer: s.header.Customer, ExternalID: s.header.ExternalID, TaxRule: s.header.TaxRule,
          Order: { SaleOrderNumber: s.number, Status: s.status === "VOIDED" ? "VOIDED" : s.order ? s.order.Status : "NOT AVAILABLE", Lines: s.order?.Lines ?? [], AdditionalCharges: s.order?.AdditionalCharges ?? [] },
          Invoices: s.invoices, Fulfilments: [],
        });
      }
      case "POST /sale":
      case "POST /sale/order":
      case "POST /sale/invoice": return this.write(route, JSON.parse(String(init.body)) as Json);
      default: throw new Error(`simulator: unsupported route ${route}`);
    }
  };

  private write(route: Route, body: Json): Response {
    this.writes.push(route);
    const fault = this.faults.get(route);
    this.faults.delete(route);
    if (fault === "lost-before") throw lost();
    if (typeof fault === "number") return reply({ error: `simulated ${fault}` }, fault);
    const res = this.apply(route, body);
    if (fault === "lost-after") throw lost();
    return res;
  }

  private apply(route: Route, body: Json): Response {
    if (route === "POST /sale") {
      const n = this.sales.length + 1;
      const s: SimSale = { ID: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, number: `SO-SIM-${n}`, header: body, status: "ORDERING", order: null, invoices: [] };
      this.sales.push(s);
      return reply({ ID: s.ID, Order: { SaleOrderNumber: s.number } });
    }
    const s = this.sales.find((x) => x.ID === body.SaleID);
    if (!s || s.status === "VOIDED") return reply({ error: "sale not available" }, 400);
    if (route === "POST /sale/order") {
      s.order = body;
      s.status = "ORDERED";
      return reply({ SaleID: s.ID });
    }
    const n = s.invoices.length + 1;
    const charges = body.AdditionalCharges as Json[];
    const net = sum(charges, "Total");
    const tax = sum(charges, "Tax");
    s.invoices.push({ InvoiceNumber: `INV-SIM-${n}`, TaskID: `task-${n}`, Memo: body.Memo, Status: body.Status, Lines: body.Lines, TotalBeforeTax: net, Tax: tax, Total: Math.round((net + tax) * 100) / 100 });
    return reply({ SaleID: s.ID, Invoices: s.invoices });
  }
}
