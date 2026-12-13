import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mockGet = vi.fn();
const mockPost = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
  clearStoredTokens: vi.fn(),
  getStoredAccessToken: () => "mock-token",
  setStoredTokens: vi.fn(),
}));

import {
  AudioForensicsPanel,
  EvidenceIntegrityPanel,
  IndicatorsPanel,
  MetadataExplorerPanel,
  VideoTimelinePanel,
} from "@/components/forensics/ForensicPanels";
import { ForensicsDashboardPage } from "@/pages/forensics/ForensicsDashboardPage";

function wrap(ui: React.ReactElement, route = "/dashboard/forensics") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/dashboard/forensics" element={ui} />
          <Route path="/dashboard/forensics/:id" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("Phase 6 Digital Forensics UI Components", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
  });

  it("renders structured metadata sections, missing/unsupported statuses without red manipulation alarms, and GPS redaction", () => {
    render(
      <MetadataExplorerPanel
        metadataClassification="ABSENT"
        sensitiveAccessGranted={false}
        sensitiveMetadata={{
          restricted: true,
          hasGpsTags: true,
          gps: { redacted: true, reason: "GPS coordinates are restricted to INVESTIGATOR and ADMIN roles." },
        }}
        metadata={{
          general: { mime_type: { status: "EXTRACTED", value: "image/png" } },
          camera: { make: { status: "MISSING", value: null, reason: "Absent in screenshot" } },
          compression: { jpeg_quantization: { status: "UNSUPPORTED", value: null, reason: "PNG has no DQT" } },
        }}
      />
    );

    expect(screen.getByText(/Metadata Classification:/i)).toBeInTheDocument();
    expect(screen.getByText("image/png")).toBeInTheDocument();
    expect(screen.getByText("EXTRACTED")).toBeInTheDocument();
    expect(screen.getByText("MISSING")).toBeInTheDocument();
    expect(screen.getByText("UNSUPPORTED")).toBeInTheDocument();
    expect(screen.getByText(/GPS coordinates are restricted to INVESTIGATOR and ADMIN roles/i)).toBeInTheDocument();
    expect(screen.getByText(/Absent fields do NOT indicate manipulation/i)).toBeInTheDocument();
  });

  it("shows precise GPS coordinates ONLY when sensitiveAccessGranted is true", () => {
    render(
      <MetadataExplorerPanel
        metadataClassification="CONSISTENT"
        sensitiveAccessGranted={true}
        sensitiveMetadata={{
          gps: { latitude: 37.775, longitude: -122.419, altitude_m: 14 },
        }}
        metadata={{ general: { mime_type: { status: "EXTRACTED", value: "image/jpeg" } } }}
      />
    );

    expect(screen.getByText(/Latitude: 37.775/i)).toBeInTheDocument();
    expect(screen.getByText(/Longitude: -122.419/i)).toBeInTheDocument();
  });

  it("filters manipulation indicators by severity and displays limitations", () => {
    render(
      <IndicatorsPanel
        indicators={[
          { indicator_name: "AI Generator Metadata", severity: "HIGH", explanation: "ComfyUI marker", limitations: "Metadata mutable" },
          { indicator_name: "Absent Camera EXIF", severity: "INFO", explanation: "No camera EXIF", limitations: "Normal for web images" },
        ]}
      />
    );

    expect(screen.getByText("AI Generator Metadata")).toBeInTheDocument();
    expect(screen.getByText("Absent Camera EXIF")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "HIGH" }));
    expect(screen.getByText("AI Generator Metadata")).toBeInTheDocument();
    expect(screen.queryByText("Absent Camera EXIF")).not.toBeInTheDocument();
  });

  it("renders source-anchored video timeline events and audio spectrogram telemetry", () => {
    render(
      <div>
        <VideoTimelinePanel
          metadata={{ packets_keyframes: { keyframe_count_sampled: 6, keyframe_interval_avg_sec: 1.5, is_variable_frame_timing: false } }}
          sampledFrames={[{ timestamp_sec: 0, mean_luma: 120, frame_diff_mae: 0, highpass_noise_std: 4.1 }]}
          timeline={[
            { timestamp_sec: 0.5, frame_index: 12, event: "Black Frame Segment", severity: "INFO", evidence: "Luma 4.2", explanation: "Fade transition" },
          ]}
        />
        <AudioForensicsPanel
          metadata={{ acoustics: { noise_floor_dbfs: -52.4, snr_estimate_db: 38.1, silence_ratio: 0.12, clipping_ratio: 0 } }}
          spectrogram={{ matrix_time_major_db: [[-20, -40], [-15, -35]] }}
        />
        <EvidenceIntegrityPanel
          evidenceIntegrity={{ evidenceId: "EVD-123", originalSha256: "a".repeat(64), workingCopySha256: "a".repeat(64), originalModified: false }}
          forensicSummary={{ classification: "NO_SIGNIFICANT_INCONSISTENCIES", reason: "No contradictions observed." }}
        />
      </div>
    );

    expect(screen.getByText(/Black Frame Segment/i)).toBeInTheDocument();
    expect(screen.getByText(/frame #12/i)).toBeInTheDocument();
    expect(screen.getByText(/-52.4 dBFS/i)).toBeInTheDocument();
    expect(screen.getByText(/NO_SIGNIFICANT_INCONSISTENCIES/i)).toBeInTheDocument();
    expect(screen.getByText(/No \(Read-only lock preserved\)/i)).toBeInTheDocument();
  });

  it("loads recent inspections and switches tabs inside ForensicsDashboardPage", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/forensics") {
        return {
          data: {
            forensicRecords: [
              {
                id: "for-1",
                modality: "IMAGE",
                status: "COMPLETED",
                originalSha256: "b".repeat(64),
                media: { originalFilename: "probe.jpg" },
              },
            ],
          },
        };
      }
      if (url === "/forensics/for-1") {
        return {
          data: {
            forensicRecord: {
              id: "for-1",
              modality: "IMAGE",
              status: "COMPLETED",
              originalSha256: "b".repeat(64),
              media: { originalFilename: "probe.jpg" },
              metadataClassification: "CONSISTENT",
              metadata: { general: { mime_type: { status: "EXTRACTED", value: "image/jpeg" } } },
              indicators: [{ indicator_name: "JPEG Quantization", severity: "INFO", explanation: "Quality ~92" }],
              timeline: [],
              evidenceIntegrity: { evidenceId: "EVD-999", originalSha256: "b".repeat(64), workingCopySha256: "b".repeat(64), originalModified: false },
              forensicSummary: { classification: "NO_SIGNIFICANT_INCONSISTENCIES", reason: "Clean header." },
            },
          },
        };
      }
      return { data: {} };
    });

    wrap(<ForensicsDashboardPage />, "/dashboard/forensics/for-1");

    await waitFor(() => {
      expect(screen.getByText("image/jpeg")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Indicators \(1\)/i }));
    expect(screen.getByText("JPEG Quantization")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Evidence Integrity & Custody/i }));
    expect(screen.getByText("EVD-999")).toBeInTheDocument();
  });
});
