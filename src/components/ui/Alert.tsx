export type AlertTone = "info" | "success" | "warning" | "danger";

export const TONE_CLASSES: Record<AlertTone, string> = {
  info: "border-info-border bg-info-subtle text-sky-900",
  success: "border-success-border bg-success-subtle text-emerald-900",
  warning: "border-warning-border bg-warning-subtle text-amber-900",
  danger: "border-danger-border bg-danger-subtle text-red-900",
};

/**
 * Replaces the copy-pasted `rounded-lg border ... bg-...-50 ... text-...-700`
 * boxes the Phase 1 audit found repeated per page for error/success
 * messages. `role="alert"` on danger/warning so assistive tech announces it
 * without the page needing to remember to add that itself.
 */
export function Alert({ tone = "info", live = true, children }: { tone?: AlertTone; /** False for a static notice that is part of the page: it is not announced as a live region. */ live?: boolean; children: React.ReactNode }) {
  const assertive = tone === "danger" || tone === "warning";
  return (
    <div
      role={live ? (assertive ? "alert" : "status") : undefined}
      data-alert-tone={tone}
      className={`rounded-lg border px-3 py-2 text-sm ${TONE_CLASSES[tone]}`}
    >
      {children}
    </div>
  );
}
