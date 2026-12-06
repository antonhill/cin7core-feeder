import { describe, expect, it } from "vitest";
import { EMBED_REGIONS, embedRegionFor } from "../embed-regions";
// The signing app is a separate app root; this test is the one place the two tables are pinned together.
import { REGION_POLICIES } from "../../../../signing-app/lib/embed-policy";

describe("EMBED_REGIONS", () => {
  it("US is verified; EU is not (yet), so nothing is ever assumed for EU", () => {
    expect(embedRegionFor("docuseal.com")?.scriptSrc).toBe("https://cdn.docuseal.com/js/form.js");
    expect(embedRegionFor("docuseal.eu")).toBeNull();
    expect(embedRegionFor("evil.example")).toBeNull();
    expect(embedRegionFor("constructor")).toBeNull();
    expect(embedRegionFor("__proto__")).toBeNull();
  });
  it("PIN: Toolbox's table equals the signing app's policy table, region by region", () => {
    const toolbox = EMBED_REGIONS;
    expect(Object.keys(toolbox).sort()).toEqual(["docuseal.com", "docuseal.eu"]);
    const pairs: [string, "com" | "eu"][] = [["docuseal.com", "com"], ["docuseal.eu", "eu"]];
    for (const [host, region] of pairs) {
      const a = toolbox[host];
      const b = REGION_POLICIES[region];
      expect(a === null).toBe(b === null);
      if (a && b) expect(a).toEqual({ appOrigin: b.appOrigin, scriptSrc: b.scriptSrc, scriptOrigin: b.scriptOrigin, pageImageOrigins: b.pageImageOrigins, hostAttribute: b.hostAttribute });
    }
  });
});
