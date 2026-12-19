"""EMG analysis worker: drains the Supabase Postgres job queue and writes results back.

    DATABASE_URL=postgresql://... SUPABASE_URL=https://xyz.supabase.co \
    SUPABASE_SERVICE_ROLE_KEY=... python -m worker.main

Runs on Fly.io as a Docker container. A tiny HTTP server on $PORT (default 8080) answers health
checks with queue stats.
"""
import json
import logging
import os
import signal
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from emg.session import analyze, parse_csv

log = logging.getLogger("worker")
POLL_S = float(os.environ.get("POLL_INTERVAL_S", "2"))
MAX_ATTEMPTS = int(os.environ.get("MAX_ATTEMPTS", "3"))
STALE_MIN = int(os.environ.get("STALE_JOB_MINUTES", "10"))
BUCKET = os.environ.get("STORAGE_BUCKET", "recordings")

state = {"processed": 0, "failed": 0, "last_poll": None, "started": time.time()}
stop = threading.Event()


def download(storage_path):
    url = f"{os.environ['SUPABASE_URL'].rstrip('/')}/storage/v1/object/{BUCKET}/{storage_path}"
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    r = httpx.get(url, headers={"Authorization": f"Bearer {key}", "apikey": key}, timeout=60)
    r.raise_for_status()
    return r.content


def requeue_stale(conn):
    """Jobs left 'running' by a crashed worker go back to the queue."""
    conn.execute(
        "update jobs set status = 'queued' where status = 'running' "
        "and started_at < now() - make_interval(mins => %s)", (STALE_MIN,))


def process_one(conn):
    """Claim and process one job. Returns False when the queue is empty."""
    with conn.transaction():
        job = conn.execute("select * from claim_job()").fetchone()
    if not job:
        return False
    sid = job["session_id"]
    log.info("job %s session %s attempt %s", job["id"], sid, job["attempts"])
    conn.execute("update sessions set status = 'processing' where id = %s", (sid,))
    try:
        sess = conn.execute("select storage_path, sample_rate_hz from sessions where id = %s",
                            (sid,)).fetchone()
        if sess is None:
            raise ValueError("session deleted")
        rec = parse_csv(download(sess["storage_path"]), fs=sess["sample_rate_hz"])
        result = analyze(rec)
        with conn.transaction():
            conn.execute(
                "update sessions set status = 'done', result = %s, error = null, processed_at = now(), "
                "sample_rate_hz = %s, duration_s = %s, n_samples = %s where id = %s",
                (Jsonb(result), result["fs"], result["duration_s"], result["n_samples"], sid))
            conn.execute("update jobs set status = 'done', finished_at = now(), error = null "
                         "where id = %s", (job["id"],))
        state["processed"] += 1
        log.info("session %s done: %s reps", sid, result["summary"]["n_reps"])
    except Exception as e:  # noqa: BLE001 - any failure is recorded on the job
        msg = f"{type(e).__name__}: {e}"[:1000]
        retry = job["attempts"] < MAX_ATTEMPTS and not isinstance(e, ValueError)
        with conn.transaction():
            conn.execute("update jobs set status = %s, error = %s, finished_at = now() where id = %s",
                         ("queued" if retry else "failed", msg, job["id"]))
            conn.execute("update sessions set status = %s, error = %s where id = %s",
                         ("queued" if retry else "failed", msg, sid))
        state["failed"] += 1
        log.exception("session %s failed (retry=%s)", sid, retry)
    return True


def run():
    while not stop.is_set():
        try:
            with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True, row_factory=dict_row,
                                 prepare_threshold=None) as conn:
                log.info("connected to database")
                last_stale = 0.0
                while not stop.is_set():
                    if time.time() - last_stale > 60:
                        requeue_stale(conn)
                        last_stale = time.time()
                    state["last_poll"] = time.time()
                    if not process_one(conn):
                        stop.wait(POLL_S)
        except psycopg.OperationalError:
            log.exception("database connection lost; retrying in 5 s")
            stop.wait(5)


class Health(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        last = state["last_poll"]
        healthy = last is not None and time.time() - last < max(30, 10 * POLL_S)
        body = json.dumps({**state, "healthy": healthy}).encode()
        self.send_response(200 if healthy else 503)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    srv = ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), Health)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    run()
    srv.shutdown()


if __name__ == "__main__":
    main()
