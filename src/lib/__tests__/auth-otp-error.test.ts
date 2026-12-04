import { describe, expect, it } from "vitest";
import { isUnknownAccountRefusal, otpErrorLogFields, otpErrorMessage } from "@/lib/auth-otp-error";

describe("otpErrorMessage", () => {
  it("never shows a serialised empty object (the SMTP-failure regression)", () => {
    const m = otpErrorMessage({ message: "{}", status: 500, name: "AuthApiError" }, "send");
    expect(m).toBe("We couldn't send the sign-in code right now. Please try again in a few minutes.");
    expect(otpErrorMessage({ message: "{}" }, "send")).not.toContain("{");
    expect(otpErrorMessage({ message: "[]" }, "verify")).not.toContain("[");
    expect(otpErrorMessage({ message: "" }, "send")).toMatch(/couldn't send/);
  });

  it("maps a server failure at verify to a verify message", () => {
    expect(otpErrorMessage({ message: "{}", status: 502 }, "verify")).toMatch(/couldn't check the code/);
  });

  it("explains network failures", () => {
    expect(otpErrorMessage({ name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 }, "send")).toMatch(/couldn't reach/);
  });

  it("explains rate limits", () => {
    expect(otpErrorMessage({ status: 429, code: "over_email_send_rate_limit", message: "email rate limit exceeded" }, "send")).toMatch(/Too many codes/);
  });

  it("never says whether an account exists (no enumeration message)", () => {
    expect(otpErrorMessage({ status: 422, code: "otp_disabled", message: "Signups not allowed for otp" }, "send")).not.toMatch(/no account|free trial|not found|exist/i);
  });

  it("recognises the unknown-account refusal so /login can treat it as a sent code", () => {
    expect(isUnknownAccountRefusal({ status: 422, code: "otp_disabled", message: "Signups not allowed for otp" })).toBe(true);
    expect(isUnknownAccountRefusal({ status: 422, message: "Signups not allowed for otp" })).toBe(true);
    expect(isUnknownAccountRefusal({ status: 429, code: "over_email_send_rate_limit" })).toBe(false);
    expect(isUnknownAccountRefusal({ status: 500, message: "{}" })).toBe(false);
  });

  it("explains a wrong or expired code", () => {
    expect(otpErrorMessage({ status: 403, code: "otp_expired", message: "Token has expired or is invalid" }, "verify")).toMatch(/incorrect or has expired/);
  });

  it("keeps a readable server sentence for other client errors", () => {
    expect(otpErrorMessage({ status: 400, message: "Unable to validate email address: invalid format" }, "send")).toBe("Unable to validate email address: invalid format");
  });
});

describe("otpErrorLogFields", () => {
  it("logs only status, code, name and stage", () => {
    const f = otpErrorLogFields({ status: 500, code: "unexpected_failure", name: "AuthApiError", message: "anton@example.com" }, "send");
    expect(f).toEqual({ stage: "send", status: "500", code: "unexpected_failure", name: "AuthApiError" });
    expect(JSON.stringify(f)).not.toContain("@");
  });
});
