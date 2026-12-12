import React, { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  totpCode: z.string().optional(),
  recoveryCode: z.string().optional(),
});

export function LoginPage() {
  const { login, user } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [needs2fa, setNeeds2fa] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { isSubmitting },
  } = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });

  useEffect(() => {
    const verifyToken = params.get("verifyToken");
    if (verifyToken) {
      api
        .post("/auth/verify-email", { token: verifyToken })
        .then(() => setVerifyMsg("Email verified! You can sign in now."))
        .catch(() => setErr("Email verification token invalid or expired."));
    }
  }, [params]);

  useEffect(() => {
    if (user) {
      navigate(
        user.role === "ADMIN"
          ? "/admin"
          : user.role === "INVESTIGATOR"
            ? "/investigator"
            : user.role === "RESEARCHER"
              ? "/research"
              : "/dashboard",
        { replace: true }
      );
    }
  }, [user, navigate]);

  const onSubmit = async (values: z.infer<typeof loginSchema>) => {
    setErr(null);
    try {
      const res = await login(values);
      if (res.requiresTwoFactor) {
        setNeeds2fa(true);
      }
    } catch (e: unknown) {
      const msg =
        (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Login failed";
      setErr(msg);
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-14">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2 text-cyan-400 mb-1">
            <ShieldCheck className="h-5 w-5" />
            <span className="text-xs font-semibold uppercase tracking-wider">TruthLedger Auth</span>
          </div>
          <CardTitle>Sign In</CardTitle>
          <CardDescription>Access your forensic media verification workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          {verifyMsg && (
            <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">
              {verifyMsg}
            </div>
          )}
          {err && (
            <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
              {err}
            </div>
          )}
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div>
              <label className="text-xs text-slate-300">Email</label>
              <Input {...register("email")} type="email" placeholder="analyst@truthledger.local" />
            </div>
            <div>
              <label className="text-xs text-slate-300">Password</label>
              <Input {...register("password")} type="password" placeholder="••••••••" />
            </div>
            {needs2fa && (
              <div className="space-y-3 rounded-lg border border-cyan-500/30 bg-cyan-500/5 p-3">
                <div>
                  <label className="text-xs text-cyan-300">2FA Authenticator Code</label>
                  <Input {...register("totpCode")} placeholder="123456" />
                </div>
                <div>
                  <label className="text-xs text-slate-400">Or Recovery Code</label>
                  <Input {...register("recoveryCode")} placeholder="XXXXX-XXXXX" />
                </div>
              </div>
            )}
            <Button type="submit" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? "Signing In..." : "Sign In"}
            </Button>
          </form>
          <div className="mt-4 flex justify-between text-xs text-slate-400">
            <Link to="/forgot-password" className="hover:text-cyan-400">
              Forgot password?
            </Link>
            <Link to="/register" className="hover:text-cyan-400">
              Create account
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

const registerSchema = z.object({
  fullName: z.string().min(2),
  email: z.string().email(),
  password: z
    .string()
    .min(8)
    .regex(/[A-Z]/, "Requires uppercase letter")
    .regex(/[a-z]/, "Requires lowercase letter")
    .regex(/[0-9]/, "Requires digit"),
});

export function RegisterPage() {
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof registerSchema>>({ resolver: zodResolver(registerSchema) });

  const onSubmit = async (values: z.infer<typeof registerSchema>) => {
    setErr(null);
    try {
      await api.post("/auth/register", values);
      setDone(true);
    } catch (e: unknown) {
      const msg =
        (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Registration failed";
      setErr(msg);
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-14">
      <Card>
        <CardHeader>
          <CardTitle>Create TruthLedger Account</CardTitle>
          <CardDescription>Argon2id-secured registration with Mailpit email verification.</CardDescription>
        </CardHeader>
        <CardContent>
          {done ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm text-emerald-300">
                Registration successful! A verification email was sent (check Mailpit on port 8025 locally).
              </div>
              <Button asChild className="w-full">
                <Link to="/login">Proceed to Sign In</Link>
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
              {err && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
                  {err}
                </div>
              )}
              <div>
                <label className="text-xs text-slate-300">Full Name</label>
                <Input {...register("fullName")} placeholder="Jane Doe" />
                {errors.fullName && <p className="text-xs text-rose-400 mt-1">{errors.fullName.message}</p>}
              </div>
              <div>
                <label className="text-xs text-slate-300">Email</label>
                <Input {...register("email")} type="email" placeholder="jane@example.com" />
                {errors.email && <p className="text-xs text-rose-400 mt-1">{errors.email.message}</p>}
              </div>
              <div>
                <label className="text-xs text-slate-300">Password</label>
                <Input {...register("password")} type="password" placeholder="Min 8 chars, upper, lower, digit" />
                {errors.password && <p className="text-xs text-rose-400 mt-1">{errors.password.message}</p>}
              </div>
              <Button type="submit" className="w-full" disabled={isSubmitting}>
                {isSubmitting ? "Creating Account..." : "Register"}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function ForgotPasswordPage() {
  const [params] = useSearchParams();
  const initialToken = params.get("resetToken") || "";
  const [email, setEmail] = useState("");
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const requestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await api.post("/auth/forgot-password", { email });
      setMsg(res.data.message);
    } catch {
      setErr("Unable to request password reset.");
    }
  };

  const confirmReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await api.post("/auth/reset-password", { token, newPassword });
      setMsg(res.data.message);
    } catch (e2: unknown) {
      const m =
        (e2 as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Password reset failed";
      setErr(m);
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-14">
      <Card>
        <CardHeader>
          <CardTitle>Password Recovery</CardTitle>
          <CardDescription>Request a reset email or submit your reset token.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {msg && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">
              {msg}
            </div>
          )}
          {err && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
              {err}
            </div>
          )}

          {!initialToken && (
            <form onSubmit={requestReset} className="space-y-3">
              <label className="text-xs text-slate-300">Account Email</label>
              <Input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
              <Button type="submit" className="w-full">
                Send Reset Instructions
              </Button>
            </form>
          )}

          <form onSubmit={confirmReset} className="space-y-3 border-t border-slate-800 pt-4">
            <div className="text-xs font-semibold text-slate-300">Complete Password Reset</div>
            <Input
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Reset token"
              required
            />
            <Input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="New strong password"
              required
            />
            <Button type="submit" variant="secondary" className="w-full">
              Reset Password
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
