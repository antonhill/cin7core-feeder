import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { deploymentOrigin, originAllows, PRODUCTION_EMAIL_FLAG } from "../email-policy";
import { deliverPendingEmails } from "../approval-store";
import { insertWithOrigin } from "../origin-insert";
import { buildNotification } from "../messages";

vi.mock("server-only", () => ({}));

const ORG = "org-nq";
const PROD_ON = { VERCEL_ENV: "production", [PRODUCTION_EMAIL_FLAG]: "true" };
const PREVIEW = { VERCEL_ENV: "preview" };
const UAT = { VERCEL_ENV: "production", CIN7_CREDENTIAL_STORE: "uat" };
const row = (db: FakeDb, id: string, to: string, origin: string | null | undefined) => {
  const r: Record<string, unknown> = { id, org_id: ORG, request_id: "rq-1", event_id: null, kind: "SUBMITTED", recipient_email: to, channel: "EMAIL", subject: "NewQuip Quotation NQ-Q-1: submitted", body: "Open it.", dedupe_key: id, status: "PENDING", attempts: 0, last_error: null, provider_message_id: null, sent_at: null, read_at: null, created_at: `2026-12-0${id.length}T08:00:00Z` };
  if (origin !== undefined) r.origin_env = origin;
  (db.rows("approval_notifications") as unknown[]).push(r); return r;
};
const ok = () => vi.fn(async (_i: unknown) => ({ ok: true, messageId: "m" }));
const get = (db: FakeDb, id: string) => (db.rows("approval_notifications") as Array<Record<string, any>>).find((r) => r.id === id)!; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("deployment origin", () => {
  it("names each environment, the UAT deployment before Vercel's production", () => {
    expect(deploymentOrigin({ VERCEL_ENV: "production" })).toBe("production");
    expect(deploymentOrigin(UAT)).toBe("uat");
    expect(deploymentOrigin(PREVIEW)).toBe("preview");
    for (const e of [{}, { VERCEL_ENV: "development" }, { VERCEL_ENV: "Production" }]) expect(deploymentOrigin(e)).toBe("development");
  });
  it("a row may leave only from the environment that queued it; an untagged row only from a restricted one; no column means unchanged behaviour", () => {
    expect(originAllows("production", PROD_ON).ok).toBe(true);
    expect(originAllows("preview", PROD_ON).ok).toBe(false);
    expect(originAllows("production", PREVIEW).ok).toBe(false);
    expect(originAllows("uat", PROD_ON).ok).toBe(false);
    expect(originAllows(null, PROD_ON).ok).toBe(false);
    expect(originAllows(null, PREVIEW).ok).toBe(true);
    expect(originAllows(null, UAT).ok).toBe(true);
    expect(originAllows(undefined, PROD_ON).ok).toBe(true);
  });
});

describe("the outbox drain with Production email ON", () => {
  it("sends only Production-tagged rows; rows queued by Preview, UAT or nobody are terminally suppressed and never reach the provider", async () => {
    const db = new FakeDb(); db.approvalsApplied = true; db.notificationStatuses.push("SUPPRESSED");
    row(db, "a", "customer@farm.example", "production"); row(db, "bb", "customer@farm.example", "preview"); row(db, "ccc", "customer@farm.example", "uat"); row(db, "dddd", "customer@farm.example", null);
    const send = ok();
    expect(await deliverPendingEmails(db as never, send as never, 50, { env: PROD_ON })).toEqual({ sent: 1, failed: 0, suppressed: 3 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(get(db, "a").status).toBe("SENT");
    for (const id of ["bb", "ccc", "dddd"]) expect(get(db, id).status).toBe("SUPPRESSED");
    expect(get(db, "bb").last_error).toMatch(/queued by the preview environment/);
    expect(get(db, "dddd").last_error).toMatch(/no environment tag/);
  });
  it("a Preview drain does not send Production's rows either, but does send its own and untagged ones (allowlist rules still apply)", async () => {
    const db = new FakeDb(); db.approvalsApplied = true; db.notificationStatuses.push("SUPPRESSED");
    row(db, "a", "anton@sparkconsulting.co.za", "production"); row(db, "bb", "anton@sparkconsulting.co.za", "preview"); row(db, "ccc", "anton@sparkconsulting.co.za", null);
    const send = ok();
    expect(await deliverPendingEmails(db as never, send as never, 50, { env: PREVIEW })).toEqual({ sent: 2, failed: 0, suppressed: 1 });
    expect(get(db, "a").status).toBe("SUPPRESSED");
  });
  it("before migration 0145 (no column) the drain behaves exactly as it did", async () => {
    const db = new FakeDb(); db.approvalsApplied = true;
    row(db, "a", "customer@farm.example", undefined);
    expect(await deliverPendingEmails(db as never, ok() as never, 50, { env: PROD_ON })).toEqual({ sent: 1, failed: 0, suppressed: 0 });
  });
});

describe("tagging at creation", () => {
  it("every notification spec carries the deploying environment", () => {
    const req = { id: "r", doc_type: "CLAIM", doc_id: "d", doc_ref: "C1", revision: 1, customer_name: "A", project_ref: "P", amount_cents: 1, prepared_by_email: "a@x", assigned_to_email: null, submitted_at: "2026-12-01T08:00:00Z", due_at: null } as never;
    expect(buildNotification("SUBMITTED", req, "m@x", { baseUrl: "https://t.example" }).origin_env).toBe(deploymentOrigin(process.env));
  });
  it("insertWithOrigin tags the row, and repeats the insert untagged only when the column is missing", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const missing = async (e: { origin_env?: string }) => { calls.push(e); return e.origin_env ? { error: { message: 'Could not find the \'origin_env\' column of \'approval_notifications\' in the schema cache' } } : { error: null }; };
    const r = await insertWithOrigin(missing, PREVIEW);
    expect(r.error).toBeNull(); expect(calls).toEqual([{ origin_env: "preview" }, {}]);
    const other = vi.fn(async () => ({ error: { message: "duplicate key value" } }));
    expect((await insertWithOrigin(other, PREVIEW)).error?.message).toMatch(/duplicate/); expect(other).toHaveBeenCalledTimes(1);
    const fine = vi.fn(async () => ({ error: null })); await insertWithOrigin(fine, PROD_ON); expect(fine).toHaveBeenCalledWith({ origin_env: "production" });
  });
});
