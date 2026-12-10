"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOutNewquipAction } from "@/actions/auth";
import { isWorkspaceLinkActive, type WorkspaceLink } from "@/app/module-nav";
import { ActiveOrgSwitcher } from "@/app/ActiveOrgSwitcher";

/**
 * The dedicated NewQuip workspace chrome: one compact header in place of the Toolbox sidebar, shown on the NewQuip routes only (Solution Builder, Projects,
 * Approvals and everything under them). It is presentation, not access control: the routes' layouts and every server action still authorise the NewQuip
 * organisation independently, and no URL changes. It makes no network request and holds no state, so moving between NewQuip pages keeps it mounted.
 */
export function NewquipShell({
  links,
  orgName,
  userEmail,
  showToolboxLink = true,
  switchOrgFrom,
  children,
}: {
  links: WorkspaceLink[];
  orgName: string | null;
  userEmail: string;
  /** True for a Spark super-admin (who keeps the full Toolbox); false for the NewQuip-only interface, which has no way back to the Toolbox. */
  showToolboxLink?: boolean;
  /** Set (to the active org id) for a member of more than one org, so a NewQuip-only user can still switch to their other organisation. */
  switchOrgFrom?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  return (
    <div className="nq-theme flex min-h-0 min-w-0 flex-1 flex-col" data-testid="newquip-workspace">
      <a
        href="#newquip-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-slate-900 focus:shadow-md"
      >
        Skip to content
      </a>
      <header className="z-20 shrink-0 border-b border-slate-200 bg-white print:hidden">
        <div className="mx-auto flex w-full max-w-[1920px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1 md:px-6 lg:flex-nowrap">
          {showToolboxLink && (
            <>
              <Link
                prefetch={false}
                href="/"
                title="Back to Toolbox"
                className="-ml-2 inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
                  <path d="M15 6l-6 6 6 6" />
                </svg>
                <span className="md:max-xl:sr-only">Back to Toolbox</span>
              </Link>
              <span aria-hidden className="h-5 w-px bg-slate-200" />
            </>
          )}
          <Link prefetch={false} href={links[0]?.href ?? "/newquip-grower"} aria-label="NewQuip home" className="inline-flex shrink-0 items-center">
            {/* eslint-disable-next-line @next/next/no-img-element -- the supplied logo file, shown as-is (365x78) with its proportions preserved */}
            <img src="/marketing/newquip/newquip-logo.png" alt="NewQuip" width={365} height={78} className="h-7 w-auto" data-testid="newquip-logo" />
          </Link>
          <nav aria-label="NewQuip" className="order-last -mx-2 flex w-full flex-wrap items-center gap-1 lg:order-none lg:mx-0 lg:w-auto lg:min-w-0 lg:flex-nowrap lg:overflow-x-auto">
            {links.map((l) => {
              const active = isWorkspaceLinkActive(pathname, l);
              return (
                <Link
                prefetch={false}
                  key={l.href}
                  href={l.href}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm ${
                    active ? "bg-primary-subtle font-semibold text-indigo-900" : "font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  {l.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
            <Link
                prefetch={false}
              href="/newquip-grower/guide"
              aria-current={pathname === "/newquip-grower/guide" || pathname.startsWith("/newquip-grower/guide/") ? "page" : undefined}
              className={`inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-sm ${(pathname === "/newquip-grower/guide" || pathname.startsWith("/newquip-grower/guide/")) ? "bg-primary-subtle font-semibold text-indigo-900" : "font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"}`}
            >
              User Guide
            </Link>
            {orgName && <span className="hidden max-w-[12rem] truncate text-sm text-slate-700 2xl:inline" title={orgName}>{orgName}</span>}
            {switchOrgFrom && <ActiveOrgSwitcher currentOrgId={switchOrgFrom} />}
            {userEmail && <span className="hidden max-w-[16rem] truncate text-sm text-slate-600 min-[1800px]:inline" title={userEmail}>{userEmail}</span>}
            <form action={signOutNewquipAction}>
              <button
                type="submit"
                className="inline-flex min-h-11 items-center whitespace-nowrap rounded-md px-2 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <div id="newquip-content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col focus:outline-none">
        {children}
      </div>
    </div>
  );
}
