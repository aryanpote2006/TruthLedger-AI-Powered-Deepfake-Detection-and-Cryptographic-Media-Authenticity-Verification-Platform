import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileDown, FileSearch, Loader2, UploadCloud } from "lucide-react";
import { api } from "@/lib/api";
import { formatBytes, shortHash } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AudioForensicsPanel,
  EvidenceIntegrityPanel,
  IndicatorsPanel,
  MetadataExplorerPanel,
  VideoTimelinePanel,
} from "@/components/forensics/ForensicPanels";

export function ForensicsDashboardPage() {
  const { id: routeId } = useParams();
  const qc = useQueryClient();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [modality, setModality] = useState<"IMAGE" | "VIDEO" | "AUDIO">("IMAGE");
  const [activeId, setActiveId] = useState<string | null>(routeId || null);
  const [submitting, setSubmitting] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"metadata" | "indicators" | "timeline" | "acoustics" | "integrity">("metadata");

  useEffect(() => {
    if (routeId) setActiveId(routeId);
  }, [routeId]);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  const { data: recentRecords } = useQuery({
    queryKey: ["forensic-records-list"],
    queryFn: async () => (await api.get("/forensics")).data.forensicRecords,
  });

  const { data: activeRecord } = useQuery({
    queryKey: ["forensic-record-detail", activeId],
    enabled: Boolean(activeId),
    queryFn: async () => (await api.get(`/forensics/${activeId}`)).data.forensicRecord,
    refetchInterval: (q) => {
      const st = q.state.data?.status;
      return st === "PENDING" || st === "QUEUED" || st === "PROCESSING" ? 1500 : false;
    },
  });

  const onFilePick = (file: File | null) => {
    setError(null);
    setSelectedFile(file);
    if (!file) return;
    const ext = file.name.split(".").pop()?.toLowerCase() || "";
    if (file.type.startsWith("video/") || ["mp4", "mov", "mkv", "avi", "webm"].includes(ext)) {
      setModality("VIDEO");
    } else if (file.type.startsWith("audio/") || ["wav", "mp3", "flac", "m4a", "aac", "ogg", "opus"].includes(ext)) {
      setModality("AUDIO");
    } else {
      setModality("IMAGE");
    }
  };

  const handleRunForensics = async () => {
    if (!selectedFile) return;
    setError(null);
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("sync", "true");
      const res = await api.post(`/forensics/${modality.toLowerCase()}`, formData);
      const rec = res.data.forensicRecord;
      setActiveId(rec.id);
      if (rec.modality === "VIDEO") setTab("timeline");
      else if (rec.modality === "AUDIO") setTab("acoustics");
      else setTab("metadata");
      void qc.invalidateQueries({ queryKey: ["forensic-records-list"] });
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message ||
          "Forensic inspection failed"
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportPdf = async () => {
    if (!activeRecord?.id) return;
    setDownloadingPdf(true);
    setError(null);
    try {
      const res = await api.post(`/forensics/${activeRecord.id}/report`, {}, { responseType: "arraybuffer" });
      const contentType = String(res.headers["content-type"] || "");
      if (contentType.includes("application/json")) {
        const parsed = JSON.parse(new TextDecoder().decode(res.data));
        const rep = parsed.report;
        const dl = await api.get(`/reports/${rep.id}/download`, { responseType: "blob" });
        const url = window.URL.createObjectURL(new Blob([dl.data], { type: "application/pdf" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `${rep.reportCode}.pdf`;
        a.click();
        window.URL.revokeObjectURL(url);
      } else {
        const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `truthledger-forensic-${activeRecord.id}.pdf`;
        a.click();
        window.URL.revokeObjectURL(url);
      }
    } catch {
      setError("Failed to generate 12-section forensic PDF report.");
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white flex items-center gap-2">
          <FileSearch className="h-6 w-6 text-cyan-400" />
          Digital Forensics &amp; Metadata Lab
        </h1>
        <p className="text-sm text-slate-400">
          CPU-isolated container inspection, EXIF/DQT/ELA image forensics, FFprobe video timeline analysis, and acoustic forensics.
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Run Digital Forensic Inspection</CardTitle>
            <CardDescription>
              Supports JPEG, PNG, WebP, TIFF, BMP, MP4, MOV, MKV, AVI, WebM, WAV, MP3, FLAC, M4A, AAC, OGG, OPUS. Original files are preserved read-only.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-700 bg-slate-950/50 p-6 cursor-pointer hover:border-cyan-500/60 transition">
              <UploadCloud className="h-8 w-8 text-cyan-400 mb-2" />
              <span className="text-sm font-medium text-slate-200">
                {selectedFile ? `${selectedFile.name} (${formatBytes(selectedFile.size)})` : "Choose or drop media evidence file"}
              </span>
              <span className="text-xs text-slate-400 mt-1">Zero GPU model loading • Preserves untouched original evidence SHA-256</span>
              <input
                type="file"
                className="hidden"
                accept="image/*,video/*,audio/*,.tif,.tiff,.bmp,.mkv,.avi,.webm,.m4a,.aac,.ogg,.opus"
                onChange={(e) => onFilePick(e.target.files?.[0] || null)}
              />
            </label>

            {previewUrl && selectedFile && (
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 flex justify-center">
                {modality === "IMAGE" && <img src={previewUrl} alt="Evidence preview" className="max-h-48 rounded object-contain" />}
                {modality === "VIDEO" && <video src={previewUrl} controls className="max-h-48 rounded" />}
                {modality === "AUDIO" && <audio src={previewUrl} controls className="w-full" />}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-400">Pipeline:</span>
                {(["IMAGE", "VIDEO", "AUDIO"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModality(m)}
                    className={`rounded px-2.5 py-1 border ${
                      modality === m
                        ? "border-cyan-500 bg-cyan-500/20 text-cyan-300"
                        : "border-slate-800 bg-slate-900 text-slate-400"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <Button onClick={handleRunForensics} disabled={!selectedFile || submitting}>
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {submitting ? "Inspecting Container..." : "Run CPU Forensics"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent Forensic Inspections</CardTitle>
            <CardDescription>Click any record to inspect metadata &amp; findings.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 max-h-72 overflow-y-auto text-xs">
            {(recentRecords || []).length === 0 ? (
              <div className="text-slate-400">No forensic inspections stored yet.</div>
            ) : (
              recentRecords.map((r: any) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setActiveId(r.id)}
                  className={`w-full text-left rounded-lg border p-2.5 flex items-center justify-between gap-2 transition ${
                    activeId === r.id
                      ? "border-cyan-500/60 bg-cyan-500/10"
                      : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-200 truncate">{r.media?.originalFilename || r.id}</div>
                    <div className="text-slate-400">
                      {r.modality} • {shortHash(r.originalSha256, 8)}
                    </div>
                  </div>
                  <Badge variant={r.status === "COMPLETED" ? "success" : r.status === "FAILED" ? "danger" : "neutral"}>
                    {r.status}
                  </Badge>
                </button>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {activeRecord && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div>
              <div className="text-sm font-semibold text-white">
                {activeRecord.media?.originalFilename || activeRecord.id}
              </div>
              <div className="text-xs text-slate-400">
                SHA-256: <span className="font-mono text-emerald-300">{activeRecord.originalSha256}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={activeRecord.status === "COMPLETED" ? "success" : "warning"}>
                {activeRecord.status}
              </Badge>
              <Button size="sm" variant="outline" onClick={handleExportPdf} disabled={downloadingPdf}>
                <FileDown className="h-4 w-4" />
                {downloadingPdf ? "Exporting PDF..." : "Export 12-Section PDF"}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-2 text-xs">
            {[
              ["metadata", "Metadata Explorer"],
              ["indicators", `Indicators (${(activeRecord.indicators || []).length})`],
              ...(activeRecord.modality === "VIDEO" ? [["timeline", `Video Timeline (${(activeRecord.timeline || []).length})`]] : []),
              ...(activeRecord.modality === "AUDIO" ? [["acoustics", "Audio Spectrogram & Signals"]] : []),
              ["integrity", "Evidence Integrity & Custody"],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key as typeof tab)}
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  tab === key
                    ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                    : "text-slate-400 hover:text-slate-200 border border-transparent"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "metadata" && (
            <MetadataExplorerPanel
              metadata={activeRecord.metadata || {}}
              sensitiveMetadata={activeRecord.sensitiveMetadata}
              sensitiveAccessGranted={activeRecord.sensitiveAccessGranted}
              metadataClassification={activeRecord.metadataClassification}
            />
          )}
          {tab === "indicators" && <IndicatorsPanel indicators={activeRecord.indicators || []} />}
          {tab === "timeline" && (
            <VideoTimelinePanel
              timeline={activeRecord.timeline || []}
              sampledFrames={(activeRecord.metadata?.sampled_frames as Array<Record<string, unknown>>) || []}
              metadata={activeRecord.metadata || {}}
            />
          )}
          {tab === "acoustics" && (
            <AudioForensicsPanel
              metadata={activeRecord.metadata || {}}
              spectrogram={activeRecord.spectrogram}
            />
          )}
          {tab === "integrity" && (
            <EvidenceIntegrityPanel
              evidenceIntegrity={activeRecord.evidenceIntegrity || {}}
              engineVersion={activeRecord.engineVersion}
              toolVersions={activeRecord.toolVersions}
              forensicSummary={activeRecord.forensicSummary || {}}
            />
          )}
        </div>
      )}
    </div>
  );
}
