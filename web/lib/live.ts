// Live stream state: causal filtering, RMS envelope, rolling spectral metrics and recording buffers.
// Lives outside React so the 2 kHz sample path never triggers renders; the page polls snapshots.
import { DEFAULT_FILTER, FilterChain, designChain, meanMedianFreq, powerSpectrum, type FilterOptions } from "./dsp.ts";

const DISPLAY_S = 30; // longest selectable signal window
const ENV_RATE = 50; // envelope samples per second kept for plotting
const SPECTRAL_WIN_S = 1;
const SPECTRAL_EVERY_S = 0.25;
const ACTIVE_FACTOR = 3; // frame RMS must exceed 3x the resting floor to count as a contraction

class Growable<T extends Float64Array | Uint16Array> {
  data: T;
  length = 0;
  constructor(private make: (n: number) => T, initial = 1 << 16) {
    this.data = make(initial);
  }
  push(v: number) {
    if (this.length === this.data.length) {
      const next = this.make(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  view(): T {
    return this.data.subarray(0, this.length) as T;
  }
  clear() {
    this.length = 0;
  }
}

export type LiveSnapshot = {
  t: Float64Array; // seconds since stream start
  y: Float64Array; // filtered (or DC-removed raw) signal
  envT: Float64Array;
  env: Float64Array;
  trendT: number[];
  mnf: number[];
  mdf: number[];
  now: number;
};

export type LiveStats = {
  samples: number;
  lost: number;
  rate: number; // measured samples/s
  rms: number;
  mnf: number;
  mdf: number;
  recording: boolean;
  recordedSamples: number;
  recordedS: number;
  clipped: number; // fraction of last second at ADC rails
};

export class LiveEngine {
  readonly fs: number;
  private period: number;
  private opts: FilterOptions = { ...DEFAULT_FILTER };
  private chain: FilterChain;
  private dc: number | null = null;

  // display rings
  private size: number;
  private yRing: Float64Array;
  private rawRing: Uint16Array;
  private tRing: Float64Array;
  private head = 0; // total samples written
  private showRaw = false;

  // envelope (100 ms running RMS)
  private rmsWin: number;
  private sqRing: Float64Array;
  private sqSum = 0;
  private envT: Float64Array;
  private env: Float64Array;
  private envHead = 0;
  private envEvery: number;

  // spectral trend
  private trendT: number[] = [];
  private mnf: number[] = [];
  private mdf: number[] = [];
  private spectralEvery: number;
  private lastMnf = NaN;
  private lastMdf = NaN;

  // recording
  recording = false;
  private recRaw = new Growable((n) => new Uint16Array(n));
  private recT = new Growable((n) => new Float64Array(n));

  // stats
  private t0Us: number | null = null;
  private lost = 0;
  private arrivals: [number, number][] = [];

  constructor(fs: number) {
    this.fs = fs;
    this.period = 1e6 / fs;
    this.size = Math.round(DISPLAY_S * fs);
    this.yRing = new Float64Array(this.size);
    this.rawRing = new Uint16Array(this.size);
    this.tRing = new Float64Array(this.size);
    this.rmsWin = Math.round(0.1 * fs);
    this.sqRing = new Float64Array(this.rmsWin);
    this.envEvery = Math.round(fs / ENV_RATE);
    const envSize = DISPLAY_S * ENV_RATE;
    this.envT = new Float64Array(envSize);
    this.env = new Float64Array(envSize);
    this.spectralEvery = Math.round(SPECTRAL_EVERY_S * fs);
    this.chain = new FilterChain(designChain(fs, this.opts));
  }

  setFilter(opts: Partial<FilterOptions>) {
    this.opts = { ...this.opts, ...opts };
    this.chain = new FilterChain(designChain(this.fs, this.opts));
    this.dc = null;
  }

  setShowRaw(v: boolean) {
    this.showRaw = v;
  }

  push(raw: Uint16Array, t0Us: number, lostSamples = 0) {
    if (this.t0Us === null) this.t0Us = t0Us;
    this.lost += lostSamples;
    this.arrivals.push([performance.now(), raw.length]);
    for (let i = 0; i < raw.length; i++) {
      const v = raw[i];
      const tUs = t0Us + i * this.period;
      if (this.dc === null) this.dc = v;
      const y = this.chain.step(v - this.dc);
      const k = this.head % this.size;
      this.yRing[k] = y;
      this.rawRing[k] = v;
      this.tRing[k] = (tUs - this.t0Us) / 1e6;

      const j = this.head % this.rmsWin;
      this.sqSum += y * y - this.sqRing[j];
      this.sqRing[j] = y * y;

      this.head++;
      if (this.head % this.envEvery === 0) {
        const e = this.envHead % this.env.length;
        this.env[e] = Math.sqrt(Math.max(0, this.sqSum / this.rmsWin));
        this.envT[e] = this.tRing[k];
        this.envHead++;
      }
      if (this.head % this.spectralEvery === 0) this.updateSpectral(this.tRing[k]);

      if (this.recording) {
        this.recRaw.push(v);
        this.recT.push(tUs);
      }
    }
  }

  private updateSpectral(t: number) {
    const n = Math.round(SPECTRAL_WIN_S * this.fs);
    if (this.head < n + this.fs) return; // let the filter settle for a second first
    const frame = new Float64Array(n);
    for (let i = 0; i < n; i++) frame[i] = this.yRing[(this.head - n + i) % this.size];
    // Rest periods have no muscle signal, so their "frequency" is just the noise floor. Only
    // report MNF/MDF when the frame is clearly above the quietest recent envelope level.
    let sq = 0;
    for (let i = 0; i < n; i++) sq += frame[i] * frame[i];
    const frameRms = Math.sqrt(sq / n);
    const ne = Math.min(this.envHead, this.env.length);
    let floor = Infinity;
    for (let i = 0; i < ne; i++) floor = Math.min(floor, this.env[i] || Infinity);
    const active = !Number.isFinite(floor) || frameRms > ACTIVE_FACTOR * Math.max(floor, 1e-9);
    const { power, size } = powerSpectrum(frame);
    const m = active
      ? meanMedianFreq(power, size, this.fs, this.opts.low, this.opts.high)
      : { mnf: NaN, mdf: NaN };
    this.lastMnf = m.mnf;
    this.lastMdf = m.mdf;
    this.trendT.push(t);
    this.mnf.push(m.mnf);
    this.mdf.push(m.mdf);
    if (this.trendT.length > 4 * 60 * 30) {
      // keep 30 minutes
      this.trendT.splice(0, 4 * 60);
      this.mnf.splice(0, 4 * 60);
      this.mdf.splice(0, 4 * 60);
    }
  }

  snapshot(windowS: number): LiveSnapshot {
    const n = Math.min(this.head, Math.round(windowS * this.fs), this.size);
    const t = new Float64Array(n);
    const y = new Float64Array(n);
    const start = this.head - n;
    const dc = this.dc ?? 0;
    for (let i = 0; i < n; i++) {
      const k = (start + i) % this.size;
      t[i] = this.tRing[k];
      y[i] = this.showRaw ? this.rawRing[k] - dc : this.yRing[k];
    }
    const ne = Math.min(this.envHead, this.env.length);
    const envT = new Float64Array(ne);
    const env = new Float64Array(ne);
    for (let i = 0; i < ne; i++) {
      const k = (this.envHead - ne + i) % this.env.length;
      envT[i] = this.envT[k];
      env[i] = this.env[k];
    }
    const now = this.head ? this.tRing[(this.head - 1) % this.size] : 0;
    return { t, y, envT, env, trendT: this.trendT, mnf: this.mnf, mdf: this.mdf, now };
  }

  stats(): LiveStats {
    const nowMs = performance.now();
    this.arrivals = this.arrivals.filter(([ts]) => nowMs - ts < 2000);
    const got = this.arrivals.reduce((s, [, c]) => s + c, 0);
    const span = this.arrivals.length > 1 ? (nowMs - this.arrivals[0][0]) / 1000 : 0;
    let clipped = 0;
    const n = Math.min(this.head, this.fs);
    for (let i = 0; i < n; i++) {
      const v = this.rawRing[(this.head - 1 - i) % this.size];
      if (v <= 0 || v >= 4095) clipped++;
    }
    return {
      samples: this.head,
      lost: this.lost,
      rate: span > 0.5 ? got / span : 0,
      rms: Math.sqrt(Math.max(0, this.sqSum / this.rmsWin)),
      mnf: this.lastMnf,
      mdf: this.lastMdf,
      recording: this.recording,
      recordedSamples: this.recRaw.length,
      recordedS: this.recRaw.length / this.fs,
      clipped: n ? clipped / n : 0,
    };
  }

  startRecording() {
    this.recRaw.clear();
    this.recT.clear();
    this.trendT.length = 0;
    this.mnf.length = 0;
    this.mdf.length = 0;
    this.recording = true;
  }

  stopRecording(): { raw: Uint16Array; tUs: Float64Array } {
    this.recording = false;
    return { raw: this.recRaw.view().slice(), tUs: this.recT.view().slice() };
  }
}
