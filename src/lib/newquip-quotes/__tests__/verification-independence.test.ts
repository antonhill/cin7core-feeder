import { describe, expect, it } from "vitest";
import { verificationConflict, type InvolvementSources } from "../verification-independence";

const base = (): InvolvementSources => ({
  quote: { created_by_email: "Creator@example.test", handoff_by_email: "handoff@example.test" },
  sends: [{ document_id: "d1", sent_by_email: "sender@example.test", sent_by_owner_email: "owner-sender@example.test" }, { document_id: "old", sent_by_email: "elsewhere@example.test" }],
  links: [{ document_id: "d1", created_by_email: "linker@example.test" }],
  response: { document_id: "d1", recorded_by_email: "recorder@example.test", recorded_by_owner_email: null },
});

describe("verification independence", () => {
  it("allows someone who had no part in it", () => expect(verificationConflict({ email: "other@example.test" }, base())).toBeNull());
  it.each(["creator@example.test", "HANDOFF@example.test", "sender@example.test", "owner-sender@example.test", "linker@example.test", "recorder@example.test"])("refuses %s", (e) => {
    expect(verificationConflict({ email: e }, base())).toMatch(/someone else must verify/);
  });
  it("refuses when the shared-login owner email is involved", () => expect(verificationConflict({ email: "other@example.test", ownerEmail: "creator@example.test" }, base())).not.toBeNull());
  it("ignores sends of a different document", () => expect(verificationConflict({ email: "elsewhere@example.test" }, base())).toBeNull());
  it("fails closed with no identity", () => expect(verificationConflict({ email: "  " }, base())).toMatch(/identity/));
});
