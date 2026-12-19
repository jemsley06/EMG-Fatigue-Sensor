"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Results } from "@/components/Results";
import { StatusText } from "@/components/StatusText";
import { BUCKET, supabase, type SessionRow } from "@/lib/supabase";
import { useAuth } from "@/lib/useAuth";
import { filterSignal } from "@/lib/analysis";
import { download, parseCsv } from "@/lib/csv";
import { slug } from "@/lib/format";

type Signal = { t: Float64Array; filtered: Float64Array; raw: Float64Array };

export default function SessionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user, ready } = useAuth();
  const [row, setRow] = useState<SessionRow | null>(null);
  const [csv, setCsv] = useState<string | null>(null);
  const [signal, setSignal] = useState<Signal | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Load the row, polling until the worker finishes.
  useEffect(() => {
    const sb = supabase();
    if (!sb || !user) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const { data, error } = await sb.from("sessions").select("*").eq("id", id).single();
      if (stop) return;
      if (error) return setError(error.message);
      setRow(data as SessionRow);
      if (data.status === "queued" || data.status === "processing") timer = setTimeout(load, 2000);
    };
    load();
    return () => { stop = true; clearTimeout(timer); };
  }, [id, user]);

  // Fetch the raw CSV once for the signal plot and downloads.
  useEffect(() => {
    const sb = supabase();
    if (!sb || !row || csv !== null) return;
    sb.storage.from(BUCKET).download(row.storage_path).then(async ({ data, error }) => {
      if (error || !data) return setError(`Could not load the recording: ${error?.message}`);
      const text = await data.text();
      setCsv(text);
    });
  }, [row, csv]);

  useEffect(() => {
    if (!csv || !row) return;
    try {
      const rec = parseCsv(csv, row.sample_rate_hz ?? undefined);
      const notch = row.result?.params.notch_hz ?? 60;
      setSignal({ t: rec.t, raw: rec.x, filtered: filterSignal(rec, notch) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [csv, row]);

  async function reprocess() {
    const sb = supabase();
    if (!sb) return;
    const { error } = await sb.rpc("requeue_session", { p_session: id });
    if (error) return setError(error.message);
    setRow((r) => (r ? { ...r, status: "queued" } : r));
    router.refresh();
    setTimeout(() => window.location.reload(), 300);
  }

  async function remove() {
    const sb = supabase();
    if (!sb || !row) return;
    if (!window.confirm(`Delete "${row.name}"? This removes the recording and its analysis.`)) return;
    await sb.storage.from(BUCKET).remove([row.storage_path]);
    const { error } = await sb.from("sessions").delete().eq("id", id);
    if (error) return setError(error.message);
    router.push("/sessions");
  }

  if (!ready) return null;
  if (!user) return <p className="muted"><Link href="/login">Sign in</Link> to view this session.</p>;
  if (error && !row) return <p className="error">{error}</p>;
  if (!row) return <p className="muted">Loading...</p>;

  const base = slug(row.name);
  return (
    <>
      <div className="page-head">
        <div>
          <p className="small"><Link href="/sessions">Sessions</Link></p>
          <h1 style={{ marginTop: 4 }}>{row.name}</h1>
          <p>
            {row.muscle ?? "Unspecified muscle"} · {row.source === "live" ? "Live recording" : "Uploaded file"} ·{" "}
            {new Date(row.created_at).toLocaleString()} · <StatusText status={row.status} />
          </p>
          {row.notes && <p style={{ marginTop: 6, color: "var(--ink)" }}>{row.notes}</p>}
        </div>
        <div className="actions">
          <button className="secondary" disabled={!csv} onClick={() => csv && download(`${base}.csv`, csv)}>Download raw CSV</button>
          <button className="secondary" onClick={reprocess} disabled={row.status === "queued" || row.status === "processing"}>Reprocess</button>
          <button className="secondary" onClick={remove}>Delete</button>
        </div>
      </div>
      {error && <p className="error" style={{ marginBottom: 12 }}>{error}</p>}
      {row.status === "failed" && <div className="notice">Server analysis failed: {row.error}</div>}
      {(row.status === "queued" || row.status === "processing") && (
        <div className="notice">The server is analyzing this recording. This page updates when it finishes.</div>
      )}
      {row.result && <Results result={row.result} signal={signal} baseName={base} />}
    </>
  );
}
