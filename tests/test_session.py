import numpy as np
import pytest

from emg.session import analyze, detect_reps, filter_emg, moving_rms, parse_csv

FS = 2000.0


def synthetic_session(n_reps=8, rep_s=2.0, rest_s=1.5, f_start=120.0, f_end=80.0, seed=0):
    """ADC-count recording: bursts of band-limited noise whose centre frequency drops rep by rep."""
    rng = np.random.default_rng(seed)
    from scipy import signal
    parts = []
    for i in range(n_reps):
        parts.append(rng.normal(0, 3, int(rest_s * FS)))
        fc = f_start + (f_end - f_start) * i / max(1, n_reps - 1)
        sos = signal.butter(2, [fc * 0.6, fc * 1.6], btype="band", fs=FS, output="sos")
        parts.append(signal.sosfilt(sos, rng.normal(0, 400, int(rep_s * FS))))
    parts.append(rng.normal(0, 3, int(rest_s * FS)))
    x = np.concatenate(parts) + 2048 + 30 * np.sin(2 * np.pi * 60 * np.arange(sum(map(len, parts))) / FS)
    x = np.clip(np.round(x), 0, 4095)
    t_us = (np.arange(len(x)) * 1e6 / FS).astype(np.int64)
    return t_us, x


def to_csv(t_us, x):
    return "t_us,raw\n" + "\n".join(f"{t},{int(v)}" for t, v in zip(t_us, x))


def test_parse_t_us_format():
    t_us, x = synthetic_session(n_reps=1)
    rec = parse_csv(to_csv(t_us, x).encode())
    assert rec.fs == pytest.approx(FS, rel=1e-6)
    assert rec.t[0] == 0 and len(rec.x) == len(x)


def test_parse_single_column_needs_fs():
    with pytest.raises(ValueError):
        parse_csv("1\n2\n3\n")
    rec = parse_csv("1\n2\n3\n4\n", fs=1000)
    assert rec.fs == 1000 and rec.t[-1] == pytest.approx(0.003)


def test_parse_seconds_column():
    rec = parse_csv("time,emg\n0,1\n0.001,2\n0.002,3\n0.003,2\n")
    assert rec.fs == pytest.approx(1000)


def test_filter_removes_dc_and_mains():
    t = np.arange(int(4 * FS)) / FS
    x = 2000 + 50 * np.sin(2 * np.pi * 60 * t) + 10 * np.sin(2 * np.pi * 150 * t)
    y = filter_emg(x, FS)
    mid = slice(int(FS), int(3 * FS))
    assert abs(y[mid].mean()) < 0.5
    assert np.sqrt(np.mean(y[mid] ** 2)) == pytest.approx(10 / np.sqrt(2), rel=0.15)


def test_detect_reps_counts_bursts():
    t_us, x = synthetic_session(n_reps=6)
    y = filter_emg(x, FS)
    reps = detect_reps(moving_rms(y, FS, 0.1), FS)
    assert len(reps) == 6


def test_analyze_detects_frequency_drop():
    t_us, x = synthetic_session()
    res = analyze(parse_csv(to_csv(t_us, x)))
    s = res["summary"]
    assert s["n_reps"] == 8
    assert s["rep_mdf_slope_hz_per_rep"] < 0
    assert s["rep_mdf_change_pct"] < -10
    assert s["fatigue_detected"] is True
    assert len(res["spectral"]["t"]) == len(res["spectral"]["mdf"])
    import json
    json.dumps(res)   # must be serialisable for jsonb


def test_analyze_rest_only_has_no_reps():
    rng = np.random.default_rng(3)
    x = np.round(2048 + rng.normal(0, 3, int(10 * FS)))
    t_us = (np.arange(len(x)) * 1e6 / FS).astype(np.int64)
    res = analyze(parse_csv(to_csv(t_us, x)))
    assert res["summary"]["n_reps"] == 0
    assert res["summary"]["fatigue_detected"] is False


def test_detect_reps_keeps_weaker_reps_next_to_strong_ones():
    """Real recordings mix light and hard flexes; a few hard ones must not hide the light ones."""
    rng = np.random.default_rng(5)
    from scipy import signal
    sos = signal.butter(2, [60, 180], btype="band", fs=FS, output="sos")
    parts = []
    for amp in [90, 90, 90, 90, 90, 90, 450, 450]:
        parts.append(rng.normal(0, 3, int(1.5 * FS)))
        parts.append(signal.sosfilt(sos, rng.normal(0, amp, int(0.7 * FS))))
    parts.append(rng.normal(0, 3, int(1.5 * FS)))
    x = np.concatenate(parts) + 2048
    y = filter_emg(x, FS)
    assert len(detect_reps(moving_rms(y, FS, 0.1), FS)) == 8
