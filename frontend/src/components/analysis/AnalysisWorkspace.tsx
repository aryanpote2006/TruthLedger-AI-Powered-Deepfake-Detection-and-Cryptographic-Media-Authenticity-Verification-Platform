import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Blocks,
  Cpu,
  FileDown,
  FileSearch,
  Fingerprint,
  Loader2,
  UploadCloud,
} from "lucide-react";
import { api } from "@/lib/api";
import { formatBytes, shortHash } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface AnalysisWorkspaceProps {
  fixedModality?: "IMAGE" | "VIDEO" | "AUDIO";
  title: string;
  subtitle: string;
}

export function AnalysisWorkspace({ fixedModality, title, subtitle }: AnalysisWorkspaceProps) {
  const qc = useQueryClient();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadedMedia, setUploadedMedia] = useState<any>(null);
  const [activeAnalysisId, setActiveAnalysisId] = useState<string | null>(null);
  const [blockchainResult, setBlockchainResult] = useState<any>(null);
  const [chainLoading, setChainLoading] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [generatedReport, setGeneratedReport] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const acceptMap: Record<string, string> = {
    IMAGE: ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp",
    VIDEO: ".mp4,.mov,video/mp4,video/quicktime",
    AUDIO: ".wav,.mp3,.flac,audio/wav,audio/mpeg,audio/flac",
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
      const analyzeRes = await api.post(endpoint, { mediaId: media.id });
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
    try {
      const res = await api.post("/blockchain/register", { mediaId: uploadedMedia.id });
      setBlockchainResult(res.data.record);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Blockchain anchoring failed";
      setError(msg);
    } finally {
      setChainLoading(false);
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

  const predBadgeVariant =
    analysisData?.prediction === "FAKE"
      ? "danger"
      : analysisData?.prediction === "REAL"
        ? "success"
        : "warning";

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
            Files are validated by magic-byte signatures, hashed with streaming SHA-256, and queued via Redis/BullMQ.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleUploadAndAnalyze} className="space-y-4">
            <label className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-700 bg-slate-950/60 p-8 cursor-pointer hover:border-cyan-500/60 transition-colors">
              <UploadCloud className="h-9 w-9 text-cyan-400 mb-2" />
              <span className="text-sm font-medium text-slate-200">
                {selectedFile ? `${selectedFile.name} (${formatBytes(selectedFile.size)})` : "Select image, video, or audio file"}
              </span>
              <span className="text-xs text-slate-400 mt-1">
                {fixedModality ? `Accepted ${fixedModality} formats` : "JPG, PNG, WEBP, MP4, MOV, WAV, MP3, FLAC"}
              </span>
              <input
                type="file"
                className="hidden"
                accept={fixedModality ? acceptMap[fixedModality] : Object.values(acceptMap).join(",")}
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              />
            </label>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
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
              <CardDescription>Probabilistic classifier output — never absolute proof.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {!analysisData || ["PENDING", "QUEUED", "PROCESSING"].includes(analysisData.status) ? (
                <div className="flex items-center gap-2 text-cyan-300 py-4">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Processing {uploadedMedia.modality} via FastAPI AI Service ({analysisData?.status || "QUEUED"})...</span>
                </div>
              ) : analysisData.status === "FAILED" ? (
                <div className="text-rose-300 text-xs">{analysisData.errorMessage || "Analysis failed"}</div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800">
                      <div className="text-slate-400">Confidence</div>
                      <div className="text-base font-bold text-white">
                        {analysisData.confidence != null ? `${(analysisData.confidence * 100).toFixed(1)}%` : "N/A"}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800">
                      <div className="text-slate-400">Uncertainty Status</div>
                      <div className="text-base font-bold text-amber-300">
                        {analysisData.uncertaintyStatus}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800">
                      <div className="text-slate-400">Model / Device</div>
                      <div className="truncate font-medium text-slate-200">{analysisData.aiModel?.name}</div>
                      <div className="text-[11px] text-slate-400">{analysisData.deviceUsed} • {analysisData.processingTimeMs} ms</div>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 p-3 border border-slate-800">
                      <div className="text-slate-400">Fake vs Real Prob</div>
                      <div className="text-slate-200">
                        Fake: {analysisData.fakeProbability != null ? `${(analysisData.fakeProbability * 100).toFixed(1)}%` : "N/A"}
                      </div>
                      <div className="text-slate-400">
                        Real: {analysisData.realProbability != null ? `${(analysisData.realProbability * 100).toFixed(1)}%` : "N/A"}
                      </div>
                    </div>
                  </div>

                  {Array.isArray(analysisData.uncertaintyReasons) && analysisData.uncertaintyReasons.length > 0 && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                      <div className="font-semibold mb-1">Uncertainty Triggers:</div>
                      {analysisData.uncertaintyReasons.map((r: string, i: number) => (
                        <div key={i}>• {r}</div>
                      ))}
                    </div>
                  )}

                  {Array.isArray(analysisData.findings) && analysisData.findings.length > 0 && (
                    <div className="space-y-1.5 text-xs">
                      <div className="font-semibold text-slate-300">Indicators &amp; Timestamp Findings:</div>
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
                <CardDescription>Mines a real Solidity transaction on the configured EVM network.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {blockchainResult ? (
                  <div className="space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
                    <div className="font-semibold text-emerald-300">Status: {blockchainResult.status}</div>
                    <div>Network: {blockchainResult.network} (Chain {blockchainResult.chainId})</div>
                    <div className="font-mono break-all">Tx: {blockchainResult.transactionHash}</div>
                    <div>Block: #{blockchainResult.blockNumber}</div>
                  </div>
                ) : (
                  <Button size="sm" variant="secondary" onClick={handleAnchorBlockchain} disabled={chainLoading}>
                    {chainLoading ? "Mining Transaction..." : "Anchor SHA-256 on Blockchain"}
                  </Button>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <FileSearch className="h-5 w-5 text-slate-300" />
                  <CardTitle className="text-base">4. Digital Forensics Snapshot</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="text-xs text-slate-300">
                <pre className="max-h-44 overflow-auto rounded-lg bg-slate-950 p-3 border border-slate-800">
                  {JSON.stringify(analysisData?.media?.forensicsJson || uploadedMedia.forensics, null, 2)}
                </pre>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
