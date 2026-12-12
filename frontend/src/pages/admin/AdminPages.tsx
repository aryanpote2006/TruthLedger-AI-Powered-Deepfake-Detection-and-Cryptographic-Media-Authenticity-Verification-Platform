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
        <p className="text-sm text-slate-400">Real-time database statistics, service health, and BullMQ queue telemetry.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader><CardDescription>Users (Suspended)</CardDescription><CardTitle className="text-2xl text-cyan-300">{s.users?.total ?? 0} ({s.users?.suspended ?? 0})</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Media / Analyses</CardDescription><CardTitle className="text-2xl text-emerald-300">{s.media?.total ?? 0} / {s.analyses?.total ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Blockchain Confirmed</CardDescription><CardTitle className="text-2xl text-amber-300">{s.blockchain?.confirmed ?? 0} / {s.blockchain?.total ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Reports / Cases</CardDescription><CardTitle className="text-2xl text-white">{s.reports?.total ?? 0} / {s.cases?.total ?? 0}</CardTitle></CardHeader></Card>
      </div>

      <div className="grid gap-4 md:grid-cols-5">
        {[
          ["PostgreSQL 18", health?.database?.connected],
          ["WSL2 Redis 8", health?.redisQueues?.redisConnected],
          ["FastAPI AI", health?.aiService?.reachable],
          ["Blockchain RPC", health?.blockchain?.connected],
          ["Mailpit SMTP", health?.smtp?.reachable],
        ].map(([name, ok]) => (
          <Card key={String(name)}>
            <CardHeader className="p-4">
              <div className="text-xs text-slate-400">{name}</div>
              <Badge className="w-fit mt-1" variant={ok ? "success" : "danger"}>
                {ok ? "CONNECTED" : "OFFLINE"}
              </Badge>
            </CardHeader>
          </Card>
        ))}
      </div>

      {health?.redisQueues?.queues && (
        <Card>
          <CardHeader><CardTitle className="text-base">BullMQ Queue Monitor</CardTitle></CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
                <tr><th className="p-3">Queue</th><th className="p-3">Waiting</th><th className="p-3">Active</th><th className="p-3">Completed</th><th className="p-3">Failed</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {Object.entries(health.redisQueues.queues).map(([qName, counts]: [string, any]) => (
                  <tr key={qName}>
                    <td className="p-3 font-medium">{qName}</td>
                    <td className="p-3">{counts.waiting}</td>
                    <td className="p-3">{counts.active}</td>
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
          <CardContent className="text-xs text-slate-300 space-y-1">
            <div>Status: <Badge variant={data.liveAiService.reachable ? "success" : "danger"}>{data.liveAiService.status}</Badge></div>
            <div>Active Modality in VRAM: {data.liveAiService.activeModality || "None (Idle)"}</div>
            {data.liveAiService.gpu && <pre className="mt-2 rounded bg-slate-950 p-3">{JSON.stringify(data.liveAiService.gpu, null, 2)}</pre>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function AdminBlockchainMonitoringPage() {
  const { data: health } = useQuery({
    queryKey: ["blockchain-status"],
    queryFn: async () => (await api.get("/blockchain/status")).data,
  });
  const { data: records } = useQuery({
    queryKey: ["blockchain-records"],
    queryFn: async () => (await api.get("/blockchain/records")).data.records,
  });

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-white">Blockchain Registry Monitoring</h1>
      <Card>
        <CardHeader><CardTitle className="text-base">Smart Contract Network Status</CardTitle></CardHeader>
        <CardContent className="text-xs space-y-1 text-slate-300">
          <div>Connection: <Badge variant={health?.connected ? "success" : "danger"}>{health?.connected ? "CONNECTED" : "OFFLINE"}</Badge></div>
          <div>Network: {health?.network} (Chain {health?.chainId})</div>
          <div>Contract: <span className="font-mono">{health?.contractAddress || "Not deployed"}</span></div>
          <div>Block Number: {health?.blockNumber ?? "—"} • Total Registered: {health?.totalRegistered ?? "—"}</div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">Status</th><th className="p-3">SHA-256</th><th className="p-3">Tx Hash</th><th className="p-3">Block</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(records || []).map((r: any) => (
                <tr key={r.id}>
                  <td className="p-3"><Badge variant={r.status === "CONFIRMED" ? "success" : "danger"}>{r.status}</Badge></td>
                  <td className="p-3 font-mono">{shortHash(r.sha256Hash, 10)}</td>
                  <td className="p-3 font-mono">{shortHash(r.transactionHash, 10)}</td>
                  <td className="p-3">{r.blockNumber ?? "—"}</td>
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
  const [filter, setFilter] = useState("");
  const { data: logs } = useQuery({
    queryKey: ["admin-audit-logs", filter],
    queryFn: async () => (await api.get("/admin/audit-logs", { params: filter ? { action: filter } : {} })).data.auditLogs,
  });
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-white">Security Audit Logs</h1>
        <input
          className="h-9 rounded-md border border-slate-700 bg-slate-950 px-3 text-xs"
          placeholder="Filter by action..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">Time</th><th className="p-3">Actor</th><th className="p-3">Action</th><th className="p-3">Resource</th><th className="p-3">Status</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(logs || []).map((l: any) => (
                <tr key={l.id}>
                  <td className="p-3 text-slate-400">{new Date(l.createdAt).toLocaleString()}</td>
                  <td className="p-3">{l.actor?.email || l.actorType}</td>
                  <td className="p-3 font-mono text-cyan-300">{l.action}</td>
                  <td className="p-3">{l.resourceType}</td>
                  <td className="p-3"><Badge variant={l.status === "SUCCESS" ? "success" : "danger"}>{l.status}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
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
