// Recording CSV I/O. Canonical format is `t_us,raw` (see emg/io.py load_myoware).
import type { Recording } from "./analysis.ts";

export function toCsv(tUs: ArrayLike<number>, raw: ArrayLike<number>, n = raw.length): string {
  const parts: string[] = ["t_us,raw\n"];
  let chunk = "";
  for (let i = 0; i < n; i++) {
    chunk += Math.round(tUs[i]) + "," + raw[i] + "\n";
    if (chunk.length > 1 << 16) {
      parts.push(chunk);
      chunk = "";
    }
  }
  parts.push(chunk);
  return parts.join("");
}

export type ParsedCsv = Recording & { format: string; needsFs: boolean };

const isNum = (s: string) => s.trim() !== "" && Number.isFinite(Number(s));

// Accepts `t_us,raw`, `<time seconds>,<value>[,...]`, `t_ms,...`, or one value column (needs fs).
export function parseCsv(text: string, fallbackFs?: number): ParsedCsv {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trimStart().startsWith("#"));
  if (!lines.length) throw new Error("The file is empty.");
  const first = lines[0].split(",").map((c) => c.trim().toLowerCase());
  const hasHeader = first.some((c) => !isNum(c));
  const body = hasHeader ? lines.slice(1) : lines;
  const cols = body[0]?.split(",").length ?? 0;
  if (!body.length || cols === 0) throw new Error("No samples found.");

  if (cols === 1) {
    if (!fallbackFs) {
      return { t: new Float64Array(), x: new Float64Array(), fs: 0, format: "values", needsFs: true };
    }
    const x = Float64Array.from(body, (l) => Number(l));
    const t = Float64Array.from(x, (_, i) => i / fallbackFs);
    return { t, x, fs: fallbackFs, format: "values", needsFs: false };
  }

  let scale = 1;
  let format = "time (s), value";
  if (hasHeader && ["t_us", "time_us", "us"].includes(first[0])) {
    scale = 1e-6;
    format = "t_us, raw";
  } else if (hasHeader && ["t_ms", "time_ms", "ms"].includes(first[0])) {
    scale = 1e-3;
    format = "t_ms, value";
  }
  const tRaw: number[] = [];
  const xRaw: number[] = [];
  for (const line of body) {
    const c = line.split(",");
    const a = Number(c[0]);
    const b = Number(c[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const tt = a * scale;
    if (tRaw.length && tt <= tRaw[tRaw.length - 1]) continue; // drop non-increasing rows
    tRaw.push(tt);
    xRaw.push(b);
  }
  if (tRaw.length < 2) throw new Error("Not enough valid rows.");
  const t0 = tRaw[0];
  const t = Float64Array.from(tRaw, (v) => v - t0);
  const x = Float64Array.from(xRaw);
  const dts = new Float64Array(t.length - 1);
  for (let i = 1; i < t.length; i++) dts[i - 1] = t[i] - t[i - 1];
  dts.sort();
  const fs = fallbackFs || 1 / dts[Math.floor(dts.length / 2)];
  return { t, x, fs, format, needsFs: false };
}

export function download(name: string, content: BlobPart, type = "text/csv") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
