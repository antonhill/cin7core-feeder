import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { findBlockedModule, computeEffectiveDisabledModules, MODULES } from "@/app/module-nav";
import { createServiceRoleClient } from "@/supabase/server";
import { writeAllowedFor } from "@/lib/billing-status";
import type { SubscriptionStatus } from "@/lib/billing";
import { ACTIVE_ORG_COOKIE, resolveActiveOrgId } from "@/lib/active-org-resolution";
import { presenterGate } from "@/lib/demo-mode/presenter";
import { newquipGuardRedirects, isNewquipOnlyUser } from "@/newquip/route-guard";
import { newquipOnlyAllowList, toolboxGrantsOf } from "@/newquip/toolbox-access";
import { NEWQUIP_ENTRY_COOKIE, NEWQUIP_ENTRY_COOKIE_MAX_AGE, NEWQUIP_LOGIN_PATH, isNewquipPublicPath, isNewquipSignInRoute, safeNewquipNext } from "@/newquip/entry";

// Must match src/lib/org-switch.ts's IMPERSONATED_ORG_COOKIE — duplicated
// rather than imported, since that module calls next/headers' cookies() and
// middleware uses NextRequest's own cookie API instead.
const IMPERSONATED_ORG_COOKIE = "impersonated_org_id";

// The customer's emailed response page lives in the SEPARATE public portal project (portal/), never in this internal application: no customer route is served here.
const PUBLIC_PATHS = ["/login", "/auth/callback", "/privacy", "/signup"];

/**
 * Refreshes the Supabase session cookie on every request (required — the
 * access token expires and must be rotated server-side, this is the
 * standard Supabase+Next.js App Router pattern) and redirects unauthenticated
 * users to /login for anything else.
 */
export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    }
  );

  // Handles the magic-link code landing on ANY path, not just /auth/callback
  // — if Supabase's redirect-URL allowlist (Dashboard > Authentication > URL
  // Configuration) doesn't include /auth/callback, it silently falls back to
  // the bare Site URL, dropping ?code= on "/" instead. Exchanging it here,
  // regardless of path, makes login work even before that's configured.
  const code = request.nextUrl.searchParams.get("code");
  if (code) {
    await supabase.auth.exchangeCodeForSession(code);
    const cleanUrl = request.nextUrl.clone();
    cleanUrl.searchParams.delete("code");
    return NextResponse.redirect(cleanUrl);
  }

  // Authentication gate. getClaims() verifies the session JWT's signature
  // LOCALLY against the project's published JWKS (asymmetric ES256 keys, kid
  // present) using WebCrypto — no per-request round-trip to the Auth API, and
  // the JWKS is cached in-process after the first fetch. getSession(), which
  // getClaims() calls internally, still rotates the access-token cookie via
  // the handlers above, so session refresh is preserved exactly as before.
  //
  // This REPLACES an earlier fail-OPEN on getUser(): a 429 from the Auth API
  // used to let the request through *unauthenticated*, so anyone who could
  // push that shared endpoint into rate-limiting (trivially, from outside)
  // could sail past the login, MFA and module gates below. We now fail
  // CLOSED — a session that can't be positively verified is treated as
  // logged out. Because verification is local (no rate-limitable call on the
  // hot path), this does NOT reintroduce the "genuine users bounced to
  // /login under load" problem the fail-open was originally papering over.
  let userId: string | null = null;
  try {
    const { data: claimsData } = await supabase.auth.getClaims();
    const sub = claimsData?.claims?.sub;
    userId = typeof sub === "string" && sub.length > 0 ? sub : null;
  } catch (error) {
    // A truly unexpected failure (e.g. the JWKS endpoint briefly unreachable
    // on a cold start) must neither crash middleware for every route nor fall
    // open. Leaving userId null fails closed: protected routes redirect to
    // /login, public routes still render.
    console.error("middleware: getClaims() failed; treating request as unauthenticated", error);
    userId = null;
  }

  const isPublic =
    PUBLIC_PATHS.some((p) => request.nextUrl.pathname.startsWith(p)) ||
    // NewQuip dedicated sign-in: EXACT matches only ("/newquip-grower" must stay protected).
    isNewquipPublicPath(request.nextUrl.pathname) ||
    // UAT-only presenter sign-in: public ONLY while its own gate is open (Preview + switch + dedicated UAT database); closed everywhere else.
    (request.nextUrl.pathname === "/presenter" && presenterGate(process.env as Record<string, string | undefined>).allowed);
  // The root path is public too, but can't just join PUBLIC_PATHS — that
  // array is prefix-matched (startsWith), and "/" prefixes every path, which
  // would make the whole app public. An exact-match check keeps this narrow:
  // src/app/page.tsx itself decides marketing-page vs dashboard based on
  // whether a session exists.
  const isRoot = request.nextUrl.pathname === "/";

  // An unauthenticated request to a NewQuip route (or "/" from a browser that signs in through NewQuip) goes to the NewQuip sign-in; everything else is unchanged.
  if (!userId && (!isPublic || isRoot) && isNewquipSignInRoute(request.nextUrl.pathname, request.cookies.get(NEWQUIP_ENTRY_COOKIE)?.value === "1")) {
    const nqUrl = request.nextUrl.clone();
    const next = safeNewquipNext(request.nextUrl.pathname + request.nextUrl.search);
    nqUrl.pathname = NEWQUIP_LOGIN_PATH;
    nqUrl.search = "";
    if (next) nqUrl.searchParams.set("next", next);
    return NextResponse.redirect(nqUrl);
  }

  if (!userId && !isPublic && !isRoot) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    return NextResponse.redirect(loginUrl);
  }

  // A signed-in user who's enrolled a verified TOTP factor but hasn't
  // completed it yet this session (currentLevel aal1, nextLevel aal2) must
  // clear /mfa-challenge before reaching anything else — email-code sign-in
  // alone only ever proves aal1. Checked before the blocked-module logic
  // below so a half-authenticated session can't route around MFA by hitting
  // a disabled-module redirect first.
  // Whether this user has a verified MFA factor enrolled at all (nextLevel is
  // "aal2" iff at least one verified factor exists). Carried down to the
  // privileged-user enrolment enforcement in the block below.
  let hasVerifiedFactor = false;
  if (userId) {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    hasVerifiedFactor = aal?.nextLevel === "aal2";
    const needsMfa = Boolean(aal && aal.nextLevel === "aal2" && aal.currentLevel !== aal.nextLevel);
    const onMfaChallenge = request.nextUrl.pathname.startsWith("/mfa-challenge");

    if (needsMfa && !onMfaChallenge) {
      const mfaUrl = request.nextUrl.clone();
      mfaUrl.pathname = "/mfa-challenge";
      mfaUrl.search = "";
      return NextResponse.redirect(mfaUrl);
    }
    // Already cleared (or never required) MFA — don't let a stale bookmark
    // strand the user on the challenge page.
    if (!needsMfa && onMfaChallenge) {
      const homeUrl = request.nextUrl.clone();
      homeUrl.pathname = "/";
      homeUrl.search = "";
      return NextResponse.redirect(homeUrl);
    }
  }

  // A module a super-admin has disabled for this org shouldn't just be
  // hidden from the nav — visiting the URL directly (bookmark, typed by
  // hand) must be blocked too, or "disabled" would only ever be cosmetic.
  // Redirects to home with the blocked module's href so the home page can
  // show a small explanation. Not org-scoped by isSuperAdmin: a super-admin
  // viewing through their own org membership is bound by that org's own
  // settings too, same as anyone else — this is deliberate, since otherwise
  // the block would never actually get exercised while testing it. A
  // super-admin currently "viewing as" another org (see
  // src/actions/org-switch.ts) is bound by THAT org's settings instead —
  // otherwise this check would silently apply the wrong org's module
  // visibility while impersonating.
  if (userId && !isPublic) {
    const db = createServiceRoleClient();
    let orgId: string | null = null;
    // A super-admin's own module access is never restricted by a per-user
    // allow-list, whether or not they're currently impersonating — mirrors
    // getCurrentUserInfo()'s same guard in src/actions/auth.ts.
    let allowedModules: string[] | null = null;
    let role: string | null = null;

    // Security re-audit closure, Blocker 1 audit: these reads feed the
    // module-block and MFA-enrolment-forcing logic below, both of which are
    // a UX/defense-in-depth layer, NOT the actual security boundary — that
    // boundary is requireAal2 (src/lib/require-privileged.ts), which checks
    // the live session's AAL directly via Supabase auth and does not depend
    // on any read here. So an error here can only ever under-apply a
    // *nudge* (skip a redirect to /settings/security, let a disabled-
    // module's page frame render for one request) — it can never grant
    // elevated role/data access, since every real data read stays bounded by
    // RLS (is_org_member/is_org_admin) and every real privileged write stays
    // bounded by its own Server Action guard, neither of which consult
    // middleware's resolution. Logged (not silently swallowed) so a
    // persistent failure is observable rather than invisible.
    // The membership read does not depend on the super-admin answer, so it starts alongside it (one round trip instead of two); it is only USED when no impersonated org applies, exactly as before.
    // (Promise.resolve starts the lazy query now; the no-op catch only marks a read nobody awaits as handled - an awaited failure still throws exactly as before.)
    const membershipsRead = Promise.resolve(supabase.from("org_members").select("org_id, allowed_modules, role").eq("user_id", userId));
    membershipsRead.catch(() => undefined);
    const { data: superAdminRow, error: superAdminError } = await db.from("super_admins").select("user_id").eq("user_id", userId).maybeSingle();
    if (superAdminError) console.error("middleware: super_admins read failed", superAdminError);
    const isSuperAdmin = Boolean(superAdminRow);
    // NewQuip-only guard input: true when who-this-user-is could not be read, so the guard (and only the guard) fails closed.
    let guardUncertain = Boolean(superAdminError);
    if (isSuperAdmin) {
      const impersonatedOrgId = request.cookies.get(IMPERSONATED_ORG_COOKIE)?.value;
      if (impersonatedOrgId) {
        const { data: org, error: impersonatedOrgError } = await db.from("organizations").select("id").eq("id", impersonatedOrgId).maybeSingle();
        if (impersonatedOrgError) console.error("middleware: impersonated org read failed", impersonatedOrgError);
        if (org) orgId = org.id;
      }
    }

    if (!orgId) {
      // Security re-audit round 3, item 1: fixes a real role/MFA-gating
      // mismatch for a multi-org user. This used to be an unordered
      // `.limit(1)` query — whichever org_members row Postgres happened to
      // return first, completely ignoring which org the user actually has
      // active — while requireCurrentOrg/getCurrentUserInfo (Server Actions)
      // correctly honored the active_org_id cookie via the same
      // resolveActiveOrgId rule this now uses. A member of Org A but admin
      // of Org B, with Org B active, previously had this MFA-enrolment gate
      // evaluate Org A (member — gate skipped) while their Server Actions
      // correctly resolved Org B (admin — should be gated). Fetching every
      // membership and resolving via the SAME shared, pure function
      // Server Actions use makes middleware structurally incapable of
      // disagreeing with them.
      const { data: memberships, error: membershipsError } = await membershipsRead;
      if (membershipsError) { console.error("middleware: org_members read failed", membershipsError); guardUncertain = true; }
      const membershipRows = memberships ?? [];
      const cookieOrgId = request.cookies.get(ACTIVE_ORG_COOKIE)?.value ?? null;
      orgId = resolveActiveOrgId(
        cookieOrgId,
        membershipRows.map((m) => m.org_id)
      );
      const activeMembership = membershipRows.find((m) => m.org_id === orgId);
      role = activeMembership?.role ?? null;
      if (!isSuperAdmin) allowedModules = activeMembership?.allowed_modules ?? null;
    }

    // Read the org row once — disabled_modules for the block below,
    // subscription_status for the MFA-enrolment rule.
    let orgRow: { disabled_modules: string[] | null; subscription_status: SubscriptionStatus } | null = null;
    if (orgId) {
      const { data, error: orgRowError } = await db
        .from("organizations")
        .select("disabled_modules, subscription_status")
        .eq("id", orgId)
        .maybeSingle();
      if (orgRowError) console.error("middleware: organizations read failed", orgRowError);
      orgRow = data ?? null;
    }

    // Phase 1.5 — mandatory MFA for privileged users. Super-admins always;
    // org owners/admins only once their org has write access (a paid/active
    // plan) — read-only trial orgs stay exempt, so trial onboarding isn't
    // gated on setting up an authenticator app first. A privileged user with
    // no verified factor is sent to Settings > Security to enrol before
    // reaching anything else (that page is exempted so they can actually
    // enrol, and it carries the app's sign-out control). Enrolled-but-not-
    // stepped-up users are already handled by the /mfa-challenge redirect above.
    const orgCanWrite = orgRow ? writeAllowedFor(orgRow.subscription_status) : false;
    const isPrivileged = isSuperAdmin || ((role === "owner" || role === "admin") && orgCanWrite);
    if (isPrivileged && !hasVerifiedFactor && !request.nextUrl.pathname.startsWith("/settings/security")) {
      const enrolUrl = request.nextUrl.clone();
      enrolUrl.pathname = "/settings/security";
      enrolUrl.search = "";
      enrolUrl.searchParams.set("mfa", "required");
      return NextResponse.redirect(enrolUrl);
    }

    // NewQuip-only interface: a NewQuip-organisation member who is not a super-admin may reach only the NewQuip allowlist (src/newquip/route-guard.ts); every other
    // path goes to "/", the NewQuip dashboard. Super-admins bypass it. Placed after the MFA-enrolment redirect above so that flow is unaffected, and it adds no database read.
    // A NewQuip-only user's allowed_modules is read as an explicit grant list of MAIN Toolbox modules (src/newquip/toolbox-access.ts): null or [] grants none, so the
    // NewQuip-only default holds and an empty list never opens the Toolbox. Everyone else keeps the existing meaning.
    const registryHrefs = MODULES.map((m) => m.href);
    const newquipOnly = isNewquipOnlyUser(orgId, isSuperAdmin);
    const toolboxGrants = newquipOnly ? toolboxGrantsOf(allowedModules, registryHrefs) : [];
    if (newquipGuardRedirects({ pathname: request.nextUrl.pathname, orgId, isSuperAdmin, uncertain: guardUncertain, toolboxGrants })) {
      const homeUrl = request.nextUrl.clone();
      homeUrl.pathname = "/";
      homeUrl.search = "";
      return NextResponse.redirect(homeUrl);
    }

    if (orgRow) {
      const disabledModules = computeEffectiveDisabledModules(orgRow.disabled_modules ?? [], newquipOnly ? newquipOnlyAllowList(allowedModules, registryHrefs, { toolbox: true }) : allowedModules);
      const blockedModule = findBlockedModule(request.nextUrl.pathname, disabledModules);
      if (blockedModule) {
        const homeUrl = request.nextUrl.clone();
        homeUrl.pathname = "/";
        homeUrl.search = "";
        homeUrl.searchParams.set("blocked", blockedModule.href);
        return NextResponse.redirect(homeUrl);
      }
    }
  }

  // An already-signed-in user landing back on /login (e.g. after a
  // successful sign-in the login form is still on screen, or a bookmark)
  // would otherwise just see the form again — resubmitting a stale code
  // there fails confusingly since one-time codes can't be reused, even
  // though they're already logged in. Send them straight into the app.
  // Same treatment for /signup — an already-signed-in user re-visiting it
  // (e.g. to start a "new" trial without signing out first) would otherwise
  // see their *previous* org's trial banner rendered on top of the signup
  // form (confirmed live 2026-07-07), and createSelfServeOrgAction would
  // silently discard the org name they typed and reuse their existing
  // membership instead — confusing either way. You can't have two accounts
  // in one session; sign out first to genuinely start a second trial.
  //
  // /signup's own Server Action (createSelfServeOrgAction) POSTs back to /signup immediately AFTER verifyOtp has signed the new user in; redirecting that
  // POST to / meant the organisation was never created and the page hung on "Verifying…" (seen live on the e-sign sandbox Preview, 2026-12-04). Exempt exactly
  // that: a Server Action POST (Next's `next-action` header) to /signup. Every other signed-in request to /login, /signup or the NewQuip sign-in is still handled as before.
  const isSignupAction = request.method === "POST" && request.nextUrl.pathname === "/signup" && request.headers.has("next-action");
  // getClaims() above only proves the access-token JWT is correctly signed and unexpired; it cannot see a session the Auth server has since REVOKED (a global sign-out
  // from another browser, a password reset, an admin revoke). For these two public pages we therefore confirm the session with the Auth server before bouncing: with
  // a revoked session the JWT still verifies for up to its lifetime, so trusting it alone sent the user from /login to a home page that (rightly) saw no user and
  // showed the marketing page, leaving no way to reach the form. This is a redirect-convenience check on public pages, not an authorisation gate (protected routes
  // are unchanged), and any failure to confirm (revoked, error, rate limit) simply shows the form.
  if (userId && !isSignupAction && (request.nextUrl.pathname.startsWith("/login") || request.nextUrl.pathname.startsWith("/signup") || request.nextUrl.pathname === NEWQUIP_LOGIN_PATH)) {
    let confirmed = false;
    try {
      const { data, error } = await supabase.auth.getUser();
      confirmed = !error && Boolean(data?.user);
    } catch {
      confirmed = false;
    }
    if (confirmed) {
      const homeUrl = request.nextUrl.clone();
      homeUrl.pathname = "/";
      if (request.nextUrl.pathname === NEWQUIP_LOGIN_PATH) homeUrl.search = "";
      return NextResponse.redirect(homeUrl);
    }
  }

  // The NewQuip sign-in page marks this browser as a NewQuip entry point (no secrets; lets "/" and the sign-out path route here).
  if (request.nextUrl.pathname === NEWQUIP_LOGIN_PATH) {
    response.cookies.set(NEWQUIP_ENTRY_COOKIE, "1", { path: "/", maxAge: NEWQUIP_ENTRY_COOKIE_MAX_AGE, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
  }

  return response;
}

// api/sync (and api/sync-sales, api/sync-purchases, api/sync-assembly-builds,
// api/sync-product-availability — all matched by the same "api/sync" prefix),
// api/delete-expired-trials, api/approvals-deliver (Phase H), and api/notify-ship-by-changes (P4, LBL brief)
// all authenticate themselves via a bearer token (assertInternalAuth) for
// external/Cron callers with no browser session — they must never be
// intercepted by the session-cookie redirect below, or Vercel Cron's
// bearer-token request just gets bounced to /login and the job silently
// never runs. (api/import used to be here too — removed, security re-audit
// P1-6: it had no real caller, was fully superseded by the session-scoped
// importCsvAction Server Action, and — unlike this route's shared-secret
// gate — trusted a client-supplied orgId instead of deriving it from the
// caller's own session.)
// api/webhooks (Lemon Squeezy's subscription webhook) is the same problem
// from a different caller — Lemon Squeezy's server-to-server POST has no
// browser session either, and authenticates itself via its own HMAC
// signature (verifyWebhookSignature), not a Supabase cookie. Confirmed live
// 2026-07-11: without this exclusion the request 307-redirected to /login
// before ever reaching the route handler, so the webhook silently never ran.
// icon.svg is Next's file-convention favicon route — it must be reachable
// with no session too, or the browser's (unauthenticated) request for it
// gets swallowed by the login redirect and the favicon never loads.
// marketing/ (public/marketing/*, e.g. the landing page's hero image) has
// the same problem — confirmed live 2026-07-11: a logged-out visitor's
// request for it 307-redirected to /login, which Next's image optimizer
// then reported as "isn't a valid image" since it got an HTML redirect back
// instead of image bytes, not an obviously auth-related error.
// icons/ (public/icons/*, the module icon PNGs — module-nav.tsx's
// ModuleImageIcon) is the same problem again, this time hit via the
// logged-out marketing page's Features section, which renders the same
// module icons the authenticated app's sidebar/tiles use.
export const config = {
  // NOTE: remove this `runtime` line if this file is ever renamed to proxy.ts (Next 16 renames Middleware to Proxy, which always runs on Node and REFUSES a runtime setting at build time).
  // Node.js runtime (stable since Next 15.5): the middleware then runs in the same Vercel region as the application functions and the database, instead of at an Edge location near the
  // visitor, where each of its database reads and its hand-off to the function crossed a long distance (measured: ~0.3 s added to every request and server action). Behaviour is unchanged.
  runtime: "nodejs",
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|marketing/|icons/|api/sync|api/delete-expired-trials|api/notify-ship-by-changes|api/approvals-deliver|api/webhooks).*)",
  ],
};
