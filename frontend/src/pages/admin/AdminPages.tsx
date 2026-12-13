import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { shortHash } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AnalysisHistoryPage } from "@/pages/dashboard/UserDashboardPages";

export function AdminOverviewPage() {
  const { data: dash } = useQuery({
    queryKey: ["admin-dashboard"],
    queryFn: async () => (await api.get("/admin/dashboard")).data,
  });
  const { data: health } = useQuery({
    queryKey: ["admin-system-health"],
    queryFn: async () => (await api.get("/admin/system-health")).data,
  });

  const s = dash?.stats || {};
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Admin System Overview</h1>
        <p className="text-sm text-slate-400">Real-time database statistics, 9-service infrastructure health, notifications, and BullMQ telemetry.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Card><CardHeader><CardDescription>Users (Active / Suspended)</CardDescription><CardTitle className="text-2xl text-cyan-300">{s.users?.total ?? 0} ({s.users?.active ?? 0} / {s.users?.suspended ?? 0})</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Media / Completed / Failed</CardDescription><CardTitle className="text-2xl text-emerald-300">{s.media?.total ?? 0} / {s.analyses?.completed ?? 0} / {s.analyses?.failed ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Blockchain Confirmed / Failed</CardDescription><CardTitle className="text-2xl text-amber-300">{s.blockchain?.confirmed ?? 0} / {s.blockchain?.failed ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Reports / Cases</CardDescription><CardTitle className="text-2xl text-white">{s.reports?.total ?? 0} / {s.cases?.total ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Notifications (Sent / Failed)</CardDescription><CardTitle className="text-2xl text-cyan-200">{s.notifications?.total ?? 0} ({s.notifications?.sent ?? 0} / {s.notifications?.failed ?? 0})</CardTitle></CardHeader></Card>
      </div>

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-9">
        {[
          ["Express API", health?.expressApi?.connected],
          ["PostgreSQL 18", health?.database?.connected],
          ["WSL2 Redis 8", health?.redisQueues?.redisConnected],
          ["BullMQ Workers", (health?.redisQueues?.totalWorkers ?? 0) > 0],
          ["FastAPI AI", health?.aiService?.reachable],
          ["RAG Service", health?.rag?.connected],
          ["Hardhat RPC", health?.blockchain?.connected],
          ["Mailpit SMTP", health?.smtp?.reachable],
          ["n8n", health?.n8n?.connected],
        ].map(([name, ok]) => (
          <Card key={String(name)}>
            <CardHeader className="p-3">
              <div className="text-[11px] text-slate-400 truncate">{name}</div>
              <Badge className="w-fit mt-1" variant={ok ? "success" : "danger"}>
                {ok ? "CONNECTED" : "OFFLINE"}
              </Badge>
            </CardHeader>
          </Card>
        ))}
      </div>

      {health?.redisQueues?.queues && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">BullMQ Queue &amp; Worker Monitor</CardTitle>
              <Badge variant={(health.redisQueues.totalWorkers ?? 0) > 0 ? "success" : "warning"}>
                Active Workers: {health.redisQueues.totalWorkers ?? 0}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
                <tr>
                  <th className="p-3">Queue</th>
                  <th className="p-3">Workers</th>
                  <th className="p-3">Waiting</th>
                  <th className="p-3">Active</th>
                  <th className="p-3">Delayed</th>
                  <th className="p-3">Completed</th>
                  <th className="p-3">Failed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {Object.entries(health.redisQueues.queues).map(([qName, counts]: [string, any]) => (
                  <tr key={qName}>
                    <td className="p-3 font-medium">{qName}</td>
                    <td className="p-3 text-cyan-300">{counts.workers ?? 0}</td>
                    <td className="p-3">{counts.waiting}</td>
                    <td className="p-3">{counts.active}</td>
                    <td className="p-3">{counts.delayed ?? 0}</td>
                    <td className="p-3 text-emerald-300">{counts.completed}</td>
                    <td className="p-3 text-rose-300">{counts.failed}</td>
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

export function AdminUsersPage() {
  const qc = useQueryClient();
  const { data: users } = useQuery({
    queryKey: ["admin-users"],
    queryFn: async () => (await api.get("/admin/users")).data.users,
  });

  const changeRole = async (id: string, role: string) => {
    await api.patch(`/admin/users/${id}/role`, { role });
    void qc.invalidateQueries({ queryKey: ["admin-users"] });
  };

  const toggleSuspend = async (id: string, suspended: boolean) => {
    await api.patch(`/admin/users/${id}/suspend`, { suspended, reason: suspended ? "Admin suspension" : undefined });
    void qc.invalidateQueries({ queryKey: ["admin-users"] });
  };

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-white">User Management</h1>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">User</th><th className="p-3">Role</th><th className="p-3">Status</th><th className="p-3">2FA</th><th className="p-3">Activity</th><th className="p-3">Actions</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(users || []).map((u: any) => (
                <tr key={u.id}>
                  <td className="p-3">
                    <div className="font-medium text-white">{u.fullName}</div>
                    <div className="text-slate-400">{u.email}</div>
                  </td>
                  <td className="p-3">
                    <select
                      className="h-8 rounded border border-slate-700 bg-slate-950 px-2"
                      value={u.role?.name}
                      onChange={(e) => changeRole(u.id, e.target.value)}
                    >
                      <option value="USER">USER</option>
                      <option value="RESEARCHER">RESEARCHER</option>
                      <option value="INVESTIGATOR">INVESTIGATOR</option>
                      <option value="ADMIN">ADMIN</option>
                    </select>
                  </td>
                  <td className="p-3">
                    <Badge variant={u.isSuspended ? "danger" : "success"}>{u.isSuspended ? "SUSPENDED" : "ACTIVE"}</Badge>
                  </td>
                  <td className="p-3">{u.twoFactorEnabled ? "Enabled" : "Off"}</td>
                  <td className="p-3 text-slate-400">{u._count?.analyses ?? 0} analyses</td>
                  <td className="p-3">
                    <Button size="sm" variant={u.isSuspended ? "outline" : "destructive"} onClick={() => toggleSuspend(u.id, !u.isSuspended)}>
                      {u.isSuspended ? "Restore" : "Suspend"}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function AdminRolesPage() {
  const { data: roles } = useQuery({
    queryKey: ["admin-roles"],
    queryFn: async () => (await api.get("/admin/roles")).data.roles,
  });
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-white">Role &amp; Permission Matrix</h1>
      <div className="grid gap-4 md:grid-cols-2">
        {(roles || []).map((r: any) => (
          <Card key={r.id}>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">{r.name}</CardTitle>
                <Badge>{r._count?.users ?? 0} users</Badge>
              </div>
              <CardDescription>{r.description}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-1.5">
              {(r.permissions || []).map((rp: any) => (
                <Badge key={rp.permission.id} variant="neutral">{rp.permission.code}</Badge>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function AdminAnalysisMonitoringPage() {
  return <AnalysisHistoryPage />;
}

export function AdminModelsMonitoringPage() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["admin-models"],
    queryFn: async () => (await api.get("/admin/models")).data,
  });

  const unloadModels = async () => {
    await api.post("/admin/models/unload");
    void qc.invalidateQueries({ queryKey: ["admin-models"] });
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">AI Model &amp; GPU VRAM Monitoring</h1>
          <p className="text-sm text-slate-400">6 GB VRAM single-model guard status and pretrained model telemetry.</p>
        </div>
        <Button size="sm" variant="secondary" onClick={unloadModels}>Unload Active GPU Model</Button>
      </div>
      {data?.liveAiService && (
        <Card>
          <CardHeader><CardTitle className="text-base">FastAPI AI Runtime</CardTitle></CardHeader>
          <CardContent className="text-xs text-slate-300 space-y-2">
            <div>Status: <Badge variant={data.liveAiService.reachable ? "success" : "danger"}>{data.liveAiService.status}</Badge></div>
            <div>Active Modality in VRAM: {data.liveAiService.activeModality || "None (Idle)"}</div>
            {data.liveAiService.gpu && (
              <div className="grid gap-3 sm:grid-cols-4 pt-1">
                <div className="rounded border border-slate-800 bg-slate-950 p-3">
                  <div className="text-slate-400">GPU Accelerator</div>
                  <div className="font-semibold text-white truncate">
                    {String(data.liveAiService.gpu.device_name || (data.liveAiService.gpu.cuda_available ? "CUDA Device" : "CPU Fallback"))}
                  </div>
                </div>
                <div className="rounded border border-slate-800 bg-slate-950 p-3">
                  <div className="text-slate-400">VRAM Allocated / Total</div>
                  <div className="font-semibold text-cyan-300">
                    {data.liveAiService.gpu.vram_allocated_mb ?? 0} MB / {data.liveAiService.gpu.vram_total_mb ?? "—"} MB
                  </div>
                </div>
                <div className="rounded border border-slate-800 bg-slate-950 p-3">
                  <div className="text-slate-400">VRAM Reserved</div>
                  <div className="font-semibold text-amber-300">
                    {data.liveAiService.gpu.vram_reserved_mb ?? 0} MB
                  </div>
                </div>
                <div className="rounded border border-slate-800 bg-slate-950 p-3">
                  <div className="text-slate-400">Max Peak Recorded</div>
                  <div className="font-semibold text-emerald-300">
                    {Math.max(
                      0,
                      ...((data.liveModelsTelemetry?.models || []).map((m: any) => Number(m.last_peak_vram_mb || 0)))
                    )} MB
                  </div>
                </div>
              </div>
            )}
            {Array.isArray(data.liveModelsTelemetry?.models) && (
              <div className="grid gap-3 md:grid-cols-2 pt-2">
                {data.liveModelsTelemetry.models.map((m: any) => (
                  <div key={m.modality} className="rounded border border-slate-800 bg-slate-950/70 p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-white">{m.modality}: {m.model_name}</span>
                      <Badge variant={m.loaded_in_memory ? "success" : "neutral"}>{m.loaded_in_memory ? "LOADED" : "UNLOADED"}</Badge>
                    </div>
                    <div className="text-slate-400">License: {m.license} • Peak VRAM: {m.last_peak_vram_mb ? `${m.last_peak_vram_mb} MB` : "—"}</div>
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

export function AdminBlockchainMonitoringPage() {
  const qc = useQueryClient();
  const [reconResult, setReconResult] = useState<any>(null);
  const [reconLoading, setReconLoading] = useState(false);

  const { data: health } = useQuery({
    queryKey: ["blockchain-status"],
    queryFn: async () => (await api.get("/blockchain/status")).data,
  });
  const { data: records } = useQuery({
    queryKey: ["blockchain-records"],
    queryFn: async () => (await api.get("/blockchain/records")).data.records,
  });
  const { data: dashData } = useQuery({
    queryKey: ["admin-dashboard-chain"],
    queryFn: async () => (await api.get("/admin/dashboard")).data.stats?.blockchain,
  });

  const handleReconcile = async () => {
    setReconLoading(true);
    try {
      const res = await api.post("/blockchain/reconcile");
      setReconResult(res.data.summary);
      void qc.invalidateQueries({ queryKey: ["blockchain-records"] });
      void qc.invalidateQueries({ queryKey: ["admin-dashboard-chain"] });
    } finally {
      setReconLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-white">Blockchain Registry Monitoring</h1>
        <Button size="sm" variant="secondary" onClick={handleReconcile} disabled={reconLoading}>
          {reconLoading ? "Reconciling..." : "Reconcile Chain & DB"}
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-4 text-xs">
        <Card><CardHeader className="pb-2"><CardDescription>Total Records</CardDescription><CardTitle className="text-xl text-cyan-300">{dashData?.total ?? (records || []).length}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Confirmed On-Chain</CardDescription><CardTitle className="text-xl text-emerald-300">{dashData?.confirmed ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Pending / Confirming</CardDescription><CardTitle className="text-xl text-amber-300">{dashData?.pending ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Failed / Reverted / Mismatch</CardDescription><CardTitle className="text-xl text-rose-300">{dashData?.failed ?? 0}</CardTitle></CardHeader></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Smart Contract Network Status</CardTitle></CardHeader>
        <CardContent className="text-xs space-y-1.5 text-slate-300">
          <div className="flex flex-wrap items-center gap-2">
            Connection: <Badge variant={health?.connected ? "success" : "danger"}>{health?.connected ? "CONNECTED" : health?.errorCode || "OFFLINE"}</Badge>
            {health?.isLocalDevelopmentChain && <Badge variant="warning">Local Hardhat Dev (Not Public Chain)</Badge>}
            {health?.contractPaused && <Badge variant="danger">CONTRACT PAUSED</Badge>}
          </div>
          <div>Environment: {health?.networkEnvironmentLabel || `${health?.network} (Chain ${health?.chainId})`}</div>
          <div>Contract: <span className="font-mono">{health?.contractAddress || "Not deployed"}</span></div>
          <div>Block Number: {health?.blockNumber ?? "—"} • Total Registered: {health?.totalRegistered ?? "—"}</div>
          {dashData?.lastVerified?.lastVerifiedAt && (
            <div className="text-slate-400">
              Last Verification: {new Date(dashData.lastVerified.lastVerifiedAt).toLocaleString()} ({dashData.lastVerified.verificationStatus})
            </div>
          )}
          {health?.error && <div className="text-rose-300">RPC Note: {health.error}</div>}
          {reconResult && (
            <div className="mt-2 rounded border border-cyan-500/30 bg-cyan-500/10 p-2 text-cyan-200">
              Reconciliation Checked: {reconResult.checkedCount} • Recovered: {reconResult.recoveredConfirmed} • Reverted: {reconResult.markedReverted} • Mismatches: {reconResult.mismatchesDetected}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">Status</th><th className="p-3">Event</th><th className="p-3">SHA-256</th><th className="p-3">Tx Hash</th><th className="p-3">Block</th><th className="p-3">Gas</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(records || []).map((r: any) => (
                <tr key={r.id}>
                  <td className="p-3"><Badge variant={r.status === "CONFIRMED" ? "success" : ["PENDING", "SUBMITTED", "CONFIRMING"].includes(r.status) ? "warning" : "danger"}>{r.status}</Badge></td>
                  <td className="p-3">{r.eventVerified ? "Verified" : r.failureCode || "Unverified"}</td>
                  <td className="p-3 font-mono">{shortHash(r.sha256Hash, 10)}</td>
                  <td className="p-3 font-mono">{r.transactionHash ? shortHash(r.transactionHash, 10) : "—"}</td>
                  <td className="p-3">{r.blockNumber ?? "—"}</td>
                  <td className="p-3 font-mono">{r.gasUsed ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function AdminAuditLogsPage() {
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const { data: logsResp } = useQuery({
    queryKey: ["admin-audit-logs", page, filter, statusFilter],
    queryFn: async () =>
      (
        await api.get("/admin/audit-logs", {
          params: {
            page,
            limit: 30,
            ...(filter.trim() ? { q: filter.trim() } : {}),
            ...(statusFilter ? { status: statusFilter } : {}),
          },
        })
      ).data,
  });
  const logs = logsResp?.auditLogs || [];
  const pagination = logsResp?.pagination || { page: 1, totalPages: 1, total: logs.length };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-white">Security Audit Logs</h1>
        <div className="flex flex-wrap gap-2">
          <input
            aria-label="Filter audit logs"
            className="h-9 rounded-md border border-slate-700 bg-slate-950 px-3 text-xs"
            placeholder="Search action or resource..."
            value={filter}
            onChange={(e) => {
              setPage(1);
              setFilter(e.target.value);
            }}
          />
          <select
            aria-label="Filter audit status"
            className="h-9 rounded-md border border-slate-700 bg-slate-950 px-2 text-xs"
            value={statusFilter}
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value);
            }}
          >
            <option value="">All Statuses</option>
            <option value="SUCCESS">SUCCESS</option>
            <option value="FAILURE">FAILURE</option>
            <option value="BLOCKED">BLOCKED</option>
          </select>
        </div>
      </div>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">Time</th><th className="p-3">Actor</th><th className="p-3">Action</th><th className="p-3">Resource</th><th className="p-3">Correlation</th><th className="p-3">Status</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {logs.map((l: any) => (
                <tr key={l.id}>
                  <td className="p-3 text-slate-400">{new Date(l.createdAt).toLocaleString()}</td>
                  <td className="p-3">{l.actor?.email || l.actorType}</td>
                  <td className="p-3 font-mono text-cyan-300">{l.action}</td>
                  <td className="p-3">{l.resourceType}</td>
                  <td className="p-3 font-mono text-slate-500">{l.correlationId ? l.correlationId.slice(0, 8) : "—"}</td>
                  <td className="p-3"><Badge variant={l.status === "SUCCESS" ? "success" : "danger"}>{l.status}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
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

export function AdminConfigPage() {
  const { data } = useQuery({
    queryKey: ["admin-config"],
    queryFn: async () => (await api.get("/admin/config")).data.config,
  });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold text-white">System Configuration</h1>
      <Card>
        <CardContent className="p-4">
          <pre className="text-xs text-slate-300 overflow-auto">{JSON.stringify(data || {}, null, 2)}</pre>
        </CardContent>
      </Card>
    </div>
  );
}

export function PracticalAIToolsPage() {
  const qc = useQueryClient();
  const { data: statusData, refetch } = useQuery({
    queryKey: ["practical-ai-status"],
    queryFn: async () => (await api.get("/integrations/status")).data.tools,
  });
  const { data: n8nHist } = useQuery({
    queryKey: ["n8n-history"],
    queryFn: async () => (await api.get("/integrations/n8n/history")).data.executions,
  });
  const { data: mcpHist } = useQuery({
    queryKey: ["mcp-history"],
    queryFn: async () => (await api.get("/integrations/mcp/history")).data.executions,
  });
  const { data: ragDocs } = useQuery({
    queryKey: ["rag-docs"],
    queryFn: async () => (await api.get("/rag/documents")).data.documents,
  });
  const { data: openclawData } = useQuery({
    queryKey: ["openclaw-status"],
    queryFn: async () => (await api.get("/integrations/openclaw/status")).data,
  });

  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const triggerRagIngest = async () => {
    const res = await api.post("/rag/ingest");
    setActionMsg(`RAG re-indexed ${res.data.documents_indexed} docs (${res.data.chunks_indexed} chunks).`);
    void qc.invalidateQueries({ queryKey: ["rag-docs"] });
    void refetch();
  };

  const triggerDailySummary = async () => {
    const res = await api.post("/integrations/n8n/trigger-summary");
    setActionMsg(`n8n daily summary dispatch status: ${res.data.status}`);
    void qc.invalidateQueries({ queryKey: ["n8n-history"] });
  };

  const decideApproval = async (id: string, decision: "APPROVED" | "REJECTED") => {
    await api.patch(`/integrations/openclaw/approvals/${id}`, { decision });
    void qc.invalidateQueries({ queryKey: ["openclaw-status"] });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Practical AI Tools</h1>
          <p className="text-sm text-slate-400">Live connection checks and execution logs for n8n, MCP, RAG, and OpenClaw.</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => refetch()}>Re-Test Connections</Button>
          <Button size="sm" variant="secondary" onClick={triggerRagIngest}>Re-Index RAG Docs</Button>
          <Button size="sm" onClick={triggerDailySummary}>Test n8n Summary</Button>
        </div>
      </div>

      {actionMsg && <div className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 p-3 text-xs text-cyan-200">{actionMsg}</div>}

      <Card>
        <CardHeader><CardTitle className="text-base">Integration Connection Matrix</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">Tool</th><th className="p-3">Integration</th><th className="p-3">Status</th><th className="p-3">Diagnostic Detail</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(statusData || []).map((t: any) => (
                <tr key={t.key}>
                  <td className="p-3 font-semibold text-white">{t.name}</td>
                  <td className="p-3">{t.integration}</td>
                  <td className="p-3">
                    <Badge variant={t.status === "CONNECTED" ? "success" : t.status === "BLOCKED" ? "warning" : "danger"}>
                      {t.status}
                    </Badge>
                  </td>
                  <td className="p-3 text-slate-400">{t.error || (t.connected ? "Verified reachable" : "Not connected")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">n8n Workflow Execution History ({(n8nHist || []).length})</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-xs max-h-64 overflow-y-auto">
            {(n8nHist || []).map((e: any) => (
              <div key={e.id} className="rounded border border-slate-800 bg-slate-950/60 p-2.5 flex justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-200">{e.workflowName}</div>
                  <div className="text-slate-400">{e.errorMessage || e.eventId}</div>
                </div>
                <Badge variant={e.status === "SUCCESS" ? "success" : "warning"}>{e.status}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">MCP Tool Execution History ({(mcpHist || []).length})</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-xs max-h-64 overflow-y-auto">
            {(mcpHist || []).map((m: any) => (
              <div key={m.id} className="rounded border border-slate-800 bg-slate-950/60 p-2.5 flex justify-between gap-2">
                <div>
                  <div className="font-mono text-cyan-300">{m.toolName}</div>
                  <div className="text-slate-400">{m.actor?.email || m.roleName} • {m.durationMs ?? "—"} ms</div>
                </div>
                <Badge variant={m.status === "SUCCESS" ? "success" : "danger"}>{m.status}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">RAG Knowledge Base Documents ({(ragDocs || []).length})</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-xs max-h-64 overflow-y-auto">
            {(ragDocs || []).map((d: any) => (
              <div key={d.id} className="rounded border border-slate-800 bg-slate-950/60 p-2.5 flex justify-between">
                <span>{d.title} ({d.chunkCount} chunks)</span>
                <Badge variant={d.isConfidential ? "warning" : "neutral"}>{d.isConfidential ? "Restricted" : "Standard"}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">OpenClaw Guardrails &amp; Approvals</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-xs max-h-64 overflow-y-auto">
            <div className="text-slate-400">Gateway Status: {openclawData?.status || "BLOCKED"}</div>
            {(openclawData?.approvals || []).map((a: any) => (
              <div key={a.id} className="rounded border border-slate-800 bg-slate-950/60 p-2.5 space-y-1.5">
                <div className="flex justify-between">
                  <span className="font-semibold text-slate-200">{a.actionType}</span>
                  <Badge variant={a.status === "APPROVED" ? "success" : a.status === "REJECTED" ? "danger" : "warning"}>{a.status}</Badge>
                </div>
                <div className="text-slate-400">{a.rationale}</div>
                {a.status === "PENDING_APPROVAL" && (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => decideApproval(a.id, "APPROVED")}>Approve</Button>
                    <Button size="sm" variant="destructive" onClick={() => decideApproval(a.id, "REJECTED")}>Reject</Button>
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
