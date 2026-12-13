import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck, Lock, Mail, Settings, ShieldAlert } from "lucide-react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

const CATEGORIES = ["", "ACCOUNT", "ANALYSIS", "FORENSICS", "BLOCKCHAIN", "REPORTS", "SECURITY", "SYSTEM"];

export function NotificationCenter() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [category, setCategory] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [q, setQ] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["notifications-list", page, category, unreadOnly, q],
    queryFn: async () =>
      (
        await api.get("/notifications", {
          params: {
            page,
            limit: 15,
            ...(category ? { category } : {}),
            ...(unreadOnly ? { unreadOnly: "true" } : {}),
            ...(q.trim() ? { q: q.trim() } : {}),
          },
        })
      ).data,
  });

  const markRead = async (id: string) => {
    setErrMsg(null);
    try {
      await api.patch(`/notifications/${id}/read`);
      void qc.invalidateQueries({ queryKey: ["notifications-list"] });
      void qc.invalidateQueries({ queryKey: ["notifications-unread-count"] });
      void qc.invalidateQueries({ queryKey: ["dashboard-overview"] });
    } catch (e: unknown) {
      setErrMsg((e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message || "Failed to update notification");
    }
  };

  const markAllRead = async () => {
    setErrMsg(null);
    try {
      const res = await api.patch("/notifications/read-all");
      setStatusMsg(`Marked ${res.data.updatedCount ?? 0} notification(s) as read.`);
      void qc.invalidateQueries({ queryKey: ["notifications-list"] });
      void qc.invalidateQueries({ queryKey: ["notifications-unread-count"] });
      void qc.invalidateQueries({ queryKey: ["dashboard-overview"] });
    } catch (e: unknown) {
      setErrMsg((e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message || "Failed to mark notifications read");
    }
  };

  const notifications = data?.notifications || [];
  const pagination = data?.pagination || { page: 1, totalPages: 1, total: 0 };
  const unreadCount = data?.unreadCount ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Bell className="h-6 w-6 text-cyan-400" />
            Notification Center
            <Badge variant={unreadCount > 0 ? "warning" : "neutral"} aria-label={`Unread count ${unreadCount}`}>
              {unreadCount} unread
            </Badge>
          </h1>
          <p className="text-sm text-slate-400">
            Account activity, analysis completions, digital forensics alerts, blockchain confirmations, and security events.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={markAllRead} disabled={unreadCount === 0}>
            <CheckCheck className="h-4 w-4" /> Mark All Read
          </Button>
          <Button asChild size="sm" variant="secondary">
            <Link to="/dashboard/settings/notifications">
              <Settings className="h-4 w-4" /> Notification Preferences
            </Link>
          </Button>
        </div>
      </div>

      {statusMsg && (
        <div role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">
          {statusMsg}
        </div>
      )}
      {errMsg && (
        <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
          {errMsg}
        </div>
      )}

      <Card>
        <CardContent className="p-4 flex flex-wrap items-center gap-3">
          <Input
            aria-label="Search notifications"
            className="max-w-xs"
            placeholder="Search notifications..."
            value={q}
            onChange={(e) => {
              setPage(1);
              setQ(e.target.value);
            }}
          />
          <select
            aria-label="Filter notifications by category"
            className="h-10 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            value={category}
            onChange={(e) => {
              setPage(1);
              setCategory(e.target.value);
            }}
          >
            {CATEGORIES.map((c) => (
              <option key={c || "ALL"} value={c}>
                {c ? c : "All Categories"}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={(e) => {
                setPage(1);
                setUnreadOnly(e.target.checked);
              }}
            />
            Unread only
          </label>
        </CardContent>
      </Card>

      <div className="space-y-3">
        {isLoading ? (
          <div className="text-sm text-slate-400">Loading notifications...</div>
        ) : notifications.length === 0 ? (
          <Card>
            <CardContent className="p-6 text-center text-sm text-slate-400">
              No notifications matching your current filters.
            </CardContent>
          </Card>
        ) : (
          notifications.map((n: any) => (
            <Card key={n.id} className={!n.isRead ? "border-cyan-500/40 bg-slate-900/90" : "opacity-85"}>
              <CardContent className="p-4 flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={n.category === "SECURITY" ? "danger" : "neutral"}>{n.category || "SYSTEM"}</Badge>
                    {!n.isRead && <Badge variant="warning">UNREAD</Badge>}
                    {n.emailStatus && n.emailStatus !== "NOT_APPLICABLE" && (
                      <Badge variant={n.emailStatus === "SENT" ? "success" : n.emailStatus === "FAILED" ? "danger" : "neutral"}>
                        <Mail className="h-3 w-3 mr-1" /> Email: {n.emailStatus}
                      </Badge>
                    )}
                    <span className="font-semibold text-sm text-white">{n.title}</span>
                  </div>
                  <p className="text-xs text-slate-300">{n.message}</p>
                  <div className="text-[11px] text-slate-500">
                    {new Date(n.createdAt).toLocaleString()} • Type: {n.type}
                  </div>
                </div>
                {!n.isRead && (
                  <Button size="sm" variant="outline" onClick={() => markRead(n.id)}>
                    Mark Read
                  </Button>
                )}
              </CardContent>
            </Card>
          ))
        )}
      </div>

      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>
          Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
        </span>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            Previous
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= pagination.totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}

export function NotificationPreferencesPage() {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["notification-preferences"],
    queryFn: async () => (await api.get("/notifications/preferences")).data,
  });

  const prefs = data?.preferences;

  const updatePref = async (key: string, nextVal: boolean) => {
    setSavedMsg(null);
    setErrorMsg(null);
    setSaving(true);
    try {
      await api.patch("/notifications/preferences", { [key]: nextVal });
      setSavedMsg("Notification preferences saved to PostgreSQL.");
      void qc.invalidateQueries({ queryKey: ["notification-preferences"] });
    } catch (e: unknown) {
      setErrorMsg(
        (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message ||
          "Failed to update preferences"
      );
    } finally {
      setSaving(false);
    }
  };

  if (isLoading) return <div className="text-sm text-slate-400">Loading notification preferences...</div>;

  const toggleRows: Array<{ key: string; label: string; desc: string }> = [
    { key: "emailEnabled", label: "Email Notifications", desc: "Deliver SMTP alerts via BullMQ background queue (Mailpit in local dev)." },
    { key: "inAppEnabled", label: "In-App Notifications", desc: "Display persistent event feed inside your TruthLedger Notification Center." },
    { key: "analysisCompleted", label: "Analysis Completed", desc: "Notify when AI image, video, or audio detection completes." },
    { key: "analysisFailed", label: "Analysis Failures", desc: "Alert immediately if corrupted/unsupported media halts processing." },
    { key: "forensicsCompleted", label: "Digital Forensics Ready", desc: "Notify when metadata & signal forensics finish processing." },
    { key: "reportReady", label: "Verification Report Ready", desc: "Notify when signed PDF verification dossiers finish generation." },
    { key: "blockchainUpdates", label: "Blockchain Status Updates", desc: "Notify when SHA-256 transactions submit, confirm, or revert." },
  ];

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-white">Notification Preferences</h1>
          <p className="text-sm text-slate-400">Configure channel and category delivery settings saved directly to PostgreSQL.</p>
        </div>
        <Button asChild size="sm" variant="outline">
          <Link to="/dashboard/notifications">Back to Notifications</Link>
        </Button>
      </div>

      {savedMsg && (
        <div role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">
          {savedMsg}
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
          {errorMsg}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Delivery Channels &amp; Event Toggles</CardTitle>
          <CardDescription>Changes take effect immediately for all subsequent uploads, analyses, reports, and blockchain transactions.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {toggleRows.map((row) => (
            <label
              key={row.key}
              className="flex items-center justify-between gap-4 rounded-lg border border-slate-800 bg-slate-950/60 p-3 cursor-pointer"
            >
              <div>
                <div className="text-sm font-medium text-white">{row.label}</div>
                <div className="text-xs text-slate-400">{row.desc}</div>
              </div>
              <input
                aria-label={row.label}
                type="checkbox"
                disabled={saving}
                checked={Boolean(prefs?.[row.key])}
                onChange={(e) => updatePref(row.key, e.target.checked)}
                className="h-4 w-4 accent-cyan-500"
              />
            </label>
          ))}

          <div className="flex items-center justify-between gap-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
            <div>
              <div className="text-sm font-medium text-amber-200 flex items-center gap-1.5">
                <ShieldAlert className="h-4 w-4" /> Critical Security Alerts
              </div>
              <div className="text-xs text-amber-100/80">
                Password resets, 2FA changes, and account status alerts remain enforced at all times for account protection.
              </div>
            </div>
            <Badge variant="warning">
              <Lock className="h-3 w-3 mr-1" /> Always Active
            </Badge>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
