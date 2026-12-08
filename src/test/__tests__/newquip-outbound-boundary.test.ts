import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { underEmailPolicy } from "@/lib/newquip-quotes/test-pdf-email";

// A new Cin7 sales writer or email sender must be added here deliberately, with its gate or policy.
const SRC = join(process.cwd(), "src");
const files = (readdirSync(SRC, { recursive: true }) as string[])
  .map((f) => join(SRC, f)).filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__") && !/\.test\./.test(f))
  .map((f) => ({ path: relative(SRC, f), text: readFileSync(f, "utf8") }));
const using = (re: RegExp) => files.filter((f) => re.test(f.text)).map((f) => f.path).sort();

describe("outbound boundaries", () => {
  it("only the known modules import the Cin7 sales writers", () => {
    expect(using(/import \{[^}]*\b(createAdvancedSale|createSaleProgressInvoice|createSaleQuote)\b[^}]*\} from/)).toEqual([
      "app/quotes/actions.ts", "lib/projects/cin7-adapter.ts", "lib/projects/cin7-sale-creation-adapter.ts",
    ]);
  });

  it("every module that can send email applies the email policy (generic Toolbox alerts excepted)", () => {
    const senders = using(/import \{[^}]*\bsendEmail\b(?! as type)[^}]*\} from "@\/lib\/email\/resend"/);
    const generic = ["lib/bom-alerts.ts", "lib/ship-by-notifications.ts"];
    expect(senders).toEqual([
      "app/approvals/actions.ts", "app/newquip-grower/document-actions.ts", ...generic,
      "lib/approvals/approval-store.ts", "lib/newquip-quotes/budget-quotation.ts", "lib/newquip-quotes/send-store.ts",
    ].sort());
    for (const f of files.filter((x) => senders.includes(x.path) && !generic.includes(x.path))) {
      expect(f.text, f.path).toMatch(/\b(applyEmailPolicy|underEmailPolicy)\(/);
    }
  });
});

describe("the UAT test PDF email goes through the shared policy", () => {
  const mail = { to: ["anton@sparkconsulting.co.za"], subject: "TEST ONLY", text: "body" };
  const uat = { VERCEL_ENV: "production", CIN7_CREDENTIAL_STORE: "uat" };
  it("is marked as restricted mail", () => {
    expect(underEmailPolicy(uat, mail).subject).toBe("[PREVIEW] TEST ONLY");
  });
  it("is refused for an address off the allowlist, a second recipient, or Production without the opt-in", () => {
    expect(() => underEmailPolicy(uat, { ...mail, to: ["someone@example.com"] })).toThrow(/allowlist/);
    expect(() => underEmailPolicy(uat, { ...mail, cc: ["someone@example.com"] })).toThrow(/one recipient/);
    expect(() => underEmailPolicy({ VERCEL_ENV: "production" }, mail)).toThrow(/not enabled/);
  });
});
