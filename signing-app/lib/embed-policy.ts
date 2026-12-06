// What this app will render and allow (design record §9.2a SA-1; O7). The CSP is built from a
// per-region policy and every embed descriptor from Toolbox is checked against it, so a descriptor
// can never widen the page's policy.
//
// REGIONS (EU compatibility, owner directive 2026-12-06): DocuSeal runs two separate systems,
// docuseal.com (US) and docuseal.eu (Ireland). The region is chosen explicitly by this app's own
// ESIGN_DOCUSEAL_REGION setting (lib/env.ts); nothing is derived from a descriptor, a request or a
// default. A region with no policy yields `null`, and `null` means the app serves nothing that
// talks to the provider: pages show "unavailable" and the CSP names no provider origin. An origin
// enters a policy only after it has been observed on a real test-mode run for that region (the
// method used for O7) or stated in writing by the vendor, never by assumption.
export type Region = "com" | "eu";
export const REGIONS: readonly Region[] = ["com", "eu"];

export interface RegionPolicy {
  /** The signing application origin: frame, form action, connect, and the only data-src origin. */
  appOrigin: string;
  /** The exact embed script URL, and its origin (the only script origin in the CSP). */
  scriptSrc: string;
  scriptOrigin: string;
  /** Hosts serving rendered document page images (img-src only). */
  pageImageOrigins: readonly string[];
  /** Value for the component's `data-host` attribute where the region needs one, else null. */
  hostAttribute: string | null;
  /** Further exact origins the vendor lists for styles and fonts (besides the script origin). */
  styleFontOrigins: readonly string[];
}

/** Verified on the live US sandbox run (Phase 0 and O7, 2026-12-04). */
export const US_POLICY: RegionPolicy = {
  appOrigin: "https://docuseal.com",
  scriptSrc: "https://cdn.docuseal.com/js/form.js",
  scriptOrigin: "https://cdn.docuseal.com",
  pageImageOrigins: ["https://docuseal.s3.amazonaws.com"],
  hostAttribute: null,
  styleFontOrigins: [],
};

/**
 * EU: VENDOR-STATED in writing by DocuSeal on 2026-12-06 (script URL, host attribute, hosts) and
 * matching the vendor's published CSP page. NOT yet observed on a real EU test-mode run: that run
 * is a required gate before any live EU use, and may trim these entries. Deliberately excluded:
 * the eID Easy hosts the vendor lists for eID signing only (this app never uses eID).
 */
export const EU_POLICY: RegionPolicy = {
  appOrigin: "https://docuseal.eu",
  scriptSrc: "https://cdn.docuseal.eu/js/form.js",
  scriptOrigin: "https://cdn.docuseal.eu",
  pageImageOrigins: ["https://docuseal-eu.s3.eu-west-1.amazonaws.com"],
  hostAttribute: "docuseal.eu",
  styleFontOrigins: ["https://docuseal.eu"],
};

/**
 * `null` = NOT VERIFIED (fail closed). A region enters this table only with origins stated by the
 * vendor in writing or observed on a real test-mode run. The Toolbox table
 * (src/esign/docuseal/embed-regions.ts) must equal this one; a test pins the two together.
 */
export const REGION_POLICIES: Readonly<Record<Region, RegionPolicy | null>> = { com: US_POLICY, eu: EU_POLICY };

export function parseRegion(value: string | undefined | null): Region | null {
  return value === "com" || value === "eu" ? value : null;
}

/** The verified policy for a region, or null (fail closed) when the region or its policy is missing. */
export function policyFor(region: Region | null | undefined, table: Readonly<Record<Region, RegionPolicy | null>> = REGION_POLICIES): RegionPolicy | null {
  return region ? table[region] ?? null : null;
}

export const EMBED_ELEMENT = "docuseal-form";

/**
 * The element's attributes are built HERE, never copied from the descriptor (§9.3, T12): data-src
 * (origin- and path-checked), data-with-title "false", data-host (the region policy's own value
 * only, when it has one), and data-custom-css generated from the
 * already-validated colour tokens by the same fixed template the adapter uses
 * (src/esign/docuseal/adapter.ts brandingCss; a Toolbox test pins the two together). No email,
 * logo (SA-1 logo proxy not built yet) or language attribute is ever rendered.
 */
export const DESCRIPTOR_ATTRIBUTES = new Set(["data-src", "data-custom-css", "data-with-title", "data-host"]);
const HEX = /^#[0-9A-Fa-f]{6}$/;

export function brandingCss(primary: string, primaryText: string): string {
  if (!HEX.test(primary) || !HEX.test(primaryText)) throw new Error("colour tokens must be #RRGGBB");
  return `#submit_form_button{background-color:${primary};border-color:${primary};color:${primaryText}} .base-button{background-color:${primary};border-color:${primary};color:${primaryText}}`;
}

/**
 * The CSP for one region policy. With no policy (region unset, invalid or unverified) the page can
 * load nothing from any provider: no vendor script, frame, form target, connection or image host.
 */
export function buildCsp(nonce: string, policy: RegionPolicy | null): string {
  const app = policy ? ` ${policy.appOrigin}` : "";
  const script = policy ? ` ${policy.scriptOrigin}` : "";
  const images = policy ? ` ${policy.pageImageOrigins.join(" ")}` : "";
  const styleFont = policy ? script + policy.styleFontOrigins.map((o) => ` ${o}`).join("") : "";
  return [
    "default-src 'none'",
    // Nonce + strict-dynamic: Next's own scripts and the nonced vendor loader only; anything the
    // loader adds inherits trust (no 'unsafe-inline' for scripts on this origin).
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${script}`,
    // Inline styles: the vendor web component and the colour-token header. No script capability.
    `style-src 'self' 'unsafe-inline'${styleFont}`,
    `img-src 'self' data: blob:${script}${app}${images}`,
    `font-src 'self' data:${styleFont}`,
    `connect-src 'self'${script}${app}`,
    `frame-src ${policy ? policy.appOrigin : "'none'"}`,
    `form-action ${policy ? policy.appOrigin : "'none'"}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

/** True for a signing URL on the policy's app origin, path /s/<slug>, no credentials or query. */
export function allowedEmbedSrc(src: string, policy: RegionPolicy | null): boolean {
  if (!policy) return false;
  try {
    const u = new URL(src);
    return u.origin === policy.appOrigin && /^\/s\/[A-Za-z0-9_-]{8,64}$/.test(u.pathname) && !u.search && !u.hash && !u.username && !u.password;
  } catch {
    return false;
  }
}
