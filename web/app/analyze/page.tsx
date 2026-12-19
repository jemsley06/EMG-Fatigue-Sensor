"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { Results } from "@/components/Results";
import { SaveSession } from "@/components/SaveSession";
import { analyze, type AnalysisResult } from "@/lib/analysis";
import { parseCsv, toCsv } from "@/lib/csv";
import { takePending } from "@/lib/pending";
import { slug } from "@/lib/format";
import { MUSCLES } from "@/lib/muscles";

type Loaded = {
  name: string;
  source: "live" | "upload";
  csv: string;
  format: string;
  t: Float64Array;
  x: Float64Array;
  fs: number;
};

export default function AnalyzePage() {
  return (
    <Suspense>
      <Analyze />
    </Suspense>
  );
}

function Analyze() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [pendingText, setPendingText] = useState<{ name: string; text: string } | null>(null);
  const [fsInput, setFsInput] = useState("1000");
  const [notchHz, setNotchHz] = useState<number | null>(60);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [filtered, setFiltered] = useState<Float64Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [name, setName] = useState("");
  const [muscle, setMuscle] = useState(MUSCLES[0]);
  const [notes, setNotes] = useState("");
  const input = useRef<HTMLInputElement>(null);

  // A recording handed over from the Live page.
  useEffect(() => {
    const p = takePending();
    if (!p) return;
    const t = Float64Array.from(p.tUs, (v) => (v - p.tUs[0]) / 1e6);
    const x = Float64Array.from(p.raw);
    setName(p.name);
    setMuscle(p.muscle);
    setNotes(p.notes);
    setLoaded({ name: p.name, source: "live", csv: toCsv(p.tUs, p.raw), format: "t_us, raw", t, x, fs: p.fs });
  }, []);

  useEffect(() => {
    if (!loaded) return;
    setError(null);
    // let the page paint "Analyzing" before the synchronous DSP runs
    const id = setTimeout(() => {
      try {
        const out = analyze({ t: loaded.t, x: loaded.x, fs: loaded.fs }, notchHz);
        setResult(out.result);
        setFiltered(out.filtered);
      } catch (e) {
        setResult(null);
        setError(e instanceof Error ? e.message : String(e));
      }
    }, 10);
    return () => clearTimeout(id);
  }, [loaded, notchHz]);

  async function openFile(file: File) {
    setError(null);
    setResult(null);
    setLoaded(null);
    const text = await file.text();
    const base = file.name.replace(/\.[^.]+$/, "");
    try {
      const parsed = parseCsv(text);
      if (parsed.needsFs) {
        setPendingText({ name: base, text });
        return;
      }
      finish(base, text, parsed);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function finish(base: string, text: string, parsed: ReturnType<typeof parseCsv>) {
    setPendingText(null);
    setName(base);
    setLoaded({ name: base, source: "upload", csv: text, format: parsed.format, t: parsed.t, x: parsed.x, fs: parsed.fs });
  }

  function applyFs() {
    if (!pendingText) return;
    const fs = Number(fsInput);
    if (!(fs > 0)) return setError("Enter a sample rate in Hz.");
    try {
      finish(pendingText.name, pendingText.text, parseCsv(pendingText.text, fs));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const baseName = slug(name || loaded?.name || "session");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Analyze a recording</h1>
          <p>Upload a raw recording to filter it, find each rep, and track spectral fatigue. Processing runs in your browser.</p>
        </div>
        {loaded && (
          <button className="secondary" onClick={() => { setLoaded(null); setResult(null); }}>Open another file</button>
        )}
      </div>

      {!loaded && (
        <div
          className={`dropzone ${over ? "over" : ""}`}
          onClick={() => input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files[0];
            if (f) openFile(f);
          }}
        >
          <p style={{ color: "var(--ink)", fontWeight: 500 }}>Drop a CSV here or click to choose a file</p>
          <p className="small" style={{ marginTop: 8 }}>
            Accepted: <span className="mono">t_us,raw</span> from this app or the serial logger, a time column in seconds followed by a value column, or a single column of values.
          </p>
          <input ref={input} type="file" accept=".csv,.txt,text/csv" hidden
            onChange={(e) => { const f = e.target.files?.[0]; if (f) openFile(f); e.target.value = ""; }} />
        </div>
      )}

      {pendingText && (
        <div className="panel" style={{ marginTop: 16 }}>
          <div className="panel-body" style={{ display: "flex", gap: 12, alignItems: "flex-end" }}>
            <label className="field">
              <span>This file has no time column. Sample rate (Hz)</span>
              <input type="number" value={fsInput} onChange={(e) => setFsInput(e.target.value)} />
            </label>
            <button onClick={applyFs}>Continue</button>
          </div>
        </div>
      )}

      {error && <p className="error" style={{ marginTop: 12 }}>{error}</p>}

      {loaded && (
        <div className="toolbar">
          <div className="group">
            <span className="label">File</span>
            <span className="small">{loaded.name}</span>
            <span className="small muted mono">{loaded.format} · {loaded.fs.toFixed(1)} Hz · {loaded.x.length.toLocaleString()} samples</span>
          </div>
          <div className="divider" />
          <div className="group">
            <span className="label">Notch</span>
            <div className="segmented">
              {[60, 50, null].map((n) => (
                <button key={String(n)} className={notchHz === n ? "on" : ""} onClick={() => setNotchHz(n)}>
                  {n ? `${n} Hz` : "Off"}
                </button>
              ))}
            </div>
          </div>
          {!result && !error && <span className="small muted">Analyzing...</span>}
        </div>
      )}

      {loaded && result && (
        <>
          <Results result={result} baseName={baseName}
            signal={filtered ? { t: loaded.t, filtered, raw: loaded.x } : null} />
          <section className="panel" style={{ marginTop: 16, maxWidth: 720 }}>
            <div className="panel-head"><h2>Save to cloud</h2><span className="label">Supabase storage + server analysis</span></div>
            <div className="panel-body stack" style={{ gap: 12 }}>
              <div className="form-row">
                <label className="field"><span>Name</span>
                  <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="field"><span>Muscle</span>
                  <select value={muscle} onChange={(e) => setMuscle(e.target.value)}>
                    {MUSCLES.map((m) => <option key={m}>{m}</option>)}
                  </select>
                </label>
              </div>
              <label className="field"><span>Notes</span>
                <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
              </label>
              <SaveSession csv={loaded.csv} name={name} muscle={muscle} notes={notes} source={loaded.source}
                fs={loaded.fs} durationS={result.duration_s} nSamples={result.n_samples} />
            </div>
          </section>
        </>
      )}
    </>
  );
}
