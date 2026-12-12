import React, { useState } from "react";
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
  const openCount = (cases || []).filter((c: any) => c.status === "OPEN").length;
  const escalatedCount = (cases || []).filter((c: any) => c.status === "ESCALATED").length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Investigator Console</h1>
        <p className="text-sm text-slate-400">Forensic case management, immutable evidence custody, and verification timelines.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardHeader><CardDescription>Total Cases</CardDescription><CardTitle className="text-2xl text-cyan-300">{(cases || []).length}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Open Cases</CardDescription><CardTitle className="text-2xl text-emerald-300">{openCount}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Escalated Cases</CardDescription><CardTitle className="text-2xl text-rose-300">{escalatedCount}</CardTitle></CardHeader></Card>
      </div>
    </div>
  );
}

export function InvestigationCasesPage() {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("MEDIUM");

  const { data: cases } = useQuery({
    queryKey: ["cases-list"],
    queryFn: async () => (await api.get("/cases")).data.cases,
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
      <div>
        <h1 className="text-2xl font-bold text-white">Investigation Cases</h1>
        <p className="text-sm text-slate-400">Create and triage forensic media investigations.</p>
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
                </div>
              </div>
            </CardHeader>
            <CardContent className="text-xs text-slate-400">
              Evidence items attached: {c._count?.evidence ?? 0} • Created by {c.createdBy?.fullName}
            </CardContent>
          </Card>
        ))}
      </div>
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
