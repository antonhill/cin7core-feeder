/**
 * Single source of truth for every top-level module's icon, gradient, and
 * short blurb — shared by the sidebar nav (AppNav.tsx), the home page's
 * module tiles, and each module page's own ModuleHeader banner, so the same
 * icon/gradient never has to be hand-copied into three places.
 */

import Image from "next/image";
import { APPROVALS_DISABLED } from "@/lib/approvals/kill-switch";
import { useId } from "react";

type IconProps = { className?: string };

/**
 * Matches the new PNG module icons' look (bold stroke, the icon carries its
 * own color) for the remaining modules that don't have a designed image yet
 * — Instances/Activity/Admin/Security/Billing. `useId` gives each rendered
 * instance its own gradient id; without it, two instances of the same icon
 * on one page (e.g. Instances appears in both the sidebar nav and the home
 * page's tile grid simultaneously) would collide on a hardcoded id.
 */
function GradientIcon({ className, from, to, children }: { className?: string; from: string; to: string; children: React.ReactNode }) {
  const gradientId = useId();
  return (
    <svg viewBox="0 0 24 24" fill="none" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="24" y2="24">
          <stop offset="0" stopColor={from} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
      </defs>
      <g stroke={`url(#${gradientId})`}>{children}</g>
    </svg>
  );
}

/**
 * Six of the module icons below (Import/Templates/Migrate/Reports/Audit/
 * Health) render one of these designed PNGs instead of an inline SVG —
 * confirmed 2026-07-11 to stay legible even at a true, unsmoothed 32px
 * (unlike an earlier glassy-illustration draft, which didn't). `next/image`
 * (not a plain <img>) since these are ~0.9MB source files requested on every
 * authenticated page via the sidebar nav — its optimizer serves a properly
 * sized/compressed version instead of the full original each time. width/
 * height are just the intrinsic aspect ratio (all square); the `className`
 * each call site already passes (e.g. "h-5 w-5") controls the layout box,
 * same contract every other icon component here already has — but confirmed
 * live 2026-07-11 that box reads as mostly empty badge padding around a tiny
 * icon, unlike the old thin-stroke SVGs it replaced (which were designed to
 * have that breathing room). A `scale` transform enlarges the rendered image
 * well past its own box without changing that box's layout size — none of
 * the three badges this renders into (AppNav.tsx/page.tsx/ModuleHeader.tsx)
 * clip overflow, so the enlarged image just visually fills more of the
 * badge around it instead of pushing other elements.
 */
function ModuleImageIcon({ src, className }: { src: string; className?: string }) {
  return <Image src={src} alt="" width={64} height={64} className={`${className ?? ""} scale-[1.7]`} />;
}

/**
 * The product's own mark (2026-07-13 refresh — supersedes the same day's
 * earlier two attempts: a hand-drawn toolbox-and-7 SVG, then a photographic/
 * glow version cropped from an AI-generated PNG) — a turquoise knot glyph on
 * a violet/navy rounded-square tile. This final version is real vector
 * source (public/marketing/branding/logo-mark.svg, part of a full brand kit
 * with a README covering every asset/variant), not a raster crop, so it's
 * crisp at any size with no transparency-recovery hackery needed. A plain
 * `<img>`, not `next/image` — SVGs aren't part of next/image's raster
 * optimization pipeline (same convention as AppNav.tsx's org-logo `<img>`).
 * Unlike every other icon in this file, this asset already bakes in its own
 * rounded-square badge/background — callers should size it directly (e.g.
 * `h-8 w-8`) rather than wrapping it in a separate colored badge `<span>`
 * the way the original SVG mark needed.
 */
export function ToolboxLogo({ className }: IconProps) {
  // eslint-disable-next-line @next/next/no-img-element -- local SVG, not worth routing through next/image's raster pipeline
  return <img src="/marketing/branding/logo-mark.svg" alt="Cin7 Core Toolbox" className={className} />;
}

/**
 * Horizontal lockup (icon + wordmark) of the same mark — white text, for a
 * dark background (the marketing page's nav/footer). Replaces rendering
 * `ToolboxLogo` and a `Cin7 Core Toolbox` text span as two separate elements
 * side by side.
 */
export function ToolboxLogoHorizontal({ className }: IconProps) {
  // eslint-disable-next-line @next/next/no-img-element -- local SVG, not worth routing through next/image's raster pipeline
  return <img src="/marketing/branding/logo-horizontal-dark.svg" alt="Cin7 Core Toolbox" className={className} />;
}

/** Same lockup, dark text — for a light background. Nothing in the app currently needs this (the one light-background usage, the dashboard header, already pairs the plain `ToolboxLogo` icon with its own separately-styled dark `<h1>`), but it's here since the brand kit ships it as a first-class variant. */
export function ToolboxLogoHorizontalLight({ className }: IconProps) {
  // eslint-disable-next-line @next/next/no-img-element -- local SVG, not worth routing through next/image's raster pipeline
  return <img src="/marketing/branding/logo-horizontal-light.svg" alt="Cin7 Core Toolbox" className={className} />;
}

export function ImportIcon({ className }: IconProps) {
  return <ModuleImageIcon src="/icons/import.png" className={className} />;
}

export function TemplateIcon({ className }: IconProps) {
  return <ModuleImageIcon src="/icons/templates.png" className={className} />;
}

export function ApprovalsIcon({ className }: IconProps) {
  return <ModuleImageIcon src="/icons/audit.png" className={className} />;
}

export function MigrateIcon({ className }: IconProps) {
  return <ModuleImageIcon src="/icons/migrate.png" className={className} />;
}

export function ReportsIcon({ className }: IconProps) {
  return <ModuleImageIcon src="/icons/reports.png" className={className} />;
}

export function InstancesIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#64748b" to="#334155">
      <rect x="3" y="4" width="18" height="6" rx="1.5" />
      <rect x="3" y="14" width="18" height="6" rx="1.5" />
      <path d="M7 7h.01M7 17h.01" />
    </GradientIcon>
  );
}

export function AuditIcon({ className }: IconProps) {
  return <ModuleImageIcon src="/icons/audit.png" className={className} />;
}

export function HealthIcon({ className }: IconProps) {
  return <ModuleImageIcon src="/icons/health.png" className={className} />;
}

export function ActivityIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#14b8a6" to="#0f766e">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </GradientIcon>
  );
}

export function AdminIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#d946ef" to="#a21caf">
      <circle cx="12" cy="9" r="2.5" />
      <path d="M12 3a9 9 0 0 0-9 9c0 3 1.6 4.8 3.5 6M12 3a9 9 0 0 1 9 9c0 3-1.6 4.8-3.5 6M8 21c.7-2.3 2.2-3.5 4-3.5s3.3 1.2 4 3.5" />
    </GradientIcon>
  );
}

export function ShieldIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#f43f5e" to="#be123c">
      <path d="M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6l-7-3Z" />
      <path d="m9.5 12 1.8 1.8L15 10" />
    </GradientIcon>
  );
}

export function DiagnosticsIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#f59e0b" to="#b45309">
      <path d="M14.5 3.5a3 3 0 0 0-4.2 4.2L4 14l2 2 6.3-6.3a3 3 0 0 0 4.2-4.2l-2.1 2.1-1.4-1.4 1.5-2.1Z" />
      <path d="m14 10 6 6-2 2-6-6" />
    </GradientIcon>
  );
}

export function BillingIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#10b981" to="#047857">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 9h18" />
      <path d="M7 14h4" />
    </GradientIcon>
  );
}

export function PricingIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#22c55e" to="#15803d">
      <path d="M12.5 3.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-.3.7l-9 9a1 1 0 0 1-1.4 0l-6-6a1 1 0 0 1 0-1.4l9-9a1 1 0 0 1 .7-.3Z" />
      <path d="M16.5 8a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />
    </GradientIcon>
  );
}

export function ReplenishIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#7c3aed" to="#5b21b6">
      <rect x="3" y="10" width="7" height="10" rx="1" />
      <rect x="14" y="4" width="7" height="16" rx="1" />
      <path d="M6.5 7V5m0 2-1.5-1.5M6.5 7 8 5.5" />
    </GradientIcon>
  );
}

export function SupplierPlannerIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#0891b2" to="#0e7490">
      <rect x="3" y="4" width="18" height="14" rx="1" />
      <path d="M3 9h18" />
      <path d="M8 14h3M8 17h5" />
      <circle cx="17" cy="15.5" r="1" />
    </GradientIcon>
  );
}

export function PickingCalendarIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#ec4899" to="#be185d">
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
      <path d="m8 15 2 2 6-6" />
    </GradientIcon>
  );
}

export function WarehousePerformanceIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#0d9488" to="#115e59">
      <path d="M3 20h18" />
      <rect x="5" y="12" width="3.5" height="8" rx="0.5" />
      <rect x="10.25" y="7" width="3.5" height="13" rx="0.5" />
      <rect x="15.5" y="3" width="3.5" height="17" rx="0.5" />
    </GradientIcon>
  );
}

export function ProjectsIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#4f46e5" to="#312e81">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M8 9v11" />
      <path d="m11.5 14.5 2 2 4-4" />
    </GradientIcon>
  );
}

export function StocktakeIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#ea580c" to="#9a3412">
      <rect x="4" y="3" width="16" height="18" rx="1.5" />
      <path d="M8 3v3M16 3v3" />
      <path d="m8.5 12 2 2 4-4" />
    </GradientIcon>
  );
}

export function NotificationsIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#eab308" to="#a16207">
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </GradientIcon>
  );
}

export function TeamIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#2563eb" to="#1d4ed8">
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
      <circle cx="17" cy="8.5" r="2.4" />
      <path d="M15.5 20a4.5 4.5 0 0 1 5.5-4.4" />
    </GradientIcon>
  );
}

/** Sidebar's compact icon-button row — not a module tile, just a shared icon. Cyan (distinct from every other icon here) for the global "sync sales now" action, available regardless of which page is open. */
export function SyncIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#0891b2" to="#155e75">
      <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
      <path d="M3 21v-5h5" />
    </GradientIcon>
  );
}

/** Sidebar's compact icon-button row — not a module tile, just a shared icon. Neutral slate, not a brand color, since signing out isn't a section of the app. */
export function SignOutIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#64748b" to="#334155">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </GradientIcon>
  );
}

/** Home page's "Ready to ship today" Overview widget — not a module tile, just a shared icon. Self-colored like every other icon (see SELF_COLORED_ICON_BADGE below), not a plain currentColor stroke meant for a colored badge behind it. */
export function ShipTodayIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#0ea5e9" to="#0369a1">
      <path d="M3 7h11v8H3z" />
      <path d="M14 10h4l3 3v2h-7z" />
      <circle cx="7" cy="17" r="1.5" />
      <circle cx="17" cy="17" r="1.5" />
    </GradientIcon>
  );
}

/** Home page's Stock Health breakdown Overview widget — not a module tile, just a shared icon. Self-colored like every other icon (see SELF_COLORED_ICON_BADGE below), not a plain currentColor stroke meant for a colored badge behind it. */
export function StockLevelsIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#14b8a6" to="#0f766e">
      <path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" />
      <path d="M3 8l9 5 9-5M12 13v8" />
    </GradientIcon>
  );
}

export interface ModuleConfig {
  href: string;
  label: string;
  /** Purely for visual variety/personality — no semantic meaning beyond "this section has a distinct identity." */
  gradient: string;
  Icon: (props: IconProps) => React.ReactElement;
  /** Short blurb for the home page's module tiles. Each page's own ModuleHeader keeps its own, more detailed explanation. */
  blurb: string;
}

// Every module's icon now carries its own color — six as a designed PNG
// (ModuleImageIcon), the rest as a gradient-stroke SVG (GradientIcon) — so a
// colored gradient badge behind any of them would double up the color
// treatment (and risk poor contrast where the icon's own color is close to
// the badge's). Every module below shares this one plain, neutral badge.
export const SELF_COLORED_ICON_BADGE = "from-slate-50 to-slate-100";

export const IMPORT_MODULE: ModuleConfig = {
  href: "/import",
  label: "Import & Sync",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: ImportIcon,
  blurb: "Upload a Products, Assembly BOM, or Production BOM CSV, then push it to one or more connected Cin7 Core instances.",
};

export const TEMPLATES_MODULE: ModuleConfig = {
  href: "/templates",
  label: "Templates",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: TemplateIcon,
  blurb: "Download a CSV to edit and reimport — either the hub's own canonical data, or a full-fidelity export pulled live from a chosen instance.",
};

export const MIGRATE_MODULE: ModuleConfig = {
  href: "/migrate",
  label: "Migrate",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: MigrateIcon,
  blurb: "Pull every Product, Assembly BOM, Customer, and Supplier live from one connected instance, then push the pulled data into another.",
};

export const REPORTS_MODULE: ModuleConfig = {
  href: "/reports",
  label: "Reporting",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: ReportsIcon,
  blurb: "A growing hub of reports pulled from your connected Cin7 instances — Sales (revenue/COGS/profit/margin%) and Assemblies (quantity + BOM cost), with more to come.",
};

export const AUDIT_MODULE: ModuleConfig = {
  href: "/audit",
  label: "Data Audit",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: AuditIcon,
  blurb: "Scan a connected instance's products for consistency and accuracy gaps — missing Brand, no sales price, incomplete inventory setup, missing GL accounts, near-duplicate categories — and bulk-fix them.",
};

export const PRICING_MODULE: ModuleConfig = {
  href: "/pricing",
  label: "Bulk Pricing",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: PricingIcon,
  blurb: "Filter one connected instance's products by Category, Supplier, or search, then set a flat price or apply a % increase across a chosen price tier — writes straight to Cin7.",
};

export function QuotesIcon({ className }: IconProps) {
  return (
    <GradientIcon className={className} from="#6366f1" to="#4338ca">
      <path d="M6 3h7l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
      <path d="M13 3v5h5" />
      <path d="M8.5 13h7M8.5 16.5h4" />
    </GradientIcon>
  );
}

export const QUOTES_MODULE: ModuleConfig = {
  href: "/quotes",
  label: "Quotes",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: QuotesIcon,
  blurb:
    "Build a customer quote with the commercial impact of every line in view — selling price, discount, cost, gross profit and margin % per line, plus a weighted overall margin — then create it in Cin7 Core.",
};

export const REPLENISH_MODULE: ModuleConfig = {
  href: "/replenish",
  label: "Replenish",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: ReplenishIcon,
  blurb: "Compare stock-on-hand per location against each product's reorder point (location-specific or global) and create real Stock Transfers from a chosen source location.",
};

export const SUPPLIER_PLANNER_MODULE: ModuleConfig = {
  href: "/supplier-planner",
  label: "Purchase Planner",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: SupplierPlannerIcon,
  blurb:
    "Combines each supplier's configured lead time and safety stock with recent sales velocity to flag products that need reordering before they run out during transit — the lead-time-aware workflow for imports/long-lead-time suppliers.",
};

export const STOCKTAKE_MODULE: ModuleConfig = {
  href: "/stocktake-assistant",
  label: "Stocktake Assistant",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: StocktakeIcon,
  blurb:
    "Upload a Cin7 stocktake export and see what's currently picked/packed for open orders at that location — stock a physical count would otherwise miss on the shelf.",
};

// Off-by-default, unlike every other module here (PROJECT-NOTES.md has the
// full writeup): every other report under /reports/* rides on REPORTS_MODULE's
// single toggle (reports/layout.tsx's own comment explains why), but the LBL
// brief requires Picking Calendar specifically to ship disabled until an
// admin turns it on per-org — the only way to do that with the existing
// disabled_modules mechanism is to give it its own MODULES entry, which also
// means its own home-page tile (Anton confirmed that's fine, 2026-08-16).
// Migration 0065 seeds every EXISTING org's disabled_modules with this href.
// A brand-new org signing up after this ships is NOT covered by that seed —
// disabled_modules defaults to '{}' (every module on) and
// src/app/signup/actions.ts doesn't special-case this href — so it starts
// enabled; a super-admin has to opt each new org in (or out) via /admin.
// Anton accepted that gap 2026-08-16 rather than adding a new mechanism just
// for this one module's default.
export const PICKING_CALENDAR_MODULE: ModuleConfig = {
  href: "/reports/picking-calendar",
  label: "Picking Calendar",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: PickingCalendarIcon,
  blurb: "A drag-to-reschedule week view offset N working days before Ship By, for planning when to pick rather than when to ship.",
};

// Generic scorecard engine + client configuration (see
// src/scorecard/ and supabase/migrations/0092-0095) — Lights by Linea is
// the first configured client, not a hardcoded one: which org sees this
// module is the ordinary disabled_modules toggle below; which scorecard
// DEFINITION that org gets is a separate, additional gate
// (organization_scorecards, org-scoped) checked inside every action in
// src/app/warehouse-performance/. Off by default for every existing org
// (migration 0094, mirroring Picking Calendar/Quotes) — a super-admin opts
// an org in via /admin, then separately assigns it a scorecard via the
// warehouse-scorecards admin action, both post-deploy configuration steps,
// neither a code change.
export const WAREHOUSE_PERFORMANCE_MODULE: ModuleConfig = {
  href: "/warehouse-performance",
  label: "Warehouse Performance",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: WarehousePerformanceIcon,
  blurb:
    "A monthly warehouse operations scorecard — order flow, picking/packing accuracy, stock accuracy, dispatch, Cin7 process compliance and warehouse organisation, each with evidence, history and corrective actions.",
};

// Projects POC (percentage-completion project billing) — src/app/projects/, src/lib/projects/,
// supabase/migrations/0101. Toolbox-local: baseline, stages, completion and progress claims. The POC
// has NO Cin7 write path. Off by default for every existing org (migration 0101, mirroring
// Warehouse Performance/Picking Calendar/Quotes); a super-admin opts an org in via /admin.
export const PROJECTS_MODULE: ModuleConfig = {
  href: "/projects",
  label: "Projects",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: ProjectsIcon,
  blurb:
    "Percentage-completion project billing: an agreed contract value split into stages, commercial completion approved per stage, and progress claims calculated against what has already been billed.",
};

export const HEALTH_MODULE: ModuleConfig = {
  href: "/health",
  label: "System Health",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: HealthIcon,
  blurb: "A scorecard across Sales, Purchases, Stock Transfers, Assemblies, Production Orders, and product data quality — one overall health score per connected instance.",
};

export const INSTANCES_MODULE: ModuleConfig = {
  href: "/settings/instances",
  label: "Cin7 Instances",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: InstancesIcon,
  blurb: "Connect, edit, or remove the Cin7 Core instances this organization syncs to.",
};

export const ACTIVITY_MODULE: ModuleConfig = {
  href: "/activity",
  label: "Activity Log",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: ActivityIcon,
  blurb: "Every live write this app has made to your connected Cin7 instances — Data Audit fixes/merges and sync pushes — with who triggered it and when.",
};

export const ADMIN_MODULE: ModuleConfig = {
  href: "/admin",
  label: "Admin",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: AdminIcon,
  blurb: "Create organizations, invite users, and manage org branding.",
};

// Per-user account settings, not an org-toggleable module — deliberately
// left out of MODULES (no home tile, not listed in /admin's per-org
// visibility toggle). Only used to give /settings/security's own
// ModuleHeader the same visual language as everything else.
export const SECURITY_MODULE: ModuleConfig = {
  href: "/settings/security",
  label: "Security",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: ShieldIcon,
  blurb: "Set up two-factor authentication with an authenticator app.",
};

// Same "not an org-toggleable module" reasoning as SECURITY_MODULE above —
// gated by requireSuperAdmin() in settings/diagnostics/layout.tsx, not by
// /admin's per-org visibility toggle, since it's not something any org
// (including a super-admin's own org) should ever be able to turn on/off.
export const DIAGNOSTICS_MODULE: ModuleConfig = {
  href: "/settings/diagnostics",
  label: "Diagnostics",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: DiagnosticsIcon,
  blurb: "Live debugging and field-discovery tools against a connected instance — super-admin only.",
};

// Same "not an org-toggleable module" reasoning as SECURITY_MODULE above —
// billing status is per-org but the settings page itself isn't something
// /admin's per-org visibility toggle should ever hide.
export const BILLING_MODULE: ModuleConfig = {
  href: "/settings/billing",
  label: "Billing",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: BillingIcon,
  blurb: "Trial status and subscription — managed through Lemon Squeezy.",
};

// Same "not an org-toggleable module" reasoning as SECURITY_MODULE above —
// gated by requireOrgAdmin() in settings/members/layout.tsx (an org's own
// owner/admin, or a super-admin), not by /admin's per-org visibility toggle.
export const TEAM_MEMBERS_MODULE: ModuleConfig = {
  href: "/settings/members",
  label: "Team",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: TeamIcon,
  blurb: "Invite teammates and choose which modules each one can access.",
};

// Same "not an org-toggleable module" reasoning as SECURITY_MODULE above —
// P4 (LBL brief) itself is org-flagged off by default (ship_by_notification_
// settings.enabled), which is the real gate; any org member can view this
// page (same read-for-all/write-for-admin split as Purchase Planner's own
// settings), so there's no admin-only page gate the way /settings/members
// has one.
export const NOTIFICATIONS_MODULE: ModuleConfig = {
  href: "/settings/notifications",
  label: "Notifications",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: NotificationsIcon,
  blurb: "Ship By change email alerts — who gets notified when a date moves, and the anti-bombardment window.",
};

export const MODULES: ModuleConfig[] = [
  IMPORT_MODULE,
  TEMPLATES_MODULE,
  MIGRATE_MODULE,
  REPORTS_MODULE,
  AUDIT_MODULE,
  PRICING_MODULE,
  QUOTES_MODULE,
  REPLENISH_MODULE,
  SUPPLIER_PLANNER_MODULE,
  STOCKTAKE_MODULE,
  PICKING_CALENDAR_MODULE,
  HEALTH_MODULE,
  WAREHOUSE_PERFORMANCE_MODULE,
  PROJECTS_MODULE,
  INSTANCES_MODULE,
  ACTIVITY_MODULE,
];

// NewQuip Solution Builder (the Grower quote/configurator, src/app/newquip-grower/). Deliberately NOT in MODULES: a MODULES entry is
// on by default for every org, would add a home tile and an /admin toggle, and hiding it would need a disabled_modules migration.
// It is a single-client capability, gated by the same immutable NewQuip org id the routes themselves enforce
// (src/newquip/access.ts) and by the same Quotes module access those routes require. The link is navigation only — the route
// layout and every server action re-check access independently.
export const SOLUTION_BUILDER_MODULE: ModuleConfig = {
  href: "/newquip-grower",
  label: "Solution Builder",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: TemplateIcon,
  blurb: "Build a NewQuip Grower house solution: configure, review, quote, approve and hand over to a Project.",
};

// NewQuip commercial approvals (quotes, claims, variations): one dashboard for managers and a status view for preparers. Like Solution Builder it is
// deliberately NOT in MODULES; the route layout and every server action re-check the NewQuip organisation independently.
export const APPROVALS_MODULE: ModuleConfig = {
  href: "/approvals",
  label: "Approvals",
  gradient: SELF_COLORED_ICON_BADGE,
  Icon: ApprovalsIcon,
  blurb: "Review, approve, return or reject NewQuip quotations, progress claims and variations, with a permanent timestamped history.",
};

/**
 * The left-navigation links for an org: its enabled modules, plus Solution Builder where NewQuip's capability applies, placed
 * straight after Quotes (or, if Quotes is hidden, before Projects). Pure so it is directly unit-testable. `isNewquipOrg` is supplied by the server (getCurrentUserInfo): never derive it here, this runs in the client bundle.
 */
export function buildNavLinks(orgId: string | null, disabledModules: string[], isSuperAdmin: boolean, isNewquipOrg: boolean): ModuleConfig[] {
  const visible = MODULES.filter((m) => !disabledModules.includes(m.href));
  const showBuilder = orgId != null && isNewquipOrg && !disabledModules.includes(QUOTES_MODULE.href);
  let links = visible;
  if (showBuilder) {
    let at = visible.findIndex((m) => m.href === QUOTES_MODULE.href);
    if (at >= 0) at += 1;
    else at = visible.findIndex((m) => m.href === PROJECTS_MODULE.href);
    if (at < 0) at = visible.length;
    links = [...visible.slice(0, at), SOLUTION_BUILDER_MODULE, ...visible.slice(at)];
  }
  if (!APPROVALS_DISABLED && orgId != null && isNewquipOrg && !disabledModules.includes(PROJECTS_MODULE.href)) {
    const i = links.findIndex((m) => m.href === PROJECTS_MODULE.href);
    links = [...links.slice(0, i + 1), APPROVALS_MODULE, ...links.slice(i + 1)];
  }
  return isSuperAdmin ? [...links, ADMIN_MODULE] : links;
}

export type NavItem = { kind: "link"; link: ModuleConfig } | { kind: "group"; label: string; Icon: ModuleConfig["Icon"]; children: ModuleConfig[] };

/** The NewQuip modules, in the order they appear inside the NewQuip group. */
const NEWQUIP_GROUP_HREFS = [SOLUTION_BUILDER_MODULE.href, PROJECTS_MODULE.href, APPROVALS_MODULE.href];

/**
 * The left navigation as items: ordinary links, except that for the NewQuip organisation Solution Builder, Projects and Approvals are nested under one
 * "NewQuip" group (placed where Solution Builder / Projects were). Pure; built from buildNavLinks so visibility rules cannot drift.
 */
export function buildNavItems(orgId: string | null, disabledModules: string[], isSuperAdmin: boolean, isNewquipOrg: boolean): NavItem[] {
  const links = buildNavLinks(orgId, disabledModules, isSuperAdmin, isNewquipOrg);
  if (orgId == null || !isNewquipOrg) return links.map((link) => ({ kind: "link", link }));
  const children = NEWQUIP_GROUP_HREFS.flatMap((h) => links.filter((l) => l.href === h));
  if (children.length === 0) return links.map((link) => ({ kind: "link", link }));
  const items: NavItem[] = [];
  let placed = false;
  for (const link of links) {
    if (NEWQUIP_GROUP_HREFS.includes(link.href)) {
      if (!placed) { items.push({ kind: "group", label: "NewQuip", Icon: children[0].Icon, children }); placed = true; }
      continue;
    }
    items.push({ kind: "link", link });
  }
  return items;
}

/** Active for the link's own route and everything nested under it (a segment boundary, so /projects never matches /projects-x). */
export function isNavLinkActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The links of the dedicated NewQuip workspace shell, or [] when the workspace does not apply (not the NewQuip organisation, or every NewQuip module is hidden).
 * Derived from buildNavItems so visibility (module toggles, the approvals kill switch) cannot drift from the Toolbox sidebar's NewQuip group.
 */
export function newquipWorkspaceLinks(orgId: string | null, disabledModules: string[], isSuperAdmin: boolean, isNewquipOrg: boolean): ModuleConfig[] {
  const group = buildNavItems(orgId, disabledModules, isSuperAdmin, isNewquipOrg).find((i) => i.kind === "group");
  if (!(group && group.kind === "group")) return [];
  // Reports sit under /newquip-grower but are their own area: Solution Builder must not also read as active there.
  const kids: WorkspaceLink[] = group.children.map((c) => (c.href === SOLUTION_BUILDER_MODULE.href ? { ...c, notActiveFor: [NEWQUIP_REPORTS_HREF] } : c));
  return [...kids, NEWQUIP_REPORTS_LINK];
}

/** True for the routes that belong to NewQuip: Solution Builder, Projects and Approvals and everything nested under them (a segment boundary, so /projects-x never matches). Pure and client-safe; it only chooses chrome, authorisation is enforced by each route's layout and actions. */
export function isNewquipWorkspacePath(pathname: string): boolean {
  return NEWQUIP_GROUP_HREFS.some((h) => isNavLinkActive(pathname, h));
}

// ── NewQuip-only interface ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// A NewQuip-organisation member who is not a super-admin sees ONLY the NewQuip workspace: its own navigation (below) on every path they may reach, with no Toolbox
// module links and no "Back to Toolbox". Presentation only: src/middleware.ts enforces the same allowlist (src/newquip/route-guard.ts) and every route re-authorises.

export const NEWQUIP_CLAIMS_HREF = "/claims";
export const NEWQUIP_SETTINGS_HREF = "/newquip-grower/settings";
export const NEWQUIP_REPORTS_HREF = "/newquip-grower/reports";

/** A workspace link. `alsoActiveFor` / `notActiveFor` let one link own routes that live outside / inside its own path (e.g. Settings owns /settings/members). */
export type WorkspaceLink = ModuleConfig & { alsoActiveFor?: readonly string[]; notActiveFor?: readonly string[] };

const NEWQUIP_SETTINGS_PATHS = [NEWQUIP_SETTINGS_HREF, "/newquip-grower/company-profile", "/newquip-grower/project-templates", "/newquip-grower/cost-survey", "/settings"];

const NEWQUIP_DASHBOARD_LINK: WorkspaceLink = { href: "/", label: "Dashboard", gradient: SELF_COLORED_ICON_BADGE, Icon: ReportsIcon, blurb: "Quotations, approvals, projects and claims at a glance." };
const NEWQUIP_QUOTATIONS_LINK: WorkspaceLink = { ...SOLUTION_BUILDER_MODULE, label: "Quotations", notActiveFor: [...NEWQUIP_SETTINGS_PATHS, "/newquip-grower/guide", NEWQUIP_REPORTS_HREF] };
const NEWQUIP_REPORTS_LINK: WorkspaceLink = { href: NEWQUIP_REPORTS_HREF, label: "Reports", gradient: SELF_COLORED_ICON_BADGE, Icon: ReportsIcon, blurb: "Pipeline, costing, bottlenecks and management overview." };
const NEWQUIP_CLAIMS_LINK: WorkspaceLink = { href: NEWQUIP_CLAIMS_HREF, label: "Claims", gradient: SELF_COLORED_ICON_BADGE, Icon: ReportsIcon, blurb: "Progress claims across every project." };
const NEWQUIP_SETTINGS_LINK: WorkspaceLink = { href: NEWQUIP_SETTINGS_HREF, label: "Settings", gradient: SELF_COLORED_ICON_BADGE, Icon: AuditIcon, blurb: "Company details, project templates, members and security.", alsoActiveFor: NEWQUIP_SETTINGS_PATHS };

/**
 * The navigation of the NewQuip-only interface (Dashboard, Quotations, Projects, Claims, Approvals, Settings), or [] when it does not apply (not a NewQuip-organisation
 * non-super-admin). Honours the same module toggles and the approvals kill switch as the Toolbox sidebar. Pure.
 */
export function newquipOnlyLinks(orgId: string | null, disabledModules: string[], isSuperAdmin: boolean, isNewquipOrg: boolean, toolboxGrants: readonly string[] = []): WorkspaceLink[] {
  if (isSuperAdmin || orgId == null || !isNewquipOrg) return []; // same rule as isNewquipOnlyUser; isNewquipOrg is computed on the SERVER (this module runs in the client bundle, where DEPLOYMENT_PROFILE/NEWQUIP_ORG_IDS are not available)
  const projectsOn = !disabledModules.includes(PROJECTS_MODULE.href);
  const links: WorkspaceLink[] = [NEWQUIP_DASHBOARD_LINK];
  if (!disabledModules.includes(QUOTES_MODULE.href)) links.push(NEWQUIP_QUOTATIONS_LINK);
  if (projectsOn) links.push({ ...PROJECTS_MODULE, notActiveFor: [] }, NEWQUIP_CLAIMS_LINK);
  if (!APPROVALS_DISABLED && projectsOn) links.push(APPROVALS_MODULE);
  if (!disabledModules.includes(QUOTES_MODULE.href)) links.push(NEWQUIP_REPORTS_LINK);
  // Main Toolbox modules an administrator has individually enabled for this person (src/newquip/toolbox-access.ts). Navigation only; middleware and every action re-check.
  for (const m of MODULES) {
    if (toolboxGrants.includes(m.href) && !disabledModules.includes(m.href)) links.push({ ...m, label: `Toolbox ${m.label}`, notActiveFor: [] });
  }
  links.push(NEWQUIP_SETTINGS_LINK);
  return links;
}

/** Active state of a workspace link: its own route (or what it also owns), unless a more specific link owns the path. "/" matches only itself. */
export function isWorkspaceLinkActive(pathname: string, link: WorkspaceLink): boolean {
  if (link.notActiveFor?.some((h) => isNavLinkActive(pathname, h))) return false;
  if (isNavLinkActive(pathname, link.href)) return true;
  return link.alsoActiveFor?.some((h) => isNavLinkActive(pathname, h)) ?? false;
}

/**
 * If `pathname` falls under a module this org has disabled, returns that
 * module (used by middleware.ts to block direct URL access, and by the
 * home page to explain why it redirected here) — otherwise undefined.
 * Pure and Next/Supabase-free so it's directly unit-testable.
 */
export function findBlockedModule(pathname: string, disabledModules: string[]): ModuleConfig | undefined {
  return MODULES.find((m) => disabledModules.includes(m.href) && pathname.startsWith(m.href));
}

/**
 * Merges the org-wide module gate (organizations.disabled_modules, set by a
 * super-admin) with one user's own allow-list (org_members.allowed_modules,
 * set by that org's own owner/admin on /settings/members) into the single
 * flat "modules this request can't see" list every consumer already expects
 * (middleware.ts, AppNav.tsx, page.tsx, tour-guide.tsx) — none of them need
 * to change, only the two places that *compute* this value do (see
 * getCurrentUserInfo() and middleware.ts's own independent copy).
 *
 * `userAllowedModules === null` means unrestricted — the user sees
 * everything the org itself allows (every existing user's default, and any
 * newly-invited one, until an owner/admin deliberately narrows them down).
 * A non-null array (including an empty one, meaning "denied everything") is
 * an explicit allow-list; the org's own disabled_modules always wins even
 * for a module the user's allow-list explicitly includes — a client can't
 * grant back something disabled org-wide.
 *
 * NOTE: if a module's href is ever renamed, any already-persisted
 * allowed_modules array referencing the old href silently stops matching
 * (the user just loses access to the renamed module until re-granted) — a
 * rename would need a data migration to update existing arrays too.
 */
export function computeEffectiveDisabledModules(orgDisabledModules: string[], userAllowedModules: string[] | null): string[] {
  if (userAllowedModules === null) return orgDisabledModules;
  const userDenied = MODULES.filter((m) => !userAllowedModules.includes(m.href)).map((m) => m.href);
  return [...new Set([...orgDisabledModules, ...userDenied])];
}
