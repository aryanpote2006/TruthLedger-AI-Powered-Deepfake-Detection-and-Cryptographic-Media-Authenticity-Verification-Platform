import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Shield, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { formatBytes, shortHash } from "@/lib/utils";
import { useAuth } from "@/context/AuthContext";
import { AnalysisWorkspace } from "@/components/analysis/AnalysisWorkspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

export function UserOverviewPage() {
  const { data, isLoading } = useQuery({
    queryKey: ["dashboard-overview"],
    queryFn: async () => (await api.get("/dashboard/overview")).data,
  });

  if (isLoading) return <div className="text-sm text-slate-400">Loading dashboard metrics...</div>;

  const stats = data?.stats || {};
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Verification Overview</h1>
        <p className="text-sm text-slate-400">Live telemetry computed from your PostgreSQL verification records.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {[
          ["Stored Media", stats.mediaCount ?? 0],
          ["AI Analyses", stats.analysesCount ?? 0],
          ["Hash Checks", stats.verificationsCount ?? 0],
          ["PDF Reports", stats.reportsCount ?? 0],
          ["On-Chain Records", stats.blockchainCount ?? 0],
        ].map(([label, val]) => (
          <Card key={String(label)}>
            <CardHeader className="pb-2">
              <CardDescription>{label}</CardDescription>
              <CardTitle className="text-2xl text-cyan-300">{val}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Analyses by Modality</CardTitle>
          </CardHeader>
          <CardContent className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data?.byModality || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="modality" stroke="#94a3b8" fontSize={12} />
                <YAxis stroke="#94a3b8" fontSize={12} allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="count" fill="#06b6d4" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent Analyses</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {(data?.recentAnalyses || []).length === 0 ? (
              <div className="text-slate-400">No analyses recorded yet. Start by uploading media.</div>
            ) : (
              data.recentAnalyses.map((a: any) => (
                <div key={a.id} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                  <div>
                    <div className="font-medium text-slate-200">{a.media?.originalFilename}</div>
                    <div className="text-slate-400">{a.modality} • {shortHash(a.media?.sha256Hash, 8)}</div>
                  </div>
                  <Badge variant={a.prediction === "FAKE" ? "danger" : a.prediction === "REAL" ? "success" : "warning"}>
                    {a.prediction || a.status}
                  </Badge>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function NewAnalysisPage() {
  return (
    <AnalysisWorkspace
      title="New Multi-Modal Verification"
      subtitle="Upload any supported image, video, or audio file for AI deepfake inference, SHA-256 hashing, forensics, and blockchain anchoring."
    />
  );
}

export function ImageDetectionPage() {
  return (
    <AnalysisWorkspace
      fixedModality="IMAGE"
      title="Image Deepfake Detection"
      subtitle="ViT image classifier + EXIF/PNG metadata forensics + face localization context."
    />
  );
}

export function VideoDetectionPage() {
  return (
    <AnalysisWorkspace
      fixedModality="VIDEO"
      title="Video Deepfake Detection"
      subtitle="FFmpeg probing + multi-window 16-frame VideoMAE temporal inference + face coverage scoring."
    />
  );
}

export function AudioDetectionPage() {
  return (
    <AnalysisWorkspace
      fixedModality="AUDIO"
      title="Audio Deepfake Detection"
      subtitle="16 kHz normalization + silence/noise/spectral flatness guards + Wav2Vec2 voice spoofing assessment."
    />
  );
}

export function AnalysisHistoryPage() {
  const [modality, setModality] = useState("");
  const { data, isLoading } = useQuery({
    queryKey: ["analysis-history", modality],
    queryFn: async () =>
      (await api.get("/analyze/history", { params: modality ? { modality } : {} })).data.analyses,
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Analysis History</h1>
          <p className="text-sm text-slate-400">Audit trail of submitted AI analyses and uncertainty flags.</p>
        </div>
        <select
          className="h-10 rounded-md border border-slate-700 bg-slate-900 px-3 text-sm text-slate-100"
          value={modality}
          onChange={(e) => setModality(e.target.value)}
        >
          <option value="">All Modalities</option>
          <option value="IMAGE">Image</option>
          <option value="VIDEO">Video</option>
          <option value="AUDIO">Audio</option>
        </select>
      </div>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-3">File</th>
                <th className="p-3">Modality</th>
                <th className="p-3">Status</th>
                <th className="p-3">Prediction</th>
                <th className="p-3">Confidence</th>
                <th className="p-3">Device / Time</th>
                <th className="p-3">SHA-256</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {isLoading ? (
                <tr><td className="p-4 text-slate-400" colSpan={7}>Loading history...</td></tr>
              ) : (data || []).length === 0 ? (
                <tr><td className="p-4 text-slate-400" colSpan={7}>No analyses found.</td></tr>
              ) : (
                data.map((a: any) => (
                  <tr key={a.id} className="hover:bg-slate-900/50">
                    <td className="p-3 font-medium text-slate-200">{a.media?.originalFilename}</td>
                    <td className="p-3">{a.modality}</td>
                    <td className="p-3"><Badge variant="neutral">{a.status}</Badge></td>
                    <td className="p-3">
                      <Badge variant={a.prediction === "FAKE" ? "danger" : a.prediction === "REAL" ? "success" : "warning"}>
                        {a.prediction || "—"}
                      </Badge>
                    </td>
                    <td className="p-3">{a.confidence != null ? `${(a.confidence * 100).toFixed(1)}%` : "—"}</td>
                    <td className="p-3 text-slate-400">{a.deviceUsed || "—"} ({a.processingTimeMs ?? "—"} ms)</td>
                    <td className="p-3 font-mono text-slate-400">{shortHash(a.media?.sha256Hash, 8)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function VerificationHistoryPage() {
  const qc = useQueryClient();
  const [submittedSha, setSubmittedSha] = useState("");
  const [referenceSha, setReferenceSha] = useState("");
  const [chainHash, setChainHash] = useState("");
  const [chainResult, setChainResult] = useState<any>(null);
  const [compareResult, setCompareResult] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  const { data: history } = useQuery({
    queryKey: ["verification-history"],
    queryFn: async () => (await api.get("/verification/history")).data.verifications,
  });

  const handleCompare = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await api.post("/verification/compare", {
        submittedSha256: submittedSha.trim(),
        ...(referenceSha.trim() ? { referenceSha256: referenceSha.trim() } : {}),
      });
      setCompareResult(res.data.verification);
      void qc.invalidateQueries({ queryKey: ["verification-history"] });
    } catch (e2: unknown) {
      setErr((e2 as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message || "Comparison failed");
    }
  };

  const handleChainVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await api.get(`/blockchain/verify/${chainHash.trim()}`);
      setChainResult(res.data);
    } catch (e2: unknown) {
      setErr((e2 as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message || "Blockchain verification failed");
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Cryptographic &amp; On-Chain Verification</h1>
        <p className="text-sm text-slate-400">Compare SHA-256 digests and verify anchored fingerprints on-chain.</p>
      </div>

      {err && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{err}</div>}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">SHA-256 Digest Comparison</CardTitle>
            <CardDescription>Leave reference blank to search all known TruthLedger hash records.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCompare} className="space-y-3">
              <Input
                value={submittedSha}
                onChange={(e) => setSubmittedSha(e.target.value)}
                placeholder="Submitted 64-char SHA-256 hex digest"
                required
              />
              <Input
                value={referenceSha}
                onChange={(e) => setReferenceSha(e.target.value)}
                placeholder="Optional reference 64-char SHA-256 hex digest"
              />
              <Button type="submit" size="sm">Verify SHA-256 Match</Button>
            </form>
            {compareResult && (
              <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs space-y-1">
                <Badge variant={compareResult.matched ? "success" : "danger"}>{compareResult.status}</Badge>
                <div className="text-slate-300">{compareResult.notes}</div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Blockchain Fingerprint Lookup</CardTitle>
            <CardDescription>Queries the deployed TruthLedgerRegistry smart contract directly.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleChainVerify} className="space-y-3">
              <Input
                value={chainHash}
                onChange={(e) => setChainHash(e.target.value)}
                placeholder="64-char SHA-256 hex digest"
                required
              />
              <Button type="submit" size="sm" variant="secondary">Verify On-Chain</Button>
            </form>
            {chainResult && (
              <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs space-y-1">
                <Badge variant={chainResult.onChain?.exists ? "success" : "warning"}>
                  {chainResult.onChain?.exists ? "REGISTERED ON-CHAIN" : "NOT FOUND ON-CHAIN"}
                </Badge>
                {chainResult.onChain?.timestamp && <div>Timestamp: {chainResult.onChain.timestamp}</div>}
                {chainResult.mismatchDetected && (
                  <div className="text-rose-300 font-semibold">Mismatch detected between DB and smart contract state!</div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Verification History</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-3">Status</th>
                <th className="p-3">Submitted SHA-256</th>
                <th className="p-3">Reference SHA-256</th>
                <th className="p-3">Notes</th>
                <th className="p-3">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(history || []).map((v: any) => (
                <tr key={v.id}>
                  <td className="p-3"><Badge variant={v.matched ? "success" : "danger"}>{v.status}</Badge></td>
                  <td className="p-3 font-mono">{shortHash(v.submittedSha256, 10)}</td>
                  <td className="p-3 font-mono">{shortHash(v.referenceSha256, 10)}</td>
                  <td className="p-3 text-slate-300">{v.notes}</td>
                  <td className="p-3 text-slate-400">{new Date(v.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function ReportsPage() {
  const { data: reports, isLoading } = useQuery({
    queryKey: ["reports-list"],
    queryFn: async () => (await api.get("/reports")).data.reports,
  });

  const downloadPdf = async (id: string, code: string) => {
    const res = await api.get(`/reports/${id}/download`, { responseType: "blob" });
    const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${code}.pdf`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-white">Verification Reports</h1>
        <p className="text-sm text-slate-400">Downloadable PDF reports separating AI, SHA-256, blockchain, and forensic findings.</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {isLoading ? (
          <div className="text-sm text-slate-400">Loading reports...</div>
        ) : (reports || []).length === 0 ? (
          <div className="text-sm text-slate-400">No reports generated yet.</div>
        ) : (
          reports.map((r: any) => (
            <Card key={r.id}>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-sm">{r.reportCode}</CardTitle>
                  <Badge>{r.analysis?.prediction || "REPORT"}</Badge>
                </div>
                <CardDescription>{r.title}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="text-slate-400">SHA-256: <span className="font-mono text-slate-300">{shortHash(r.media?.sha256Hash, 10)}</span></div>
                <div className="text-slate-400">Created: {new Date(r.createdAt).toLocaleString()}</div>
                <Button size="sm" onClick={() => downloadPdf(r.id, r.reportCode)}>
                  <Download className="h-4 w-4" /> Download PDF
                </Button>
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}

export function ProfileSettingsPage() {
  const { user, refreshUser } = useAuth();
  const qc = useQueryClient();
  const [setupData, setSetupData] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disablePassword, setDisablePassword] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const { data: sessions } = useQuery({
    queryKey: ["auth-sessions"],
    queryFn: async () => (await api.get("/auth/sessions")).data.sessions,
  });

  const start2faSetup = async () => {
    setErr(null);
    const res = await api.post("/auth/2fa/setup");
    setSetupData({ secret: res.data.secret, qrDataUrl: res.data.qrDataUrl });
  };

  const enable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await api.post("/auth/2fa/enable", { totpCode });
      setRecoveryCodes(res.data.recoveryCodes);
      setSetupData(null);
      setMsg("Two-factor authentication enabled. Save your recovery codes securely.");
      await refreshUser();
    } catch (e2: unknown) {
      setErr((e2 as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message || "Invalid code");
    }
  };

  const disable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      await api.post("/auth/2fa/disable", { password: disablePassword });
      setMsg("Two-factor authentication disabled.");
      setDisablePassword("");
      await refreshUser();
    } catch (e2: unknown) {
      setErr((e2 as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message || "Disable failed");
    }
  };

  const revokeSession = async (id: string) => {
    await api.delete(`/auth/sessions/${id}`);
    void qc.invalidateQueries({ queryKey: ["auth-sessions"] });
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-white">Profile &amp; Security Settings</h1>
        <p className="text-sm text-slate-400">Manage two-factor authentication, recovery codes, and active refresh sessions.</p>
      </div>

      {msg && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{msg}</div>}
      {err && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{err}</div>}

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Shield className="h-4 w-4 text-cyan-400" /> Two-Factor Authentication (TOTP)</CardTitle>
          <CardDescription>Current status: {user?.twoFactorEnabled ? "Enabled" : "Disabled"}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {!user?.twoFactorEnabled ? (
            <>
              {!setupData ? (
                <Button size="sm" onClick={start2faSetup}>Initialize 2FA Setup</Button>
              ) : (
                <form onSubmit={enable2fa} className="space-y-3">
                  <img src={setupData.qrDataUrl} alt="TOTP QR Code" className="h-40 w-40 rounded-lg bg-white p-2" />
                  <div className="text-xs font-mono text-slate-400">Manual secret: {setupData.secret}</div>
                  <div className="flex gap-2 max-w-xs">
                    <Input value={totpCode} onChange={(e) => setTotpCode(e.target.value)} placeholder="6-digit code" required />
                    <Button type="submit" size="sm">Verify &amp; Enable</Button>
                  </div>
                </form>
              )}
            </>
          ) : (
            <form onSubmit={disable2fa} className="flex flex-wrap gap-2 max-w-md">
              <Input
                type="password"
                value={disablePassword}
                onChange={(e) => setDisablePassword(e.target.value)}
                placeholder="Confirm password to disable 2FA"
                required
              />
              <Button type="submit" variant="destructive" size="sm">Disable 2FA</Button>
            </form>
          )}

          {recoveryCodes && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
              <div className="font-semibold text-amber-300 mb-2">One-Time Recovery Codes (stored hashed on server):</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-slate-200">
                {recoveryCodes.map((c) => <div key={c}>{c}</div>)}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Active Sessions</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-xs">
          {(sessions || []).map((s: any) => (
            <div key={s.id} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 p-3">
              <div>
                <div className="font-medium text-slate-200">{s.userAgent || "Unknown client"}</div>
                <div className="text-slate-400">IP: {s.ipAddress || "local"} • Last active: {new Date(s.lastUsedAt).toLocaleString()}</div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => revokeSession(s.id)}>
                <Trash2 className="h-4 w-4 text-rose-400" />
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
