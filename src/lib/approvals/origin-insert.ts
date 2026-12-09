import { deploymentOrigin, type EmailEnv } from "./email-policy";

const noColumn = (m: string | undefined) => /origin_env/i.test(m ?? "") && /column|schema cache|does not exist/i.test(m ?? "");

/**
 * Runs an outbox insert with the environment tag. Until migration 0145 is applied the column does not exist; the insert is then repeated untagged, so deploying this
 * code before the migration changes nothing. Any other error is returned unchanged.
 */
export async function insertWithOrigin<T extends { error: { message: string } | null }>(run: (extra: { origin_env?: string }) => PromiseLike<T>, env: EmailEnv = process.env): Promise<T> {
  const first = await run({ origin_env: deploymentOrigin(env) });
  if (first.error && noColumn(first.error.message)) return run({});
  return first;
}
