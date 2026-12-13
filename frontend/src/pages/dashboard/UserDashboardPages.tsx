import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Bell,
  CheckCircle2,
  Download,
  FileText,
  Fingerprint,
  History,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
} from "lucide-react";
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Verification Overview</h1>
          <p className="text-sm text-slate-400">Live telemetry computed strictly from your own PostgreSQL verification records.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm">
            <Link to="/dashboard/analyze"><Upload className="h-4 w-4" /> New Analysis</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/dashboard/history"><History className="h-4 w-4" /> Analysis History</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/dashboard/reports"><FileText className="h-4 w-4" /> Reports</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/dashboard/verifications"><Fingerprint className="h-4 w-4" /> Verify Hash</Link>
          </Button>
          <Button asChild size="sm" variant="secondary">
            <Link to="/dashboard/notifications">
              <Bell className="h-4 w-4" /> Notifications ({stats.unreadNotificationsCount ?? 0})
            </Link>
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {[
          ["Uploaded Media", stats.mediaCount ?? 0, "text-cyan-300"],
          ["Total Analyses", stats.analysesCount ?? 0, "text-white"],
          ["Completed", stats.completedCount ?? 0, "text-emerald-300"],
          ["Processing / Queued", (stats.processingCount ?? 0) + (stats.pendingCount ?? 0), "text-amber-300"],
          ["Failed", stats.failedCount ?? 0, "text-rose-300"],
          ["On-Chain Anchors", stats.blockchainCount ?? 0, "text-cyan-200"],
          ["Available Reports", stats.reportsCount ?? 0, "text-emerald-200"],
        ].map(([label, val, cls]) => (
          <Card key={String(label)}>
            <CardHeader className="p-4">
              <CardDescription className="text-[11px]">{label}</CardDescription>
              <CardTitle className={`text-2xl ${cls}`}>{val}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Analyses by Modality</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-56 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data?.byModality || []}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="modality" stroke="#94a3b8" fontSize={12} />
                  <YAxis stroke="#94a3b8" fontSize={12} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#06b6d4" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="text-[11px] text-slate-400 mt-2">
              Total hashes verified: {stats.verificationsCount ?? 0}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Classification Distribution</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-56 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data?.byPrediction || []}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="prediction" stroke="#94a3b8" fontSize={11} />
                  <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#10b981" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="text-[11px] text-slate-400 mt-2">
              Probabilistic predictions only; never indicates 100% certainty.
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">30-Day Activity Trend</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-56 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data?.trends || []}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="label" stroke="#94a3b8" fontSize={10} />
                  <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                  <Tooltip />
                  <Area type="monotone" dataKey="analyses" stroke="#38bdf8" fill="#38bdf8" fillOpacity={0.2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="text-[11px] text-slate-400 mt-2">
              {(data?.trends || []).length} active day bucket(s) in window.
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent AI Analyses &amp; Uploads</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {(data?.recentAnalyses || []).length === 0 ? (
              <div className="text-slate-400">No analyses recorded yet. Start by uploading media.</div>
            ) : (
              data.recentAnalyses.map((a: any) => (
                <div key={a.id} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-200 truncate">{a.media?.originalFilename}</div>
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

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent Forensics, Blockchain &amp; Reports</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {(data?.recentForensics || []).slice(0, 2).map((f: any) => (
              <div key={f.id} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                <div>
                  <div className="font-medium text-slate-200">Forensics: {f.media?.originalFilename}</div>
                  <div className="text-slate-400">{f.summaryClassification || f.status}</div>
                </div>
                <Badge variant={f.status === "COMPLETED" ? "success" : "neutral"}>{f.status}</Badge>
              </div>
            ))}
            {(data?.recentBlockchain || []).slice(0, 2).map((b: any) => (
              <div key={b.id} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                <div>
                  <div className="font-medium text-slate-200">On-Chain Anchor ({b.network})</div>
                  <div className="font-mono text-slate-400">{shortHash(b.transactionHash || b.sha256Hash, 10)}</div>
                </div>
                <Badge variant={b.status === "CONFIRMED" ? "success" : "warning"}>{b.status}</Badge>
              </div>
            ))}
            {(data?.recentReports || []).slice(0, 2).map((r: any) => (
              <div key={r.id} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                <div>
                  <div className="font-medium text-slate-200">{r.reportCode} (v{r.version || 1})</div>
                  <div className="text-slate-400">{r.title}</div>
                </div>
                <Badge variant="neutral">{r.status || "COMPLETED"}</Badge>
              </div>
            ))}
            {(data?.recentForensics || []).length === 0 &&
              (data?.recentBlockchain || []).length === 0 &&
              (data?.recentReports || []).length === 0 && (
                <div className="text-slate-400">No forensics, blockchain, or report events yet.</div>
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
  const [q, setQ] = useState("");
  const [modality, setModality] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [predictionFilter, setPredictionFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [sortBy, setSortBy] = useState("createdAt");
  const [page, setPage] = useState(1);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(null);
  const [reportBusyId, setReportBusyId] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const { data: historyResp, isLoading } = useQuery({
    queryKey: ["analysis-history", page, q, modality, statusFilter, predictionFilter, fromDate, toDate, sortBy],
    queryFn: async () =>
      (
        await api.get("/analyze/history", {
          params: {
            page,
            limit: 15,
            sortBy,
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(modality ? { modality } : {}),
            ...(statusFilter ? { status: statusFilter } : {}),
            ...(predictionFilter ? { prediction: predictionFilter } : {}),
            ...(fromDate ? { from: fromDate } : {}),
            ...(toDate ? { to: toDate } : {}),
          },
        })
      ).data,
  });

  const data = historyResp?.analyses || [];
  const pagination = historyResp?.pagination || { page: 1, totalPages: 1, total: data.length };

  const { data: selectedDetail } = useQuery({
    queryKey: ["analysis-history-detail", selectedAnalysisId],
    enabled: Boolean(selectedAnalysisId),
    queryFn: async () => (await api.get(`/analyze/${selectedAnalysisId}`)).data.analysis,
  });

  const handleGenerateAndDownloadPdf = async (analysisId: string) => {
    setHistoryError(null);
    setReportBusyId(analysisId);
    try {
      const gen = await api.post("/reports/generate", { analysisId });
      const rep = gen.data.report;
      const dl = await api.get(`/reports/${rep.id}/download`, { responseType: "blob" });
      const url = window.URL.createObjectURL(new Blob([dl.data], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${rep.reportCode}.pdf`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setHistoryError(
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Unable to export forensic PDF report"
      );
    } finally {
      setReportBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Analysis History</h1>
          <p className="text-sm text-slate-400">Searchable, server-paginated audit trail keeping AI, SHA-256, forensics, and blockchain independent.</p>
        </div>
      </div>

      <Card>
        <CardContent className="p-4 flex flex-wrap items-center gap-2">
          <Input
            aria-label="Search analyses"
            className="max-w-xs"
            placeholder="Search filename, SHA-256, or ID..."
            value={q}
            onChange={(e) => {
              setPage(1);
              setQ(e.target.value);
            }}
          />
          <select
            aria-label="Filter by modality"
            className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={modality}
            onChange={(e) => {
              setPage(1);
              setModality(e.target.value);
            }}
          >
            <option value="">All Modalities</option>
            <option value="IMAGE">Image</option>
            <option value="VIDEO">Video</option>
            <option value="AUDIO">Audio</option>
          </select>
          <select
            aria-label="Filter by status"
            className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={statusFilter}
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value);
            }}
          >
            <option value="">All Statuses</option>
            <option value="COMPLETED">Completed</option>
            <option value="PROCESSING">Processing</option>
            <option value="QUEUED">Queued</option>
            <option value="FAILED">Failed</option>
          </select>
          <select
            aria-label="Filter by prediction"
            className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={predictionFilter}
            onChange={(e) => {
              setPage(1);
              setPredictionFilter(e.target.value);
            }}
          >
            <option value="">All Results</option>
            <option value="REAL">REAL</option>
            <option value="FAKE">FAKE</option>
            <option value="UNCERTAIN">UNCERTAIN</option>
            <option value="UNSUPPORTED">UNSUPPORTED</option>
          </select>
          <select
            aria-label="Sort analyses"
            className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
          >
            <option value="createdAt">Newest First</option>
            <option value="confidence">Highest Confidence</option>
            <option value="processingTimeMs">Processing Time</option>
          </select>
          <Input aria-label="Filter from date" type="date" className="w-36 h-9" value={fromDate} onChange={(e) => { setPage(1); setFromDate(e.target.value); }} />
          <Input aria-label="Filter to date" type="date" className="w-36 h-9" value={toDate} onChange={(e) => { setPage(1); setToDate(e.target.value); }} />
        </CardContent>
      </Card>

      {historyError && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
          {historyError}
        </div>
      )}

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-3">File &amp; Timestamp</th>
                <th className="p-3">Modality</th>
                <th className="p-3">AI Result</th>
                <th className="p-3">Forensics</th>
                <th className="p-3">Blockchain</th>
                <th className="p-3">SHA-256</th>
                <th className="p-3">Reports</th>
                <th className="p-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {isLoading ? (
                <tr><td className="p-4 text-slate-400" colSpan={8}>Loading history...</td></tr>
              ) : data.length === 0 ? (
                <tr><td className="p-4 text-slate-400" colSpan={8}>No analyses found.</td></tr>
              ) : (
                data.map((a: any) => {
                  const latestChain = a.media?.blockchainRecords?.[0];
                  const latestFor = a.media?.forensicRecords?.[0];
                  return (
                    <tr key={a.id} className="hover:bg-slate-900/50">
                      <td className="p-3">
                        <div className="font-medium text-slate-200">{a.media?.originalFilename}</div>
                        <div className="text-[11px] text-slate-500">{new Date(a.createdAt).toLocaleString()}</div>
                      </td>
                      <td className="p-3">{a.modality}</td>
                      <td className="p-3 space-y-1">
                        <div>
                          <Badge variant={a.prediction === "FAKE" ? "danger" : a.prediction === "REAL" ? "success" : "warning"}>
                            {a.prediction || a.status}
                          </Badge>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {a.confidence != null ? `${(a.confidence * 100).toFixed(1)}%` : "—"} • {a.uncertaintyStatus || a.status}
                        </div>
                      </td>
                      <td className="p-3">
                        <Badge variant={latestFor?.status === "COMPLETED" ? "neutral" : "warning"}>
                          {latestFor?.summaryClassification || latestFor?.status || "NONE"}
                        </Badge>
                      </td>
                      <td className="p-3">
                        <Badge variant={latestChain?.status === "CONFIRMED" ? "success" : latestChain ? "warning" : "neutral"}>
                          {latestChain?.status || "NOT_REGISTERED"}
                        </Badge>
                      </td>
                      <td className="p-3 font-mono text-slate-400">{shortHash(a.media?.sha256Hash, 8)}</td>
                      <td className="p-3 text-slate-300">{a._count?.reports ?? 0}</td>
                      <td className="p-3 flex flex-wrap gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setSelectedAnalysisId((cur) => (cur === a.id ? null : a.id))}
                        >
                          {selectedAnalysisId === a.id ? "Hide" : "Inspect"}
                        </Button>
                        {a.status === "COMPLETED" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={reportBusyId === a.id}
                            onClick={() => handleGenerateAndDownloadPdf(a.id)}
                          >
                            {reportBusyId === a.id ? "Exporting..." : "PDF"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)</span>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            Previous
          </Button>
          <Button size="sm" variant="outline" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      </div>

      {selectedDetail && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">Analysis Detail: {selectedDetail.media?.originalFilename}</CardTitle>
                <CardDescription>
                  Model: {selectedDetail.aiModel?.name || "N/A"} ({selectedDetail.aiModel?.version || "—"}) • Status: {selectedDetail.uncertaintyStatus || selectedDetail.status}
                </CardDescription>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setSelectedAnalysisId(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 text-xs text-slate-300">
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
              <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
                <div className="font-semibold text-cyan-300 mb-1">1. AI Detection &amp; Uncertainty</div>
                <div>Prediction: {selectedDetail.prediction || selectedDetail.status}</div>
                <div>Confidence: {selectedDetail.confidence != null ? `${(selectedDetail.confidence * 100).toFixed(1)}%` : "N/A"}</div>
                <div>Status: {selectedDetail.uncertaintyStatus || "N/A"}</div>
              </div>
              <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
                <div className="font-semibold text-emerald-300 mb-1">2. SHA-256 Cryptographic Identity</div>
                <div className="font-mono break-all text-slate-200">{selectedDetail.media?.sha256Hash}</div>
                <div className="text-slate-400 mt-1">{selectedDetail.media?.detectedMime}</div>
              </div>
              <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
                <div className="font-semibold text-amber-300 mb-1">3. Blockchain Anchoring</div>
                {selectedDetail.media?.blockchainRecords?.[0] ? (
                  <>
                    <div>Status: {selectedDetail.media.blockchainRecords[0].status} ({selectedDetail.media.blockchainRecords[0].network})</div>
                    <div className="font-mono break-all">{selectedDetail.media.blockchainRecords[0].transactionHash || "Pending"}</div>
                  </>
                ) : (
                  <div>Not registered on the configured blockchain network.</div>
                )}
              </div>
              <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
                <div className="font-semibold text-white mb-1">4. Digital Forensics &amp; Custody</div>
                <div>Forensics: {selectedDetail.forensicRecords?.[0]?.summaryClassification || "Not run"}</div>
                <div>Custody Entries: {(selectedDetail.media?.evidence || []).length}</div>
                <div>Reports Generated: {(selectedDetail.reports || []).length}</div>
              </div>
            </div>

            {selectedDetail.prediction === "REAL" && (
              <div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-emerald-200">
                No manipulation detected by the configured models within the available evidence; absence of detected manipulation does not establish authenticity.
              </div>
            )}
            {Array.isArray(selectedDetail.uncertaintyReasons) && selectedDetail.uncertaintyReasons.length > 0 && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-200">
                {selectedDetail.uncertaintyReasons.map((r: string, i: number) => <div key={i}>• {r}</div>)}
              </div>
            )}
            {Array.isArray(selectedDetail.findings) && selectedDetail.findings.length > 0 && (
              <div className="space-y-1.5">
                {selectedDetail.findings.map((f: any) => (
                  <div key={f.id} className="rounded border border-slate-800 bg-slate-950/60 p-2">
                    <span className="font-semibold text-cyan-300">{f.findingType}</span> — {f.description}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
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
              <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge
                    variant={
                      chainResult.outcome === "REGISTERED_AND_VERIFIED" || chainResult.onChain?.exists
                        ? "success"
                        : chainResult.outcome === "RPC_UNAVAILABLE" || chainResult.outcome === "WRONG_NETWORK"
                          ? "danger"
                          : "warning"
                    }
                  >
                    {chainResult.outcome || (chainResult.onChain?.exists ? "REGISTERED_AND_VERIFIED" : "NOT_REGISTERED")}
                  </Badge>
                  {chainResult.onChain?.isLocalDevelopmentChain && (
                    <Badge variant="neutral">Local Hardhat Dev (Not Public Chain)</Badge>
                  )}
                </div>
                {chainResult.onChain?.network && (
                  <div className="text-slate-300">
                    Network: {chainResult.onChain.network} (Chain ID {chainResult.onChain.chainId})
                  </div>
                )}
                {chainResult.onChain?.contractAddress && (
                  <div className="font-mono text-slate-400 break-all">
                    Contract: {chainResult.onChain.contractAddress}
                  </div>
                )}
                {chainResult.onChain?.transactionHash && (
                  <div className="font-mono text-emerald-300 break-all">
                    Tx: {chainResult.onChain.transactionHash} (Block #{chainResult.onChain.blockNumber})
                  </div>
                )}
                {chainResult.onChain?.timestamp && <div>Anchored At: {chainResult.onChain.timestamp}</div>}
                {chainResult.onChain?.verifiedAt && (
                  <div className="text-slate-400">Verified At: {new Date(chainResult.onChain.verifiedAt).toLocaleString()}</div>
                )}
                {chainResult.mismatchDetected && (
                  <div className="text-rose-300 font-semibold">Mismatch detected between DB and smart contract state!</div>
                )}
                {chainResult.onChain?.reason && (
                  <div className="text-slate-400">{chainResult.onChain.reason}</div>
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
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [modality, setModality] = useState("");
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [regenBusyId, setRegenBusyId] = useState<string | null>(null);
  const [reportMsg, setReportMsg] = useState<string | null>(null);
  const [reportErr, setReportErr] = useState<string | null>(null);

  const { data: reportsResp, isLoading } = useQuery({
    queryKey: ["reports-list", page, q, modality],
    queryFn: async () =>
      (
        await api.get("/reports", {
          params: {
            page,
            limit: 12,
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(modality ? { modality } : {}),
          },
        })
      ).data,
  });

  const { data: selectedReport } = useQuery({
    queryKey: ["report-detail", selectedReportId],
    enabled: Boolean(selectedReportId),
    queryFn: async () => (await api.get(`/reports/${selectedReportId}`)).data.report,
  });

  const reports = reportsResp?.reports || [];
  const pagination = reportsResp?.pagination || { page: 1, totalPages: 1, total: reports.length };

  const downloadPdf = async (id: string, code: string) => {
    setReportErr(null);
    try {
      const res = await api.get(`/reports/${id}/download`, { responseType: "blob" });
      const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${code}.pdf`;
      a.click();
      window.URL.revokeObjectURL(url);
      void qc.invalidateQueries({ queryKey: ["reports-list"] });
    } catch (e: unknown) {
      setReportErr((e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message || "Failed to download PDF report");
    }
  };

  const regenerateReport = async (analysisId: string, reportId: string) => {
    setReportErr(null);
    setReportMsg(null);
    setRegenBusyId(reportId);
    try {
      const res = await api.post("/reports/generate", { analysisId });
      setReportMsg(`Generated updated report ${res.data.report.reportCode} (v${res.data.report.version}).`);
      void qc.invalidateQueries({ queryKey: ["reports-list"] });
    } catch (e: unknown) {
      setReportErr((e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message || "Failed to regenerate report");
    } finally {
      setRegenBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Verification Reports</h1>
          <p className="text-sm text-slate-400">Private forensic PDF dossiers with SHA-256 checksum integrity verification.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input
            aria-label="Search reports"
            className="w-60 h-9"
            placeholder="Search report code or file..."
            value={q}
            onChange={(e) => {
              setPage(1);
              setQ(e.target.value);
            }}
          />
          <select
            aria-label="Filter reports by modality"
            className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={modality}
            onChange={(e) => {
              setPage(1);
              setModality(e.target.value);
            }}
          >
            <option value="">All Modalities</option>
            <option value="IMAGE">Image</option>
            <option value="VIDEO">Video</option>
            <option value="AUDIO">Audio</option>
          </select>
        </div>
      </div>

      {reportMsg && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{reportMsg}</div>}
      {reportErr && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{reportErr}</div>}

      <div className="grid gap-4 md:grid-cols-2">
        {isLoading ? (
          <div className="text-sm text-slate-400">Loading reports...</div>
        ) : reports.length === 0 ? (
          <div className="text-sm text-slate-400">No reports generated yet.</div>
        ) : (
          reports.map((r: any) => (
            <Card key={r.id}>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-sm">{r.reportCode} (v{r.version ?? 1})</CardTitle>
                  <div className="flex items-center gap-1.5">
                    {r.pdfSha256Hash && (
                      <Badge variant="success"><CheckCircle2 className="h-3 w-3 mr-1" /> SHA Verified</Badge>
                    )}
                    <Badge>{r.analysis?.prediction || r.status || "REPORT"}</Badge>
                  </div>
                </div>
                <CardDescription>{r.title}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="text-slate-400">Media SHA-256: <span className="font-mono text-slate-300">{shortHash(r.media?.sha256Hash, 10)}</span></div>
                {r.pdfSha256Hash && (
                  <div className="text-slate-400">PDF Checksum: <span className="font-mono text-emerald-300">{shortHash(r.pdfSha256Hash, 10)}</span></div>
                )}
                <div className="text-slate-400">
                  Created: {new Date(r.createdAt).toLocaleString()} • Downloads: {r.downloadCount ?? 0}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => downloadPdf(r.id, r.reportCode)}>
                    <Download className="h-4 w-4" /> Download PDF
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setSelectedReportId((c) => (c === r.id ? null : r.id))}>
                    {selectedReportId === r.id ? "Hide Details" : "Inspect Report"}
                  </Button>
                  {r.analysis?.id && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={regenBusyId === r.id}
                      onClick={() => regenerateReport(r.analysis.id, r.id)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> {regenBusyId === r.id ? "Regenerating..." : "New Version"}
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      {selectedReport && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Report Inspection: {selectedReport.reportCode}</CardTitle>
              <Button size="sm" variant="ghost" onClick={() => setSelectedReportId(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2 text-xs text-slate-300">
            <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
              <div className="font-semibold text-cyan-300 mb-1">AI Assessment (Independent Pillar)</div>
              <div>Prediction: {selectedReport.aiAssessmentJson?.prediction}</div>
              <div>Confidence: {selectedReport.aiAssessmentJson?.confidence ?? "N/A"}</div>
            </div>
            <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
              <div className="font-semibold text-emerald-300 mb-1">Cryptographic Integrity</div>
              <div className="font-mono break-all">{selectedReport.cryptoIntegrityJson?.sha256Hash}</div>
              <div>PDF SHA-256: {selectedReport.pdfSha256Hash || "Pending"}</div>
            </div>
            <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
              <div className="font-semibold text-amber-300 mb-1">Blockchain Verification</div>
              <div>{selectedReport.blockchainStatusJson?.statusMessage || selectedReport.blockchainStatusJson?.status}</div>
            </div>
            <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
              <div className="font-semibold text-white mb-1">Forensics &amp; Disclaimer</div>
              <div>Summary: {selectedReport.forensicsSummaryJson?.summaryClassification}</div>
              <div className="text-slate-400 mt-1">{selectedReport.limitationsText}</div>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)</span>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
          <Button size="sm" variant="outline" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-white">Profile &amp; Security Settings</h1>
          <p className="text-sm text-slate-400">Manage two-factor authentication, recovery codes, active sessions, and notification preferences.</p>
        </div>
        <Button asChild size="sm" variant="outline">
          <Link to="/dashboard/settings/notifications"><Bell className="h-4 w-4" /> Notification Preferences</Link>
        </Button>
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
