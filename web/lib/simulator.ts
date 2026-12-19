// Synthetic MyoWare-like signal for demos without hardware: contractions of band-limited noise
// whose centre frequency drifts down rep by rep (a fatigue-like spectral compression).
import { FilterChain, highpass, lowpass } from "./dsp.ts";

export type SimOptions = { repS: number; restS: number; fatigueHzPerRep: number; seed: number };

export class Simulator {
  private i = 0;
  private rep = 0;
  private chain: FilterChain;
  private rand: () => number;
  private opt: SimOptions;
  private fs: number;
  constructor(fs: number, opt: Partial<SimOptions> = {}) {
    this.fs = fs;
    this.opt = { repS: 2.5, restS: 2, fatigueHzPerRep: -4, seed: 7, ...opt };
    let s = this.opt.seed >>> 0 || 1;
    this.rand = () => {
      s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
    this.chain = this.design(0);
  }
  private design(rep: number) {
    const fc = Math.max(55, 130 + this.opt.fatigueHzPerRep * rep);
    return new FilterChain([highpass(fc * 0.6, this.fs, 0.7), lowpass(fc * 1.7, this.fs, 0.7)]);
  }
  private gauss() {
    const u = Math.max(1e-12, this.rand());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.rand());
  }
  next(): number {
    const cycle = Math.round((this.opt.repS + this.opt.restS) * this.fs);
    const pos = this.i % cycle;
    const restN = Math.round(this.opt.restS * this.fs);
    if (pos === restN) this.chain = this.design(this.rep);
    if (pos === cycle - 1) this.rep++;
    let v = 3 * this.gauss();
    if (pos >= restN) {
      const ph = (pos - restN) / (cycle - restN);
      const shape = Math.sin(Math.PI * ph) ** 0.6;
      v += shape * 260 * this.chain.step(this.gauss() * 3);
    }
    v += 12 * Math.sin((2 * Math.PI * 60 * this.i) / this.fs);
    this.i++;
    return Math.max(0, Math.min(4095, Math.round(2048 + v)));
  }
}
