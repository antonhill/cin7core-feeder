import { createElement } from "react";
import { headers } from "next/headers";
import Script from "next/script";
import { clientIpFrom, resolveForPage } from "../../../lib/toolbox";
import { Notice } from "../../notice";

// One page per signing token (design record §5.2). Rendered per request (fresh nonce, fresh
// resolve), never cached, never indexed. `viewed` is NOT recorded here: link scanners also load
// this page; the provider's own view event decides (§5.2 step 6).
export const dynamic = "force-dynamic";

export default async function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const h = await headers();
  const nonce = h.get("x-nonce") ?? undefined;
  const model = await resolveForPage(token, clientIpFrom(h), h.get("user-agent") ?? "");

  if (model.kind === "quote_changed") {
    return <Notice title="This quotation has changed." body="It was updated after this link was sent, so it can no longer be signed here. Ask the sender for the current quotation." />;
  }
  if (model.kind === "retry_later") {
    return <Notice title="Please try again in a few minutes." body="We could not confirm the quotation just now. Your link is still valid." />;
  }
  if (model.kind !== "sign") {
    return <Notice title="This signing link is not available." body="It may have expired or already been used. Ask the sender for a new link." />;
  }

  return (
    <>
      <header style={{ background: model.primary, color: model.primaryText, padding: "16px 24px" }}>
        <div style={{ maxWidth: 960, margin: "0 auto", fontSize: 18, fontWeight: 600 }}>{model.orgName}</div>
      </header>
      <main style={{ maxWidth: 960, margin: "0 auto", padding: "16px 24px" }}>
        <p style={{ color: "#4B5563", fontSize: 14 }}>
          Review the quotation and sign below. You will be asked for a one-time code sent to your email address. This link expires on {model.expiresAt.slice(0, 10)}.
        </p>
        {createElement(model.element, model.attributes)}
      </main>
      <Script src={model.scriptSrc} nonce={nonce} strategy="afterInteractive" />
    </>
  );
}
