"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { supabase, type SessionRow } from "@/lib/supabase";
import { useAuth } from "@/lib/useAuth";
import { clock, signed } from "@/lib/format";
import { StatusText } from "@/components/StatusText";

const COLUMNS = "id,name,muscle,source,duration_s,status,created_at,result->summary";

type Row = Omit<SessionRow, "result"> & { summary: NonNullable<SessionRow["result"]>["summary"] | null };

export default function SessionsPage() {
  const router = useRouter();
  const { enabled, user, ready } = useAuth();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const sb = supabase();
    if (!sb || !user) return;
    let stop = false;
    const load = async () => {
      const { data, error } = await sb.from("sessions").select(COLUMNS).order("created_at", { ascending: false }).limit(200);
      if (stop) return;
      if (error) setError(error.message);
      else setRows(data as unknown as Row[]);
    };
    load();
    const id = setInterval(load, 5000); // pick up worker results
    return () => { stop = true; clearInterval(id); };
  }, [user]);

  if (!enabled) return <Empty text="Saved sessions need Supabase. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY and rebuild." />;
  if (!ready) return null;
  if (!user) return <Empty text={<><Link href="/login">Sign in</Link> to see saved sessions.</>} />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Sessions</h1>
          <p>Recordings saved to Supabase. The Fly.io worker analyzes each one after upload.</p>
        </div>
        <Link className="button" href="/" style={{ textDecoration: "none" }}>New recording</Link>
      </div>
      {error && <p className="error">{error}</p>}
      <section className="panel">
        {rows && rows.length === 0 ? (
          <div className="panel-body muted">No sessions yet. Record one on the Live page or upload a file on Analyze file.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th><th>Muscle</th><th>Source</th><th>Recorded</th>
                <th className="num">Duration</th><th className="num">Reps</th>
                <th className="num">MDF change</th><th>Fatigue</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {(rows ?? []).map((r) => (
                <tr key={r.id} className="clickable" onClick={() => router.push(`/sessions/${r.id}`)}>
                  <td>{r.name}</td>
                  <td className="muted">{r.muscle ?? "--"}</td>
                  <td className="muted">{r.source === "live" ? "Live" : "Upload"}</td>
                  <td className="muted mono small">{new Date(r.created_at).toLocaleString()}</td>
                  <td className="num">{r.duration_s ? clock(r.duration_s) : "--"}</td>
                  <td className="num">{r.summary?.n_reps ?? "--"}</td>
                  <td className="num">{r.summary ? `${signed(r.summary.rep_mdf_change_pct, 1)} %` : "--"}</td>
                  <td>{r.summary ? (r.summary.fatigue_detected ? <span className="flag yes">Yes</span> : <span className="muted">No</span>) : "--"}</td>
                  <td><StatusText status={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

function Empty({ text }: { text: React.ReactNode }) {
  return (
    <>
      <div className="page-head"><div><h1>Sessions</h1></div></div>
      <section className="panel"><div className="panel-body muted">{text}</div></section>
    </>
  );
}
