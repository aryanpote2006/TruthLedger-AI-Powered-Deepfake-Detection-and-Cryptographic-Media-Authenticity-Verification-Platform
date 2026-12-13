import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Blocks,
  Cpu,
  FileDown,
  FileSearch,
  Fingerprint,
  Info,
  Loader2,
  ShieldAlert,
  UploadCloud,
  X,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface AnalysisWorkspaceProps {
  fixedModality?: "IMAGE" | "VIDEO" | "AUDIO";
  title: string;
  subtitle: string;
}

const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp"]);
const VIDEO_EXTS = new Set(["mp4", "mov", "qt"]);
const AUDIO_EXTS = new Set(["wav", "wave", "mp3", "flac"]);

function validateClientFile(file: File, fixedModality?: "IMAGE" | "VIDEO" | "AUDIO"): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  if (fixedModality === "IMAGE" && !IMAGE_EXTS.has(ext) && !file.type.startsWith("image/")) {
    return "Expected JPG, JPEG, PNG, or WEBP image file.";
  }
  if (fixedModality === "VIDEO" && !VIDEO_EXTS.has(ext) && !file.type.startsWith("video/")) {
    return "Expected MP4 or MOV video file.";
  }
  if (fixedModality === "AUDIO" && !AUDIO_EXTS.has(ext) && !file.type.startsWith("audio/")) {
    return "Expected WAV, MP3, or FLAC audio file.";
  }
  const maxBytes =
    fixedModality === "IMAGE" || IMAGE_EXTS.has(ext)
      ? 25 * 1024 * 1024
      : fixedModality === "AUDIO" || AUDIO_EXTS.has(ext)
        ? 50 * 1024 * 1024
        : 250 * 1024 * 1024;
  if (file.size === 0) {
    return "Selected file is empty (0 bytes).";
  }
  if (file.size > maxBytes) {
    return `File (${formatBytes(file.size)}) exceeds the ${formatBytes(maxBytes)} upload limit.`;
  }
  return null;
}

function inferPreviewModality(file: File, fixedModality?: "IMAGE" | "VIDEO" | "AUDIO"): "IMAGE" | "VIDEO" | "AUDIO" {
  if (fixedModality) return fixedModality;
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  if (file.type.startsWith("video/") || VIDEO_EXTS.has(ext)) return "VIDEO";
  if (file.type.startsWith("audio/") || AUDIO_EXTS.has(ext)) return "AUDIO";
  return "IMAGE";
}

export function AnalysisWorkspace({ fixedModality, title, subtitle }: AnalysisWorkspaceProps) {
  const qc = useQueryClient();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadedMedia, setUploadedMedia] = useState<any>(null);
  const [detectorProfile, setDetectorProfile] = useState<"auto" | "face" | "general" | "dual">("auto");
  const [activeAnalysisId, setActiveAnalysisId] = useState<string | null>(null);
  const [blockchainResult, setBlockchainResult] = useState<any>(null);
  const [blockchainVerifyResult, setBlockchainVerifyResult] = useState<any>(null);
  const [blockchainError, setBlockchainError] = useState<string | null>(null);
  const [chainLoading, setChainLoading] = useState(false);
  const [chainVerifyLoading, setChainVerifyLoading] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [generatedReport, setGeneratedReport] = useState<any>(null);
  const [showRawForensics, setShowRawForensics] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  const acceptMap: Record<string, string> = {
    IMAGE: ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp",
    VIDEO: ".mp4,.mov,video/mp4,video/quicktime",
    AUDIO: ".wav,.mp3,.flac,audio/wav,audio/mpeg,audio/flac",
  };

  const applyFileSelection = (file: File | null) => {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const validationErr = validateClientFile(file, fixedModality);
    if (validationErr) {
      setError(validationErr);
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const dropped = e.dataTransfer?.files?.[0] || null;
    applyFileSelection(dropped);
  };

  const { data: analysisData } = useQuery({
    queryKey: ["analysis-detail", activeAnalysisId],
    enabled: Boolean(activeAnalysisId),
    queryFn: async () => (await api.get(`/analyze/${activeAnalysisId}`)).data.analysis,
    refetchInterval: (query) => {
      const st = query.state.data?.status;
      return st && ["COMPLETED", "FAILED"].includes(st) ? false : 2000;
    },
  });

  const handleUploadAndAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) return;
    setError(null);
    setBlockchainResult(null);
    setBlockchainError(null);
    setGeneratedReport(null);
    setActiveAnalysisId(null);
    setUploading(true);

    try {
      const form = new FormData();
      form.append("file", selectedFile);
      const uploadRes = await api.post("/media/upload", form, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      const media = uploadRes.data.media;
      if (fixedModality && media.modality !== fixedModality) {
        setError(`Uploaded file signature is ${media.modality}, expected ${fixedModality}.`);
        setUploading(false);
        return;
      }
      setUploadedMedia(media);

      const endpoint = `/analyze/${media.modality.toLowerCase()}`;
      const analyzeRes = await api.post(
        endpoint,
        media.modality === "IMAGE"
          ? { mediaId: media.id, detectorProfile }
          : { mediaId: media.id }
      );
      setActiveAnalysisId(analyzeRes.data.analysis.id);
      void qc.invalidateQueries({ queryKey: ["dashboard-overview"] });
      void qc.invalidateQueries({ queryKey: ["analysis-history"] });
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Upload or analysis trigger failed";
      setError(msg);
    } finally {
      setUploading(false);
    }
  };

  const handleAnchorBlockchain = async () => {
    if (!uploadedMedia?.id) return;
    setChainLoading(true);
    setError(null);
    setBlockchainError(null);
    try {
      const res = await api.post("/blockchain/register", { mediaId: uploadedMedia.id });
      setBlockchainResult(res.data.record);
      setBlockchainVerifyResult(null);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Verification unavailable: blockchain RPC or signer rejected transaction";
      setBlockchainError(msg);
    } finally {
      setChainLoading(false);
    }
  };

  const handleVerifyBlockchain = async () => {
    if (!uploadedMedia?.id) return;
    setChainVerifyLoading(true);
    setBlockchainError(null);
    try {
      const res = await api.post("/blockchain/verify", { mediaId: uploadedMedia.id });
      setBlockchainVerifyResult(res.data);
      if (res.data.databaseRecord) {
        setBlockchainResult(res.data.databaseRecord);
      }
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Blockchain verification failed";
      setBlockchainError(msg);
    } finally {
      setChainVerifyLoading(false);
    }
  };

  const handleGenerateReport = async () => {
    if (!analysisData?.id) return;
    setReportLoading(true);
    setError(null);
    try {
      const res = await api.post("/reports/generate", { analysisId: analysisData.id });
      setGeneratedReport(res.data.report);
      void qc.invalidateQueries({ queryKey: ["reports-list"] });
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Report generation failed";
      setError(msg);
    } finally {
      setReportLoading(false);
    }
  };

  const handleDownloadPdf = async (reportId: string, code: string) => {
    const res = await api.get(`/reports/${reportId}/download`, { responseType: "blob" });
    const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${code}.pdf`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const rawResult = (analysisData?.rawResultJson || {}) as Record<string, any>;
  const predBadgeVariant =
    analysisData?.prediction === "FAKE"
      ? "danger"
      : analysisData?.prediction === "REAL"
        ? "success"
        : "warning";
  const forensics = (analysisData?.media?.forensicsJson || uploadedMedia?.forensics || {}) as Record<string, any>;
  const inconsistencies = (analysisData?.media?.metadataInconsistencies || uploadedMedia?.metadataInconsistencies || []) as Array<any>;
  const temporalSegments = Array.isArray(rawResult.temporal_segments) ? rawResult.temporal_segments : [];
  const audioWindows = Array.isArray(rawResult.window_results) ? rawResult.window_results : [];
  const signalMetrics = rawResult.signal_metrics as Record<string, any> | undefined;
  const detectorSignals = rawResult.detector_signals as Record<string, any> | undefined;
  const perFacePredictions = Array.isArray(rawResult.per_face_predictions) ? rawResult.per_face_predictions : [];
  const limitations: string[] = Array.isArray(analysisData?.knownLimitations)
    ? analysisData.knownLimitations
    : Array.isArray(rawResult.known_limitations)
      ? rawResult.known_limitations
      : [];
  const previewModality = selectedFile ? inferPreviewModality(selectedFile, fixedModality) : null;
  const fakePct = analysisData?.fakeProbability != null ? Math.round(analysisData.fakeProbability * 1000) / 10 : 0;
  const realPct = analysisData?.realProbability != null ? Math.round(analysisData.realProbability * 1000) / 10 : 0;
  const progressPct = analysisData?.progress ?? (uploading ? 15 : 5);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">{title}</h1>
        <p className="text-sm text-slate-400 mt-1">{subtitle}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Submit Media to Private Evidence Vault</CardTitle>
          <CardDescription>
            Drag &amp; drop or browse media. Files are validated by magic-byte signatures, hashed with streaming SHA-256, and queued via Redis/BullMQ.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleUploadAndAnalyze} className="space-y-4">
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 cursor-pointer transition-colors ${
                dragActive
                  ? "border-cyan-400 bg-cyan-950/20"
                  : "border-slate-700 bg-slate-950/60 hover:border-cyan-500/60"
              }`}
            >
              <UploadCloud className="h-9 w-9 text-cyan-400 mb-2" />
              <span className="text-sm font-medium text-slate-200">
                {selectedFile
                  ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
                  : "Drag & drop or click to select image, video, or audio"}
              </span>
              <span className="text-xs text-slate-400 mt-1">
                {fixedModality === "IMAGE"
                  ? "Accepted: JPG, JPEG, PNG, WEBP (max 25 MB)"
                  : fixedModality === "VIDEO"
                    ? "Accepted: MP4, MOV (max 250 MB)"
                    : fixedModality === "AUDIO"
                      ? "Accepted: WAV, MP3, FLAC (max 50 MB)"
                      : "JPG, PNG, WEBP (25 MB) • MP4, MOV (250 MB) • WAV, MP3, FLAC (50 MB)"}
              </span>
              <input
                type="file"
                className="hidden"
                accept={fixedModality ? acceptMap[fixedModality] : Object.values(acceptMap).join(",")}
                onChange={(e) => applyFileSelection(e.target.files?.[0] || null)}
              />
            </label>

            {previewUrl && previewModality && (
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="flex items-center gap-4 w-full">
                  {previewModality === "IMAGE" && (
                    <img src={previewUrl} alt="Evidence preview" className="h-24 w-24 rounded-md object-cover border border-slate-700 shrink-0" />
                  )}
                  {previewModality === "VIDEO" && (
                    <video src={previewUrl} controls className="h-28 max-w-xs rounded-md border border-slate-700 bg-black" />
                  )}
                  {previewModality === "AUDIO" && (
                    <audio src={previewUrl} controls className="w-full max-w-md" />
                  )}
                  <div className="text-xs text-slate-300 space-y-1 min-w-0">
                    <div className="font-semibold text-white truncate">{selectedFile?.name}</div>
                    <div className="text-slate-400">Preview Modality: {previewModality} • Size: {formatBytes(selectedFile?.size || 0)}</div>
                  </div>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => applyFileSelection(null)}>
                  <X className="h-4 w-4" /> Clear
                </Button>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {(fixedModality === "IMAGE" || previewModality === "IMAGE") && (
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label htmlFor="detector-profile-select" className="text-slate-300 font-medium">
                  Image Detector Scope:
                </label>
                <select
                  id="detector-profile-select"
                  className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                  value={detectorProfile}
                  onChange={(e) => setDetectorProfile(e.target.value as "auto" | "face" | "general" | "dual")}
                >
                  <option value="auto">Auto (Face Deepfake + General AI Cross-Check)</option>
                  <option value="face">Portrait / Face Deepfake Only (ViT dima806)</option>
                  <option value="general">General AI-Generated Imagery (SigLIP Ateeqq)</option>
                  <option value="dual">Strict Dual Ensemble (Require Model Consensus)</option>
                </select>
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={!selectedFile || uploading}>
                {uploading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Uploading &amp; Queuing...
                  </>
                ) : (
                  "Upload, Hash & Analyze"
                )}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {uploadedMedia && (
        <div className="grid gap-5 lg:grid-cols-2">
          {/* Pillar 1: AI Manipulation Assessment */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Cpu className="h-5 w-5 text-cyan-400" />
                  <CardTitle className="text-base">1. AI Manipulation Assessment</CardTitle>
                </div>
                {analysisData ? (
                  <Badge variant={predBadgeVariant}>
                    {analysisData.prediction || analysisData.status}
                  </Badge>
                ) : (
                  <Badge>QUEUED</Badge>
                )}
              </div>
              <CardDescription>Probabilistic classifier output — never proves absolute authenticity.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {!analysisData || ["PENDING", "QUEUED", "PROCESSING"].includes(analysisData.status) ? (
                <div className="space-y-3 py-2">
                  <div className="flex items-center justify-between text-xs text-cyan-300">
                    <span className="flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Processing {uploadedMedia.modality} via FastAPI AI Service ({analysisData?.status || "QUEUED"})...
                    </span>
                    <span>{progressPct}%</span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-cyan-500 transition-all duration-300"
                      style={{ width: `${Math.max(8, progressPct)}%` }}
                    />
                  </div>
                </div>
              ) : analysisData.status === "FAILED" ? (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-rose-300 text-xs">
                  {analysisData.errorMessage || "Analysis failed"}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800">
                      <div className="text-slate-400">Model Confidence</div>
                      <div className="text-base font-bold text-white">
                        {analysisData.confidence != null ? `${(analysisData.confidence * 100).toFixed(1)}%` : "N/A"}
                      </div>
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full ${analysisData.prediction === "FAKE" ? "bg-rose-500" : analysisData.prediction === "REAL" ? "bg-emerald-500" : "bg-amber-400"}`}
                          style={{ width: `${Math.min(100, Math.round((analysisData.confidence ?? 0) * 100))}%` }}
                        />
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800">
                      <div className="text-slate-400">Uncertainty Status</div>
                      <div className={`text-base font-bold ${analysisData.uncertaintyStatus === "CONFIDENT" ? "text-emerald-300" : "text-amber-300"}`}>
                        {analysisData.uncertaintyStatus}
                      </div>
                      {rawResult.shannon_entropy != null && (
                        <div className="text-[11px] text-slate-400 mt-1">
                          Entropy: {Number(rawResult.shannon_entropy).toFixed(3)} bits
                        </div>
                      )}
                    </div>
                    <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800">
                      <div className="text-slate-400">Model / Hardware</div>
                      <div className="truncate font-medium text-slate-200">{analysisData.aiModel?.name}</div>
                      <div className="text-[11px] text-slate-400">
                        {analysisData.deviceUsed} • {analysisData.processingTimeMs} ms
                        {rawResult.gpu_peak_vram_mb ? ` • ${rawResult.gpu_peak_vram_mb} MB VRAM` : ""}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800">
                      <div className="text-slate-400">Class Likelihoods</div>
                      <div className="text-rose-300 font-medium">Synthetic: {fakePct}%</div>
                      <div className="text-emerald-300 font-medium">Real: {realPct}%</div>
                      <div className="mt-1.5 flex h-1.5 w-full rounded-full overflow-hidden bg-slate-800">
                        <div className="bg-rose-500" style={{ width: `${fakePct}%` }} />
                        <div className="bg-emerald-500" style={{ width: `${realPct}%` }} />
                      </div>
                    </div>
                  </div>

                  {analysisData.prediction === "REAL" && (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
                      No manipulation detected by the configured models within the available evidence; absence of detected manipulation does not establish authenticity.
                    </div>
                  )}

                  {perFacePredictions.length > 0 && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs space-y-1.5">
                      <div className="font-semibold text-slate-300">Per-Face Localization Scores ({perFacePredictions.length} regions):</div>
                      <div className="grid grid-cols-2 gap-2">
                        {perFacePredictions.map((fp: any) => (
                          <div key={fp.face_index} className="rounded border border-slate-800 bg-slate-950 px-2.5 py-1.5 flex justify-between">
                            <span className="text-slate-300">Face #{Number(fp.face_index) + 1}</span>
                            <span className={Number(fp.fake_probability) >= 0.65 ? "text-rose-300 font-semibold" : "text-emerald-300"}>
                              Fake {(Number(fp.fake_probability) * 100).toFixed(1)}%
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {detectorSignals && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs space-y-1.5">
                      <div className="font-semibold text-slate-300">Detector Breakdown ({rawResult.detector_profile || "auto"}):</div>
                      {Object.entries(detectorSignals).map(([k, sig]: [string, any]) => (
                        <div key={k} className="flex flex-wrap justify-between text-slate-400 border-t border-slate-800/70 pt-1">
                          <span className="font-mono text-cyan-300">{sig.model_name}</span>
                          <span>Fake {(Number(sig.fake_probability) * 100).toFixed(1)}% • {sig.license}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {temporalSegments.length > 0 && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs space-y-2">
                      <div className="font-semibold text-slate-300">
                        Temporal Segment Scores ({rawResult.frames_analyzed} frames • Face coverage {Math.round((rawResult.face_presence_ratio ?? 0) * 100)}%):
                      </div>
                      <div className="h-32 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={temporalSegments.map((s: any) => ({ name: `${s.start_sec}-${s.end_sec}s`, fakePct: Math.round(s.fake_probability * 1000) / 10 }))}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                            <XAxis dataKey="name" stroke="#94a3b8" fontSize={10} />
                            <YAxis domain={[0, 100]} stroke="#94a3b8" fontSize={10} />
                            <Tooltip />
                            <Bar dataKey="fakePct" name="Fake Prob (%)" fill="#06b6d4" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {audioWindows.length > 0 && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs space-y-2">
                      <div className="font-semibold text-slate-300">
                        Speech Window Probabilities ({signalMetrics?.active_speech_sec ?? "—"}s active • {signalMetrics?.normalized_sample_rate ?? 16000} Hz):
                      </div>
                      <div className="h-28 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={audioWindows.map((w: any) => ({ name: `${w.start_sec}-${w.end_sec}s`, fakePct: Math.round(w.fake_probability * 1000) / 10 }))}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                            <XAxis dataKey="name" stroke="#94a3b8" fontSize={10} />
                            <YAxis domain={[0, 100]} stroke="#94a3b8" fontSize={10} />
                            <Tooltip />
                            <Bar dataKey="fakePct" name="AI Speech Prob (%)" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {Array.isArray(analysisData.uncertaintyReasons) && analysisData.uncertaintyReasons.length > 0 && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                      <div className="font-semibold mb-1 flex items-center gap-1.5">
                        <ShieldAlert className="h-3.5 w-3.5" /> Uncertainty Triggers:
                      </div>
                      {analysisData.uncertaintyReasons.map((r: string, i: number) => (
                        <div key={i}>• {r}</div>
                      ))}
                    </div>
                  )}

                  {Array.isArray(analysisData.findings) && analysisData.findings.length > 0 && (
                    <div className="space-y-1.5 text-xs">
                      <div className="font-semibold text-slate-300">Indicators &amp; Forensic Findings:</div>
                      {analysisData.findings.map((f: any) => (
                        <div key={f.id} className="rounded border border-slate-800 bg-slate-950/50 p-2">
                          <span className="font-semibold text-cyan-300">{f.findingType}</span>
                          {f.timestampStartSec != null && (
                            <span className="ml-2 text-slate-400">
                              [{f.timestampStartSec}s – {f.timestampEndSec}s]
                            </span>
                          )}
                          <div className="text-slate-300 mt-0.5">{f.description}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {(analysisData.aiModel || limitations.length > 0) && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 text-xs space-y-1.5">
                      <div className="font-semibold text-slate-300 flex items-center gap-1.5">
                        <Info className="h-3.5 w-3.5 text-cyan-400" /> Model Scope, License &amp; Limitations
                      </div>
                      <div className="text-slate-400">
                        License: <span className="text-slate-200">{analysisData.aiModel?.license || rawResult.model_license || "Open-source"}</span>
                        {rawResult.supported_scope && <> • Scope: <span className="text-slate-200">{rawResult.supported_scope}</span></>}
                      </div>
                      {limitations.length > 0 && (
                        <ul className="list-disc pl-4 text-slate-400 space-y-0.5">
                          {limitations.map((lim, i) => <li key={i}>{lim}</li>)}
                        </ul>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2 pt-2">
                    <Button size="sm" onClick={handleGenerateReport} disabled={reportLoading}>
                      <FileDown className="h-4 w-4" />
                      {reportLoading ? "Generating PDF..." : "Generate PDF Report"}
                    </Button>
                    {generatedReport && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleDownloadPdf(generatedReport.id, generatedReport.reportCode)}
                      >
                        Download {generatedReport.reportCode}.pdf
                      </Button>
                    )}
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {/* Pillar 2 & 3: SHA-256 Cryptography + Blockchain + Forensics */}
          <div className="space-y-5">
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Fingerprint className="h-5 w-5 text-emerald-400" />
                  <CardTitle className="text-base">2. SHA-256 Cryptographic Fingerprint</CardTitle>
                </div>
                <CardDescription>Identifies byte-for-byte content identity; does not prove original source truthfulness.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800 font-mono break-all text-emerald-300">
                  {uploadedMedia.sha256Hash}
                </div>
                <div className="text-slate-400">
                  MIME: {uploadedMedia.detectedMime} • Size: {formatBytes(uploadedMedia.fileSizeBytes)}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Blocks className="h-5 w-5 text-amber-400" />
                  <CardTitle className="text-base">3. Blockchain Registry Anchoring</CardTitle>
                </div>
                <CardDescription>
                  Mines and verifies SHA-256 fingerprint events on the configured EVM network (local Hardhat dev infrastructure is not public blockchain).
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {blockchainResult ? (
                  <div className="space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-emerald-300">Status: {blockchainResult.status}</span>
                      <Badge variant={blockchainResult.eventVerified ? "success" : "warning"}>
                        {blockchainResult.eventVerified ? "Event Verified" : blockchainResult.status}
                      </Badge>
                    </div>
                    <div>
                      Network: {blockchainResult.network} (Chain {blockchainResult.chainId})
                      {blockchainResult.chainId === 31337 && (
                        <span className="ml-1 text-amber-300">[Local Hardhat Dev]</span>
                      )}
                    </div>
                    {blockchainResult.contractAddress && (
                      <div className="font-mono break-all text-slate-300">Contract: {blockchainResult.contractAddress}</div>
                    )}
                    {blockchainResult.transactionHash && (
                      <div className="font-mono break-all">Tx: {blockchainResult.transactionHash}</div>
                    )}
                    <div>
                      Block: #{blockchainResult.blockNumber ?? "Pending"}
                      {blockchainResult.confirmations != null && ` • Confirmations: ${blockchainResult.confirmations}`}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-slate-400">
                    Not registered on the configured blockchain network.
                  </div>
                )}

                {blockchainVerifyResult && (
                  <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-2.5 space-y-1">
                    <div className="font-semibold text-cyan-200">
                      On-Chain Check Outcome: {blockchainVerifyResult.outcome}
                    </div>
                    {blockchainVerifyResult.onChain?.verifiedAt && (
                      <div className="text-slate-300">
                        Verified At: {new Date(blockchainVerifyResult.onChain.verifiedAt).toLocaleString()}
                      </div>
                    )}
                  </div>
                )}

                {blockchainError && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-200">
                    Verification Unavailable: {blockchainError}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {(!blockchainResult || !["CONFIRMED", "SUBMITTED", "CONFIRMING"].includes(blockchainResult.status)) && (
                    <Button size="sm" variant="secondary" onClick={handleAnchorBlockchain} disabled={chainLoading}>
                      {chainLoading ? "Mining Transaction..." : "Anchor SHA-256 on Blockchain"}
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={handleVerifyBlockchain} disabled={chainVerifyLoading}>
                    {chainVerifyLoading ? "Checking RPC..." : "Verify Registration"}
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileSearch className="h-5 w-5 text-slate-300" />
                    <CardTitle className="text-base">4. Digital Forensics Snapshot</CardTitle>
                  </div>
                  <div className="flex items-center gap-2">
                    <Link
                      to={`/dashboard/forensics/${analysisData?.forensicRecords?.[0]?.id || uploadedMedia.id}`}
                      className="text-xs text-cyan-400 hover:text-cyan-300 underline"
                    >
                      Open Forensics Lab
                    </Link>
                    <Button size="sm" variant="ghost" onClick={() => setShowRawForensics((v) => !v)}>
                      {showRawForensics ? "Structured View" : "Raw JSON"}
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="text-xs text-slate-300 space-y-3">
                {inconsistencies.length > 0 && (
                  <div className="space-y-1">
                    {inconsistencies.map((obs, idx) => (
                      <div key={idx} className="rounded border border-slate-800 bg-slate-950/70 p-2 flex items-start gap-2">
                        <Badge variant={obs.severity === "HIGH" ? "danger" : obs.severity === "MEDIUM" ? "warning" : "neutral"}>
                          {obs.code}
                        </Badge>
                        <span className="text-slate-300">{obs.message}</span>
                      </div>
                    ))}
                  </div>
                )}

                {showRawForensics ? (
                  <pre className="max-h-52 overflow-auto rounded-lg bg-slate-950 p-3 border border-slate-800">
                    {JSON.stringify(forensics, null, 2)}
                  </pre>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      ["Dimensions", forensics.width && forensics.height ? `${forensics.width} × ${forensics.height}` : forensics.resolution || "—"],
                      ["Format / Codec", forensics.format || forensics.video_codec || forensics.audio_codec || forensics.mime_type || "—"],
                      ["Camera Make/Model", forensics.camera_make || forensics.camera_model ? `${forensics.camera_make || ""} ${forensics.camera_model || ""}`.trim() : "Absent"],
                      ["Software / Encoder", forensics.software || forensics.encoder || "Absent"],
                      ["Duration / FPS", forensics.duration_sec != null ? `${forensics.duration_sec}s${forensics.frame_rate ? ` @ ${forensics.frame_rate} fps` : ""}` : forensics.sharpness_laplacian_var != null ? `Laplacian var ${forensics.sharpness_laplacian_var}` : "—"],
                      ["Sample Rate / Mode", forensics.sample_rate ? `${forensics.sample_rate} Hz (${forensics.channels || 1}ch)` : `${forensics.color_mode || "—"}${forensics.jpeg_subsampling ? ` (${forensics.jpeg_subsampling})` : ""}`],
                    ].map(([k, v]) => (
                      <div key={String(k)} className="rounded border border-slate-800 bg-slate-950/60 p-2">
                        <div className="text-slate-400 text-[11px]">{k}</div>
                        <div className="font-medium text-slate-200 truncate">{String(v)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
