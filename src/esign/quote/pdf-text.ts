/**
 * Rebuilds reading lines from positioned PDF text runs. Pure: no I/O, no provider imports.
 *
 * Why not the library's own text join: the matcher must know where one table cell ends and the
 * next begins. Phase 0's naive number regex merged adjacent cells ("10" and "500.00" read as
 * "10 500.00" = 10500.00). Here, runs on the same baseline are joined with:
 *   - nothing, when they touch (a word split by kerning);
 *   - a single space, when the gap is word spacing;
 *   - a TAB, when the gap is wider (a new cell).
 * The number tokenizer in pdf-match.ts never treats a TAB as a thousands separator.
 */
export interface TextRun {
  str: string;
  x: number;
  y: number;
  width: number;
  /** Font size in user-space units (pdf.js `height`). */
  size: number;
}

/** Runs whose baselines differ by at most this fraction of the font size share a line. */
const SAME_LINE_FRACTION = 0.3;
/** A gap up to this fraction of the font size is word spacing; wider is a new cell. */
const WORD_GAP_FRACTION = 0.4;
/** A gap up to this fraction of the font size means the runs touch. */
const TOUCH_GAP_FRACTION = 0.05;

export function buildLines(runs: TextRun[]): string[] {
  const visible = runs.filter((r) => r.str.trim() !== "");
  const sorted = [...visible].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: TextRun[][] = [];
  for (const r of sorted) {
    const row = rows[rows.length - 1];
    const tol = Math.max(1, SAME_LINE_FRACTION * (r.size || 10));
    if (row && Math.abs(row[0].y - r.y) <= tol) row.push(r);
    else rows.push([r]);
  }
  return rows.map((row) => {
    const cells = [...row].sort((a, b) => a.x - b.x);
    let out = cells[0].str;
    for (let i = 1; i < cells.length; i++) {
      const prev = cells[i - 1];
      const cur = cells[i];
      const size = cur.size || prev.size || 10;
      const gap = cur.x - (prev.x + prev.width);
      const sep = gap <= TOUCH_GAP_FRACTION * size ? "" : gap <= WORD_GAP_FRACTION * size ? " " : "\t";
      out += sep + cur.str;
    }
    return out;
  });
}
