import type { SessionRow } from "@/lib/supabase";

export function StatusText({ status }: { status: SessionRow["status"] }) {
  const color = status === "done" ? "var(--ok)" : status === "failed" ? "var(--bad)" : "var(--muted)";
  const label = { queued: "Queued", processing: "Processing", done: "Analyzed", failed: "Failed" }[status];
  return <span className="small" style={{ color }}>{label}</span>;
}
