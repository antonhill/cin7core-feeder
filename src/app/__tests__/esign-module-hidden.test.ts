import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODULES } from "@/app/module-nav";

// E-sign design record §7: e-sign is opt-in and hidden for every existing and newly created org.
// It must never be a MODULES entry (MODULES drives home tiles, the tour, the member module picker
// and the admin toggle list, so any entry would appear for every org by default).
describe("e-sign module is hidden by default", () => {
  it("is not in MODULES", () => {
    for (const m of MODULES) {
      expect(m.href.toLowerCase()).not.toMatch(/sign/);
      expect(JSON.stringify(m).toLowerCase()).not.toMatch(/e-?sign/);
    }
  });

  it("is not listed by the tour, admin toggles or member picker sources", () => {
    const root = join(__dirname, "..");
    for (const rel of ["tour-steps.ts", "page.tsx", join("admin", "page.tsx")]) {
      const src = readFileSync(join(root, rel), "utf8").toLowerCase();
      expect(src).not.toMatch(/\/esign|e-sign/);
    }
  });
});
