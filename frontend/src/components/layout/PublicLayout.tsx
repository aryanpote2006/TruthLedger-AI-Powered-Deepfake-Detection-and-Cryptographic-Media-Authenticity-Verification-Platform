import React, { useState } from "react";
import { Link, NavLink, Outlet } from "react-router-dom";
import { Menu, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/AuthContext";

const navItems = [
  { to: "/", label: "Home" },
  { to: "/about", label: "About" },
  { to: "/features", label: "Features" },
  { to: "/how-it-works", label: "How It Works" },
  { to: "/security", label: "Security & Privacy" },
  { to: "/contact", label: "Contact" },
];

export function PublicLayout() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);

  const dashboardHref =
    user?.role === "ADMIN"
      ? "/admin"
      : user?.role === "INVESTIGATOR"
        ? "/investigator"
        : user?.role === "RESEARCHER"
          ? "/research"
          : "/dashboard";

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3.5 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="font-bold tracking-tight text-slate-50 leading-none">TruthLedger</div>
              <div className="text-[11px] text-slate-400">Media Authenticity Platform</div>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={({ isActive }) =>
                  isActive ? "text-cyan-400 font-medium" : "text-slate-300 hover:text-white transition-colors"
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="hidden md:flex items-center gap-3">
            {user ? (
              <Button asChild size="sm">
                <Link to={dashboardHref}>Open Console</Link>
              </Button>
            ) : (
              <>
                <Button asChild variant="ghost" size="sm">
                  <Link to="/login">Sign In</Link>
                </Button>
                <Button asChild size="sm">
                  <Link to="/register">Get Started</Link>
                </Button>
              </>
            )}
          </div>

          <button
            type="button"
            aria-label="Toggle menu"
            className="md:hidden rounded-md p-2 text-slate-300 hover:bg-slate-800"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {open && (
          <div className="md:hidden border-t border-slate-800 bg-slate-950 px-4 py-4 space-y-3">
            {navItems.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setOpen(false)}
                className="block py-1.5 text-sm text-slate-300 hover:text-cyan-400"
              >
                {item.label}
              </Link>
            ))}
            <div className="pt-2 flex gap-2">
              {user ? (
                <Button asChild size="sm" className="w-full">
                  <Link to={dashboardHref} onClick={() => setOpen(false)}>
                    Open Console
                  </Link>
                </Button>
              ) : (
                <>
                  <Button asChild variant="outline" size="sm" className="flex-1">
                    <Link to="/login" onClick={() => setOpen(false)}>
                      Sign In
                    </Link>
                  </Button>
                  <Button asChild size="sm" className="flex-1">
                    <Link to="/register" onClick={() => setOpen(false)}>
                      Register
                    </Link>
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-slate-800/80 bg-slate-950 py-8 text-xs text-slate-400">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 flex flex-col sm:flex-row justify-between gap-4">
          <div>
            <span className="font-semibold text-slate-200">TruthLedger</span> — Verify What&apos;s Real. Protect What&apos;s Authentic.
          </div>
          <div>
            AI predictions are probabilistic indicators; SHA-256 and blockchain verify integrity and timestamps, never absolute truth.
          </div>
        </div>
      </footer>
    </div>
  );
}
