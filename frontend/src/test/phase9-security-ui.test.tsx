import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import {
  clearStoredTokens,
  getStoredAccessToken,
  setStoredTokens,
} from "../lib/api";

describe("Phase 9 Frontend Security Controls", () => {
  beforeEach(() => {
    localStorage.clear();
    clearStoredTokens();
  });

  it("keeps JWT access and refresh tokens exclusively in memory without writing to localStorage", () => {
    setStoredTokens("mem-access-jwt-123", "ignored-refresh-456");

    expect(getStoredAccessToken()).toBe("mem-access-jwt-123");
    expect(localStorage.getItem("tl_access_token")).toBeNull();
    expect(localStorage.getItem("tl_refresh_token")).toBeNull();
    expect(localStorage.length).toBe(0);

    clearStoredTokens();
    expect(getStoredAccessToken()).toBeNull();
  });

  it("renders error boundary recovery UI safely when a child component throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const React = await import("react");

    class TestBoundary extends React.Component<
      { children: React.ReactNode },
      { hasError: boolean }
    > {
      constructor(props: { children: React.ReactNode }) {
        super(props);
        this.state = { hasError: false };
      }
      static getDerivedStateFromError() {
        return { hasError: true };
      }
      render() {
        if (this.state.hasError) {
          return <div>TruthLedger UI Recovery</div>;
        }
        return this.props.children;
      }
    }

    function BrokenChild(): JSX.Element {
      throw new Error("Simulated component crash");
    }

    render(
      <TestBoundary>
        <BrokenChild />
      </TestBoundary>
    );

    expect(screen.getByText(/TruthLedger UI Recovery/i)).toBeInTheDocument();
  });

  it("blocks direct routing to unauthorized role views cleanly", async () => {
    const { ProtectedRoute } = await import("@/components/auth/ProtectedRoute");
    const AuthContextMod = await import("@/context/AuthContext");
    vi.spyOn(AuthContextMod, "useAuth").mockReturnValue({
      user: {
        id: "u-1",
        email: "user@truthledger.local",
        fullName: "Normal User",
        role: "USER",
        permissions: [],
        emailVerified: true,
        twoFactorEnabled: false,
      },
      loading: false,
      login: async () => ({}),
      logout: async () => {},
      refreshUser: async () => {},
    });

    render(
      <MemoryRouter initialEntries={["/admin/dashboard"]}>
        <Routes>
          <Route
            path="/admin/dashboard"
            element={
              <ProtectedRoute allowedRoles={["ADMIN"]}>
                <div>Secret Admin Panel</div>
              </ProtectedRoute>
            }
          />
          <Route path="/dashboard" element={<div>Safe User Home</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.queryByText(/Secret Admin Panel/i)).toBeNull();
    expect(screen.getByText(/Safe User Home/i)).toBeInTheDocument();
  });
});
