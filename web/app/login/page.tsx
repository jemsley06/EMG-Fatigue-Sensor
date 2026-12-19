"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

export default function LoginPage() {
  const router = useRouter();
  const sb = supabase();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!sb) {
    return <p className="muted">Sign-in is unavailable: this build has no Supabase settings.</p>;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMsg(null);
    setBusy(true);
    const res = mode === "in"
      ? await sb!.auth.signInWithPassword({ email, password })
      : await sb!.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + "/sessions" } });
    setBusy(false);
    if (res.error) return setError(res.error.message);
    if (mode === "up" && !res.data.session) return setMsg("Check your email to confirm the account, then sign in.");
    router.push("/sessions");
  }

  return (
    <div style={{ maxWidth: 380, margin: "48px auto" }}>
      <section className="panel">
        <div className="panel-head">
          <h2>{mode === "in" ? "Sign in" : "Create account"}</h2>
          <div className="segmented">
            <button className={mode === "in" ? "on" : ""} onClick={() => setMode("in")}>Sign in</button>
            <button className={mode === "up" ? "on" : ""} onClick={() => setMode("up")}>Create</button>
          </div>
        </div>
        <form className="panel-body stack" style={{ gap: 12 }} onSubmit={submit}>
          <label className="field"><span>Email</span>
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="field"><span>Password</span>
            <input type="password" required minLength={6} autoComplete={mode === "in" ? "current-password" : "new-password"}
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div><button type="submit" disabled={busy}>{busy ? "Working..." : mode === "in" ? "Sign in" : "Create account"}</button></div>
          {error && <p className="error">{error}</p>}
          {msg && <p className="small">{msg}</p>}
        </form>
      </section>
    </div>
  );
}
