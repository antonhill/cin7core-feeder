// Deployment-level READ-ONLY control for Cin7, enforced inside the one gateway that sends Cin7 requests (cin7/http.ts).
// A deployment is read-only when EITHER holds:
//   1. it is wired to the NewQuip UAT test database (server or public Supabase URL): no setting can switch writes on there; or
//   2. CIN7_READ_ONLY is set to any non-blank value (deliberately not parsed: "false" or a typo also means read-only).
// Read-only allows exactly the method "GET"; everything else is refused before any network or rate-limit work.
export const NEWQUIP_UAT_TEST_SUPABASE_REF = "bsjxshhpsvdecwtevrer";

export function cin7ReadOnly(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if ((env.CIN7_READ_ONLY ?? "").trim() !== "") return true;
  return [env.SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_URL].some((url) => (url ?? "").toLowerCase().includes(NEWQUIP_UAT_TEST_SUPABASE_REF));
}
