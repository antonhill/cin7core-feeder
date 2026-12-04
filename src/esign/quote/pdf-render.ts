/**
 * Hidden-text analysis over a pdf.js operator list (T1a, reviewer option B). Pure: no I/O, no
 * provider imports. It tracks the graphics state (CTM, clip box, fill colour, fill alpha, blend
 * mode, soft mask) and the text state (font size, text and line matrices, horizontal scaling,
 * character and word spacing, rise, rendering mode) through save/restore and form XObjects, and
 * for every text-showing operator that draws a non-blank glyph it refuses:
 *   - rendering mode other than 0 (fill);
 *   - a near-white fill, a pattern fill, fill alpha below 0.5, a soft mask, a blend mode other
 *     than Normal/Compatible;
 *   - a rendered glyph height below 2 pt, a horizontal/vertical scale ratio below 0.1, a mirrored
 *     text matrix or negative horizontal scaling;
 *   - runs whose advance collapses (character spacing overlapping or reversing the glyphs);
 *   - text outside the page view (crop box within media box) or outside the current clip box,
 *     or drawn while a near-zero-area clip is active;
 * Near-white text is accepted ONLY when it contains NO digit and the most recent paint beneath it
 * is a dark (luminance <= 0.5) band that certainly renders: one non-degenerate axis-aligned
 * rectangle subpath (so the fill rule cannot matter), blend mode Normal, no soft mask, alpha >= 0.9, wholly
 * inside the active clip, and containing the whole text box. That is white letterhead text on a
 * coloured band, as the Aspose-generated Cin7 templates draw it. Everything else is refused.
 * And, after text has been drawn, any opaque filled path or image whose box covers at least
 * OCCLUSION_FRACTION of an earlier text run's box (text hidden underneath).
 *
 * Boxes are axis-aligned approximations of the transformed geometry; clip boxes use the bounding
 * box of the clip path, so a non-rectangular clip that hides text inside its bounding box is not
 * detected (residual risk).
 */
export interface RenderOpCodes {
  save: number;
  restore: number;
  transform: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  setFillRGBColor: number;
  setFillColorN: number;
  setGState: number;
  beginText: number;
  setFont: number;
  setTextMatrix: number;
  moveText: number;
  setLeadingMoveText: number;
  nextLine: number;
  setLeading: number;
  setCharSpacing: number;
  setWordSpacing: number;
  setHScale: number;
  setTextRise: number;
  setTextRenderingMode: number;
  showText: number;
  showSpacedText: number;
  nextLineShowText: number;
  nextLineSetSpacingShowText: number;
  clip: number;
  eoClip: number;
  constructPath: number;
  fill: number;
  eoFill: number;
  fillStroke: number;
  eoFillStroke: number;
  closeFillStroke: number;
  closeEOFillStroke: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintImageMaskXObject: number;
  paintSolidColorImageMask: number;
}

export type HiddenReason =
  | "render_mode"
  | "near_white_fill"
  | "pattern_fill"
  | "low_alpha"
  | "soft_mask"
  | "blend_mode"
  | "tiny_text"
  | "squashed_text"
  | "mirrored_text"
  | "collapsed_advance"
  | "outside_page"
  | "outside_clip"
  | "occluded";

type M = [number, number, number, number, number, number];
const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
type Box = [number, number, number, number];
const boxOf = (m: M, x0: number, y0: number, x1: number, y1: number): Box => {
  const pts = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
};
const area = (b: Box) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const intersect = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const inside = (inner: Box, outer: Box, tol: number) => inner[0] >= outer[0] - tol && inner[1] >= outer[1] - tol && inner[2] <= outer[2] + tol && inner[3] <= outer[3] + tol;
const asM = (v: unknown): M | null => {
  const a = Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v as ArrayLike<number>) : null;
  return a && a.length >= 6 && a.slice(0, 6).every((x) => typeof x === "number" && Number.isFinite(x)) ? (a.slice(0, 6) as M) : null;
};

/** Channels at or above this (0..255) on all of R, G and B count as near-white. */
const NEAR_WHITE = 0xe6;
const MIN_GLYPH_HEIGHT = 2;
const MIN_SCALE_RATIO = 0.1;
const MIN_ADVANCE_RATIO = 0.5;
const BOX_TOLERANCE = 1;
const MIN_CLIP_AREA = 1;
export const OCCLUSION_FRACTION = 0.25;

/** Relative luminance (0..1) of a "#rrggbb" colour, or null. */
function luminance(hex: string): number | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
/** A background at or below this luminance makes near-white text legible (white-on-dark letterheads). */
const DARK_BACKGROUND_MAX_LUMINANCE = 0.5;

/**
 * True when pdf.js path data is exactly ONE axis-aligned, non-degenerate rectangle subpath
 * (moveTo + 3 or 4 lineTo + optional closePath, as "re" produces) under an axis-aligned CTM.
 * pdf.js path commands: 0 moveTo, 1 lineTo, 2 curveTo, 3 quadraticCurveTo, 4 closePath.
 */
function singleRectangle(pathArg: unknown, ctm: M): boolean {
  if (Math.abs(ctm[1]) > 1e-9 || Math.abs(ctm[2]) > 1e-9) return false;
  const list = Array.isArray(pathArg) ? pathArg : [];
  if (list.length !== 1) return false;
  const d = Array.isArray(list[0]) || ArrayBuffer.isView(list[0]) ? Array.from(list[0] as ArrayLike<number>) : null;
  if (!d) return false;
  const pts: Array<[number, number]> = [];
  let i = 0;
  if (d[i++] !== 0) return false;
  pts.push([d[i++], d[i++]]);
  while (i < d.length) {
    const op = d[i++];
    if (op === 1) pts.push([d[i++], d[i++]]);
    else if (op === 4) {
      if (i !== d.length) return false;
    } else return false;
  }
  if (pts.length === 5 && pts[4][0] === pts[0][0] && pts[4][1] === pts[0][1]) pts.pop();
  if (pts.length !== 4) return false;
  const xs = [...new Set(pts.map((p) => p[0]))];
  const ys = [...new Set(pts.map((p) => p[1]))];
  if (xs.length !== 2 || ys.length !== 2) return false;
  // Each consecutive edge must be horizontal or vertical (a rectangle, not a bow-tie).
  for (let k = 0; k < 4; k++) {
    const a = pts[k];
    const b = pts[(k + 1) % 4];
    if (a[0] !== b[0] && a[1] !== b[1]) return false;
  }
  const w = Math.abs(xs[0] - xs[1]) * Math.abs(ctm[0]);
  const h = Math.abs(ys[0] - ys[1]) * Math.abs(ctm[3]);
  return w >= 1 && h >= 1;
}

function isNearWhite(hex: unknown): boolean {
  if (typeof hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(hex)) return false;
  return [1, 3, 5].every((i) => parseInt(hex.slice(i, i + 2), 16) >= NEAR_WHITE);
}

interface Gs {
  ctm: M;
  clip: Box | null;
  fill: string;
  pattern: boolean;
  alpha: number;
  smask: boolean;
  blend: string;
  fontSize: number;
  hscale: number;
  charSpacing: number;
  wordSpacing: number;
  leading: number;
  rise: number;
  mode: number;
}

type Glyph = { unicode?: unknown; width?: unknown; isSpace?: unknown };

export function analyseOperators(fnArray: number[], argsArray: unknown[][], ops: RenderOpCodes, view: number[] = [0, 0, 595, 842]): HiddenReason[] {
  const reasons = new Set<HiddenReason>();
  const page: Box = [view[0], view[1], view[2], view[3]];
  let gs: Gs = { ctm: ID, clip: null, fill: "#000000", pattern: false, alpha: 1, smask: false, blend: "source-over", fontSize: 0, hscale: 100, charSpacing: 0, wordSpacing: 0, leading: 0, rise: 0, mode: 0 };
  const stack: Gs[] = [];
  let tm: M = ID;
  let tlm: M = ID;
  let pendingClip = false;
  const textBoxes: Box[] = [];
  /** Every opaque paint in order (filled paths with their colour; images as "image"). */
  /**
   * Every paint in order. `band` is true only for a paint that certainly renders as an opaque solid
   * rectangle: one non-degenerate axis-aligned rectangle subpath, filled ("f" or "f*"),
   * blend mode Normal, no soft mask, alpha >= 0.9, and wholly inside the active clip.
   */
  const paints: Array<{ box: Box; colour: string; band: boolean }> = [];
  /**
   * Near-white text is legible only on a dark background: the most recent paint under the text
   * must be an opaque, dark, solid fill whose box contains the whole text box.
   */
  const onDarkBackground = (box: Box): boolean => {
    for (let k = paints.length - 1; k >= 0; k--) {
      const p = paints[k];
      if (area(intersect(p.box, box)) <= 0) continue;
      const lum = luminance(p.colour);
      return p.band && lum !== null && lum <= DARK_BACKGROUND_MAX_LUMINANCE && inside(box, p.box, BOX_TOLERANCE);
    }
    return false;
  };
  const fills = new Set([ops.fill, ops.eoFill, ops.fillStroke, ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke]);
  const images = new Set([ops.paintImageXObject, ops.paintInlineImageXObject, ops.paintImageMaskXObject, ops.paintSolidColorImageMask]);
  const shows = new Set([ops.showText, ops.showSpacedText, ops.nextLineShowText, ops.nextLineSetSpacingShowText]);

  const newLine = (tx: number, ty: number) => {
    tlm = mul([1, 0, 0, 1, tx, ty], tlm);
    tm = tlm;
  };
  const occlude = (box: Box) => {
    if (gs.alpha < 0.5) return;
    if (textBoxes.some((t) => area(t) > 0 && area(intersect(t, box)) >= OCCLUSION_FRACTION * area(t))) reasons.add("occluded");
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] ?? [];
    if (fn === ops.save) stack.push({ ...gs });
    else if (fn === ops.restore) gs = stack.pop() ?? gs;
    else if (fn === ops.transform) {
      const m = asM(args);
      if (m) gs = { ...gs, ctm: mul(m, gs.ctm) };
    } else if (fn === ops.paintFormXObjectBegin) {
      stack.push({ ...gs });
      const m = asM(args[0]);
      if (m) gs = { ...gs, ctm: mul(m, gs.ctm) };
      const b = Array.isArray(args[1]) || ArrayBuffer.isView(args[1]) ? Array.from(args[1] as ArrayLike<number>) : null;
      if (b && b.length === 4) {
        const fb = boxOf(gs.ctm, b[0], b[1], b[2], b[3]);
        gs = { ...gs, clip: gs.clip ? intersect(gs.clip, fb) : fb };
      }
    } else if (fn === ops.paintFormXObjectEnd) gs = stack.pop() ?? gs;
    else if (fn === ops.setFillRGBColor) gs = { ...gs, fill: String(args[0]), pattern: false };
    else if (fn === ops.setFillColorN) gs = { ...gs, pattern: true };
    else if (fn === ops.setGState) {
      for (const pair of (Array.isArray(args[0]) ? args[0] : []) as unknown[]) {
        if (!Array.isArray(pair)) continue;
        if (pair[0] === "ca") gs = { ...gs, alpha: Number(pair[1]) };
        else if (pair[0] === "SMask") gs = { ...gs, smask: Boolean(pair[1]) };
        else if (pair[0] === "BM") gs = { ...gs, blend: String(pair[1]) };
        else if (pair[0] === "Font" && Array.isArray(pair[1])) gs = { ...gs, fontSize: Number(pair[1][1]) || gs.fontSize };
      }
    } else if (fn === ops.beginText) {
      tm = ID;
      tlm = ID;
    } else if (fn === ops.setFont) gs = { ...gs, fontSize: Number(args[1]) };
    else if (fn === ops.setTextMatrix) {
      const m = asM(args[0]) ?? asM(args);
      if (m) {
        tm = m;
        tlm = m;
      }
    } else if (fn === ops.moveText) newLine(Number(args[0]), Number(args[1]));
    else if (fn === ops.setLeadingMoveText) {
      gs = { ...gs, leading: -Number(args[1]) };
      newLine(Number(args[0]), Number(args[1]));
    } else if (fn === ops.nextLine) newLine(0, -gs.leading);
    else if (fn === ops.setLeading) gs = { ...gs, leading: Number(args[0]) };
    else if (fn === ops.setCharSpacing) gs = { ...gs, charSpacing: Number(args[0]) };
    else if (fn === ops.setWordSpacing) gs = { ...gs, wordSpacing: Number(args[0]) };
    else if (fn === ops.setHScale) gs = { ...gs, hscale: Number(args[0]) };
    else if (fn === ops.setTextRise) gs = { ...gs, rise: Number(args[0]) };
    else if (fn === ops.setTextRenderingMode) gs = { ...gs, mode: Number(args[0]) };
    else if (fn === ops.clip || fn === ops.eoClip) pendingClip = true;
    else if (fn === ops.constructPath) {
      const paint = Number(args[0]);
      const mm = Array.isArray(args[2]) || ArrayBuffer.isView(args[2]) ? Array.from(args[2] as ArrayLike<number>) : null;
      const box = mm && mm.length === 4 && mm.every(Number.isFinite) ? boxOf(gs.ctm, mm[0], mm[1], mm[2], mm[3]) : null;
      if (pendingClip) {
        pendingClip = false;
        if (box) gs = { ...gs, clip: gs.clip ? intersect(gs.clip, box) : box };
      }
      if (fills.has(paint) && box) {
        occlude(box);
        // Non-zero ("f") or even-odd ("f*"): for ONE simple rectangle subpath the winding rule cannot
        // matter (holes need a second subpath, which singleRectangle refuses). The real Aspose
        // template paints its letterhead band with "f*".
        const band =
          (paint === ops.fill || paint === ops.eoFill) &&
          singleRectangle(args[1], gs.ctm) &&
          gs.blend === "source-over" &&
          !gs.smask &&
          gs.alpha >= 0.9 &&
          (gs.clip === null || inside(box, gs.clip, 0));
        paints.push({ box, colour: gs.pattern ? "pattern" : gs.fill, band });
      }
    } else if (fills.has(fn)) {
      // A paint operator outside constructPath: its geometry is unknown, treat as covering nothing.
    } else if (images.has(fn)) {
      const box = boxOf(gs.ctm, 0, 0, 1, 1);
      occlude(box);
      paints.push({ box, colour: "image", band: false });
    }
    else if (shows.has(fn)) {
      if (fn === ops.nextLineShowText || fn === ops.nextLineSetSpacingShowText) {
        if (fn === ops.nextLineSetSpacingShowText) gs = { ...gs, wordSpacing: Number(args[0]), charSpacing: Number(args[1]) };
        newLine(0, -gs.leading);
      }
      const items = (fn === ops.nextLineSetSpacingShowText ? args[2] : args[0]) as unknown;
      const list = Array.isArray(items) ? (items as Array<Glyph | number | null>) : [];
      const fs = gs.fontSize;
      const th = gs.hscale / 100;
      let adv = 0;
      let nominal = 0;
      let glyphs = 0;
      let visible = false;
      let digits = false;
      for (const it of list) {
        if (typeof it === "number") {
          adv += (-it / 1000) * fs * th;
          continue;
        }
        if (!it || typeof it !== "object") continue;
        const w = typeof it.width === "number" ? it.width : 0;
        const u = typeof it.unicode === "string" ? it.unicode : "";
        if (u.trim() !== "") visible = true;
        if (/\p{Nd}/u.test(u)) digits = true;
        glyphs++;
        nominal += (w / 1000) * fs * Math.abs(th);
        adv += ((w / 1000) * fs + gs.charSpacing + (it.isSpace ? gs.wordSpacing : 0)) * th;
      }
      if (visible) {
        const trm = mul(tm, gs.ctm);
        const sx = Math.abs(fs * th) * Math.hypot(trm[0], trm[1]);
        const sy = Math.abs(fs) * Math.hypot(trm[2], trm[3]);
        const det = trm[0] * trm[3] - trm[1] * trm[2];
        if (gs.mode !== 0) reasons.add("render_mode");
        if (gs.pattern) reasons.add("pattern_fill");
        const textBox = boxOf(trm, Math.min(0, adv), gs.rise, Math.max(0, adv), gs.rise + fs);
        // Near-white text containing ANY digit is never exempt, whatever is beneath it.
        if (isNearWhite(gs.fill) && (digits || !onDarkBackground(textBox))) reasons.add("near_white_fill");
        if (!(gs.alpha >= 0.5)) reasons.add("low_alpha");
        if (gs.smask) reasons.add("soft_mask");
        if (gs.blend !== "source-over") reasons.add("blend_mode");
        if (!(sy >= MIN_GLYPH_HEIGHT)) reasons.add("tiny_text");
        if (!(sx >= MIN_SCALE_RATIO * sy)) reasons.add("squashed_text");
        if (!(det > 0) || !(th > 0)) reasons.add("mirrored_text");
        if (glyphs >= 2 && nominal > 0 && !(adv >= MIN_ADVANCE_RATIO * nominal)) reasons.add("collapsed_advance");
        const box = boxOf(trm, Math.min(0, adv), gs.rise, Math.max(0, adv), gs.rise + fs);
        if (!inside(box, page, BOX_TOLERANCE)) reasons.add("outside_page");
        if (gs.clip && (area(gs.clip) < MIN_CLIP_AREA || !inside(box, gs.clip, BOX_TOLERANCE))) reasons.add("outside_clip");
        textBoxes.push(box);
      }
      tm = mul([1, 0, 0, 1, adv, 0], tm);
    }
  }
  return [...reasons];
}
