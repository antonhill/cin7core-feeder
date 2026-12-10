"use client";

import { useState } from "react";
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
  const [menuOpen, setMenuOpen] = useState(false);
  const guideActive = pathname === "/newquip-grower/guide" || pathname.startsWith("/newquip-grower/guide/");
  const linkCls = (active: boolean) => `flex min-h-11 items-center gap-3 rounded-md border-l-4 px-3 text-sm ${active ? "border-primary bg-primary-subtle font-semibold text-slate-900" : "border-transparent font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"}`;
  return (
    <div className="nq-theme flex min-h-0 min-w-0 flex-1 flex-col" data-testid="newquip-workspace">
      <a
        href="#newquip-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-slate-900 focus:shadow-md"
      >
        Skip to content
      </a>
      <header className="z-20 shrink-0 border-b border-slate-200 bg-white print:hidden" data-testid="newquip-topbar">
        <div className="flex w-full items-center gap-x-3 px-4 py-1 md:px-6">
          <button
            type="button"
            aria-expanded={menuOpen}
            aria-controls="newquip-sidebar"
            onClick={() => setMenuOpen((o) => !o)}
            data-testid="newquip-menu-toggle"
            className="-ml-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-md px-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary lg:hidden"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="h-5 w-5" aria-hidden><path d="M4 6h16M4 12h16M4 18h16" /></svg>
            <span>Menu</span>
          </button>
          <Link prefetch={false} href={links[0]?.href ?? "/newquip-grower"} aria-label="NewQuip home" className="inline-flex shrink-0 items-center">
            {/* eslint-disable-next-line @next/next/no-img-element -- the supplied logo file, shown as-is (365x78) with its proportions preserved */}
            <img src="/marketing/newquip/newquip-logo.png" alt="NewQuip" width={365} height={78} className="h-7 w-auto" data-testid="newquip-logo" />
          </Link>
          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
            {showToolboxLink && (
              <Link
                prefetch={false}
                href="/"
                title="Back to Toolbox"
                className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
                  <path d="M15 6l-6 6 6 6" />
                </svg>
                <span className="max-md:sr-only">Back to Toolbox</span>
              </Link>
            )}
            {orgName && <span className="hidden max-w-[12rem] truncate text-sm text-slate-700 xl:inline" title={orgName}>{orgName}</span>}
            {switchOrgFrom && <ActiveOrgSwitcher currentOrgId={switchOrgFrom} />}
            {userEmail && <span className="hidden max-w-[16rem] truncate text-sm text-slate-600 md:inline" title={userEmail}>{userEmail}</span>}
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
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside id="newquip-sidebar" data-testid="newquip-sidebar" className={`${menuOpen ? "block" : "hidden"} shrink-0 border-b border-slate-200 bg-white px-3 py-2 lg:block lg:w-56 lg:self-stretch lg:border-b-0 lg:border-r lg:py-4 print:hidden`}>
          <div className="lg:sticky lg:top-4"><nav aria-label="NewQuip" className="flex flex-col gap-1">
            {links.map((l) => {
              const active = isWorkspaceLinkActive(pathname, l);
              return (
                <Link prefetch={false} key={l.href} href={l.href} aria-current={active ? "page" : undefined} onClick={() => setMenuOpen(false)} className={linkCls(active)}>
                  <NavIcon label={l.label} />
                  <span>{l.label}</span>
                </Link>
              );
            })}
          </nav>
          <div className="mt-2 border-t border-slate-200 pt-2">
            <Link prefetch={false} href="/newquip-grower/guide" aria-current={guideActive ? "page" : undefined} onClick={() => setMenuOpen(false)} className={`${linkCls(guideActive)}`}>
              <NavIcon label="User Guide" />
              <span>User Guide</span>
            </Link>
          </div>
          </div>
        </aside>
        <div id="newquip-content" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col focus:outline-none">
          {children}
        </div>
      </div>
    </div>
  );
}

const ICONS: Record<string, string> = {
  dashboard: "M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10",
  quot: "M7 3h8l4 4v14H7zM15 3v4h4M10 12h6M10 16h6",
  solution: "M7 3h8l4 4v14H7zM15 3v4h4M10 12h6M10 16h6",
  project: "M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z",
  claim: "M4 5h16v14H4zM4 10h16M8 15h4",
  approv: "M5 12l4 4L19 6",
  report: "M5 20V10M12 20V4M19 20v-7",
  setting: "M12 8a4 4 0 100 8 4 4 0 000-8zM4 12h2M18 12h2M12 4v2M12 18v2",
  guide: "M5 4h10a3 3 0 013 3v13H8a3 3 0 01-3-3zM8 8h6",
};
function NavIcon({ label }: { label: string }) {
  const key = Object.keys(ICONS).find((k) => label.toLowerCase().includes(k)) ?? "guide";
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 shrink-0 text-slate-600" aria-hidden>
      <path d={ICONS[key]} />
    </svg>
  );
}
