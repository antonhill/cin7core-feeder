import "server-only";
import { DocusealAdapter } from "./docuseal/adapter";
import { ProviderError, type ProviderId, type SigningProvider } from "./provider";

/**
 * The only module that names a provider adapter (design §4.2 rule 1). Everything else asks for a
 * `SigningProvider` by id. Credentials come from server-only environment variables (§9.4) and
 * are never returned, logged or echoed in errors.
 */

type Env = Record<string, string | undefined>;

export function createSigningProvider(id: ProviderId, env: Env = process.env, fetchImpl?: typeof fetch): SigningProvider {
  switch (id) {
    case "docuseal": {
      const apiBase = env.DOCUSEAL_API_BASE;
      const apiKey = env.DOCUSEAL_API_KEY;
      const webhookSecret = env.DOCUSEAL_WEBHOOK_SECRET;
      if (!apiBase || !apiKey || !webhookSecret) throw new ProviderError("refused_locally", "DocuSeal is not configured (DOCUSEAL_API_BASE, DOCUSEAL_API_KEY, DOCUSEAL_WEBHOOK_SECRET)");
      return new DocusealAdapter({ apiBase, apiKey, webhookSecret, fetchImpl });
    }
    default: {
      const never: never = id;
      throw new ProviderError("refused_locally", `unknown signing provider ${String(never)}`);
    }
  }
}
