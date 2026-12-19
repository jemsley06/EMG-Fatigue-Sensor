export const fmt = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? "--" : v.toFixed(digits);

export const signed = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined || !Number.isFinite(v) ? "--" : (v > 0 ? "+" : "") + v.toFixed(digits);

export function clock(s: number) {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function slug(s: string) {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "session";
}

// Min/max decimation for drawing long signals: at most ~2*buckets points, preserves peaks.
export function decimate(t: ArrayLike<number>, y: ArrayLike<number>, buckets = 3000) {
  const n = y.length;
  if (n <= buckets * 2) return { t: Array.from(t), y: Array.from(y) };
  const size = n / buckets;
  const ot: number[] = [];
  const oy: number[] = [];
  for (let b = 0; b < buckets; b++) {
    const s = Math.floor(b * size);
    const e = Math.min(n, Math.floor((b + 1) * size));
    let lo = s;
    let hi = s;
    for (let i = s; i < e; i++) {
      if (y[i] < y[lo]) lo = i;
      if (y[i] > y[hi]) hi = i;
    }
    const [a, z] = lo < hi ? [lo, hi] : [hi, lo];
    ot.push(t[a], t[z]);
    oy.push(y[a], y[z]);
  }
  return { t: ot, y: oy };
}
