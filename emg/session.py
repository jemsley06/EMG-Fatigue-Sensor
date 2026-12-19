"""Whole-session analysis for recordings from the web app (MyoWare + ESP32 over BLE).

Produces the JSON-serialisable result stored in Supabase `sessions.result`. The browser computes
the same structure for instant feedback (web/lib/analysis.ts); keep the two in step.

Pipeline:
  1. bandpass 20-450 Hz (zero-phase Butterworth) and optional mains notch
  2. RMS envelope (100 ms window)
  3. sliding Hann-window FFT (1 s window, 0.5 s step) -> MNF / MDF / RMS track
  4. rep segmentation on the smoothed envelope with hysteresis thresholds
  5. per-rep Welch PSD -> MNF / MDF; linear trends across reps and across time
"""
import io
from dataclasses import dataclass

import numpy as np
from scipy import signal

from .metrics import BAND, mdf, mnf

RESULT_VERSION = 1
ADC_MAX = 4095

PARAMS = {
    "band_hz": list(BAND),
    "notch_hz": 60.0,
    "rms_window_s": 0.1,
    "spectral_window_s": 1.0,
    "spectral_step_s": 0.5,
    "envelope_rate_hz": 50.0,
    "rep_smooth_s": 0.25,
    "rep_on_frac": 0.30,
    "rep_off_frac": 0.15,
    "rep_min_s": 0.4,
    "rep_merge_gap_s": 0.3,
}


@dataclass
class Recording:
    t: np.ndarray    # seconds from start
    x: np.ndarray    # raw ADC counts (or volts for other sources)
    fs: float


def parse_csv(data, fs=None):
    """Parse a recording CSV (bytes or str).

    Accepted layouts:
      - `t_us,raw`       microsecond timestamps + ADC counts (firmware / web app format)
      - `t,<anything>`   or any 2+ column file whose first column is time in seconds
      - single column    values only; `fs` is required
    """
    text = data.decode("utf-8", errors="replace") if isinstance(data, (bytes, bytearray)) else data
    lines = [ln for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    if not lines:
        raise ValueError("empty file")
    first = [c.strip().lower() for c in lines[0].split(",")]
    has_header = any(_not_number(c) for c in first)
    body = lines[1:] if has_header else lines
    arr = np.loadtxt(io.StringIO("\n".join(body)), delimiter=",", ndmin=2)
    if arr.size == 0:
        raise ValueError("no samples")
    if arr.shape[1] == 1:
        if not fs:
            raise ValueError("single-column file: sample rate is required")
        x = arr[:, 0]
        return Recording(t=np.arange(len(x)) / fs, x=x, fs=float(fs))
    t = arr[:, 0].astype(float)
    x = arr[:, 1].astype(float)
    if has_header and first[0] in ("t_us", "time_us", "us"):
        t = t / 1e6
    elif has_header and first[0] in ("t_ms", "time_ms", "ms"):
        t = t / 1e3
    t = t - t[0]
    dt = np.diff(t)
    if np.any(dt <= 0):
        keep = np.concatenate([[True], dt > 0])
        t, x = t[keep], x[keep]
        dt = np.diff(t)
    est = 1.0 / np.median(dt)
    return Recording(t=t, x=x, fs=float(fs or est))


def _not_number(s):
    try:
        float(s)
        return False
    except ValueError:
        return True


def filter_emg(x, fs, notch_hz=PARAMS["notch_hz"], band=BAND):
    """Zero-phase bandpass (+ notch). The upper edge is clamped below Nyquist for low-rate files."""
    x = np.asarray(x, dtype=float)
    x = x - np.mean(x)
    high = min(band[1], 0.45 * fs)
    sos = signal.butter(4, [band[0], high], btype="band", fs=fs, output="sos")
    y = signal.sosfiltfilt(sos, x)
    if notch_hz and notch_hz < fs / 2:
        b, a = signal.iirnotch(notch_hz, 30.0, fs=fs)
        y = signal.filtfilt(b, a, y)
    return y


def moving_rms(y, fs, win_s):
    n = max(1, int(round(win_s * fs)))
    kernel = np.ones(n) / n
    return np.sqrt(np.convolve(y * y, kernel, mode="same"))


def _band_psd(psd, f, fs):
    high = min(BAND[1], 0.45 * fs)
    m = (f >= BAND[0]) & (f <= high)
    return psd[m], f[m]


def spectral_track(y, fs, win_s, step_s):
    n_win = int(round(win_s * fs))
    n_step = max(1, int(round(step_s * fs)))
    if len(y) < n_win:
        return np.array([]), np.array([]), np.array([]), np.array([])
    starts = np.arange(0, len(y) - n_win + 1, n_step)
    w = signal.windows.hann(n_win, sym=False)
    frames = np.stack([y[s:s + n_win] for s in starts], axis=1) * w[:, None]
    power = np.abs(np.fft.rfft(frames, axis=0)) ** 2
    f = np.fft.rfftfreq(n_win, d=1.0 / fs)
    p, fb = _band_psd(power, f, fs)
    rms = np.sqrt(np.mean(np.stack([y[s:s + n_win] for s in starts], axis=1) ** 2, axis=0))
    t = (starts + n_win / 2) / fs
    return t, mnf(p, fb), mdf(p, fb), rms


def detect_reps(env, fs, p=PARAMS):
    """Contractions as (start, end) sample indices, using hysteresis on a smoothed RMS envelope."""
    n = max(1, int(round(p["rep_smooth_s"] * fs)))
    smooth = np.convolve(env, np.ones(n) / n, mode="same")
    lo, hi = np.percentile(smooth, 10), np.percentile(smooth, 99)
    if hi <= lo * 1.5:          # no clear activity above baseline
        return []
    on = lo + p["rep_on_frac"] * (hi - lo)
    off = lo + p["rep_off_frac"] * (hi - lo)
    segs, active, start = [], False, 0
    for i, v in enumerate(smooth):
        if not active and v >= on:
            active, start = True, i
        elif active and v < off:
            active = False
            segs.append([start, i])
    if active:
        segs.append([start, len(smooth)])
    merged = []
    gap = int(p["rep_merge_gap_s"] * fs)
    for s, e in segs:
        if merged and s - merged[-1][1] < gap:
            merged[-1][1] = e
        else:
            merged.append([s, e])
    min_len = int(p["rep_min_s"] * fs)
    return [(s, e) for s, e in merged if e - s >= min_len]


def rep_spectrum(seg, fs):
    nper = min(len(seg), 1 << int(np.floor(np.log2(max(8, 0.25 * fs)))))
    f, pxx = signal.welch(seg, fs=fs, window="hann", nperseg=nper, noverlap=nper // 2)
    p, fb = _band_psd(pxx, f, fs)
    return float(mnf(p, fb)), float(mdf(p, fb))


def _slope(x, y):
    x, y = np.asarray(x, float), np.asarray(y, float)
    ok = np.isfinite(x) & np.isfinite(y)
    if ok.sum() < 3:
        return None
    return float(np.polyfit(x[ok], y[ok], 1)[0])


def _clean(a, digits=4):
    return [None if not np.isfinite(v) else round(float(v), digits) for v in np.asarray(a, float)]


def analyze(rec, notch_hz=PARAMS["notch_hz"]):
    """Full session analysis -> dict (JSON-serialisable)."""
    p = dict(PARAMS, notch_hz=notch_hz)
    fs, x = rec.fs, rec.x
    if len(x) < int(fs):
        raise ValueError("recording shorter than 1 s")
    dt = np.diff(rec.t)
    gap_frac = float(np.mean(dt > 2 * np.median(dt))) if len(dt) else 0.0
    is_adc = x.min() >= 0 and x.max() <= ADC_MAX and np.allclose(x, np.round(x))
    clipped = float(np.mean((x <= 0) | (x >= ADC_MAX))) if is_adc else 0.0

    y = filter_emg(x, fs, notch_hz)
    env = moving_rms(y, fs, p["rms_window_s"])

    step = max(1, int(round(fs / p["envelope_rate_hz"])))
    env_t = np.arange(0, len(env), step) / fs

    st, smnf, smdf, srms = spectral_track(y, fs, p["spectral_window_s"], p["spectral_step_s"])

    reps = []
    for i, (s, e) in enumerate(detect_reps(env, fs, p), start=1):
        rm, rd = rep_spectrum(y[s:e], fs)
        seg_env = env[s:e]
        reps.append({
            "index": i,
            "start_s": round(s / fs, 3),
            "end_s": round(e / fs, 3),
            "duration_s": round((e - s) / fs, 3),
            "peak_rms": round(float(seg_env.max()), 3),
            "mean_rms": round(float(np.sqrt(np.mean(y[s:e] ** 2))), 3),
            "mnf": round(rm, 2),
            "mdf": round(rd, 2),
        })

    rep_idx = [r["index"] for r in reps]
    rep_mdf_slope = _slope(rep_idx, [r["mdf"] for r in reps])
    rep_mnf_slope = _slope(rep_idx, [r["mnf"] for r in reps])
    change_pct = None
    if rep_mdf_slope is not None and len(reps) >= 3:
        fit = np.polyfit(rep_idx, [r["mdf"] for r in reps], 1)
        first, last = np.polyval(fit, rep_idx[0]), np.polyval(fit, rep_idx[-1])
        change_pct = round(float((last - first) / first * 100), 2) if first > 0 else None

    # During reps only when there are reps, so rest periods do not dilute the time trend.
    active = np.zeros(len(st), bool)
    for r in reps:
        active |= (st >= r["start_s"]) & (st <= r["end_s"])
    use = active if active.sum() >= 3 else np.ones(len(st), bool)

    summary = {
        "n_reps": len(reps),
        "mean_rms": round(float(np.sqrt(np.mean(y ** 2))), 3),
        "mnf_mean": _round(np.nanmean(smnf[use]) if use.any() else np.nan),
        "mdf_mean": _round(np.nanmean(smdf[use]) if use.any() else np.nan),
        "mnf_slope_hz_per_min": _round(_slope(st[use] / 60, smnf[use])),
        "mdf_slope_hz_per_min": _round(_slope(st[use] / 60, smdf[use])),
        "rep_mnf_slope_hz_per_rep": _round(rep_mnf_slope),
        "rep_mdf_slope_hz_per_rep": _round(rep_mdf_slope),
        "rep_mdf_change_pct": change_pct,
    }
    summary["fatigue_detected"] = bool(change_pct is not None and change_pct <= -10.0)

    return {
        "version": RESULT_VERSION,
        "engine": "python",
        "fs": round(fs, 3),
        "duration_s": round(float(rec.t[-1]), 3),
        "n_samples": int(len(x)),
        "quality": {"clipped_frac": round(clipped, 5), "gap_frac": round(gap_frac, 5),
                    "dc_mean": round(float(np.mean(x)), 3)},
        "params": p,
        "envelope": {"t": _clean(env_t, 3), "rms": _clean(env[::step], 3)},
        "spectral": {"t": _clean(st, 3), "mnf": _clean(smnf, 2), "mdf": _clean(smdf, 2),
                     "rms": _clean(srms, 3)},
        "reps": reps,
        "summary": summary,
    }


def _round(v, digits=3):
    if v is None or not np.isfinite(v):
        return None
    return round(float(v), digits)
