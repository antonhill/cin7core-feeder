"use client";

// WHAT IS BLOCKING SIGN-OFF, as a short list the Estimator can act on. Each item says who owns it. The Estimator's own items carry a link that takes them to the queue or section that resolves them; checks owned
// by the Manager or the Rep are listed apart, so they never look like work the Estimator can do now. Presentation only: the page decides the items from the same rules that disable the Sign off button.

export interface BlockerItem { text: string; /** Where it is resolved: an element id or data-testid on this page. */ target?: string; linkLabel?: string }

/** Scrolls to the element and opens any collapsed section around it, then moves focus there. */
export function goToTarget(target: string): void {
  const el = document.getElementById(target) ?? document.querySelector<HTMLElement>(`[data-testid="${target}"]`);
  if (!el) return;
  let d: HTMLElement | null = el;
  while (d) { if (d instanceof HTMLDetailsElement) d.open = true; d = d.parentElement; }
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  const focusable = el.matches("button,a,input,select,textarea,[tabindex]") ? el : el.querySelector<HTMLElement>("button,a,input,select,textarea,[tabindex]");
  (focusable ?? el).focus({ preventScroll: true });
}

export function SignoffBlockers({ yours, others, compact = false }: { yours: BlockerItem[]; others: Array<{ owner: "Manager" | "Rep"; text: string }>; /** One inline line under the panel title (what the Estimator still has to do), with its links. */ compact?: boolean }) {
  if (yours.length === 0 && others.length === 0) return null;
  return (
    <div className="text-sm text-slate-800" data-testid="signoff-blockers-panel">
      {yours.length > 0 && (
        <div>
          <p className={compact ? "sr-only" : "font-semibold text-slate-900"} data-testid="signoff-yours-heading">Blocking sign-off · you can do now</p>
          <ul id="signoff-why" className={compact ? "flex flex-wrap items-baseline gap-x-4 gap-y-0" : "mt-1 flex list-disc flex-col gap-1 pl-5"} data-testid="signoff-blockers">
            {yours.map((b) => (
              <li key={b.text}>{b.text}{b.target && <> <button type="button" className="ml-1 min-h-11 font-semibold text-primary underline" onClick={() => goToTarget(b.target!)} data-testid="blocker-link">{b.linkLabel ?? "Go to it"}</button></>}</li>
            ))}
          </ul>
        </div>
      )}
      {others.length > 0 && (
        <div className={yours.length > 0 ? "mt-3" : ""}>
          <p className="font-semibold text-slate-900">Owned by others · not yours to do</p>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5" data-testid="signoff-others">{others.map((b) => <li key={b.text}><span className="font-semibold">{b.owner}:</span> {b.text}</li>)}</ul>
        </div>
      )}
    </div>
  );
}
