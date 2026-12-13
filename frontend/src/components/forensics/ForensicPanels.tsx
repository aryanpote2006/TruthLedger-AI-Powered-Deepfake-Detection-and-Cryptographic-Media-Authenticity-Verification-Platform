import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  AudioLines,
  Camera,
  CheckCircle2,
  Clock,
  Film,
  Info,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function severityVariant(severity?: string): "danger" | "warning" | "default" | "neutral" | "success" {
  const s = String(severity || "INFO").toUpperCase();
  if (s === "HIGH" || s === "CRITICAL") return "danger";
  if (s === "MEDIUM") return "warning";
  if (s === "LOW") return "default";
  return "neutral";
}

function fieldStatusBadge(status?: string) {
  const st = String(status || "MISSING").toUpperCase();
  const variant: "success" | "neutral" | "warning" | "danger" =
    st === "EXTRACTED"
      ? "success"
      : st === "INVALID"
        ? "danger"
        : st === "UNSUPPORTED"
          ? "warning"
          : "neutral";
  return <Badge variant={variant} className="text-[10px] px-1.5 py-0">{st}</Badge>;
}

function formatFieldVal(val: unknown): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

const SECTION_META: Array<{ key: string; title: string }> = [
  { key: "general", title: "1. General Information" },
  { key: "camera", title: "2. Camera Information" },
  { key: "software", title: "3. Software & Embedded Tags" },
  { key: "timestamps", title: "4. Timestamps" },
  { key: "exif", title: "5. EXIF Technical Metadata" },
  { key: "gps", title: "6. GPS Information" },
  { key: "compression", title: "7. Compression & Container Technicalities" },
  { key: "video_stream", title: "8. Video Stream Telemetry" },
  { key: "audio_stream", title: "9. Audio Stream Telemetry" },
];

export function MetadataExplorerPanel({
  metadata,
  sensitiveMetadata,
  sensitiveAccessGranted,
  metadataClassification,
}: {
  metadata: Record<string, unknown>;
  sensitiveMetadata?: Record<string, unknown>;
  sensitiveAccessGranted?: boolean;
  metadataClassification?: string | null;
}) {
  const [filterText, setFilterText] = useState("");
  const missingFields: Array<{ section: string; field: string; status: string; reason?: string }> = [];

  for (const { key, title } of SECTION_META) {
    const sec = metadata?.[key];
    if (!sec || typeof sec !== "object" || Array.isArray(sec)) continue;
    for (const [fKey, fVal] of Object.entries(sec as Record<string, unknown>)) {
      if (fVal && typeof fVal === "object" && !Array.isArray(fVal) && "status" in fVal) {
        const entry = fVal as { status?: string; reason?: string };
        if (entry.status && entry.status !== "EXTRACTED") {
          missingFields.push({
            section: title,
            field: fKey,
            status: entry.status,
            reason: entry.reason,
          });
        }
      }
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
        <div className="flex items-center gap-2">
          <Camera className="h-4 w-4 text-cyan-400" />
          <span className="font-semibold text-slate-200">Metadata Classification:</span>
          <Badge variant={metadataClassification === "INCONSISTENT" ? "warning" : "neutral"}>
            {metadataClassification || "ABSENT"}
          </Badge>
        </div>
        <input
          type="text"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="Filter metadata fields..."
          className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-100 placeholder:text-slate-500"
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {SECTION_META.map(({ key, title }) => {
          const sec = metadata?.[key];
          if (!sec || typeof sec !== "object" || Array.isArray(sec)) return null;
          const rows = Object.entries(sec as Record<string, unknown>).filter(([fKey]) =>
            !filterText || fKey.toLowerCase().includes(filterText.toLowerCase()) || title.toLowerCase().includes(filterText.toLowerCase())
          );
          if (rows.length === 0) return null;

          return (
            <Card key={key}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">{title}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {rows.map(([fKey, rawVal]) => {
                  const isTyped =
                    rawVal !== null && typeof rawVal === "object" && !Array.isArray(rawVal) && "status" in rawVal;
                  const entry = isTyped
                    ? (rawVal as { status?: string; value?: unknown; reason?: string })
                    : { status: "EXTRACTED", value: rawVal };
                  return (
                    <div
                      key={fKey}
                      className="flex items-start justify-between gap-2 rounded border border-slate-800/80 bg-slate-950/50 px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] text-slate-400">{fKey}</div>
                        <div className="text-slate-200 break-words">
                          {entry.status === "EXTRACTED"
                            ? formatFieldVal(entry.value)
                            : entry.reason || "Not present"}
                        </div>
                      </div>
                      {fieldStatusBadge(entry.status)}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          );
        })}

        {/* Role-gated Sensitive Metadata Card */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-amber-400" />
                Sensitive Geolocation Access Control
              </CardTitle>
              <Badge variant={sensitiveAccessGranted ? "success" : "neutral"}>
                {sensitiveAccessGranted ? "AUTHORIZED ROLE" : "RESTRICTED"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="text-xs text-slate-300 space-y-2">
            {sensitiveMetadata?.gps && typeof sensitiveMetadata.gps === "object" && !("redacted" in (sensitiveMetadata.gps as object)) ? (
              <div className="space-y-1 rounded border border-emerald-500/30 bg-emerald-500/10 p-2.5">
                <div>Latitude: {String((sensitiveMetadata.gps as Record<string, unknown>).latitude ?? "—")}</div>
                <div>Longitude: {String((sensitiveMetadata.gps as Record<string, unknown>).longitude ?? "—")}</div>
                <div>Altitude (m): {String((sensitiveMetadata.gps as Record<string, unknown>).altitude_m ?? "—")}</div>
              </div>
            ) : (
              <div className="rounded border border-slate-800 bg-slate-950/60 p-2.5 text-slate-400">
                {(sensitiveMetadata?.gps as Record<string, unknown> | undefined)?.reason
                  ? String((sensitiveMetadata!.gps as Record<string, unknown>).reason)
                  : "No sensitive GPS coordinates extracted for this file or access restricted by role."}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Explicit Missing / Unsupported Summary without alarm */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Missing, Stripped, or Unsupported Metadata Summary</CardTitle>
          <CardDescription>
            Messaging apps, social media uploads, and screenshots routinely remove EXIF metadata. Absent fields do NOT indicate manipulation.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2 text-xs">
          {missingFields.length === 0 ? (
            <span className="text-slate-400">All applicable fields were present and readable.</span>
          ) : (
            missingFields.map((m, i) => (
              <div key={i} className="rounded border border-slate-800 bg-slate-950/70 px-2.5 py-1 text-slate-300">
                <span className="font-mono text-slate-400">{m.field}</span>: {m.status}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function IndicatorsPanel({ indicators }: { indicators: Array<Record<string, unknown>> }) {
  const [sevFilter, setSevFilter] = useState<string>("ALL");
  const filtered = indicators.filter(
    (item) => sevFilter === "ALL" || String(item.severity || "INFO").toUpperCase() === sevFilter
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-200">
          Forensic Signal &amp; Container Indicators ({filtered.length})
        </div>
        <div className="flex gap-1.5">
          {["ALL", "HIGH", "MEDIUM", "LOW", "INFO"].map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setSevFilter(lvl)}
              className={`rounded px-2.5 py-1 text-xs font-medium border ${
                sevFilter === lvl
                  ? "border-cyan-500 bg-cyan-500/20 text-cyan-300"
                  : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
              }`}
            >
              {lvl}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
          No forensic indicators match the current severity filter.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((ind, idx) => (
            <div key={idx} className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge variant={severityVariant(String(ind.severity || "INFO"))}>
                    {String(ind.severity || "INFO")}
                  </Badge>
                  <span className="font-semibold text-slate-100">
                    {String(ind.indicator_name || ind.code || "Indicator")}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  {ind.reliability != null && <span>Reliability: {String(ind.reliability)}</span>}
                  {ind.timestamp_sec != null && <span>@ {String(ind.timestamp_sec)}s</span>}
                </div>
              </div>
              {ind.observed_value != null && (
                <div className="font-mono text-[11px] text-cyan-300">
                  Observed: {String(ind.observed_value)}
                </div>
              )}
              <div className="text-slate-300">{String(ind.explanation || ind.message || "")}</div>
              {ind.limitations != null && (
                <div className="text-[11px] text-slate-400 italic">
                  Limitation: {String(ind.limitations)}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function VideoTimelinePanel({
  timeline,
  sampledFrames,
  metadata,
}: {
  timeline: Array<Record<string, unknown>>;
  sampledFrames: Array<Record<string, unknown>>;
  metadata: Record<string, unknown>;
}) {
  const packets = (metadata?.packets_keyframes || {}) as Record<string, unknown>;
  const chartData = sampledFrames.map((f) => ({
    ts: `${f.timestamp_sec}s`,
    luma: Number(f.mean_luma || 0),
    diff: Number(f.frame_diff_mae || 0),
    noise: Number(f.highpass_noise_std || 0),
  }));

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4 text-xs">
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">Sampled Frames</div>
          <div className="text-lg font-bold text-cyan-300">{sampledFrames.length}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">Keyframes Sampled</div>
          <div className="text-lg font-bold text-slate-100">{String(packets.keyframe_count_sampled ?? "—")}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">Mean Keyframe Interval</div>
          <div className="text-lg font-bold text-slate-100">
            {packets.keyframe_interval_avg_sec != null ? `${packets.keyframe_interval_avg_sec}s` : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">Frame Timing Profile</div>
          <div className="text-sm font-semibold text-slate-200 mt-1">
            {packets.is_variable_frame_timing ? "Variable (VFR)" : "Constant / Uniform"}
          </div>
        </div>
      </div>

      {chartData.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Film className="h-4 w-4 text-cyan-400" />
              Frame Luminance &amp; Motion Delta Profile
            </CardTitle>
          </CardHeader>
          <CardContent className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="ts" stroke="#94a3b8" fontSize={10} />
                <YAxis stroke="#94a3b8" fontSize={11} />
                <Tooltip />
                <Bar dataKey="diff" name="Inter-frame MAE" fill="#06b6d4" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Clock className="h-4 w-4 text-amber-400" />
            Source-Anchored Video Forensic Timeline ({timeline.length} events)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          {timeline.length === 0 ? (
            <div className="text-slate-400">
              No abrupt frame drops, black frames, or discontinuities detected across sampled positions.
            </div>
          ) : (
            timeline.map((ev, i) => (
              <div key={i} className="rounded border border-slate-800 bg-slate-950/60 p-2.5 flex flex-wrap justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Badge variant={severityVariant(String(ev.severity))}>{String(ev.severity || "INFO")}</Badge>
                    <span className="font-semibold text-slate-100">{String(ev.event)}</span>
                    <span className="font-mono text-cyan-300">
                      @ {String(ev.timestamp_sec)}s (frame #{String(ev.frame_index ?? "?")})
                    </span>
                  </div>
                  <div className="text-slate-300">{String(ev.explanation || "")}</div>
                  {ev.evidence != null && <div className="font-mono text-[11px] text-slate-400">{String(ev.evidence)}</div>}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function AudioForensicsPanel({
  metadata,
  spectrogram,
}: {
  metadata: Record<string, unknown>;
  spectrogram?: Record<string, unknown> | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const acoustics = (metadata?.acoustics || {}) as Record<string, unknown>;
  const bandEnergy = (acoustics.band_energy || {}) as Record<string, number>;
  const bandChart = Object.entries(bandEnergy).map(([band, ratio]) => ({
    band: band.replace(/_/g, " "),
    pct: Number((Number(ratio || 0) * 100).toFixed(1)),
  }));

  const matrix = Array.isArray(spectrogram?.matrix_time_major_db)
    ? (spectrogram.matrix_time_major_db as number[][])
    : [];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || matrix.length === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cols = matrix.length;
    const rows = matrix[0]?.length || 1;
    const cellW = canvas.width / Math.max(cols, 1);
    const cellH = canvas.height / Math.max(rows, 1);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let x = 0; x < cols; x++) {
      for (let y = 0; y < rows; y++) {
        const db = matrix[x][rows - 1 - y] ?? -80;
        const norm = Math.max(0, Math.min(1, (db + 80) / 80));
        const r = Math.round(norm * 34 + (norm > 0.65 ? (norm - 0.65) * 580 : 10));
        const g = Math.round(norm * 210);
        const b = Math.round(45 + norm * 195);
        ctx.fillStyle = `rgb(${Math.min(255, r)},${Math.min(255, g)},${Math.min(255, b)})`;
        ctx.fillRect(x * cellW, y * cellH, Math.ceil(cellW), Math.ceil(cellH));
      }
    }
  }, [matrix]);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4 text-xs">
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">Noise Floor</div>
          <div className="text-lg font-bold text-cyan-300">{String(acoustics.noise_floor_dbfs ?? "—")} dBFS</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">Estimated SNR</div>
          <div className="text-lg font-bold text-emerald-300">{String(acoustics.snr_estimate_db ?? "—")} dB</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">Silence Ratio</div>
          <div className="text-lg font-bold text-slate-100">{String(acoustics.silence_ratio ?? "—")}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">Clipping Ratio</div>
          <div className="text-lg font-bold text-amber-300">{String(acoustics.clipping_ratio ?? "—")}</div>
        </div>
      </div>

      {matrix.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <AudioLines className="h-4 w-4 text-cyan-400" />
              Log-Mel Acoustic Spectrogram (CPU STFT Extraction)
            </CardTitle>
            <CardDescription>
              Visualizes spectral energy density across time (horizontal) and frequency bins (vertical).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <canvas
              ref={canvasRef}
              width={640}
              height={160}
              className="w-full h-40 rounded-lg border border-slate-800 bg-slate-950"
            />
          </CardContent>
        </Card>
      )}

      {bandChart.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Frequency Band Energy Distribution (%)</CardTitle>
          </CardHeader>
          <CardContent className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bandChart}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="band" stroke="#94a3b8" fontSize={10} />
                <YAxis stroke="#94a3b8" fontSize={11} />
                <Tooltip />
                <Bar dataKey="pct" name="Energy %" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function EvidenceIntegrityPanel({
  evidenceIntegrity,
  engineVersion,
  toolVersions,
  forensicSummary,
}: {
  evidenceIntegrity: Record<string, unknown>;
  engineVersion?: string | null;
  toolVersions?: Record<string, unknown> | null;
  forensicSummary: Record<string, unknown>;
}) {
  const summaryClass = String(forensicSummary?.classification || "NO_SIGNIFICANT_INCONSISTENCIES");
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-4 text-xs space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-cyan-200">
            {summaryClass === "MULTIPLE_INCONSISTENCIES" ? (
              <ShieldAlert className="h-4 w-4 text-amber-300" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-300" />
            )}
            Forensic Summary: {summaryClass}
          </div>
          <Badge variant={summaryClass === "MULTIPLE_INCONSISTENCIES" ? "warning" : "neutral"}>
            Non-Authenticity Determination
          </Badge>
        </div>
        <div className="text-slate-200">{String(forensicSummary?.reason || "")}</div>
        <div className="text-slate-400 flex items-center gap-1.5 pt-1">
          <Info className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
          TruthLedger strictly separates digital forensics indicators, AI deepfake likelihoods, SHA-256 identity, and blockchain timestamps.
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            Evidence Preservation &amp; Working-Copy Custody
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-slate-400">Evidence Tracking ID</div>
              <div className="font-mono text-slate-200">{String(evidenceIntegrity?.evidenceId || "—")}</div>
            </div>
            <div className="rounded border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-slate-400">Original Bytes Modified</div>
              <div className="font-semibold text-emerald-300">
                {evidenceIntegrity?.originalModified ? "ALERT: MODIFIED" : "No (Read-only lock preserved)"}
              </div>
            </div>
          </div>
          <div className="rounded border border-slate-800 bg-slate-950/60 p-2.5 font-mono break-all">
            <div className="text-slate-400 font-sans mb-0.5">Original Evidence SHA-256:</div>
            <div className="text-emerald-300">{String(evidenceIntegrity?.originalSha256 || "—")}</div>
            <div className="text-slate-400 font-sans mt-2 mb-0.5">Working-Copy Verification SHA-256:</div>
            <div className="text-cyan-300">{String(evidenceIntegrity?.workingCopySha256 || "—")}</div>
          </div>
          <div className="rounded border border-slate-800 bg-slate-950/60 p-2.5 text-slate-300">
            <span className="text-slate-400">Engine:</span> {engineVersion || "truthledger-forensics-1.0.0"}{" "}
            {toolVersions && (
              <span className="text-slate-400">
                • Tools:{" "}
                {Object.entries(toolVersions)
                  .slice(0, 6)
                  .map(([k, v]) => `${k} ${String(v)}`)
                  .join(" | ")}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {Boolean(evidenceIntegrity?.originalModified) && (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" /> Original evidence hash mismatch detected.
        </div>
      )}
    </div>
  );
}
