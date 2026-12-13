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
    patch: vi.fn(),
    delete: vi.fn(),
  },
  clearStoredTokens: vi.fn(),
  getStoredAccessToken: () => "mock-token",
  setStoredTokens: vi.fn(),
}));

const mockAuthState: {
  user: { id: string; email: string; fullName: string; role: "USER" | "ADMIN" } | null;
  loading: boolean;
} = {
  user: { id: "u1", email: "user@truthledger.local", fullName: "Test User", role: "USER" },
  loading: false,
};

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    user: mockAuthState.user,
    loading: mockAuthState.loading,
    login: vi.fn(),
    logout: vi.fn(),
    refreshUser: vi.fn(),
  }),
}));

import { AnalysisWorkspace } from "@/components/analysis/AnalysisWorkspace";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { AdminModelsMonitoringPage, AdminOverviewPage } from "@/pages/admin/AdminPages";
import { AnalysisHistoryPage } from "@/pages/dashboard/UserDashboardPages";

function wrapWithProviders(ui: React.ReactElement, initialRoute = "/") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialRoute]}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("TruthLedger Frontend UI & RBAC Component Tests", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockAuthState.user = {
      id: "u1",
      email: "user@truthledger.local",
      fullName: "Test User",
      role: "USER",
    };
    mockAuthState.loading = false;
  });

  it("rejects empty 0-byte files and wrong modality files before uploading", () => {
    const { container } = wrapWithProviders(
      <AnalysisWorkspace
        fixedModality="IMAGE"
        title="Image Detection"
        subtitle="Test upload guard"
      />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;

    const emptyFile = new File([], "empty.jpg", { type: "image/jpeg" });
    fireEvent.change(input, { target: { files: [emptyFile] } });
    expect(screen.getByText(/empty \(0 bytes\)/i)).toBeInTheDocument();

    const wrongAudio = new File(["RIFFdata"], "clip.wav", { type: "audio/wav" });
    fireEvent.change(input, { target: { files: [wrongAudio] } });
    expect(screen.getByText(/Expected JPG, JPEG, PNG, or WEBP/i)).toBeInTheDocument();
  });

  it("uploads image with detectorProfile, renders REAL epistemic notice & blockchain unavailable fallback", async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === "/media/upload") {
        return {
          data: {
            media: {
              id: "m1",
              modality: "IMAGE",
              detectedMime: "image/jpeg",
              fileSizeBytes: 2048,
              sha256Hash: "a".repeat(64),
              metadataInconsistencies: [],
              forensics: { width: 256, height: 256, color_mode: "RGB", sharpness_laplacian_var: 112.4 },
            },
          },
        };
      }
      if (url === "/analyze/image") {
        return { data: { analysis: { id: "an-1", status: "QUEUED", progress: 5 } } };
      }
      if (url === "/blockchain/register") {
        throw {
          response: { data: { error: { message: "Signer not active on test node" } } },
        };
      }
      return { data: {} };
    });

    mockGet.mockImplementation(async (url: string) => {
      if (url === "/analyze/an-1") {
        return {
          data: {
            analysis: {
              id: "an-1",
              status: "COMPLETED",
              progress: 100,
              prediction: "REAL",
              confidence: 0.94,
              fakeProbability: 0.06,
              realProbability: 0.94,
              uncertaintyStatus: "CONFIDENT",
              deviceUsed: "cuda:0",
              processingTimeMs: 44.2,
              aiModel: { name: "dima806/deepfake_vs_real_image_detection", license: "Apache-2.0" },
              rawResultJson: {
                detector_profile: "face",
                per_face_predictions: [
                  { face_index: 0, fake_probability: 0.05 },
                  { face_index: 1, fake_probability: 0.07 },
                ],
              },
              media: {
                forensicsJson: { width: 256, height: 256, color_mode: "RGB", sharpness_laplacian_var: 112.4 },
                metadataInconsistencies: [],
              },
              findings: [],
              uncertaintyReasons: [],
              knownLimitations: ["Trained on 224x224 portrait faces."],
            },
          },
        };
      }
      return { data: {} };
    });

    const { container } = wrapWithProviders(
      <AnalysisWorkspace fixedModality="IMAGE" title="Image Detection" subtitle="Face + AI check" />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const validJpg = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])], "portrait.jpg", {
      type: "image/jpeg",
    });
    fireEvent.change(input, { target: { files: [validJpg] } });

    const select = screen.getByLabelText(/Image Detector Scope/i);
    fireEvent.change(select, { target: { value: "face" } });

    fireEvent.click(screen.getByRole("button", { name: /Upload, Hash & Analyze/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/No manipulation detected by the configured models within the available evidence/i)
      ).toBeInTheDocument();
    });
    expect(mockPost).toHaveBeenCalledWith("/analyze/image", {
      mediaId: "m1",
      detectorProfile: "face",
    });
    expect(screen.getByText(/Per-Face Localization Scores \(2 regions\)/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/100%\s*authentic/i);

    fireEvent.click(screen.getByRole("button", { name: /Anchor SHA-256 on Blockchain/i }));
    await waitFor(() => {
      expect(screen.getByText(/Verification Unavailable: Signer not active on test node/i)).toBeInTheDocument();
    });
  });

  it("renders uncertainty indicators clearly for UNCERTAIN predictions", async () => {
    mockPost.mockResolvedValueOnce({
      data: {
        media: {
          id: "m2",
          modality: "AUDIO",
          detectedMime: "audio/wav",
          fileSizeBytes: 1024,
          sha256Hash: "b".repeat(64),
          metadataInconsistencies: [],
          forensics: {},
        },
      },
    });
    mockPost.mockResolvedValueOnce({
      data: { analysis: { id: "an-2", status: "QUEUED", progress: 5 } },
    });
    mockGet.mockResolvedValue({
      data: {
        analysis: {
          id: "an-2",
          status: "COMPLETED",
          progress: 100,
          prediction: "UNCERTAIN",
          confidence: 0.5,
          fakeProbability: 0.5,
          realProbability: 0.5,
          uncertaintyStatus: "UNCERTAIN",
          deviceUsed: "cpu",
          processingTimeMs: 12.1,
          aiModel: { name: "deepthink8/Deeepfake-audio-Recognition", license: "Apache-2.0" },
          rawResultJson: {},
          findings: [],
          uncertaintyReasons: ["Audio is silent or lacks sufficient active speech."],
          knownLimitations: ["Trained on 16kHz English speech."],
        },
      },
    });

    const { container } = wrapWithProviders(
      <AnalysisWorkspace fixedModality="AUDIO" title="Audio Detection" subtitle="Voice check" />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const wav = new File(["RIFFWAVE"], "silence.wav", { type: "audio/wav" });
    fireEvent.change(input, { target: { files: [wav] } });
    fireEvent.click(screen.getByRole("button", { name: /Upload, Hash & Analyze/i }));

    await waitFor(() => {
      expect(screen.getByText(/Uncertainty Triggers/i)).toBeInTheDocument();
      expect(screen.getByText(/lacks sufficient active speech/i)).toBeInTheDocument();
    });
  });

  it("renders Admin overview queue workers and structured GPU telemetry from API", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/admin/dashboard") {
        return {
          data: {
            stats: {
              users: { total: 4, suspended: 0 },
              media: { total: 12 },
              analyses: { total: 18 },
              blockchain: { confirmed: 3, total: 3 },
              reports: { total: 5 },
              cases: { total: 2 },
            },
          },
        };
      }
      if (url === "/admin/system-health") {
        return {
          data: {
            database: { connected: true },
            redisQueues: {
              redisConnected: true,
              totalWorkers: 6,
              queues: {
                "image-analysis": { waiting: 0, active: 1, delayed: 0, completed: 9, failed: 0, workers: 1 },
              },
            },
            aiService: { reachable: true },
            blockchain: { connected: true },
            smtp: { reachable: true },
          },
        };
      }
      if (url === "/admin/models") {
        return {
          data: {
            liveAiService: {
              reachable: true,
              status: "ok",
              activeModality: "IMAGE",
              gpu: {
                device_name: "NVIDIA GeForce RTX 3050 6GB Laptop GPU",
                vram_allocated_mb: 343.5,
                vram_reserved_mb: 420.0,
                vram_total_mb: 6144.0,
              },
            },
            liveModelsTelemetry: {
              models: [{ modality: "IMAGE", model_name: "dima806", last_peak_vram_mb: 672.5, loaded_in_memory: true }],
            },
          },
        };
      }
      return { data: {} };
    });

    wrapWithProviders(<AdminOverviewPage />);
    await waitFor(() => {
      expect(screen.getByText(/Active Workers: 6/i)).toBeInTheDocument();
      expect(screen.getByText("image-analysis")).toBeInTheDocument();
      expect(screen.getByText("BullMQ Workers")).toBeInTheDocument();
    });

    wrapWithProviders(<AdminModelsMonitoringPage />);
    await waitFor(() => {
      expect(screen.getByText(/NVIDIA GeForce RTX 3050 6GB Laptop GPU/i)).toBeInTheDocument();
      expect(screen.getByText(/343.5 MB \/ 6144 MB/i)).toBeInTheDocument();
    });
  });

  it("supports inspecting analysis details inside AnalysisHistoryPage and enforces RBAC on ProtectedRoute", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/analyze/history") {
        return {
          data: {
            analyses: [
              {
                id: "hist-1",
                modality: "IMAGE",
                status: "COMPLETED",
                prediction: "REAL",
                confidence: 0.91,
                deviceUsed: "cuda:0",
                processingTimeMs: 42.1,
                media: { originalFilename: "sample.jpg", sha256Hash: "c".repeat(64) },
              },
            ],
          },
        };
      }
      if (url === "/analyze/hist-1") {
        return {
          data: {
            analysis: {
              id: "hist-1",
              status: "COMPLETED",
              prediction: "REAL",
              uncertaintyStatus: "CONFIDENT",
              aiModel: { name: "dima806/deepfake_vs_real_image_detection" },
              media: { originalFilename: "sample.jpg" },
              findings: [],
              uncertaintyReasons: [],
            },
          },
        };
      }
      return { data: {} };
    });

    wrapWithProviders(<AnalysisHistoryPage />);
    await waitFor(() => expect(screen.getByText("sample.jpg")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
    await waitFor(() => expect(screen.getByText(/Analysis Detail: sample.jpg/i)).toBeInTheDocument());

    // RBAC check: regular USER trying to visit ADMIN route is redirected to /dashboard
    wrapWithProviders(
      <Routes>
        <Route
          path="/admin"
          element={
            <ProtectedRoute allowedRoles={["ADMIN"]}>
              <div>Secret Admin Panel</div>
            </ProtectedRoute>
          }
        />
        <Route path="/dashboard" element={<div>User Dashboard Redirect</div>} />
        <Route path="/login" element={<div>Login Page</div>} />
      </Routes>,
      "/admin"
    );
    expect(screen.getByText("User Dashboard Redirect")).toBeInTheDocument();

    // Unauthenticated user redirected to /login
    mockAuthState.user = null;
    wrapWithProviders(
      <Routes>
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <div>Private Dashboard</div>
            </ProtectedRoute>
          }
        />
        <Route path="/login" element={<div>Login Page</div>} />
      </Routes>,
      "/dashboard"
    );
    expect(screen.getAllByText("Login Page").length).toBeGreaterThan(0);
  });
});
