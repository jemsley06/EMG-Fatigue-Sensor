"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type uPlot from "uplot";
import { Plot } from "@/components/Plot";
import { SaveSession } from "@/components/SaveSession";
import { EmgDevice, bluetoothSupport, type DeviceInfo } from "@/lib/ble";
import { LiveEngine, type LiveSnapshot, type LiveStats } from "@/lib/live";
import { Simulator } from "@/lib/simulator";
import { toCsv, download } from "@/lib/csv";
import { setPending } from "@/lib/pending";
import { clock, decimate, fmt, slug, stamp } from "@/lib/format";
import { MUSCLES } from "@/lib/muscles";

type Source = "none" | "ble" | "sim";
type Finished = { raw: Uint16Array; tUs: Float64Array; fs: number };

const SIM_FS = 2000;
const WINDOWS = [5, 10, 30];

export default function LivePage() {
  const router = useRouter();
  const engine = useRef<LiveEngine | null>(null);
  const device = useRef<EmgDevice | null>(null);
  const simTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const [source, setSource] = useState<Source>("none");
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [support, setSupport] = useState<string | null>(null);

  const [bandpass, setBandpass] = useState(true);
  const [notchHz, setNotchHz] = useState<number | null>(60);
  const [showRaw, setShowRaw] = useState(false);
  const [windowS, setWindowS] = useState(5);

  const [snap, setSnap] = useState<LiveSnapshot | null>(null);
  const [stats, setStats] = useState<LiveStats | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);
  const [name, setName] = useState("");
  const [muscle, setMuscle] = useState(MUSCLES[0]);
  const [notes, setNotes] = useState("");

  useEffect(() => setSupport(bluetoothSupport()), []);

  const startEngine = useCallback(
    (fs: number) => {
      const e = new LiveEngine(fs);
      e.setFilter({ bandpass, notchHz });
      e.setShowRaw(showRaw);
      engine.current = e;
      return e;
    },
    [bandpass, notchHz, showRaw],
  );

  useEffect(() => engine.current?.setFilter({ bandpass, notchHz }), [bandpass, notchHz]);
  useEffect(() => engine.current?.setShowRaw(showRaw), [showRaw]);

  // Redraw at ~30 fps; stats at 4 Hz.
  useEffect(() => {
    if (source === "none") return;
    let raf = 0;
    let last = 0;
    let lastStats = 0;
    const tick = (ts: number) => {
      raf = requestAnimationFrame(tick);
      const e = engine.current;
      if (!e || ts - last < 33) return;
      last = ts;
      setSnap(e.snapshot(windowS));
      if (ts - lastStats > 250) {
        lastStats = ts;
        setStats(e.stats());
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [source, windowS]);

  const stopSource = useCallback(async () => {
    if (simTimer.current) clearInterval(simTimer.current);
    simTimer.current = null;
    if (device.current) await device.current.disconnect().catch(() => {});
    device.current = null;
    setSource("none");
    setInfo(null);
  }, []);

  useEffect(() => () => void stopSource(), [stopSource]);

  async function connectBle() {
    setError(null);
    setBusy(true);
    try {
      const dev = new EmgDevice(
        (b) => engine.current?.push(b.raw, b.t0Us, b.lostSamples),
        () => {
          if (engine.current?.recording) finishRecording();
          setSource("none");
          setInfo(null);
          setError("Device disconnected.");
        },
      );
      const i = await dev.connect();
      startEngine(i.fs);
      device.current = dev;
      setInfo(i);
      setSource("ble");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/cancel/i.test(msg)) setError(msg);
    } finally {
      setBusy(false);
    }
  }

  function startSim() {
    setError(null);
    const e = startEngine(SIM_FS);
    const sim = new Simulator(SIM_FS);
    const block = 100;
    let tUs = 0;
    let carry = 0;
    let lastTs = performance.now();
    simTimer.current = setInterval(() => {
      const now = performance.now();
      carry += ((now - lastTs) / 1000) * SIM_FS;
      lastTs = now;
      while (carry >= block) {
        const raw = new Uint16Array(block);
        for (let i = 0; i < block; i++) raw[i] = sim.next();
        e.push(raw, tUs);
        tUs += (block * 1e6) / SIM_FS;
        carry -= block;
      }
    }, 20);
    setInfo({ name: "Simulator", fs: SIM_FS, adcBits: 12, protocol: 1 });
    setSource("sim");
  }

  function startRecording() {
    setFinished(null);
    engine.current?.startRecording();
    setStats(engine.current?.stats() ?? null);
  }

  function finishRecording() {
    const e = engine.current;
    if (!e) return;
    const rec = e.stopRecording();
    setStats(e.stats());
    if (rec.raw.length > 0) {
      setFinished({ ...rec, fs: e.fs });
      setName((n) => n || `${slug(muscle)} ${stamp().replace("_", " ")}`);
    }
  }

  function discard() {
    setFinished(null);
    setName("");
    setNotes("");
  }

  const csv = useMemo(() => (finished ? toCsv(finished.tUs, finished.raw) : ""), [finished]);

  function analyzeNow() {
    if (!finished) return;
    setPending({ ...finished, name, muscle, notes });
    router.push("/analyze?from=live");
  }

  // ---- plot data ----
  const signalData = useMemo<uPlot.AlignedData>(() => {
    if (!snap || snap.t.length === 0) return [[], []];
    const d = decimate(snap.t, snap.y, 2500);
    return [d.t, d.y];
  }, [snap]);
  // Symmetric y-range that grows instantly and shrinks slowly, so the trace does not jump around.
  const yHold = useRef(50);
  const yRange = useMemo<[number, number]>(() => {
    let m = 0;
    if (snap) for (let i = 0; i < snap.y.length; i++) m = Math.max(m, Math.abs(snap.y[i]));
    const target = Math.max(20, m * 1.15);
    yHold.current = target > yHold.current ? target : yHold.current * 0.98 + target * 0.02;
    return [-yHold.current, yHold.current];
  }, [snap]);
  const now = snap?.now ?? 0;
  const xRange: [number, number] = [Math.max(0, now - windowS), Math.max(windowS, now)];

  const envData = useMemo<uPlot.AlignedData>(
    () => (snap ? [Array.from(snap.envT), Array.from(snap.env)] : [[], []]),
    [snap],
  );
  const envRange: [number, number] = [Math.max(0, now - 30), Math.max(30, now)];

  const trendData = useMemo<uPlot.AlignedData>(
    () => {
      if (!snap) return [[], [], []];
      const gap = (a: number[]) => a.map((v) => (Number.isFinite(v) ? v : null)) as number[];
      return [snap.trendT.slice(), gap(snap.mnf), gap(snap.mdf)];
    },
    [snap],
  );

  const connected = source !== "none";
  const recording = !!stats?.recording;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Live capture</h1>
          <p>Stream a MyoWare 2.0 sensor from the ESP32 over Bluetooth, filter it in real time, and record sessions.</p>
        </div>
      </div>

      {support && source !== "sim" && (
        <div className="notice">{support} The simulator still works in any browser.</div>
      )}

      <div className="toolbar">
        <div className="group">
          {!connected ? (
            <>
              <button onClick={connectBle} disabled={busy || !!support}>
                {busy ? "Connecting..." : "Connect device"}
              </button>
              <button className="secondary" onClick={startSim}>Run simulator</button>
            </>
          ) : (
            <button className="secondary" onClick={stopSource} disabled={recording}>Disconnect</button>
          )}
        </div>
        <div className="divider" />
        <div className="group">
          {!recording ? (
            <button className="danger" onClick={startRecording} disabled={!connected}>
              <span className="rec-dot" /> Record
            </button>
          ) : (
            <button onClick={finishRecording}>Stop</button>
          )}
          <span className="mono" style={{ minWidth: 48 }}>{clock(recording ? stats?.recordedS ?? 0 : 0)}</span>
        </div>
        <div className="divider" />
        <div className="group">
          <span className="label">Bandpass</span>
          <div className="segmented">
            <button className={bandpass ? "on" : ""} onClick={() => setBandpass(true)}>20-450 Hz</button>
            <button className={!bandpass ? "on" : ""} onClick={() => setBandpass(false)}>Off</button>
          </div>
        </div>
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
        <div className="group">
          <span className="label">Show</span>
          <div className="segmented">
            <button className={!showRaw ? "on" : ""} onClick={() => setShowRaw(false)}>Filtered</button>
            <button className={showRaw ? "on" : ""} onClick={() => setShowRaw(true)}>Raw</button>
          </div>
        </div>
        <div className="group">
          <span className="label">Window</span>
          <div className="segmented">
            {WINDOWS.map((w) => (
              <button key={w} className={windowS === w ? "on" : ""} onClick={() => setWindowS(w)}>{w} s</button>
            ))}
          </div>
        </div>
      </div>

      {error && <p className="error" style={{ marginBottom: 12 }}>{error}</p>}

      <div className="grid">
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2>Signal</h2>
              <span className="label">{showRaw ? "Raw, DC removed" : "Filtered"} · ADC counts</span>
            </div>
            <div className="panel-body">
              <Plot data={signalData} xRange={xRange} yRange={yRange} height={260} live
                series={[{ label: "EMG", color: "#1d1d1f" }]} xLabel="Time (s)" yLabel="Counts" />
            </div>
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2>RMS envelope</h2>
              <span className="label">100 ms window · last 30 s</span>
            </div>
            <div className="panel-body">
              <Plot data={envData} xRange={envRange} height={160} live
                series={[{ label: "RMS", color: "#0066cc", width: 1.5 }]} xLabel="Time (s)" yLabel="RMS" />
            </div>
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2>Frequency trend</h2>
              <span className="label">During contractions · 1 s window{recording ? " · since record start" : ""}</span>
            </div>
            <div className="panel-body">
              <Plot data={trendData} height={180}
                series={[
                  { label: "Mean frequency (MNF)", color: "#1d1d1f", width: 1.25 },
                  { label: "Median frequency (MDF)", color: "#b25000", width: 1.25 },
                ]}
                xLabel="Time (s)" yLabel="Hz" />
            </div>
          </section>
        </div>

        <aside className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2>Status</h2>
              <div className="status">
                <span className={`indicator ${recording ? "rec" : connected ? "on" : ""}`} />
                {recording ? "Recording" : connected ? "Streaming" : "Idle"}
              </div>
            </div>
            <div className="readouts">
              <Readout label="RMS" value={fmt(stats?.rms, 1)} unit="counts" />
              <Readout label="Median freq" value={fmt(stats?.mdf, 1)} unit="Hz" />
              <Readout label="Mean freq" value={fmt(stats?.mnf, 1)} unit="Hz" />
              <Readout label="Sample rate" value={fmt(stats?.rate, 0)} unit="Hz" />
              <Readout label="Lost samples" value={stats ? String(stats.lost) : "--"} />
              <Readout label="Clipping" value={stats ? fmt(stats.clipped * 100, 1) : "--"} unit="%" />
              <div className="readout wide">
                <div className="label">Source</div>
                <div className="small" style={{ marginTop: 4 }}>
                  {info ? `${info.name} · ${info.fs} Hz · ${info.adcBits}-bit` : "Not connected"}
                </div>
              </div>
            </div>
          </section>

          {finished && (
            <section className="panel">
              <div className="panel-head">
                <h2>Recording</h2>
                <span className="mono small">
                  {clock(finished.raw.length / finished.fs)} · {finished.raw.length.toLocaleString()} samples
                </span>
              </div>
              <div className="panel-body stack" style={{ gap: 12 }}>
                <label className="field">
                  <span>Name</span>
                  <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="field">
                  <span>Muscle</span>
                  <select value={muscle} onChange={(e) => setMuscle(e.target.value)}>
                    {MUSCLES.map((m) => <option key={m}>{m}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span>Notes</span>
                  <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
                </label>
                <div className="actions">
                  <button onClick={analyzeNow}>Analyze</button>
                  <button className="secondary" onClick={() => download(`${slug(name)}.csv`, csv)}>Download CSV</button>
                  <button className="secondary" onClick={discard}>Discard</button>
                </div>
                <SaveSession
                  csv={csv} name={name} muscle={muscle} notes={notes} source="live"
                  fs={finished.fs} durationS={finished.raw.length / finished.fs} nSamples={finished.raw.length}
                />
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-head"><h2>Setup</h2></div>
            <div className="panel-body small muted stack" style={{ gap: 8 }}>
              <p>Power the MyoWare from the ESP32&apos;s 3.3 V pin and wire RAW to GPIO 34. Place the electrodes along the muscle belly with the reference on bone.</p>
              <p>Flash <span className="mono">firmware/emg_ble</span>, then press Connect device and choose EMG-ESP32.</p>
              <p>Keep the laptop unplugged from mains while electrodes are attached.</p>
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}

function Readout({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="readout">
      <div className="label">{label}</div>
      <div className="value">
        {value}
        {unit && <span className="unit">{unit}</span>}
      </div>
    </div>
  );
}
