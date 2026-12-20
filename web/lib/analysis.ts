// In-browser session analysis. Mirrors emg/session.py so local results match the Fly.io worker.
import {
  DEFAULT_FILTER,
  designChain,
  filtfilt,
  linearFit,
  linearSlope,
  meanMedianFreq,
  movingAverage,
  movingRms,
  percentile,
  powerSpectrum,
} from "./dsp.ts";

export const ADC_MAX = 4095;

export const PARAMS = {
  band_hz: [20, 450] as [number, number],
  notch_hz: 60 as number | null,
  rms_window_s: 0.1,
  spectral_window_s: 1.0,
  spectral_step_s: 0.5,
  envelope_rate_hz: 50,
  rep_smooth_s: 0.25,
  rep_on_frac: 0.15,
  rep_off_frac: 0.08,
  rep_min_s: 0.4,
  rep_merge_gap_s: 0.3,
};

export type Rep = {
  index: number;
  start_s: number;
  end_s: number;
  duration_s: number;
  peak_rms: number;
  mean_rms: number;
  mnf: number;
  mdf: number;
};

export type AnalysisResult = {
  version: number;
  engine: "python" | "browser";
  fs: number;
  duration_s: number;
  n_samples: number;
  quality: { clipped_frac: number; gap_frac: number; dc_mean: number };
  params: typeof PARAMS;
  envelope: { t: (number | null)[]; rms: (number | null)[] };
  spectral: { t: (number | null)[]; mnf: (number | null)[]; mdf: (number | null)[]; rms: (number | null)[] };
  reps: Rep[];
  summary: {
    n_reps: number;
    mean_rms: number;
    mnf_mean: number | null;
    mdf_mean: number | null;
    mnf_slope_hz_per_min: number | null;
    mdf_slope_hz_per_min: number | null;
    rep_mnf_slope_hz_per_rep: number | null;
    rep_mdf_slope_hz_per_rep: number | null;
    rep_mdf_change_pct: number | null;
    fatigue_detected: boolean;
  };
};

export type Recording = { t: Float64Array; x: Float64Array; fs: number };

const r = (v: number, d = 3) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

export function filterSignal(rec: Recording, notchHz: number | null = PARAMS.notch_hz): Float64Array {
  const { x, fs } = rec;
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i];
  mean /= x.length || 1;
  const centered = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) centered[i] = x[i] - mean;
  const sections = designChain(fs, { ...DEFAULT_FILTER, notchHz });
  return filtfilt(sections, centered, Math.round(0.25 * fs));
}

export function detectReps(env: Float64Array, fs: number, p = PARAMS): [number, number][] {
  const smooth = movingAverage(env, Math.round(p.rep_smooth_s * fs));
  const lo = percentile(smooth, 10);
  const hi = percentile(smooth, 99);
  if (!(hi > lo * 1.5)) return [];
  const on = lo + p.rep_on_frac * (hi - lo);
  const off = lo + p.rep_off_frac * (hi - lo);
  const segs: [number, number][] = [];
  let active = false;
  let start = 0;
  for (let i = 0; i < smooth.length; i++) {
    const v = smooth[i];
    if (!active && v >= on) {
      active = true;
      start = i;
    } else if (active && v < off) {
      active = false;
      segs.push([start, i]);
    }
  }
  if (active) segs.push([start, smooth.length]);
  const merged: [number, number][] = [];
  const gap = Math.floor(p.rep_merge_gap_s * fs);
  for (const [s, e] of segs) {
    if (merged.length && s - merged[merged.length - 1][1] < gap) merged[merged.length - 1][1] = e;
    else merged.push([s, e]);
  }
  const minLen = Math.floor(p.rep_min_s * fs);
  return merged.filter(([s, e]) => e - s >= minLen);
}

// Welch PSD (Hann, 50% overlap) of one segment -> MNF/MDF.
export function welchMeanMedian(seg: Float64Array, fs: number) {
  const target = 1 << Math.floor(Math.log2(Math.max(8, 0.25 * fs)));
  const nper = Math.min(seg.length, target);
  const step = Math.max(1, Math.floor(nper / 2));
  let acc: Float64Array | null = null;
  let size = 0;
  // like scipy.signal.welch: constant detrend per segment, power summed across segments
  for (let s = 0; s + nper <= seg.length; s += step) {
    const { power, size: sz } = powerSpectrum(seg.subarray(s, s + nper));
    size = sz;
    if (!acc) acc = power;
    else for (let i = 0; i < acc.length; i++) acc[i] += power[i];
  }
  if (!acc) return { mnf: NaN, mdf: NaN };
  return meanMedianFreq(acc, size, fs);
}

export function spectralTrack(y: Float64Array, fs: number, winS: number, stepS: number) {
  const nWin = Math.round(winS * fs);
  const nStep = Math.max(1, Math.round(stepS * fs));
  const t: number[] = [];
  const mnf: number[] = [];
  const mdf: number[] = [];
  const rms: number[] = [];
  if (y.length < nWin) return { t, mnf, mdf, rms };
  for (let s = 0; s + nWin <= y.length; s += nStep) {
    const frame = y.subarray(s, s + nWin);
    const { power, size } = powerSpectrum(frame);
    const m = meanMedianFreq(power, size, fs);
    let sq = 0;
    for (let i = 0; i < frame.length; i++) sq += frame[i] * frame[i];
    t.push((s + nWin / 2) / fs);
    mnf.push(m.mnf);
    mdf.push(m.mdf);
    rms.push(Math.sqrt(sq / frame.length));
  }
  return { t, mnf, mdf, rms };
}

export function analyze(rec: Recording, notchHz: number | null = PARAMS.notch_hz): {
  result: AnalysisResult;
  filtered: Float64Array;
  envelope: Float64Array;
} {
  const p = { ...PARAMS, notch_hz: notchHz };
  const { x, fs, t: time } = rec;
  if (x.length < fs) throw new Error("Recording is shorter than 1 second.");

  const dts: number[] = [];
  for (let i = 1; i < time.length; i++) dts.push(time[i] - time[i - 1]);
  const medDt = percentile(dts, 50);
  let gaps = 0;
  for (const d of dts) if (d > 2 * medDt) gaps++;
  let isAdc = true;
  let clipped = 0;
  let mean = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    mean += v;
    if (v < 0 || v > ADC_MAX || v !== Math.round(v)) isAdc = false;
    if (v <= 0 || v >= ADC_MAX) clipped++;
  }
  mean /= x.length;

  const y = filterSignal(rec, notchHz);
  const env = movingRms(y, Math.round(p.rms_window_s * fs));

  const step = Math.max(1, Math.round(fs / p.envelope_rate_hz));
  const envT: (number | null)[] = [];
  const envV: (number | null)[] = [];
  for (let i = 0; i < env.length; i += step) {
    envT.push(r(i / fs));
    envV.push(r(env[i]));
  }

  const st = spectralTrack(y, fs, p.spectral_window_s, p.spectral_step_s);

  const reps: Rep[] = detectReps(env, fs, p).map(([s, e], k) => {
    const seg = y.subarray(s, e);
    const m = welchMeanMedian(seg, fs);
    let peak = 0;
    let sq = 0;
    for (let i = s; i < e; i++) {
      if (env[i] > peak) peak = env[i];
      sq += y[i] * y[i];
    }
    return {
      index: k + 1,
      start_s: r(s / fs)!,
      end_s: r(e / fs)!,
      duration_s: r((e - s) / fs)!,
      peak_rms: r(peak)!,
      mean_rms: r(Math.sqrt(sq / (e - s)))!,
      mnf: r(m.mnf, 2)!,
      mdf: r(m.mdf, 2)!,
    };
  });

  const idx = reps.map((q) => q.index);
  const repMdf = reps.map((q) => q.mdf);
  const repMnf = reps.map((q) => q.mnf);
  const repMdfSlope = linearSlope(idx, repMdf);
  let changePct: number | null = null;
  if (repMdfSlope !== null && reps.length >= 3) {
    const fit = linearFit(idx, repMdf)!;
    const first = fit.intercept + fit.slope * idx[0];
    const last = fit.intercept + fit.slope * idx[idx.length - 1];
    changePct = first > 0 ? r(((last - first) / first) * 100, 2) : null;
  }

  const active = st.t.map((tt) => reps.some((q) => tt >= q.start_s && tt <= q.end_s));
  const nActive = active.filter(Boolean).length;
  const use = nActive >= 3 ? active : st.t.map(() => true);
  const pick = (a: number[]) => a.filter((_, i) => use[i]);
  const ut = pick(st.t).map((v) => v / 60);
  const nanmean = (a: number[]) => {
    const f = a.filter(Number.isFinite);
    return f.length ? f.reduce((s, v) => s + v, 0) / f.length : NaN;
  };
  let sqAll = 0;
  for (let i = 0; i < y.length; i++) sqAll += y[i] * y[i];

  const result: AnalysisResult = {
    version: 1,
    engine: "browser",
    fs: r(fs)!,
    duration_s: r(time[time.length - 1])!,
    n_samples: x.length,
    quality: {
      clipped_frac: isAdc ? r(clipped / x.length, 5)! : 0,
      gap_frac: r(dts.length ? gaps / dts.length : 0, 5)!,
      dc_mean: r(mean)!,
    },
    params: p,
    envelope: { t: envT, rms: envV },
    spectral: {
      t: st.t.map((v) => r(v)),
      mnf: st.mnf.map((v) => r(v, 2)),
      mdf: st.mdf.map((v) => r(v, 2)),
      rms: st.rms.map((v) => r(v)),
    },
    reps,
    summary: {
      n_reps: reps.length,
      mean_rms: r(Math.sqrt(sqAll / y.length))!,
      mnf_mean: r(nanmean(pick(st.mnf))),
      mdf_mean: r(nanmean(pick(st.mdf))),
      mnf_slope_hz_per_min: nullableRound(linearSlope(ut, pick(st.mnf))),
      mdf_slope_hz_per_min: nullableRound(linearSlope(ut, pick(st.mdf))),
      rep_mnf_slope_hz_per_rep: nullableRound(linearSlope(idx, repMnf)),
      rep_mdf_slope_hz_per_rep: nullableRound(repMdfSlope),
      rep_mdf_change_pct: changePct,
      fatigue_detected: changePct !== null && changePct <= -10,
    },
  };
  return { result, filtered: y, envelope: env };
}

function nullableRound(v: number | null) {
  return v === null ? null : r(v);
}
