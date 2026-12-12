import React, { createContext, useContext, useEffect, useState } from "react";
import { api, clearStoredTokens, getStoredAccessToken, setStoredTokens } from "@/lib/api";

export type RoleName = "USER" | "RESEARCHER" | "INVESTIGATOR" | "ADMIN";

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: RoleName;
  permissions: string[];
  emailVerified: boolean;
  twoFactorEnabled: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login: (payload: {
    email: string;
    password: string;
    totpCode?: string;
    recoveryCode?: string;
  }) => Promise<{ requiresTwoFactor?: boolean }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const refreshUser = async () => {
    const token = getStoredAccessToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const res = await api.get("/auth/me");
      setUser(res.data.user);
    } catch {
      clearStoredTokens();
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshUser();
  }, []);

  const login = async (payload: {
    email: string;
    password: string;
    totpCode?: string;
    recoveryCode?: string;
  }) => {
    const res = await api.post("/auth/login", payload);
    if (res.data.requiresTwoFactor) {
      return { requiresTwoFactor: true };
    }
    setStoredTokens(res.data.accessToken, res.data.refreshToken);
    setUser(res.data.user);
    return {};
  };

  const logout = async () => {
    const rt = localStorage.getItem("tl_refresh_token");
    await api.post("/auth/logout", { refreshToken: rt }).catch(() => undefined);
    clearStoredTokens();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
