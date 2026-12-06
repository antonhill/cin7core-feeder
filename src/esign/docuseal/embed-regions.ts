import "server-only";
// Embed configuration per DocuSeal region (EU compatibility, owner directive 2026-12-06).
//
// DocuSeal runs two separate systems: docuseal.com (US) and docuseal.eu (Ireland). The region is
// the API base's own host (already validated against a two-host allow-list in client.ts), so
// nothing here is guessed or defaulted: an app host with no VERIFIED entry gets `null`, and the
// adapter then refuses to produce an embed descriptor at all (fail closed). In particular no US
// signing or script endpoint is ever used for the EU region.
//
// This table must equal the signing app's own table (signing-app/lib/embed-policy.ts, which builds
// the CSP): a test pins the two together. An EU entry is added only after the exact script URL,
// host attribute and image host are observed on a real EU test-mode run or stated in writing by
// DocuSeal.
export interface EmbedRegionConfig {
  appOrigin: string;
  scriptSrc: string;
  scriptOrigin: string;
  pageImageOrigins: readonly string[];
  hostAttribute: string | null;
}

export type EmbedRegionTable = Readonly<Record<string, EmbedRegionConfig | null>>;

/** Keyed by the signing/app host (`appHostFor(apiOrigin)`). */
export const EMBED_REGIONS: EmbedRegionTable = {
  "docuseal.com": {
    appOrigin: "https://docuseal.com",
    scriptSrc: "https://cdn.docuseal.com/js/form.js",
    scriptOrigin: "https://cdn.docuseal.com",
    pageImageOrigins: ["https://docuseal.s3.amazonaws.com"],
    hostAttribute: null,
  },
  // NOT VERIFIED: refused until the origins above are known for this region.
  "docuseal.eu": null,
};

export function embedRegionFor(appHost: string, table: EmbedRegionTable = EMBED_REGIONS): EmbedRegionConfig | null {
  return Object.prototype.hasOwnProperty.call(table, appHost) ? table[appHost] : null;
}
