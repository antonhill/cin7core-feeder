// With the approvals engine off, the DIRECT approval functions must refuse an approver who prepared the claim or variation.
import { describe, expect, it } from "vitest";
import { FakeDb } from "./fake-db";
import { goldenFixtureBaseline } from "../baseline";
import { createProjectFromBaseline } from "../project-store";
import { approveVariation, raiseVariation } from "../variation-store";

const ORG = "org-a";
const err = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } return undefined; };

describe("direct variation approval without the engine", () => {
  it("refuses the person who raised it, allows another person, and leaves engine-driven calls (no flag) alone", async () => {
    const db = new FakeDb();
    const parent = await createProjectFromBaseline(db as never, ORG, "m@x", goldenFixtureBaseline(), { reference: "PRJ-NQ-Q-0001", name: "Grower" });
    const { variationId } = await raiseVariation(db as never, ORG, "Raiser@x", { projectId: parent, title: "V", description: "", amountCents: 10_000 });
    expect(await err(approveVariation(db as never, ORG, "raiser@x", parent, variationId, "", { enforceSeparation: true }))).toMatch(/someone else must approve/);
    expect(await err(approveVariation(db as never, ORG, "unknown", parent, variationId, "", { enforceSeparation: true }))).toMatch(/identity/);
    expect(await err(approveVariation(db as never, ORG, "other@x", parent, variationId, "", { enforceSeparation: true }))).toBeUndefined();
  });
  it("the engine path (no flag) still approves, because the engine has already applied its own checks and any audited override", async () => {
    const db = new FakeDb();
    const parent = await createProjectFromBaseline(db as never, ORG, "m@x", goldenFixtureBaseline(), { reference: "PRJ-NQ-Q-0002", name: "Grower" });
    const { variationId } = await raiseVariation(db as never, ORG, "raiser@x", { projectId: parent, title: "V", description: "", amountCents: 10_000 });
    expect(await err(approveVariation(db as never, ORG, "raiser@x", parent, variationId))).toBeUndefined();
  });
});
