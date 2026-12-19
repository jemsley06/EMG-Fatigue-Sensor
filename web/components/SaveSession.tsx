"use client";
import Link from "next/link";
import { useState } from "react";
import { saveSession } from "@/lib/supabase";
import { useAuth } from "@/lib/useAuth";

type Props = {
  csv: string;
  name: string;
  muscle: string;
  notes: string;
  source: "live" | "upload";
  fs: number;
  durationS: number;
  nSamples: number;
};

export function SaveSession(p: Props) {
  const { enabled, user, ready } = useAuth();
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!enabled) {
    return <p className="small muted">Cloud save is off: this build has no Supabase settings.</p>;
  }
  if (!ready) return null;
  if (!user) {
    return (
      <p className="small muted">
        <Link href="/login">Sign in</Link> to save this session and run the server analysis.
      </p>
    );
  }
  if (state === "saved" && id) {
    return (
      <p className="small">
        Saved. Server analysis is queued. <Link href={`/sessions/${id}`}>Open session</Link>
      </p>
    );
  }
  async function save() {
    setError(null);
    setState("saving");
    try {
      const newId = await saveSession({
        name: p.name.trim() || "Untitled session",
        muscle: p.muscle,
        notes: p.notes,
        source: p.source,
        csv: p.csv,
        fs: p.fs,
        durationS: p.durationS,
        nSamples: p.nSamples,
      });
      setId(newId);
      setState("saved");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState("idle");
    }
  }
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div>
        <button className="secondary" onClick={save} disabled={state === "saving" || !p.csv}>
          {state === "saving" ? "Saving..." : "Save to cloud"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
