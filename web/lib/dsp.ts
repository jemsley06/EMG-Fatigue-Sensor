// Signal processing primitives used live (causal, sample-by-sample) and offline (zero-phase).

export type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };

// RBJ audio-EQ cookbook designs, normalised so a0 = 1.
export function lowpass(fc: number, fs: number, q: number): Biquad {
  const w = (2 * Math.PI * fc) / fs;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cos) / 2 / a0,
    b1: (1 - cos) / a0,
    b2: (1 - cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

export function highpass(fc: number, fs: number, q: number): Biquad {
  const w = (2 * Math.PI * fc) / fs;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cos) / 2 / a0,
    b1: -(1 + cos) / a0,
    b2: (1 + cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

export function notch(f0: number, fs: number, q = 30): Biquad {
  const w = (2 * Math.PI * f0) / fs;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  return { b0: 1 / a0, b1: (-2 * cos) / a0, b2: 1 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

// Q factors of the two second-order sections of a 4th-order Butterworth filter.
const BUTTER4_Q = [0.5411961, 1.3065630];

export type FilterOptions = { low: number; high: number; notchHz: number | null; bandpass: boolean };

export const DEFAULT_FILTER: FilterOptions = { low: 20, high: 450, notchHz: 60, bandpass: true };

export function designChain(fs: number, opt: FilterOptions): Biquad[] {
  const out: Biquad[] = [];
  if (opt.bandpass) {
    const high = Math.min(opt.high, 0.45 * fs);
    for (const q of BUTTER4_Q) out.push(highpass(opt.low, fs, q));
    for (const q of BUTTER4_Q) out.push(lowpass(high, fs, q));
  } else {
    out.push(highpass(5, fs, Math.SQRT1_2)); // still remove the ~1.6 V DC offset for display
  }
  if (opt.notchHz && opt.notchHz < fs / 2) out.push(notch(opt.notchHz, fs, 30));
  return out;
}

// Cascade of biquads, transposed direct form II. Stateful: call `step` per sample when live.
export class FilterChain {
  private s1: Float64Array;
  private s2: Float64Array;
  private sections: Biquad[];
  constructor(sections: Biquad[]) {
    this.sections = sections;
    this.s1 = new Float64Array(sections.length);
    this.s2 = new Float64Array(sections.length);
  }
  reset() {
    this.s1.fill(0);
    this.s2.fill(0);
  }
  step(x: number): number {
    let v = x;
    for (let i = 0; i < this.sections.length; i++) {
      const c = this.sections[i];
      const y = c.b0 * v + this.s1[i];
      this.s1[i] = c.b1 * v - c.a1 * y + this.s2[i];
      this.s2[i] = c.b2 * v - c.a2 * y;
      v = y;
    }
    return v;
  }
}

// Zero-phase forward-backward filtering with odd-reflection padding (like scipy's filtfilt).
export function filtfilt(sections: Biquad[], x: ArrayLike<number>, padSamples = 0): Float64Array {
  const n = x.length;
  if (n === 0) return new Float64Array(0);
  const pad = Math.min(n - 1, padSamples || 3 * (2 * sections.length + 1) * 10);
  const ext = new Float64Array(n + 2 * pad);
  const x0 = x[0];
  const xn = x[n - 1];
  for (let i = 0; i < pad; i++) ext[i] = 2 * x0 - x[pad - i];
  for (let i = 0; i < n; i++) ext[pad + i] = x[i];
  for (let i = 0; i < pad; i++) ext[pad + n + i] = 2 * xn - x[n - 2 - i];
  const fwd = new FilterChain(sections);
  for (let i = 0; i < ext.length; i++) ext[i] = fwd.step(ext[i]);
  const bwd = new FilterChain(sections);
  for (let i = ext.length - 1; i >= 0; i--) ext[i] = bwd.step(ext[i]);
  return ext.slice(pad, pad + n);
}

// In-place iterative radix-2 complex FFT. re/im length must be a power of two.
export function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

export function nextPow2(n: number) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

const hannCache = new Map<number, Float64Array>();
export function hann(n: number): Float64Array {
  let w = hannCache.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); // periodic
    hannCache.set(n, w);
  }
  return w;
}

// Power spectrum of one Hann-windowed frame. Returns power for bins 0..nfft/2 and bin width.
export function powerSpectrum(frame: ArrayLike<number>, nfft = frame.length) {
  const n = frame.length;
  const size = nextPow2(Math.max(nfft, n));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const w = hann(n);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += frame[i];
  mean /= n;
  for (let i = 0; i < n; i++) re[i] = (frame[i] - mean) * w[i];
  fft(re, im);
  const half = size / 2 + 1;
  const p = new Float64Array(half);
  for (let i = 0; i < half; i++) p[i] = re[i] * re[i] + im[i] * im[i];
  return { power: p, size };
}

// Mean and median frequency over [low, high] Hz. `power` covers bins 0..size/2 for an FFT of `size`.
export function meanMedianFreq(power: Float64Array, size: number, fs: number, low = 20, high = 450) {
  const df = fs / size;
  const hi = Math.min(high, 0.45 * fs);
  const i0 = Math.ceil(low / df);
  const i1 = Math.min(power.length - 1, Math.floor(hi / df));
  let total = 0;
  let weighted = 0;
  for (let i = i0; i <= i1; i++) {
    total += power[i];
    weighted += i * df * power[i];
  }
  if (!(total > 0)) return { mnf: NaN, mdf: NaN };
  const half = total / 2;
  let cum = 0;
  let mdf = NaN;
  for (let i = i0; i <= i1; i++) {
    const next = cum + power[i];
    if (next >= half) {
      // linear interpolation across the bin, edges at f -/+ df/2 (matches emg.metrics.mdf)
      mdf = (i - 0.5) * df + ((half - cum) / power[i]) * df;
      break;
    }
    cum = next;
  }
  return { mnf: weighted / total, mdf };
}

export function linearSlope(x: ArrayLike<number>, y: ArrayLike<number>): number | null {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < x.length; i++) {
    const a = x[i];
    const b = y[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    n++;
    sx += a;
    sy += b;
    sxx += a * a;
    sxy += a * b;
  }
  if (n < 3) return null;
  const d = n * sxx - sx * sx;
  if (d === 0) return null;
  return (n * sxy - sx * sy) / d;
}

export function linearFit(x: ArrayLike<number>, y: ArrayLike<number>) {
  const m = linearSlope(x, y);
  if (m === null) return null;
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < x.length; i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) continue;
    n++;
    sx += x[i];
    sy += y[i];
  }
  return { slope: m, intercept: (sy - m * sx) / n };
}

export function percentile(values: ArrayLike<number>, p: number): number {
  const a = Float64Array.from(values).sort();
  if (a.length === 0) return NaN;
  const idx = (p / 100) * (a.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return a[lo] + (a[hi] - a[lo]) * (idx - lo);
}

// Centered moving average ("same" length), O(n).
export function movingAverage(x: ArrayLike<number>, win: number): Float64Array {
  const n = x.length;
  const out = new Float64Array(n);
  const w = Math.max(1, Math.round(win));
  const half = Math.floor(w / 2);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + x[i];
  for (let i = 0; i < n; i++) {
    const a = i - half;
    const b = a + w; // window [a, b)
    const lo = Math.max(0, a);
    const hi = Math.min(n, b);
    out[i] = (prefix[hi] - prefix[lo]) / w; // zero-padded edges like numpy convolve "same"
  }
  return out;
}

export function movingRms(y: ArrayLike<number>, win: number): Float64Array {
  const sq = new Float64Array(y.length);
  for (let i = 0; i < y.length; i++) sq[i] = y[i] * y[i];
  const m = movingAverage(sq, win);
  for (let i = 0; i < m.length; i++) m[i] = Math.sqrt(Math.max(0, m[i]));
  return m;
}
