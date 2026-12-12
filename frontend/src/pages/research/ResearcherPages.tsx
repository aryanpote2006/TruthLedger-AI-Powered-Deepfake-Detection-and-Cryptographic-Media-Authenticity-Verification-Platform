import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { AnalysisHistoryPage, ReportsPage } from "@/pages/dashboard/UserDashboardPages";

export function ResearchOverviewPage() {
  const { data, isLoading } = useQuery({
    queryKey: ["research-overview"],
    queryFn: async () => (await api.get("/research/overview")).data,
  });

  if (isLoading) return <div className="text-sm text-slate-400">Loading research metrics...</div>;

  const summary = data?.summary || {};
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Research Lab Overview</h1>
        <p className="text-sm text-slate-400">Live model uncertainty, latency, and prediction distributions from PostgreSQL.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader><CardDescription>Total Analyses</CardDescription><CardTitle className="text-2xl text-cyan-300">{summary.totalAnalyses ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Completed</CardDescription><CardTitle className="text-2xl text-emerald-300">{summary.completedAnalyses ?? 0}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Uncertain Rate</CardDescription><CardTitle className="text-2xl text-amber-300">{((summary.uncertainRate ?? 0) * 100).toFixed(1)}%</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Curated Datasets</CardDescription><CardTitle className="text-2xl text-white">{summary.datasetsCount ?? 0}</CardTitle></CardHeader></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Performance by Modality</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">Modality</th><th className="p-3">Runs</th><th className="p-3">Avg Latency</th><th className="p-3">Avg Confidence</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(data?.byModality || []).map((m: any) => (
                <tr key={m.modality}>
                  <td className="p-3 font-medium">{m.modality}</td>
                  <td className="p-3">{m.count}</td>
                  <td className="p-3">{m.avgProcessingTimeMs ?? "—"} ms</td>
                  <td className="p-3">{m.avgConfidence != null ? `${(m.avgConfidence * 100).toFixed(1)}%` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function BatchAnalysisPage() {
  const qc = useQueryClient();
  const { data: mediaList } = useQuery({
    queryKey: ["media-list-all"],
    queryFn: async () => (await api.get("/media")).data.media,
  });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchResult, setBatchResult] = useState<any>(null);

  const toggle = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runBatch = async () => {
    const res = await api.post("/analyze/batch", { mediaIds: selectedIds });
    setBatchResult(res.data);
    void qc.invalidateQueries({ queryKey: ["analysis-history"] });
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Batch Analysis Queue</h1>
          <p className="text-sm text-slate-400">Select stored media items to enqueue via Redis/BullMQ workers.</p>
        </div>
        <Button onClick={runBatch} disabled={selectedIds.length === 0}>
          Queue Selected ({selectedIds.length})
        </Button>
      </div>
      {batchResult && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">
          Queued {batchResult.queuedCount} batch jobs successfully.
        </div>
      )}
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr><th className="p-3">Select</th><th className="p-3">Filename</th><th className="p-3">Modality</th><th className="p-3">MIME</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {(mediaList || []).map((m: any) => (
                <tr key={m.id}>
                  <td className="p-3">
                    <input type="checkbox" checked={selectedIds.includes(m.id)} onChange={() => toggle(m.id)} />
                  </td>
                  <td className="p-3 font-medium">{m.originalFilename}</td>
                  <td className="p-3"><Badge>{m.modality}</Badge></td>
                  <td className="p-3 text-slate-400">{m.detectedMime}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function DatasetManagementPage() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [modality, setModality] = useState<"IMAGE" | "VIDEO" | "AUDIO">("IMAGE");
  const [itemCount, setItemCount] = useState(0);
  const [description, setDescription] = useState("");

  const { data: datasets } = useQuery({
    queryKey: ["research-datasets"],
    queryFn: async () => (await api.get("/research/datasets")).data.datasets,
  });

  const createDataset = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.post("/research/datasets", { name, modality, itemCount: Number(itemCount), description });
    setName("");
    setDescription("");
    setItemCount(0);
    void qc.invalidateQueries({ queryKey: ["research-datasets"] });
  };

  const deleteDataset = async (id: string) => {
    await api.delete(`/research/datasets/${id}`);
    void qc.invalidateQueries({ queryKey: ["research-datasets"] });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Dataset Management</h1>
        <p className="text-sm text-slate-400">Register and track benchmark evaluation datasets in PostgreSQL.</p>
      </div>
      <Card>
        <CardHeader><CardTitle className="text-base">Register Dataset</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={createDataset} className="grid gap-3 sm:grid-cols-4">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Dataset name" required />
            <select
              className="h-10 rounded-md border border-slate-700 bg-slate-950 px-3 text-sm"
              value={modality}
              onChange={(e) => setModality(e.target.value as "IMAGE" | "VIDEO" | "AUDIO")}
            >
              <option value="IMAGE">IMAGE</option>
              <option value="VIDEO">VIDEO</option>
              <option value="AUDIO">AUDIO</option>
            </select>
            <Input type="number" min={0} value={itemCount} onChange={(e) => setItemCount(Number(e.target.value))} placeholder="Item count" />
            <Button type="submit">Add Dataset</Button>
            <Textarea className="sm:col-span-4" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Dataset source & evaluation notes" />
          </form>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {(datasets || []).map((d: any) => (
          <Card key={d.id}>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">{d.name}</CardTitle>
                <Button variant="ghost" size="sm" onClick={() => deleteDataset(d.id)}>
                  <Trash2 className="h-4 w-4 text-rose-400" />
                </Button>
              </div>
              <CardDescription>{d.modality} • {d.itemCount} samples</CardDescription>
            </CardHeader>
            <CardContent className="text-xs text-slate-300">{d.description || "No notes."}</CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function ModelInformationPage() {
  const { data: models } = useQuery({
    queryKey: ["research-models"],
    queryFn: async () => (await api.get("/research/models")).data.models,
  });

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-white">Pretrained AI Model Catalog</h1>
        <p className="text-sm text-slate-400">Verified architectures, licenses, checksums, and known limitations.</p>
      </div>
      <div className="grid gap-5 md:grid-cols-3">
        {(models || []).map((m: any) => (
          <Card key={m.id}>
            <CardHeader>
              <Badge className="w-fit mb-2">{m.modality}</Badge>
              <CardTitle className="text-base break-words">{m.name}</CardTitle>
              <CardDescription>{m.architecture} • {m.version}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-slate-300">
              <div><span className="text-slate-400">License:</span> {m.license}</div>
              <div><span className="text-slate-400">Formats:</span> {(m.supportedFormats || []).join(", ")}</div>
              {m.checksumSha256 && <div className="font-mono break-all text-emerald-300">SHA256: {m.checksumSha256.slice(0, 24)}...</div>}
              {Array.isArray(m.knownLimitations) && (
                <ul className="list-disc pl-4 text-slate-400 space-y-1 pt-2">
                  {m.knownLimitations.map((lim: string, i: number) => <li key={i}>{lim}</li>)}
                </ul>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function ResearchAnalysisResultsPage() {
  return <AnalysisHistoryPage />;
}

export function ResearchReportsPage() {
  return <ReportsPage />;
}
