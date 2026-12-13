import axios, { AxiosError, InternalAxiosRequestConfig } from "axios";

export const api = axios.create({
  baseURL: "/api/v1",
  withCredentials: true,
});

// Keep short-lived access token purely in JavaScript memory rather than localStorage (XSS-hardened).
// Refresh token persists exclusively in the backend httpOnly cookie (truthledger_rt).
let inMemoryAccessToken: string | null = null;

export function getStoredAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setStoredTokens(accessToken: string, _refreshToken?: string): void {
  inMemoryAccessToken = accessToken || null;
}

export function clearStoredTokens(): void {
  inMemoryAccessToken = null;
}

api.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = getStoredAccessToken();
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

let refreshingPromise: Promise<string | null> | null = null;

const NON_REFRESHABLE_AUTH_SUFFIXES = ["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout"];

export async function refreshSessionToken(): Promise<string | null> {
  if (!refreshingPromise) {
    refreshingPromise = axios
      .post(
        "/api/v1/auth/refresh",
        {},
        {
          withCredentials: true,
        }
      )
      .then((res) => {
        const { accessToken } = res.data as { accessToken?: string };
        if (!accessToken) {
          clearStoredTokens();
          return null;
        }
        setStoredTokens(accessToken);
        return accessToken;
      })
      .catch(() => {
        clearStoredTokens();
        return null;
      })
      .finally(() => {
        refreshingPromise = null;
      });
  }
  return refreshingPromise;
}

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    const reqUrl = original?.url || "";
    const skipRefresh = NON_REFRESHABLE_AUTH_SUFFIXES.some((suffix) => reqUrl.includes(suffix));
    if (error.response?.status === 401 && original && !original._retry && !skipRefresh) {
      original._retry = true;
      const nextToken = await refreshSessionToken();
      if (nextToken && original.headers) {
        original.headers.Authorization = `Bearer ${nextToken}`;
        return api(original);
      }
    }
    return Promise.reject(error);
  }
);
