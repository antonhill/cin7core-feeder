// SYNTHETIC Cin7 `GET /sale` bodies and quotation PDFs for the e-sign quote tests.
// Every name, number, SKU and letterhead here is fictitious. The two defect PDFs reproduce the
// DEFECTS Phase 0 found in real Cin7 templates (unfilled merge fields with a wrong printed total;
// an invoice template printing zeros) without any of those documents' real content.
import { buildPdf, page } from "./pdf-builder";

export const LETTERHEAD = "Example Trading Co (fictitious)";
export const CUSTOMER = "Fictitious Orchards Ltd";

type Raw = Record<string, unknown>;

/** A full quote: a discounted line, a No-VAT line, an additional charge; plus fields that must be dropped. */
export function richSale(): Raw {
  return {
    ID: "00000000-0000-4000-8000-000000000001",
    Status: "ESTIMATED",
    Customer: CUSTOMER,
    CustomerID: "00000000-0000-4000-8000-0000000000c1",
    Terms: "30 days",
    TaxRule: "Standard Rate Sales",
    TaxCalculation: "Exclusive",
    CustomerCurrency: "ZAR",
    CurrencyRate: 1,
    LastModifiedOn: "2026-12-01T10:00:00.000Z",
    COGSAmount: 123.45,
    Note: "internal note",
    BillingAddress: { Line1: "1 Fictitious Road" },
    Fulfilments: [],
    Invoices: [],
    Order: { SaleOrderNumber: "SO-90001", Status: "NOT AVAILABLE" },
    Quote: {
      Status: "AUTHORISED",
      Memo: "Valid for 14 days",
      Lines: [
        { ProductID: "p-a", SKU: "TEST-SKU-A", Name: "Widget A", Quantity: 2, Price: 50, Discount: 0, Tax: 15, TaxRule: "Standard Rate Sales", Total: 100, AverageCost: 31.5 },
        { ProductID: "p-b", SKU: "TEST-SKU-B", Name: "Widget B", Quantity: 1, Price: 100, Discount: 10, Tax: 13.5, TaxRule: "Standard Rate Sales", Total: 90, AverageCost: 60 },
        { ProductID: "p-c", SKU: "TEST-SKU-C", Name: "Exempt item", Quantity: 4, Price: 2.5, Discount: 0, Tax: 0, TaxRule: "No VAT", Total: 10, AverageCost: 1 },
      ],
      AdditionalCharges: [{ Description: "Delivery", Quantity: 1, Price: 50, Discount: 0, Tax: 7.5, TaxRule: "Standard Rate Sales", Total: 50, Account: "ACC-SALES-77" }],
      TotalBeforeTax: 250,
      Tax: 36,
      Total: 286,
      Prepayments: [],
    },
  };
}

/** The Phase 0 shape: one line, grand total 250.00. */
export function simpleSale(): Raw {
  return {
    ID: "00000000-0000-4000-8000-000000000002",
    Status: "ESTIMATED",
    Customer: CUSTOMER,
    CustomerID: "00000000-0000-4000-8000-0000000000c1",
    Terms: "30 days",
    TaxRule: "Standard Rate Sales",
    TaxCalculation: "Exclusive",
    CustomerCurrency: "ZAR",
    CurrencyRate: 1,
    LastModifiedOn: "2026-12-01T10:00:00.000Z",
    Order: { SaleOrderNumber: "SO-90002" },
    Quote: {
      Status: "AUTHORISED",
      Memo: null,
      Lines: [{ SKU: "TEST-SKU-A", Name: "Widget A", Quantity: 1, Price: 217.39, Discount: 0, Tax: 32.61, TaxRule: "Standard Rate Sales", Total: 217.39, AverageCost: 100 }],
      AdditionalCharges: [],
      TotalBeforeTax: 217.39,
      Tax: 32.61,
      Total: 250,
    },
  };
}

const header = (title: string, extra: Array<Array<[number, string]>> = []): Array<Array<[number, string]>> => [
  [[50, LETTERHEAD]],
  [[50, "12 Imaginary Street, Nowhere 0000"]],
  [[50, title]],
  ...extra,
];

/** Correct rendering of richSale(): every amount, the order number and the customer. */
export function passingRichPdf(): Buffer {
  return buildPdf([
    page([
      ...header("Quotation", [[[50, "Quote No:"], [130, "SO-90001"]], [[50, "Customer:"], [130, CUSTOMER]]]),
      [[50, "SKU"], [150, "Description"], [300, "Qty"], [340, "Price"], [400, "Disc %"], [450, "Tax"], [510, "Total"]],
      [[50, "TEST-SKU-A"], [150, "Widget A"], [300, "2"], [340, "50.00"], [400, "0"], [450, "15.00"], [510, "100.00"]],
      [[50, "TEST-SKU-B"], [150, "Widget B"], [300, "1"], [340, "100.00"], [400, "10"], [450, "13.50"], [510, "90.00"]],
      [[50, "TEST-SKU-C"], [150, "Exempt item"], [300, "4"], [340, "2.50"], [400, "0"], [450, "0.00"], [510, "10.00"]],
      [[150, "Delivery"], [300, "1"], [340, "50.00"], [400, "0"], [450, "7.50"], [510, "50.00"]],
      [[380, "Sub Total"], [500, "R 250.00"]],
      [[380, "VAT"], [500, "R 36.00"]],
      [[380, "Total Incl. VAT"], [500, "R 286.00"]],
      [[50, "Valid for 14 days"]],
      [[50, "Terms:"], [130, "30 days"]],
    ]),
  ]);
}

/** Correct rendering of simpleSale(). */
export function passingSimplePdf(): Buffer {
  return buildPdf([
    page([
      ...header("Quotation SO-90002", [[[50, CUSTOMER]], [[50, "Terms:"], [130, "30 days"]]]),
      [[50, "TEST-SKU-A"], [150, "Widget A"], [300, "1"], [340, "217.39"], [450, "32.61"], [510, "217.39"]],
      [[380, "Sub Total"], [500, "217.39"]],
      [[380, "VAT"], [500, "32.61"]],
      [[380, "Total"], [500, "R 250.00"]],
    ]),
  ]);
}

/**
 * Old-template defect (synthetic reproduction): unfilled «QuoteNumber» and «QuoteDate», and a
 * printed Total of 125 where Cin7 says 250. The correct 250.00 also appears elsewhere on the page,
 * which is exactly what let a "number appears anywhere" matcher pass in Phase 0.
 */
export function oldTemplateDefectPdf(): Buffer {
  return buildPdf([
    page([
      ...header("Quotation «QuoteNumber»", [[[50, "Date: «QuoteDate»"]], [[50, CUSTOMER]], [[50, "Reference SO-90002"]]]),
      [[50, "TEST-SKU-A"], [150, "Widget A"], [300, "1"], [340, "217.39"], [450, "32.61"], [510, "217.39"]],
      [[380, "Sub Total"], [500, "217.39"]],
      [[380, "VAT"], [500, "32.61"]],
      [[380, "Total"], [500, "125"]],
      [[50, "Amount payable on acceptance: 250.00"]],
    ]),
  ]);
}

/** Invoice-template defect (synthetic reproduction): an invoice layout printing every amount as 0.00. */
export function invoiceTemplateDefectPdf(): Buffer {
  return buildPdf([
    page([
      ...header("Tax Invoice SO-90002", [[[50, CUSTOMER]]]),
      [[50, "TEST-SKU-A"], [150, "Widget A"], [300, "1"], [340, "0.00"], [450, "0.00"], [510, "0.00"]],
      [[380, "Sub Total"], [500, "0.00"]],
      [[380, "VAT"], [500, "0.00"]],
      [[380, "Total"], [500, "0.00"]],
    ]),
  ]);
}
