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
// the CSP): a test pins the two together. An entry is added only after its exact origins are
// stated in writing by DocuSeal or observed on a real test-mode run; a host with no entry is refused.
export interface EmbedRegionConfig {
  appOrigin: string;
  scriptSrc: string;
  scriptOrigin: string;
  pageImageOrigins: readonly string[];
  hostAttribute: string | null;
  styleFontOrigins: readonly string[];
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
    styleFontOrigins: [],
  },
  // VENDOR-STATED in writing by DocuSeal on 2026-12-06 and matching the vendor's published CSP page;
  // NOT yet observed on a real EU test-mode run (a required gate before live EU use). The eID Easy
  // hosts the vendor lists are for eID signing only and are deliberately excluded.
  "docuseal.eu": {
    appOrigin: "https://docuseal.eu",
    scriptSrc: "https://cdn.docuseal.eu/js/form.js",
    scriptOrigin: "https://cdn.docuseal.eu",
    pageImageOrigins: ["https://docuseal-eu.s3.eu-west-1.amazonaws.com"],
    hostAttribute: "docuseal.eu",
    styleFontOrigins: ["https://docuseal.eu"],
  },
};

export function embedRegionFor(appHost: string, table: EmbedRegionTable = EMBED_REGIONS): EmbedRegionConfig | null {
  return Object.prototype.hasOwnProperty.call(table, appHost) ? table[appHost] : null;
}
