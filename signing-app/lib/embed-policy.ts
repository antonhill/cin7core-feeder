// What this app will render and allow (design record §9.2a SA-1; O7). The CSP is built from these
// constants and every embed descriptor from Toolbox is checked against them, so a descriptor can
// never widen the page's policy. PROVISIONAL until O7: the origins are the Phase 0 set
// (cdn.docuseal.com script, docuseal.com/.eu app); the live sandbox run records what the
// component actually loads and this file is amended from that observation, not assumed.
export const EMBED_SCRIPT_SRC = "https://cdn.docuseal.com/js/form.js";
export const EMBED_ELEMENT = "docuseal-form";
export const SCRIPT_ORIGINS = ["https://cdn.docuseal.com"] as const;
/** Pinned to the pilot account's region (DOCUSEAL_API_BASE = api.docuseal.com). */
export const APP_ORIGINS = ["https://docuseal.com"] as const;
/**
 * O7, observed on the live sandbox run (2026-12-04): the embed renders each document page as an
 * <img> served from DocuSeal's file bucket on this exact host. Without it the pages loaded with
 * zero width and the signer saw a blank document. Images only: no script, connect or frame access.
 */
export const PAGE_IMAGE_ORIGINS = ["https://docuseal.s3.amazonaws.com"] as const;

/**
 * The element's attributes are built HERE, never copied from the descriptor (§9.3, T12): data-src
 * (origin- and path-checked), data-with-title "false", and data-custom-css generated from the
 * already-validated colour tokens by the same fixed template the adapter uses
 * (src/esign/docuseal/adapter.ts brandingCss; a Toolbox test pins the two together). No email,
 * logo (SA-1 logo proxy not built yet) or language attribute is ever rendered.
 */
export const DESCRIPTOR_ATTRIBUTES = new Set(["data-src", "data-custom-css", "data-with-title"]);
const HEX = /^#[0-9A-Fa-f]{6}$/;

export function brandingCss(primary: string, primaryText: string): string {
  if (!HEX.test(primary) || !HEX.test(primaryText)) throw new Error("colour tokens must be #RRGGBB");
  return `#submit_form_button{background-color:${primary};border-color:${primary};color:${primaryText}} .base-button{background-color:${primary};border-color:${primary};color:${primaryText}}`;
}

export function buildCsp(nonce: string): string {
  const app = APP_ORIGINS.join(" ");
  const script = SCRIPT_ORIGINS.join(" ");
  return [
    "default-src 'none'",
    // Nonce + strict-dynamic: Next's own scripts and the nonced vendor loader only; anything the
    // loader adds inherits trust (no 'unsafe-inline' for scripts on this origin).
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${script}`,
    // Inline styles: the vendor web component and the colour-token header. No script capability.
    `style-src 'self' 'unsafe-inline' ${script}`,
    `img-src 'self' data: blob: ${script} ${app} ${PAGE_IMAGE_ORIGINS.join(" ")}`,
    `font-src 'self' data: ${script}`,
    `connect-src 'self' ${script} ${app}`,
    `frame-src ${app}`,
    `form-action ${app}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

/** True for a signing URL on an allowed app origin, path /s/<slug>, no credentials or query. */
export function allowedEmbedSrc(src: string): boolean {
  try {
    const u = new URL(src);
    return (APP_ORIGINS as readonly string[]).includes(u.origin) && /^\/s\/[A-Za-z0-9_-]{8,64}$/.test(u.pathname) && !u.search && !u.hash && !u.username && !u.password;
  } catch {
    return false;
  }
}
