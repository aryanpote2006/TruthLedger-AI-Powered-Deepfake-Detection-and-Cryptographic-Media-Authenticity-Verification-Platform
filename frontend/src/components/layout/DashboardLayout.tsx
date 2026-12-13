import React, { useState } from "react";
import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AudioLines,
  BarChart3,
  Bell,
  Blocks,
  Bot,
  Briefcase,
  Cpu,
  Database,
  FileSearch,
  FileText,
  Fingerprint,
  FlaskConical,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Layers,
  LogOut,
  Mail,
  Menu,
  Scale,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Upload,
  Users,
  Video,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RagAssistantWidget } from "@/components/rag/RagAssistantWidget";
import { RoleName, useAuth } from "@/context/AuthContext";

interface NavGroup {
  label: string;
  roles: RoleName[];
  items: Array<{ to: string; label: string; icon: React.ComponentType<{ className?: string }> }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: "Verification Workspace",
    roles: ["USER", "RESEARCHER", "INVESTIGATOR", "ADMIN"],
    items: [
      { to: "/dashboard", label: "Overview", icon: LayoutDashboard },
      { to: "/dashboard/analyze", label: "New Analysis", icon: Upload },
      { to: "/dashboard/image", label: "Image Detection", icon: ImageIcon },
      { to: "/dashboard/video", label: "Video Detection", icon: Video },
      { to: "/dashboard/audio", label: "Audio Detection", icon: AudioLines },
      { to: "/dashboard/forensics", label: "Digital Forensics", icon: FileSearch },
      { to: "/dashboard/history", label: "Analysis History", icon: History },
      { to: "/dashboard/verifications", label: "Verification History", icon: Fingerprint },
      { to: "/dashboard/reports", label: "Reports", icon: FileText },
      { to: "/dashboard/notifications", label: "Notifications", icon: Bell },
      { to: "/dashboard/settings/notifications", label: "Notification Settings", icon: Mail },
      { to: "/dashboard/settings", label: "Profile & Settings", icon: Settings },
    ],
  },
  {
    label: "Research Lab",
    roles: ["RESEARCHER", "INVESTIGATOR", "ADMIN"],
    items: [
      { to: "/researcher/dashboard", label: "Research Overview", icon: FlaskConical },
      { to: "/research/analytics", label: "Research Analytics", icon: BarChart3 },
      { to: "/research/batch", label: "Batch Analysis", icon: Layers },
      { to: "/research/datasets", label: "Dataset Management", icon: Database },
      { to: "/research/results", label: "Analysis Results", icon: Activity },
      { to: "/research/models", label: "Model Information", icon: Cpu },
      { to: "/research/reports", label: "Research Reports", icon: FileText },
    ],
  },
  {
    label: "Investigator Console",
    roles: ["INVESTIGATOR", "ADMIN"],
    items: [
      { to: "/investigator/dashboard", label: "Overview", icon: Briefcase },
      { to: "/investigator/cases", label: "Investigation Cases", icon: Scale },
      { to: "/investigator/evidence", label: "Evidence Management", icon: FileSearch },
      { to: "/investigator/forensics", label: "Digital Forensics Lab", icon: FileSearch },
      { to: "/investigator/verification", label: "Media Verification", icon: Fingerprint },
      { to: "/investigator/timeline", label: "Evidence Timeline", icon: History },
      { to: "/investigator/audit-logs", label: "Audit Activity", icon: ShieldAlert },
      { to: "/investigator/reports", label: "Forensic Reports", icon: FileText },
    ],
  },
  {
    label: "Administration",
    roles: ["ADMIN"],
    items: [
      { to: "/admin/dashboard", label: "System Overview", icon: ShieldCheck },
      { to: "/admin/analytics", label: "Analytics", icon: BarChart3 },
      { to: "/admin/system-health", label: "System Health", icon: Server },
      { to: "/admin/users", label: "User Management", icon: Users },
      { to: "/admin/roles", label: "Role Management", icon: ShieldAlert },
      { to: "/admin/analyses", label: "Analysis Monitoring", icon: Activity },
      { to: "/admin/models", label: "AI Model Monitoring", icon: Cpu },
      { to: "/admin/blockchain", label: "Blockchain Monitoring", icon: Blocks },
      { to: "/admin/reports", label: "Report Monitoring", icon: FileText },
      { to: "/admin/notifications", label: "Notification Monitor", icon: Mail },
      { to: "/admin/audit-logs", label: "Audit Logs", icon: FileSearch },
      { to: "/admin/config", label: "System Configuration", icon: Sliders },
      { to: "/admin/ai-tools", label: "Practical AI Tools", icon: Bot },
    ],
  },
];

export function DashboardLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const { data: unreadData } = useQuery({
    queryKey: ["notifications-unread-count"],
    enabled: Boolean(user),
    queryFn: async () => (await api.get("/notifications/unread-count")).data,
    refetchInterval: 20_000,
  });
  const unreadCount = unreadData?.unreadCount ?? 0;

  const handleLogout = async () => {
    await logout();
    navigate("/login");
  };

  const visibleGroups = NAV_GROUPS.filter((g) => user && g.roles.includes(user.role));

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-4">
        <Link to="/" className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-400">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <span className="font-bold tracking-tight text-slate-50">TruthLedger</span>
        </Link>
        <button
          type="button"
          aria-label="Close navigation menu"
          className="lg:hidden rounded p-1 text-slate-400 hover:bg-slate-800"
          onClick={() => setSidebarOpen(false)}
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        {visibleGroups.map((group) => (
          <div key={group.label}>
            <div className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {group.label}
            </div>
            <div className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={["/dashboard", "/research", "/researcher/dashboard", "/investigator", "/investigator/dashboard", "/admin", "/admin/dashboard"].includes(item.to)}
                    onClick={() => setSidebarOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                        isActive
                          ? "bg-cyan-500/15 text-cyan-300 font-medium border border-cyan-500/30"
                          : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
                      }`
                    }
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-slate-800 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-slate-100">{user?.fullName}</div>
            <div className="truncate text-xs text-slate-400">{user?.email}</div>
          </div>
          <Badge>{user?.role}</Badge>
        </div>
        <Button variant="outline" size="sm" className="w-full" onClick={handleLogout}>
          <LogOut className="h-4 w-4" /> Sign Out
        </Button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100">
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-800 bg-slate-900/50">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {sidebarOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-black/70" onClick={() => setSidebarOpen(false)} />
          <aside className="relative z-10 w-72 bg-slate-900 border-r border-slate-800 h-full">
            {sidebarContent}
          </aside>
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-slate-800 bg-slate-950/90 backdrop-blur px-4 py-3 lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Open navigation menu"
              className="lg:hidden rounded-md p-2 text-slate-300 hover:bg-slate-800"
              onClick={() => setSidebarOpen(true)}
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="text-xs text-slate-400">
              AI predictions are probabilistic; cryptographic hashes verify file identity only.
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button asChild size="sm" variant="ghost" aria-label="Notifications">
              <Link to="/dashboard/notifications" className="relative flex items-center gap-1.5">
                <Bell className="h-4 w-4 text-cyan-400" />
                {unreadCount > 0 && (
                  <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                    {unreadCount}
                  </Badge>
                )}
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link to="/dashboard/analyze">New Verification</Link>
            </Button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">
          <Outlet />
        </main>
      </div>

      <RagAssistantWidget />
    </div>
  );
}
