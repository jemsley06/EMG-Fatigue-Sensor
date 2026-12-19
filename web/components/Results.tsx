"use client";
import { useMemo, useState } from "react";
import type uPlot from "uplot";
import { Plot } from "./Plot";
import type { AnalysisResult } from "@/lib/analysis";
import { decimate, fmt, signed } from "@/lib/format";
import { download } from "@/lib/csv";

type Signal = { t: Float64Array; filtered: Float64Array; raw: Float64Array };

const nums = (a: (number | null)[]) => a.map((v) => (v === null ? null : v)) as number[];

export function Results({ result, signal, baseName }: { result: AnalysisResult; signal?: Signal | null; baseName: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const s = result.summary;
  const bands = useMemo(() => result.reps.map((r) => [r.start_s, r.end_s] as [number, number]), [result]);

  const signalData = useMemo<uPlot.AlignedData | null>(() => {
    if (!signal) return null;
    let y: ArrayLike<number> = signal.filtered;
    if (showRaw) {
      let m = 0;
      for (let i = 0; i < signal.raw.length; i++) m += signal.raw[i];
      m /= signal.raw.length;
      y = Float64Array.from(signal.raw, (v) => v - m);
    }
    const d = decimate(signal.t, y, 3000);
    return [d.t, d.y];
  }, [signal, showRaw]);

  const envData: uPlot.AlignedData = [nums(result.envelope.t), nums(result.envelope.rms)];
  const trendData: uPlot.AlignedData = [nums(result.spectral.t), nums(result.spectral.mnf), nums(result.spectral.mdf)];
  const repData: uPlot.AlignedData = [
    result.reps.map((r) => r.index),
    result.reps.map((r) => r.mnf),
    result.reps.map((r) => r.mdf),
  ];

  function exportReps() {
    const head = "rep,start_s,end_s,duration_s,peak_rms,mean_rms,mnf_hz,mdf_hz\n";
    const rows = result.reps
      .map((r) => [r.index, r.start_s, r.end_s, r.duration_s, r.peak_rms, r.mean_rms, r.mnf, r.mdf].join(","))
      .join("\n");
    download(`${baseName}_reps.csv`, head + rows + "\n");
  }
  function exportFiltered() {
    if (!signal) return;
    let out = "t_s,raw,filtered\n";
    const parts: string[] = [];
    for (let i = 0; i < signal.t.length; i++) {
      out += `${signal.t[i].toFixed(6)},${signal.raw[i]},${signal.filtered[i].toFixed(3)}\n`;
      if (out.length > 1 << 16) { parts.push(out); out = ""; }
    }
    parts.push(out);
    download(`${baseName}_filtered.csv`, parts.join(""));
  }
  function exportJson() {
    download(`${baseName}_analysis.json`, JSON.stringify(result, null, 2), "application/json");
  }

  const q = result.quality;
  return (
    <div className="grid">
      <div className="stack">
        {signalData && (
          <section className="panel">
            <div className="panel-head">
              <h2>Signal</h2>
              <div className="segmented">
                <button className={!showRaw ? "on" : ""} onClick={() => setShowRaw(false)}>Filtered</button>
                <button className={showRaw ? "on" : ""} onClick={() => setShowRaw(true)}>Raw</button>
              </div>
            </div>
            <div className="panel-body">
              <Plot data={signalData} bands={bands} height={240} series={[{ label: "EMG", color: "#1d1d1f" }]}
                xLabel="Time (s)" yLabel="Counts" />
            </div>
          </section>
        )}
        <section className="panel">
          <div className="panel-head">
            <h2>RMS envelope and detected reps</h2>
            <span className="label">Shaded = contraction</span>
          </div>
          <div className="panel-body">
            <Plot data={envData} bands={bands} height={170} series={[{ label: "RMS", color: "#0066cc", width: 1.5 }]}
              xLabel="Time (s)" yLabel="RMS" />
          </div>
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>Frequency over time</h2>
            <span className="label">1 s window, 0.5 s step</span>
          </div>
          <div className="panel-body">
            <Plot data={trendData} bands={bands} height={190}
              series={[
                { label: "Mean frequency (MNF)", color: "#1d1d1f", width: 1.25 },
                { label: "Median frequency (MDF)", color: "#b25000", width: 1.25 },
              ]}
              xLabel="Time (s)" yLabel="Hz" />
          </div>
        </section>
        {result.reps.length >= 2 && (
          <section className="panel">
            <div className="panel-head">
              <h2>Per-rep spectral shift</h2>
              <span className="label">Welch PSD per contraction</span>
            </div>
            <div className="panel-body">
              <Plot data={repData} height={190}
                series={[
                  { label: "MNF", color: "#1d1d1f", width: 1.5 },
                  { label: "MDF", color: "#b25000", width: 1.5 },
                ]}
                xLabel="Rep" yLabel="Hz" />
            </div>
          </section>
        )}
        <section className="panel">
          <div className="panel-head">
            <h2>Reps</h2>
            <span className="label">{result.reps.length} detected</span>
          </div>
          {result.reps.length ? (
            <table>
              <thead>
                <tr>
                  <th className="num">Rep</th><th className="num">Start (s)</th><th className="num">Duration (s)</th>
                  <th className="num">Peak RMS</th><th className="num">Mean RMS</th>
                  <th className="num">MNF (Hz)</th><th className="num">MDF (Hz)</th>
                </tr>
              </thead>
              <tbody>
                {result.reps.map((r) => (
                  <tr key={r.index}>
                    <td className="num">{r.index}</td><td className="num">{fmt(r.start_s, 2)}</td>
                    <td className="num">{fmt(r.duration_s, 2)}</td><td className="num">{fmt(r.peak_rms, 1)}</td>
                    <td className="num">{fmt(r.mean_rms, 1)}</td><td className="num">{fmt(r.mnf, 1)}</td>
                    <td className="num">{fmt(r.mdf, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="panel-body small muted">No contractions stood out from baseline.</div>
          )}
        </section>
      </div>

      <aside className="stack">
        <section className="panel">
          <div className="panel-head">
            <h2>Fatigue</h2>
            <span className={`flag ${s.fatigue_detected ? "yes" : "no"}`}>
              {s.rep_mdf_change_pct === null ? "Not enough reps" : s.fatigue_detected ? "Fatigue indicated" : "No clear fatigue"}
            </span>
          </div>
          <div className="panel-body">
            <dl className="kv">
              <dt>MDF change across reps</dt><dd>{signed(s.rep_mdf_change_pct, 1)} %</dd>
              <dt>MDF slope per rep</dt><dd>{signed(s.rep_mdf_slope_hz_per_rep)} Hz</dd>
              <dt>MNF slope per rep</dt><dd>{signed(s.rep_mnf_slope_hz_per_rep)} Hz</dd>
              <dt>MDF slope over time</dt><dd>{signed(s.mdf_slope_hz_per_min, 1)} Hz/min</dd>
              <dt>MNF slope over time</dt><dd>{signed(s.mnf_slope_hz_per_min, 1)} Hz/min</dd>
            </dl>
            <p className="small muted" style={{ marginTop: 12 }}>
              Fatigue is flagged when the fitted median frequency falls 10% or more from the first rep to the last.
            </p>
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Session</h2><span className="label">{result.engine === "python" ? "Server analysis" : "Browser analysis"}</span></div>
          <div className="panel-body">
            <dl className="kv">
              <dt>Duration</dt><dd>{fmt(result.duration_s, 1)} s</dd>
              <dt>Sample rate</dt><dd>{fmt(result.fs, 1)} Hz</dd>
              <dt>Samples</dt><dd>{result.n_samples.toLocaleString()}</dd>
              <dt>Reps</dt><dd>{s.n_reps}</dd>
              <dt>Mean RMS</dt><dd>{fmt(s.mean_rms, 1)}</dd>
              <dt>Mean MNF (active)</dt><dd>{fmt(s.mnf_mean, 1)} Hz</dd>
              <dt>Mean MDF (active)</dt><dd>{fmt(s.mdf_mean, 1)} Hz</dd>
              <dt>Clipped samples</dt><dd>{fmt(q.clipped_frac * 100, 2)} %</dd>
              <dt>Timing gaps</dt><dd>{fmt(q.gap_frac * 100, 2)} %</dd>
            </dl>
            {q.clipped_frac > 0.001 && (
              <p className="small" style={{ color: "var(--warn)", marginTop: 12 }}>
                Clipping distorts the spectrum. Check the 3.3 V supply, gain setting and electrode contact.
              </p>
            )}
            {q.gap_frac > 0.01 && (
              <p className="small" style={{ color: "var(--warn)", marginTop: 12 }}>
                More than 1% of intervals are gaps. Bluetooth dropped packets; stay closer to the device.
              </p>
            )}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Export</h2></div>
          <div className="panel-body actions">
            <button className="secondary" onClick={exportReps} disabled={!result.reps.length}>Reps CSV</button>
            <button className="secondary" onClick={exportFiltered} disabled={!signal}>Filtered CSV</button>
            <button className="secondary" onClick={exportJson}>Analysis JSON</button>
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Method</h2></div>
          <div className="panel-body small muted stack" style={{ gap: 6 }}>
            <p>4th-order Butterworth bandpass {result.params.band_hz[0]}-{result.params.band_hz[1]} Hz, zero-phase{result.params.notch_hz ? `, ${result.params.notch_hz} Hz notch` : ""}.</p>
            <p>Reps are found on the 100 ms RMS envelope with hysteresis at {result.params.rep_on_frac * 100}% / {result.params.rep_off_frac * 100}% of the baseline-to-peak range, minimum {result.params.rep_min_s} s.</p>
            <p>MNF and MDF are computed over 20-450 Hz from FFT power spectra.</p>
          </div>
        </section>
      </aside>
    </div>
  );
}
