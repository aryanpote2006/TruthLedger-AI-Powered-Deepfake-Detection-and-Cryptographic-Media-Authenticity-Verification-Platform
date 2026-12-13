import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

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
import { AdminBlockchainMonitoringPage } from "@/pages/admin/AdminPages";
import { VerificationHistoryPage } from "@/pages/dashboard/UserDashboardPages";

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("Phase 7 Frontend Blockchain Experience & Admin Telemetry Tests", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockAuthState.user = { id: "u1", email: "user@truthledger.local", fullName: "Test User", role: "USER" };
  });

  it("displays unregistered state, registers on blockchain with local Hardhat notice, and verifies on-chain event", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/analyze/ana-p7") {
        return {
          data: {
            analysis: {
              id: "ana-p7",
              status: "COMPLETED",
              progress: 100,
              prediction: "REAL",
              confidence: 0.9,
              fakeProbability: 0.1,
              realProbability: 0.9,
              uncertaintyStatus: "CONFIDENT",
              uncertaintyReasons: [],
              knownLimitations: [],
              rawResultJson: {},
            },
          },
        };
      }
      return { data: {} };
    });

    mockPost.mockImplementation(async (url: string) => {
      if (url === "/media/upload") {
        return {
          data: {
            media: {
              id: "med-p7",
              originalFilename: "sample.jpg",
              modality: "IMAGE",
              detectedMime: "image/jpeg",
              sha256Hash: "e".repeat(64),
              fileSizeBytes: 2048,
              forensics: {},
              metadataInconsistencies: [],
            },
          },
        };
      }
      if (url === "/analyze/image") {
        return { data: { analysis: { id: "ana-p7", status: "COMPLETED" } } };
      }
      if (url === "/blockchain/register") {
        return {
          data: {
            record: {
              id: "bc-1",
              status: "CONFIRMED",
              eventVerified: true,
              network: "hardhat-local",
              chainId: 31337,
              contractAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
              transactionHash: `0x${"a".repeat(64)}`,
              blockNumber: 12,
              confirmations: 1,
            },
          },
        };
      }
      if (url === "/blockchain/verify") {
        return {
          data: {
            outcome: "REGISTERED_AND_VERIFIED",
            onChain: { verifiedAt: "2026-12-13T08:00:00Z" },
          },
        };
      }
      return { data: {} };
    });

    wrap(<AnalysisWorkspace fixedModality="IMAGE" title="Image Detection" subtitle="Verify" />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([1, 2, 3])], "sample.jpg", { type: "image/jpeg" })] } });
    fireEvent.click(screen.getByRole("button", { name: /Upload, Hash & Analyze/i }));

    await waitFor(() => {
      expect(screen.getByText(/Not registered on the configured blockchain network/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Anchor SHA-256 on Blockchain/i }));
    await waitFor(() => {
      expect(screen.getByText(/Status: CONFIRMED/i)).toBeInTheDocument();
      expect(screen.getByText(/\[Local Hardhat Dev\]/i)).toBeInTheDocument();
      expect(screen.getByText(/Event Verified/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Verify Registration/i }));
    await waitFor(() => {
      expect(screen.getByText(/On-Chain Check Outcome: REGISTERED_AND_VERIFIED/i)).toBeInTheDocument();
    });
  });

  it("renders blockchain verification lookup failures and mismatch badges cleanly on VerificationHistoryPage", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/verification/history") return { data: { verifications: [] } };
      if (url.startsWith("/blockchain/verify/")) {
        return {
          data: {
            outcome: "NOT_REGISTERED",
            mismatchDetected: true,
            onChain: {
              exists: false,
              network: "hardhat-local",
              chainId: 31337,
              isLocalDevelopmentChain: true,
              contractAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
              reason: "Not registered on the configured blockchain network.",
            },
          },
        };
      }
      return { data: {} };
    });

    wrap(<VerificationHistoryPage />);
    const hashInput = screen.getByPlaceholderText("64-char SHA-256 hex digest");
    fireEvent.change(hashInput, { target: { value: "a".repeat(64) } });
    fireEvent.click(screen.getByRole("button", { name: /Verify On-Chain/i }));

    await waitFor(() => {
      expect(screen.getByText("NOT_REGISTERED")).toBeInTheDocument();
      expect(screen.getByText(/Local Hardhat Dev \(Not Public Chain\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Mismatch detected between DB and smart contract state/i)).toBeInTheDocument();
    });
  });

  it("renders AdminBlockchainMonitoringPage live telemetry and reconciliation controls", async () => {
    mockAuthState.user = { id: "adm", email: "admin@truthledger.local", fullName: "Admin", role: "ADMIN" };
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/blockchain/status") {
        return {
          data: {
            connected: true,
            network: "hardhat-local",
            chainId: 31337,
            isLocalDevelopmentChain: true,
            networkEnvironmentLabel: "Local Hardhat Development Network (Not Public Blockchain)",
            contractAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
            blockNumber: 14,
            totalRegistered: "3",
            contractPaused: false,
          },
        };
      }
      if (url === "/blockchain/records") {
        return {
          data: {
            records: [
              { id: "r1", status: "CONFIRMED", eventVerified: true, sha256Hash: "f".repeat(64), transactionHash: `0x${"1".repeat(64)}`, blockNumber: 12, gasUsed: "120000" },
            ],
          },
        };
      }
      if (url === "/admin/dashboard") {
        return {
          data: {
            stats: {
              blockchain: { total: 4, confirmed: 3, pending: 0, failed: 1 },
            },
          },
        };
      }
      return { data: {} };
    });
    mockPost.mockResolvedValueOnce({
      data: { summary: { checkedCount: 4, recoveredConfirmed: 1, markedReverted: 0, mismatchesDetected: 0 } },
    });

    wrap(<AdminBlockchainMonitoringPage />);

    await waitFor(() => {
      expect(screen.getByText(/CONNECTED/i)).toBeInTheDocument();
      expect(screen.getByText(/Local Hardhat Dev \(Not Public Chain\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Verified/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Reconcile Chain & DB/i }));
    await waitFor(() => {
      expect(screen.getByText(/Reconciliation Checked: 4 • Recovered: 1/i)).toBeInTheDocument();
    });
  });
});
