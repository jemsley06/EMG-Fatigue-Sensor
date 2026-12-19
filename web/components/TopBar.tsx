"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/useAuth";
import { supabase } from "@/lib/supabase";

const LINKS = [
  { href: "/", label: "Live" },
  { href: "/analyze", label: "Analyze file" },
  { href: "/sessions", label: "Sessions" },
];

export function TopBar() {
  const path = usePathname();
  const { enabled, user } = useAuth();
  return (
    <header className="topbar">
      <Link href="/" className="wordmark">EMG Fatigue Monitor</Link>
      <nav className="nav">
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href}
            className={(l.href === "/" ? path === "/" : path.startsWith(l.href)) ? "active" : ""}>
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="spacer" />
      {enabled && (
        <div className="account">
          {user ? (
            <>
              <span>{user.email}</span>
              <button className="link" onClick={() => supabase()?.auth.signOut()}>Sign out</button>
            </>
          ) : (
            <Link href="/login">Sign in</Link>
          )}
        </div>
      )}
    </header>
  );
}
