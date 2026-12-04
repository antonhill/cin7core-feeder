import { describe, expect, it, vi } from "vitest";
import { verifyEmailCode } from "@/lib/verify-email-code";

const ok = { data: { user: { id: "u" }, session: { access_token: "t" } }, error: null };
const refused = { data: { user: null, session: null }, error: { status: 403, code: "otp_expired", message: "Token has expired or is invalid" } };
const serverDown = { data: { user: null, session: null }, error: { status: 500, code: "unexpected_failure", message: "{}" } };

function auth(...results: unknown[]) {
  const verifyOtp = vi.fn();
  for (const r of results) verifyOtp.mockResolvedValueOnce(r);
  return { verifyOtp };
}

describe("verifyEmailCode", () => {
  it("signs in an existing user with the magic-link type only", async () => {
    const a = auth(ok);
    const r = await verifyEmailCode(a as never, "a@example.com", "123456");
    expect(r.error).toBeNull();
    expect(a.verifyOtp).toHaveBeenCalledTimes(1);
    expect(a.verifyOtp).toHaveBeenCalledWith({ email: "a@example.com", token: "123456", type: "magiclink" });
  });

  it("confirms a brand-new user's sign-up code when the magic-link type is refused", async () => {
    const a = auth(refused, ok);
    const r = await verifyEmailCode(a as never, "new@example.com", "654321");
    expect(r.error).toBeNull();
    expect(a.verifyOtp).toHaveBeenNthCalledWith(2, { email: "new@example.com", token: "654321", type: "signup" });
  });

  it("still refuses a wrong code, reporting the sign-in refusal", async () => {
    const a = auth(refused, { ...refused, error: { ...refused.error, message: "second" } });
    const r = await verifyEmailCode(a as never, "a@example.com", "000000");
    expect(r.error?.message).toBe("Token has expired or is invalid");
    expect(a.verifyOtp).toHaveBeenCalledTimes(2);
  });

  it.each([[429], [500], [0]])("reports a %s failure of the sign-up retry as such, not as a wrong code", async (status) => {
    const a = auth(refused, { data: { user: null, session: null }, error: { status, code: "x", message: "retry failed" } });
    const r = await verifyEmailCode(a as never, "a@example.com", "123456");
    expect(r.error?.status).toBe(status);
  });

  it("does not retry on a server or rate-limit failure", async () => {
    const a = auth(serverDown);
    const r = await verifyEmailCode(a as never, "a@example.com", "123456");
    expect(r.error?.status).toBe(500);
    expect(a.verifyOtp).toHaveBeenCalledTimes(1);
  });
});
