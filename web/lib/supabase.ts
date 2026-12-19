"use client";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AnalysisResult } from "./analysis";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

let client: SupabaseClient | null = null;

// null when the app is built without Supabase settings: everything except cloud save still works.
export function supabase(): SupabaseClient | null {
  if (!url || !key) return null;
  if (!client) client = createClient(url, key);
  return client;
}

export const BUCKET = "recordings";

export type SessionRow = {
  id: string;
  name: string;
  muscle: string | null;
  notes: string | null;
  source: "live" | "upload";
  storage_path: string;
  sample_rate_hz: number | null;
  duration_s: number | null;
  n_samples: number | null;
  status: "queued" | "processing" | "done" | "failed";
  result: AnalysisResult | null;
  error: string | null;
  created_at: string;
  processed_at: string | null;
};

export async function saveSession(opts: {
  name: string;
  muscle: string;
  notes?: string;
  source: "live" | "upload";
  csv: string;
  fs: number;
  durationS: number;
  nSamples: number;
}): Promise<string> {
  const sb = supabase();
  if (!sb) throw new Error("Cloud storage is not configured.");
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) throw new Error("Sign in to save sessions.");
  const id = crypto.randomUUID();
  const path = `${auth.user.id}/${id}.csv`;
  const up = await sb.storage.from(BUCKET).upload(path, new Blob([opts.csv], { type: "text/csv" }), {
    contentType: "text/csv",
  });
  if (up.error) throw new Error(`Upload failed: ${up.error.message}`);
  const ins = await sb.from("sessions").insert({
    id,
    name: opts.name,
    muscle: opts.muscle || null,
    notes: opts.notes || null,
    source: opts.source,
    storage_path: path,
    sample_rate_hz: opts.fs,
    duration_s: opts.durationS,
    n_samples: opts.nSamples,
  });
  if (ins.error) {
    await sb.storage.from(BUCKET).remove([path]);
    throw new Error(`Saving session failed: ${ins.error.message}`);
  }
  return id;
}
