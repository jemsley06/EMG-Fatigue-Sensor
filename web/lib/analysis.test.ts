import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze } from "./analysis.ts";
import { parseCsv, toCsv } from "./csv.ts";
import { designChain, FilterChain, DEFAULT_FILTER, meanMedianFreq, powerSpectrum } from "./dsp.ts";
import { Simulator } from "./simulator.ts";

const FS = 2000;

test("bandpass passes 150 Hz and rejects DC and 60 Hz", () => {
  const chain = new FilterChain(designChain(FS, DEFAULT_FILTER));
  let sq = 0;
  let n = 0;
  for (let i = 0; i < FS * 3; i++) {
    const t = i / FS;
    const y = chain.step(2000 + 50 * Math.sin(2 * Math.PI * 60 * t) + 10 * Math.sin(2 * Math.PI * 150 * t));
    if (i > FS) { sq += y * y; n++; }
  }
  const rms = Math.sqrt(sq / n);
  assert.ok(Math.abs(rms - 10 / Math.SQRT2) < 1.0, `rms ${rms}`);
});

test("median frequency of a pure tone is the tone", () => {
  const frame = Float64Array.from({ length: 2048 }, (_, i) => Math.sin((2 * Math.PI * 100 * i) / FS));
  const { power, size } = powerSpectrum(frame);
  const { mnf, mdf } = meanMedianFreq(power, size, FS);
  assert.ok(Math.abs(mdf - 100) < 2, `mdf ${mdf}`);
  assert.ok(Math.abs(mnf - 100) < 3, `mnf ${mnf}`);
});

test("csv round trip and analysis of a simulated fatiguing session", () => {
  const sim = new Simulator(FS, { repS: 2, restS: 1.5, fatigueHzPerRep: -5, seed: 1 });
  const n = FS * 30;
  const raw = new Uint16Array(n);
  const tUs = new Float64Array(n);
  for (let i = 0; i < n; i++) { raw[i] = sim.next(); tUs[i] = (i * 1e6) / FS; }
  const rec = parseCsv(toCsv(tUs, raw));
  assert.equal(rec.format, "t_us, raw");
  assert.ok(Math.abs(rec.fs - FS) < 1e-6);
  const { result } = analyze(rec);
  assert.ok(result.summary.n_reps >= 7 && result.summary.n_reps <= 9, `reps ${result.summary.n_reps}`);
  assert.ok((result.summary.rep_mdf_slope_hz_per_rep ?? 0) < 0);
});

test("single-column file asks for a sample rate", () => {
  assert.equal(parseCsv("1\n2\n3\n").needsFs, true);
  const r = parseCsv("1\n2\n3\n4\n", 1000);
  assert.equal(r.fs, 1000);
});
