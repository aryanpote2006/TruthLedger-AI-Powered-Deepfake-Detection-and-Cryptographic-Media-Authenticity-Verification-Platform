import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
import { Activity, Mail, Server } from "lucide-react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ReportsPage } from "@/pages/dashboard/UserDashboardPages";

export function AdminAnalyticsPage({ scope }: { scope?: "self" }) {
  const [windowKey, setWindowKey] = useState("30d");
  const [modality, setModality] = useState("");
  const [prediction, setPrediction] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const { data: overviewData, isLoading } = useQuery({
    queryKey: ["analytics-overview", scope, windowKey, modality, prediction, fromDate, toDate],
    queryFn: async () =>
      (
        await api.get("/analytics/overview", {
          params: {
            window: windowKey,
            ...(scope ? { scope } : {}),
            ...(modality ? { modality } : {}),
            ...(prediction ? { prediction } : {}),
            ...(windowKey === "custom" && fromDate ? { from: fromDate } : {}),
            ...(windowKey === "custom" && toDate ? { to: toDate } : {}),
          },
        })
      ).data,
  });

  const { data: trendsData } = useQuery({
    queryKey: ["analytics-trends", scope, windowKey, modality, fromDate, toDate],
    queryFn: async () =>
      (
        await api.get("/analytics/trends", {
          params: {
            window: windowKey,
            ...(scope ? { scope } : {}),
            ...(modality ? { modality } : {}),
            ...(windowKey === "custom" && fromDate ? { from: fromDate } : {}),
            ...(windowKey === "custom" && toDate ? { to: toDate } : {}),
          },
        })
      ).data,
  });

  const m = overviewData?.metrics || {};
  const b = overviewData?.breakdowns || {};
  const series = trendsData?.series || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Platform Analytics &amp; Trends</h1>
          <p className="text-sm text-slate-400">
            Database-aggregated classification distributions, processing latency, blockchain status, and notification delivery.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Analytics time range"
            className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={windowKey}
            onChange={(e) => setWindowKey(e.target.value)}
          >
            <option value="24h">Last 24 Hours</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
            <option value="90d">Last 90 Days</option>
            <option value="all">All Time</option>
            <option value="custom">Custom Range</option>
          </select>
          <select
            aria-label="Filter analytics modality"
            className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={modality}
            onChange={(e) => setModality(e.target.value)}
          >
            <option value="">All Modalities</option>
            <option value="IMAGE">Image</option>
            <option value="VIDEO">Video</option>
            <option value="AUDIO">Audio</option>
          </select>
          <select
            aria-label="Filter analytics prediction"
            className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={prediction}
            onChange={(e) => setPrediction(e.target.value)}
          >
            <option value="">All Predictions</option>
            <option value="REAL">REAL</option>
            <option value="FAKE">FAKE</option>
            <option value="UNCERTAIN">UNCERTAIN</option>
            <option value="UNSUPPORTED">UNSUPPORTED</option>
          </select>
        </div>
      </div>

      {windowKey === "custom" && (
        <div className="flex flex-wrap gap-3">
          <Input aria-label="From date" type="date" className="w-44" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <Input aria-label="To date" type="date" className="w-44" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        </div>
      )}

      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
        {overviewData?.accuracyDisclaimer ||
          "Production counts show classification distributions and uncertainty rate only; model accuracy requires labeled ground-truth benchmarks."}
      </div>

      {isLoading ? (
        <div className="text-sm text-slate-400">Aggregating PostgreSQL analytics...</div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <Card><CardHeader className="pb-2"><CardDescription>Total Uploads</CardDescription><CardTitle className="text-2xl text-cyan-300">{m.totalUploads ?? 0}</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-2"><CardDescription>Completed Analyses</CardDescription><CardTitle className="text-2xl text-emerald-300">{m.completedAnalyses ?? 0} / {m.totalAnalyses ?? 0}</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-2"><CardDescription>Uncertainty Rate</CardDescription><CardTitle className="text-2xl text-amber-300">{((m.uncertaintyRate ?? 0) * 100).toFixed(1)}%</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-2"><CardDescription>Verified On-Chain</CardDescription><CardTitle className="text-2xl text-white">{m.verifiedFingerprints ?? 0} / {m.blockchainRegistrations ?? 0}</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-2"><CardDescription>PDF Reports (Downloads)</CardDescription><CardTitle className="text-2xl text-cyan-200">{m.generatedReports ?? 0} ({m.totalReportDownloads ?? 0})</CardTitle></CardHeader></Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Verification &amp; Analysis Trends ({windowKey})</CardTitle>
                <CardDescription>Daily or hourly bucketed throughput across analyses, blockchain confirmations, and reports.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={series}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} />
                      <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                      <Tooltip />
                      <Area type="monotone" dataKey="analyses" stroke="#06b6d4" fill="#06b6d4" fillOpacity={0.2} name="Analyses" />
                      <Area type="monotone" dataKey="blockchainConfirmed" stroke="#10b981" fill="#10b981" fillOpacity={0.2} name="On-Chain Confirmed" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-2 text-[11px] text-slate-400">
                  Summary: {m.totalAnalyses ?? 0} total analyses ({m.realClassifications ?? 0} REAL, {m.fakeClassifications ?? 0} FAKE, {m.uncertainClassifications ?? 0} UNCERTAIN) across {series.length} time bucket(s).
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">AI Classification Distribution</CardTitle>
                <CardDescription>Unlabeled inference output split (never reported as universal model accuracy).</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={b.byPrediction || []}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="prediction" stroke="#94a3b8" fontSize={11} />
                      <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                      <Tooltip />
                      <Bar dataKey="count" fill="#38bdf8" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-2 text-[11px] text-slate-400">
                  Modalities: IMAGE={m.imageAnalysisCount ?? 0}, VIDEO={m.videoAnalysisCount ?? 0}, AUDIO={m.audioAnalysisCount ?? 0}. Emails Sent={m.emailsSent ?? 0}, Failed={m.emailsFailed ?? 0}.
                </div>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

export function AdminSystemHealthPage() {
  const { data: health, isLoading, refetch } = useQuery({
    queryKey: ["admin-system-health-full"],
    queryFn: async () => (await api.get("/admin/system-health")).data,
    refetchInterval: 15000,
  });

  if (isLoading) return <div className="text-sm text-slate-400">Checking infrastructure probes...</div>;

  const services: Array<{ name: string; ok: boolean; detail: string }> = [
    {
      name: "Express API Gateway",
      ok: Boolean(health?.expressApi?.connected),
      detail: `Uptime: ${health?.expressApi?.uptimeSeconds ?? 0}s • RSS ${health?.expressApi?.memoryRssMb ?? "—"} MB`,
    },
    {
      name: "PostgreSQL 18",
      ok: Boolean(health?.database?.connected),
      detail: `Latency: ${health?.database?.latencyMs ?? "—"} ms`,
    },
    {
      name: "WSL2 Redis 8",
      ok: Boolean(health?.redisQueues?.redisConnected),
      detail: `${health?.redisQueues?.endpoint || "127.0.0.1:6379"} • PING ${health?.redisQueues?.pingLatencyMs ?? "—"} ms`,
    },
    {
      name: "BullMQ Workers",
      ok: (health?.redisQueues?.totalWorkers ?? 0) > 0,
      detail: `Active queue workers: ${health?.redisQueues?.totalWorkers ?? 0}`,
    },
    {
      name: "FastAPI AI Service",
      ok: Boolean(health?.aiService?.reachable),
      detail: health?.aiService?.gpu?.device_name
        ? `GPU: ${health.aiService.gpu.device_name}`
        : health?.aiService?.error || "Status checked",
    },
    {
      name: "RAG Knowledge Service",
      ok: Boolean(health?.rag?.connected),
      detail: health?.rag?.connected ? `Latency: ${health.rag.latencyMs} ms` : health?.rag?.error || "Offline",
    },
    {
      name: "Hardhat / Blockchain RPC",
      ok: Boolean(health?.blockchain?.connected),
      detail: `${health?.blockchain?.network || "hardhat-local"} • Block #${health?.blockchain?.blockNumber ?? "—"}`,
    },
    {
      name: "Mailpit SMTP",
      ok: Boolean(health?.smtp?.reachable),
      detail: `${health?.smtp?.host || "127.0.0.1"}:${health?.smtp?.port || 1025}`,
    },
    {
      name: "n8n Automation",
      ok: Boolean(health?.n8n?.connected),
      detail: health?.n8n?.status || health?.n8n?.error || "Not running",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Server className="h-6 w-6 text-cyan-400" /> Infrastructure &amp; Health Monitor
          </h1>
          <p className="text-sm text-slate-400">
            Live probes across all 9 native services • Last checked:{" "}
            {health?.timestamp ? new Date(health.timestamp).toLocaleString() : "—"}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refetch()}
          className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
        >
          Refresh Live Probes
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {services.map((s) => (
          <Card key={s.name}>
            <CardHeader className="p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">{s.name}</CardTitle>
                <Badge variant={s.ok ? "success" : "danger"}>{s.ok ? "CONNECTED" : "OFFLINE"}</Badge>
              </div>
              <CardDescription className="text-xs break-words">{s.detail}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>

      {health?.redisQueues?.queues && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Activity className="h-4 w-4 text-cyan-400" /> BullMQ Queue Backlog &amp; Failures
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
                <tr>
                  <th className="p-3">Queue</th>
                  <th className="p-3">Workers</th>
                  <th className="p-3">Waiting</th>
                  <th className="p-3">Active</th>
                  <th className="p-3">Completed</th>
                  <th className="p-3">Failed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {Object.entries(health.redisQueues.queues).map(([name, counts]: [string, any]) => (
                  <tr key={name}>
                    <td className="p-3 font-mono">{name}</td>
                    <td className="p-3 text-cyan-300">{counts.workers ?? 0}</td>
                    <td className="p-3">{counts.waiting ?? 0}</td>
                    <td className="p-3">{counts.active ?? 0}</td>
                    <td className="p-3 text-emerald-300">{counts.completed ?? 0}</td>
                    <td className="p-3 text-rose-300">{counts.failed ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function AdminReportsPage() {
  return <ReportsPage />;
}

export function AdminNotificationsPage() {
  const [page, setPage] = useState(1);
  const [emailStatus, setEmailStatus] = useState("");
  const { data, isLoading } = useQuery({
    queryKey: ["admin-notification-deliveries", page, emailStatus],
    queryFn: async () =>
      (
        await api.get("/notifications/admin/delivery", {
          params: {
            page,
            limit: 20,
            ...(emailStatus ? { emailStatus } : {}),
          },
        })
      ).data,
  });

  const pagination = data?.pagination || { page: 1, totalPages: 1, total: 0 };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Mail className="h-6 w-6 text-cyan-400" /> Notification &amp; Email Delivery Monitor
          </h1>
          <p className="text-sm text-slate-400">PostgreSQL delivery statuses across in-app events and SMTP/Mailpit queue jobs.</p>
        </div>
        <select
          aria-label="Filter by email delivery status"
          className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
          value={emailStatus}
          onChange={(e) => {
            setPage(1);
            setEmailStatus(e.target.value);
          }}
        >
          <option value="">All Email States</option>
          <option value="SENT">SENT</option>
          <option value="QUEUED">QUEUED</option>
          <option value="FAILED">FAILED</option>
          <option value="SKIPPED_PREF">SKIPPED_PREF</option>
        </select>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        {(data?.summary || []).map((s: any) => (
          <Card key={s.emailStatus}>
            <CardHeader className="p-4">
              <CardDescription>{s.emailStatus}</CardDescription>
              <CardTitle className="text-xl text-cyan-300">{s.count}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-3">Time</th>
                <th className="p-3">Recipient</th>
                <th className="p-3">Category / Type</th>
                <th className="p-3">Email Status</th>
                <th className="p-3">Read</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {isLoading ? (
                <tr><td className="p-4 text-slate-400" colSpan={5}>Loading delivery logs...</td></tr>
              ) : (data?.deliveries || []).map((d: any) => (
                <tr key={d.id}>
                  <td className="p-3 text-slate-400">{new Date(d.createdAt).toLocaleString()}</td>
                  <td className="p-3">{d.user?.email || d.userId}</td>
                  <td className="p-3">{d.category} • {d.type}</td>
                  <td className="p-3">
                    <Badge variant={d.emailStatus === "SENT" ? "success" : d.emailStatus === "FAILED" ? "danger" : "neutral"}>
                      {d.emailStatus || "IN_APP"}
                    </Badge>
                    {d.emailError && <div className="text-[11px] text-rose-300 mt-0.5">{d.emailError}</div>}
                  </td>
                  <td className="p-3">{d.isRead ? "Read" : "Unread"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)</span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded border border-slate-700 px-3 py-1 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={page >= pagination.totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="rounded border border-slate-700 px-3 py-1 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
