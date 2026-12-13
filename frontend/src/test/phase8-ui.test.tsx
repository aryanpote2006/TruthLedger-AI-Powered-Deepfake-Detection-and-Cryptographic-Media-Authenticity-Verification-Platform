import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPatch = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    delete: vi.fn(),
  },
  clearStoredTokens: vi.fn(),
  getStoredAccessToken: () => "mock-token",
  setStoredTokens: vi.fn(),
}));

const mockAuthState: {
  user: { id: string; email: string; fullName: string; role: "USER" | "RESEARCHER" | "INVESTIGATOR" | "ADMIN" } | null;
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

import { UserOverviewPage, AnalysisHistoryPage, ReportsPage } from "@/pages/dashboard/UserDashboardPages";
import { NotificationCenter, NotificationPreferencesPage } from "@/pages/notifications/NotificationPages";
import { ResearchOverviewPage } from "@/pages/research/ResearcherPages";
import { InvestigationCasesPage } from "@/pages/investigator/InvestigatorPages";
import { AdminAnalyticsPage, AdminSystemHealthPage } from "@/pages/admin/AdminTelemetryPages";
import { DashboardLayout } from "@/components/layout/DashboardLayout";

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("Phase 8 Dashboards, Notifications, Reports & Analytics UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.user = { id: "u1", email: "user@truthledger.local", fullName: "Test User", role: "USER" };
  });

  it("renders UserOverviewPage PostgreSQL KPIs, quick actions, and recent feeds", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        stats: {
          mediaCount: 4,
          analysesCount: 5,
          completedCount: 3,
          processingCount: 1,
          pendingCount: 0,
          failedCount: 1,
          verificationsCount: 2,
          reportsCount: 2,
          blockchainCount: 1,
          unreadNotificationsCount: 3,
        },
        byModality: [{ modality: "IMAGE", count: 4 }],
        byPrediction: [{ prediction: "REAL", count: 3 }],
        trends: [{ label: "2026-12-13", analyses: 5 }],
        recentAnalyses: [
          { id: "a1", modality: "IMAGE", status: "COMPLETED", prediction: "REAL", media: { originalFilename: "ev1.jpg", sha256Hash: "a".repeat(64) } },
        ],
        recentForensics: [],
        recentBlockchain: [],
        recentReports: [{ id: "r1", reportCode: "TL-RPT-1", title: "Verify Report", status: "COMPLETED", version: 1 }],
      },
    });

    wrap(<UserOverviewPage />);

    await waitFor(() => {
      expect(screen.getByText(/Verification Overview/i)).toBeInTheDocument();
      expect(screen.getByText(/Notifications \(3\)/i)).toBeInTheDocument();
      expect(screen.getByText(/ev1\.jpg/i)).toBeInTheDocument();
      expect(screen.getByText(/TL-RPT-1 \(v1\)/i)).toBeInTheDocument();
    });
  });

  it("renders NotificationCenter unread filtering, mark-read, and NotificationPreferencesPage security lock", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/notifications") {
        return {
          data: {
            notifications: [
              {
                id: "n1",
                type: "REPORT_GENERATED",
                category: "REPORTS",
                title: "Report Ready: TL-RPT-99",
                message: "PDF generated cleanly",
                isRead: false,
                emailStatus: "SENT",
                createdAt: "2026-12-13T08:00:00Z",
              },
            ],
            unreadCount: 1,
            pagination: { page: 1, totalPages: 1, total: 1 },
          },
        };
      }
      if (url === "/notifications/preferences") {
        return {
          data: {
            preferences: {
              emailEnabled: true,
              inAppEnabled: true,
              analysisCompleted: true,
              analysisFailed: true,
              forensicsCompleted: true,
              reportReady: true,
              blockchainUpdates: true,
              securityAlerts: true,
            },
          },
        };
      }
      return { data: {} };
    });
    mockPatch.mockResolvedValue({ data: { ok: true } });

    wrap(<NotificationCenter />);
    await waitFor(() => {
      expect(screen.getByText(/1 unread/i)).toBeInTheDocument();
      expect(screen.getByText(/Email: SENT/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /^Mark Read$/i }));
    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith("/notifications/n1/read");
    });

    wrap(<NotificationPreferencesPage />);
    await waitFor(() => {
      expect(screen.getByText(/Critical Security Alerts/i)).toBeInTheDocument();
      expect(screen.getByText(/Always Active/i)).toBeInTheDocument();
    });
  });

  it("renders AnalysisHistoryPage 9-pillar independent inspect panel & ReportsPage checksum verification badge", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/analyze/history") {
        return {
          data: {
            analyses: [
              {
                id: "an-1",
                modality: "IMAGE",
                status: "COMPLETED",
                prediction: "REAL",
                confidence: 0.92,
                uncertaintyStatus: "CONFIDENT",
                createdAt: "2026-12-13T08:00:00Z",
                media: { originalFilename: "sample.jpg", sha256Hash: "b".repeat(64), blockchainRecords: [], forensicRecords: [] },
                _count: { reports: 1 },
              },
            ],
            pagination: { page: 1, totalPages: 1, total: 1 },
          },
        };
      }
      if (url === "/analyze/an-1") {
        return {
          data: {
            analysis: {
              id: "an-1",
              prediction: "REAL",
              confidence: 0.92,
              uncertaintyStatus: "CONFIDENT",
              aiModel: { name: "dima806/deepfake", version: "1.0" },
              media: { originalFilename: "sample.jpg", sha256Hash: "b".repeat(64), detectedMime: "image/jpeg", blockchainRecords: [], evidence: [] },
              forensicRecords: [],
              reports: [],
            },
          },
        };
      }
      if (url === "/reports") {
        return {
          data: {
            reports: [
              {
                id: "rep-1",
                reportCode: "TL-RPT-55",
                title: "Verification Report",
                version: 2,
                status: "COMPLETED",
                pdfSha256Hash: "c".repeat(64),
                downloadCount: 3,
                createdAt: "2026-12-13T08:10:00Z",
                media: { sha256Hash: "b".repeat(64) },
                analysis: { id: "an-1", prediction: "REAL" },
              },
            ],
            pagination: { page: 1, totalPages: 1, total: 1 },
          },
        };
      }
      return { data: {} };
    });

    wrap(<AnalysisHistoryPage />);
    await waitFor(() => expect(screen.getByText("sample.jpg")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /^Inspect$/i }));
    await waitFor(() => {
      expect(screen.getByText(/1\. AI Detection & Uncertainty/i)).toBeInTheDocument();
      expect(screen.getByText(/2\. SHA-256 Cryptographic Identity/i)).toBeInTheDocument();
    });

    wrap(<ReportsPage />);
    await waitFor(() => {
      expect(screen.getByText(/TL-RPT-55 \(v2\)/i)).toBeInTheDocument();
      expect(screen.getByText(/SHA Verified/i)).toBeInTheDocument();
    });
  });

  it("renders Researcher anonymized benchmarks, Investigator case evidence inventory, Admin Analytics, and Admin System Health", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/research/overview") {
        return {
          data: {
            accuracyPolicy: "Aggregate distributions only.",
            summary: { totalAnalyses: 12, completedAnalyses: 10, uncertainRate: 0.1, datasetsCount: 2 },
            byModality: [{ modality: "IMAGE", count: 8, avgProcessingTimeMs: 40, avgConfidence: 0.9 }],
            byPrediction: [{ prediction: "REAL", count: 9 }],
            documentedBenchmarks: [{ modelId: "m1", modelName: "ViT", version: "1.0", modality: "IMAGE", benchmark: { sampleCount: 85 } }],
          },
        };
      }
      if (url === "/cases") {
        return {
          data: {
            cases: [
              { id: "c1", caseNumber: "TL-CASE-2026-01", title: "Case Probe", description: "Check media", priority: "HIGH", status: "OPEN", _count: { evidence: 1 }, createdBy: { fullName: "Inv" } },
            ],
          },
        };
      }
      if (url === "/cases/c1") {
        return {
          data: {
            investigationCase: {
              caseNumber: "TL-CASE-2026-01",
              evidence: [
                { id: "e1", chainOfCustodyNote: "Acquired cleanly", collectedAt: "2026-12-13T08:00:00Z", media: { originalFilename: "ev.jpg", modality: "IMAGE", sha256Hash: "d".repeat(64) }, addedBy: { fullName: "Inv" } },
              ],
            },
          },
        };
      }
      if (url === "/analytics/overview") {
        return {
          data: {
            accuracyDisclaimer: "Classification distributions, not accuracy.",
            metrics: { totalUploads: 10, completedAnalyses: 9, totalAnalyses: 10, uncertaintyRate: 0.1, verifiedFingerprints: 2, blockchainRegistrations: 3, generatedReports: 4, totalReportDownloads: 6 },
            breakdowns: { byPrediction: [{ prediction: "REAL", count: 9 }] },
          },
        };
      }
      if (url === "/analytics/trends") {
        return { data: { series: [{ label: "2026-12-13", analyses: 10, blockchainConfirmed: 2 }] } };
      }
      if (url === "/admin/system-health") {
        return {
          data: {
            timestamp: "2026-12-13T08:30:00Z",
            expressApi: { connected: true, uptimeSeconds: 120, memoryRssMb: 90 },
            database: { connected: true, latencyMs: 2 },
            redisQueues: { redisConnected: true, endpoint: "127.0.0.1:6379", pingLatencyMs: 1, totalWorkers: 6, queues: { "email-notifications": { workers: 1, waiting: 0, active: 0, completed: 5, failed: 0 } } },
            aiService: { reachable: true },
            rag: { connected: true, latencyMs: 4 },
            blockchain: { connected: true, network: "hardhat-local", blockNumber: 2 },
            smtp: { reachable: true, host: "127.0.0.1", port: 1025 },
            n8n: { connected: true, status: "CONNECTED" },
          },
        };
      }
      return { data: {} };
    });

    wrap(<ResearchOverviewPage />);
    await waitFor(() => expect(screen.getByText(/Documented Ground-Truth Benchmarks/i)).toBeInTheDocument());

    wrap(<InvestigationCasesPage />);
    await waitFor(() => expect(screen.getByText(/TL-CASE-2026-01/i)).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Inspect Evidence/i }));
    await waitFor(() => expect(screen.getByText(/Acquired cleanly/i)).toBeInTheDocument());

    wrap(<AdminAnalyticsPage />);
    await waitFor(() => expect(screen.getByText(/Platform Analytics & Trends/i)).toBeInTheDocument());

    wrap(<AdminSystemHealthPage />);
    await waitFor(() => {
      expect(screen.getByText(/Express API Gateway/i)).toBeInTheDocument();
      expect(screen.getByText(/Mailpit SMTP/i)).toBeInTheDocument();
      expect(screen.getByText(/n8n Automation/i)).toBeInTheDocument();
    });
  });

  it("enforces role-scoped navigation groups and toggles mobile drawer accessibly in DashboardLayout", async () => {
    mockGet.mockResolvedValue({ data: { unreadCount: 4 } });
    mockAuthState.user = { id: "u1", email: "user@truthledger.local", fullName: "Standard User", role: "USER" };

    const { rerender } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <DashboardLayout />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => expect(screen.getByText("4")).toBeInTheDocument());
    expect(screen.queryByText(/Administration/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Investigator Console/i)).not.toBeInTheDocument();

    expect(screen.getAllByRole("button", { name: /Close navigation menu/i }).length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /Open navigation menu/i }));
    expect(screen.getAllByRole("button", { name: /Close navigation menu/i }).length).toBe(2);

    mockAuthState.user = { id: "a1", email: "admin@truthledger.local", fullName: "Admin", role: "ADMIN" };
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <DashboardLayout />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await waitFor(() => {
      expect(screen.getAllByText(/Administration/i).length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText(/Notification Monitor/i).length).toBeGreaterThanOrEqual(1);
    });
  });
});
