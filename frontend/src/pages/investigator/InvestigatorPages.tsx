import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { shortHash } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { ReportsPage, VerificationHistoryPage } from "@/pages/dashboard/UserDashboardPages";

export function InvestigatorOverviewPage() {
  const { data: cases } = useQuery({
    queryKey: ["cases-list"],
    queryFn: async () => (await api.get("/cases")).data.cases,
  });
  const { data: assignedCases } = useQuery({
    queryKey: ["cases-assigned"],
    queryFn: async () => (await api.get("/cases", { params: { assignedToMe: "true" } })).data.cases,
  });
  const openCount = (cases || []).filter((c: any) => c.status === "OPEN").length;
  const escalatedCount = (cases || []).filter((c: any) => c.status === "ESCALATED").length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-white">Investigator Console</h1>
          <p className="text-sm text-slate-400">Forensic case management, immutable evidence custody, blockchain status, and audit timelines.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm"><Link to="/investigator/cases">Manage Cases</Link></Button>
          <Button asChild size="sm" variant="outline"><Link to="/investigator/timeline">Evidence Timeline</Link></Button>
          <Button asChild size="sm" variant="outline"><Link to="/investigator/audit-logs">Audit Activity</Link></Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader><CardDescription>Total Cases</CardDescription><CardTitle className="text-2xl text-cyan-300">{(cases || []).length}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Assigned / Owned</CardDescription><CardTitle className="text-2xl text-white">{(assignedCases || []).length}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Open Cases</CardDescription><CardTitle className="text-2xl text-emerald-300">{openCount}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Escalated Cases</CardDescription><CardTitle className="text-2xl text-rose-300">{escalatedCount}</CardTitle></CardHeader></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Recent Authorized Investigation Cases</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-xs">
          {(cases || []).slice(0, 6).map((c: any) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/60 p-3">
              <div>
                <div className="font-semibold text-white">{c.caseNumber} — {c.title}</div>
                <div className="text-slate-400">Evidence items: {c._count?.evidence ?? 0} • Priority: {c.priority}</div>
              </div>
              <Badge variant={c.status === "ESCALATED" ? "danger" : "neutral"}>{c.status}</Badge>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export function InvestigationCasesPage() {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("MEDIUM");
  const [assignedOnly, setAssignedOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [q, setQ] = useState("");
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);

  const { data: cases } = useQuery({
    queryKey: ["cases-list", assignedOnly, statusFilter, q],
    queryFn: async () =>
      (
        await api.get("/cases", {
          params: {
            ...(assignedOnly ? { assignedToMe: "true" } : {}),
            ...(statusFilter ? { status: statusFilter } : {}),
            ...(q.trim() ? { q: q.trim() } : {}),
          },
        })
      ).data.cases,
  });

  const { data: caseDetail } = useQuery({
    queryKey: ["case-detail", selectedCaseId],
    enabled: Boolean(selectedCaseId),
    queryFn: async () => (await api.get(`/cases/${selectedCaseId}`)).data.investigationCase,
  });

  const createCase = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.post("/cases", { title, description, priority });
    setTitle("");
    setDescription("");
    void qc.invalidateQueries({ queryKey: ["cases-list"] });
  };

  const updateStatus = async (id: string, status: string) => {
    await api.patch(`/cases/${id}`, { status });
    void qc.invalidateQueries({ queryKey: ["cases-list"] });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-white">Investigation Cases</h1>
          <p className="text-sm text-slate-400">Create, filter, and inspect forensic case evidence inventories.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="w-48 h-9" placeholder="Filter case number/title..." value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="h-9 rounded border border-slate-700 bg-slate-900 px-2 text-xs" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="OPEN">OPEN</option>
            <option value="IN_REVIEW">IN_REVIEW</option>
            <option value="ESCALATED">ESCALATED</option>
            <option value="CLOSED">CLOSED</option>
          </select>
          <label className="text-xs text-slate-300 flex items-center gap-1.5">
            <input type="checkbox" checked={assignedOnly} onChange={(e) => setAssignedOnly(e.target.checked)} />
            Assigned to me
          </label>
        </div>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Open New Case</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={createCase} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <Input className="sm:col-span-2" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Case title" required />
              <select
                className="h-10 rounded-md border border-slate-700 bg-slate-950 px-3 text-sm"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="LOW">LOW</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="HIGH">HIGH</option>
                <option value="CRITICAL">CRITICAL</option>
              </select>
            </div>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Case scope and evidence context..." required />
            <Button type="submit" size="sm">Create Case</Button>
          </form>
        </CardContent>
      </Card>

      <div className="space-y-3">
        {(cases || []).map((c: any) => (
          <Card key={c.id}>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">{c.caseNumber} — {c.title}</CardTitle>
                  <CardDescription>{c.description}</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={c.priority === "CRITICAL" ? "danger" : "default"}>{c.priority}</Badge>
                  <select
                    className="h-8 rounded border border-slate-700 bg-slate-950 px-2 text-xs"
                    value={c.status}
                    onChange={(e) => updateStatus(c.id, e.target.value)}
                  >
                    <option value="OPEN">OPEN</option>
                    <option value="IN_REVIEW">IN_REVIEW</option>
                    <option value="ESCALATED">ESCALATED</option>
                    <option value="CLOSED">CLOSED</option>
                  </select>
                  <Button size="sm" variant="outline" onClick={() => setSelectedCaseId((cur) => (cur === c.id ? null : c.id))}>
                    {selectedCaseId === c.id ? "Hide Evidence" : "Inspect Evidence"}
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="text-xs text-slate-400">
              Evidence items attached: {c._count?.evidence ?? 0} • Created by {c.createdBy?.fullName}
            </CardContent>
          </Card>
        ))}
      </div>

      {caseDetail && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Evidence Inventory: {caseDetail.caseNumber}</CardTitle>
              <Button size="sm" variant="ghost" onClick={() => setSelectedCaseId(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {(caseDetail.evidence || []).length === 0 ? (
              <div className="text-slate-400">No evidence locked to this case yet.</div>
            ) : (
              caseDetail.evidence.map((ev: any) => (
                <div key={ev.id} className="rounded border border-slate-800 bg-slate-950/60 p-3 space-y-1">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="font-semibold text-white">{ev.media?.originalFilename} ({ev.media?.modality})</span>
                    <Badge>{ev.analysis?.prediction || ev.analysis?.status || "MEDIA_ONLY"}</Badge>
                  </div>
                  <div className="font-mono text-emerald-300">SHA-256: {ev.media?.sha256Hash}</div>
                  <div className="text-slate-300">Custody Note: {ev.chainOfCustodyNote}</div>
                  <div className="text-slate-400">
                    Blockchain: {ev.blockchainRecord?.status || "Unanchored"} • Collector: {ev.addedBy?.fullName} • {new Date(ev.collectedAt).toLocaleString()}
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function EvidenceManagementPage() {
  const qc = useQueryClient();
  const [caseId, setCaseId] = useState("");
  const [mediaId, setMediaId] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const { data: cases } = useQuery({
    queryKey: ["cases-list"],
    queryFn: async () => (await api.get("/cases")).data.cases,
  });
  const { data: media } = useQuery({
    queryKey: ["media-list-all"],
    queryFn: async () => (await api.get("/media")).data.media,
  });

  const attachEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caseId || !mediaId) return;
    await api.post(`/cases/${caseId}/evidence`, { mediaId, chainOfCustodyNote: note });
    setNote("");
    setMsg("Evidence attached to case with immutable chain-of-custody log.");
    void qc.invalidateQueries({ queryKey: ["cases-list"] });
    void qc.invalidateQueries({ queryKey: ["evidence-timeline"] });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Evidence Management</h1>
        <p className="text-sm text-slate-400">Bind verified media hashes to investigation cases without altering original evidence.</p>
      </div>
      {msg && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{msg}</div>}
      <Card>
        <CardHeader><CardTitle className="text-base">Attach Evidence to Case</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={attachEvidence} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <select className="h-10 rounded-md border border-slate-700 bg-slate-950 px-3 text-sm" value={caseId} onChange={(e) => setCaseId(e.target.value)} required>
                <option value="">Select Case...</option>
                {(cases || []).map((c: any) => <option key={c.id} value={c.id}>{c.caseNumber} - {c.title}</option>)}
              </select>
              <select className="h-10 rounded-md border border-slate-700 bg-slate-950 px-3 text-sm" value={mediaId} onChange={(e) => setMediaId(e.target.value)} required>
                <option value="">Select Media Item...</option>
                {(media || []).map((m: any) => <option key={m.id} value={m.id}>{m.originalFilename} ({shortHash(m.sha256Hash, 6)})</option>)}
              </select>
            </div>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Chain-of-custody source and acquisition note..." required />
            <Button type="submit" size="sm">Lock Evidence to Case</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export function EvidenceTimelinePage() {
  const { data: timeline } = useQuery({
    queryKey: ["evidence-timeline"],
    queryFn: async () => (await api.get("/cases/timeline/all")).data.timeline,
  });

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-white">Evidence &amp; Verification Timeline</h1>
        <p className="text-sm text-slate-400">Chronological events across custody, AI inference, SHA-256 verification, and blockchain.</p>
      </div>
      <div className="space-y-3">
        {(timeline || []).map((ev: any) => (
          <div key={ev.id} className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 flex flex-wrap justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Badge>{ev.category}</Badge>
                <span className="font-semibold text-sm text-white">{ev.title}</span>
              </div>
              <div className="text-xs text-slate-300 mt-1">{ev.detail}</div>
            </div>
            <div className="text-xs text-slate-400">{new Date(ev.timestamp).toLocaleString()}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function InvestigatorMediaVerificationPage() {
  return <VerificationHistoryPage />;
}

export function InvestigatorReportsPage() {
  return <ReportsPage />;
}

export function InvestigatorAuditActivityPage() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const { data } = useQuery({
    queryKey: ["investigator-audit-logs", page, q],
    queryFn: async () =>
      (
        await api.get("/audit-logs", {
          params: { page, limit: 25, ...(q.trim() ? { q: q.trim() } : {}) },
        })
      ).data,
  });
  const pagination = data?.pagination || { page: 1, totalPages: 1, total: 0 };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-white">Investigator Evidence Audit Activity</h1>
          <p className="text-sm text-slate-400">Scoped chronological audit logs across cases, evidence custody, forensics, and reports.</p>
        </div>
        <Input className="w-56 h-9" placeholder="Search action or resource..." value={q} onChange={(e) => { setPage(1); setQ(e.target.value); }} />
      </div>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">Time</th><th className="p-3">Actor</th><th className="p-3">Action</th><th className="p-3">Resource</th><th className="p-3">Status</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(data?.auditLogs || []).map((l: any) => (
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
