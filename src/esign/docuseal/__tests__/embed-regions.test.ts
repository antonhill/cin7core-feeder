import { describe, expect, it } from "vitest";
import { EMBED_REGIONS, embedRegionFor } from "../embed-regions";
// The signing app is a separate app root; this test is the one place the two tables are pinned together.
import { REGION_POLICIES } from "../../../../signing-app/lib/embed-policy";

describe("EMBED_REGIONS", () => {
  it("every verified entry is internally consistent: exact https origins, script under its own origin, app origin equals its key", () => {
    for (const [host, c] of Object.entries(EMBED_REGIONS)) {
      if (!c) continue;
      expect(c.appOrigin).toBe(`https://${host}`);
      expect(c.scriptSrc.startsWith(`${c.scriptOrigin}/`)).toBe(true);
      for (const o of [c.appOrigin, c.scriptOrigin, ...c.pageImageOrigins]) expect(o).toMatch(/^https:\/\/[a-z0-9.-]+$/);
    }
  });
  it("US and EU entries are exactly the verified / vendor-stated values; nothing else resolves", () => {
    expect(embedRegionFor("docuseal.com")?.scriptSrc).toBe("https://cdn.docuseal.com/js/form.js");
    expect(embedRegionFor("docuseal.eu")).toEqual({
      appOrigin: "https://docuseal.eu",
      scriptSrc: "https://cdn.docuseal.eu/js/form.js",
      scriptOrigin: "https://cdn.docuseal.eu",
      pageImageOrigins: ["https://docuseal-eu.s3.eu-west-1.amazonaws.com"],
      hostAttribute: "docuseal.eu",
      styleFontOrigins: ["https://docuseal.eu"],
    });
    expect(JSON.stringify(embedRegionFor("docuseal.eu"))).not.toMatch(/docuseal\.com|eideasy/);
    expect(embedRegionFor("docuseal.eu", { "docuseal.eu": null })).toBeNull();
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
      if (a && b) expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort()); // a field added to only one table fails
      if (a && b) expect(a).toEqual({ appOrigin: b.appOrigin, scriptSrc: b.scriptSrc, scriptOrigin: b.scriptOrigin, pageImageOrigins: b.pageImageOrigins, hostAttribute: b.hostAttribute, styleFontOrigins: b.styleFontOrigins });
    }
  });
});
