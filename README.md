# EMG Fatigue Sensor

Live surface-EMG capture and muscle-fatigue analysis for a MyoWare 2.0 sensor on an ESP32.

```
MyoWare 2.0 ──RAW──▶ ESP32 (2 kHz ADC) ──BLE──▶ Browser (Next.js)
                                                  │  live filter, RMS, MNF/MDF, record, CSV
                                                  ▼
                                       Supabase Storage + Postgres ◀── Fly.io worker (Python)
                                       sessions / jobs (job queue)      filter, reps, spectral fatigue
```

| Part | Path | What it does |
|---|---|---|
| Firmware | `firmware/emg_ble/` | Samples MyoWare RAW at 2 kHz and streams packed samples over Bluetooth LE |
| Web app | `web/` | Web Bluetooth live plot with real-time bandpass/notch filtering, RMS envelope and median-frequency trend; recording, CSV export; upload and analyze raw files; saved sessions |
| Worker | `worker/` | Dockerized Python service on Fly.io that claims jobs from the Supabase Postgres queue (`FOR UPDATE SKIP LOCKED`), analyzes the recording, and writes results back |
| Analysis library | `emg/` | Filtering, spectral metrics (MNF/MDF), session analysis (`emg/session.py`), plus the TVAR research code |
| Database | `supabase/migrations/` | Tables, row-level security, job queue functions and the storage bucket |

Deployment steps are in [docs/DEPLOY.md](docs/DEPLOY.md).

## Analysis

1. 4th-order Butterworth bandpass 20-450 Hz (zero-phase offline, causal live) and a 60/50 Hz notch.
2. 100 ms moving RMS envelope.
3. Reps: hysteresis thresholds at 30% / 15% of the envelope's baseline-to-peak range, minimum 0.4 s, gaps under 0.3 s merged.
4. Mean and median frequency over 20-450 Hz: per 1 s Hann window (0.5 s step) and per rep (Welch PSD).
5. Fatigue: linear fit of per-rep median frequency; a fitted drop of 10% or more from the first rep to the last is flagged.

The browser (`web/lib/analysis.ts`) and the worker (`emg/session.py`) implement the same pipeline; on the same file their summaries agree within 0.1%.

## Recording format

`t_us,raw`: device timestamp in microseconds and the 12-bit ADC value. The serial logger
(`firmware/emg_logger`, `tools/capture.py`) and the web app both write it, and `emg.io.load_myoware`
reads it. The analyzer also accepts a seconds time column plus a value column, or a single value column with a sample rate.

## Local development

```bash
# Python library, worker and tests
pip install -r requirements.txt -r worker/requirements.txt
pytest

# Web app (simulator works without hardware)
cd web && npm install && npm run dev      # http://localhost:3000
npm test                                  # DSP / analysis tests
```

Web Bluetooth needs Chrome or Edge on desktop or Android, served over HTTPS or localhost. Safari and Firefox do not support it; the simulator and file analysis still work there.
