import { describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { inspectPdf, standardFontDataUrl } from "../pdf-hygiene";
import { buildPdf, page } from "./fixtures/pdf-builder";

describe("pdf.js standard font data (real-PDF finding)", () => {
  it("points at the local pdfjs-dist standard_fonts directory", () => {
    const dir = standardFontDataUrl();
    expect(existsSync(path.join(dir, "LiberationSans-Regular.ttf"))).toBe(true);
    expect(existsSync(path.join(dir, "FoxitSerif.pfb"))).toBe(true);
  });

  it("a non-embedded standard font is read without the missing-standardFontDataUrl warning", async () => {
    const seen: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void seen.push(a.join(" ")));
    const warn = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void seen.push(a.join(" ")));
    try {
      const r = await inspectPdf(buildPdf([page([[[50, "Synthetic quotation"]], [[50, "Total"], [300, "250.00"]]])]));
      expect(r.lines).toEqual(["Synthetic quotation", "Total\t250.00"]);
    } finally {
      log.mockRestore();
      warn.mockRestore();
    }
    expect(seen.filter((m) => /standardFontDataUrl/.test(m))).toEqual([]);
  });
});
