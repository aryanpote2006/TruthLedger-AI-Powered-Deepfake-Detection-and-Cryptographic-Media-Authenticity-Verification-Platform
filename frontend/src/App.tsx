import React, { Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider } from "@/context/AuthContext";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { LandingPage } from "@/pages/public/LandingPage";
import {
  AboutPage,
  ContactPage,
  FeaturesPage,
  HowItWorksPage,
  SecurityPrivacyPage,
} from "@/pages/public/StaticInfoPages";
import { ForgotPasswordPage, LoginPage, RegisterPage } from "@/pages/public/AuthPages";
import {
  AnalysisHistoryPage,
  AudioDetectionPage,
  ImageDetectionPage,
  NewAnalysisPage,
  ProfileSettingsPage,
  ReportsPage,
  UserOverviewPage,
  VerificationHistoryPage,
  VideoDetectionPage,
} from "@/pages/dashboard/UserDashboardPages";

const BatchAnalysisPage = React.lazy(() =>
  import("@/pages/research/ResearcherPages").then((m) => ({ default: m.BatchAnalysisPage }))
);
const DatasetManagementPage = React.lazy(() =>
  import("@/pages/research/ResearcherPages").then((m) => ({ default: m.DatasetManagementPage }))
);
const ModelInformationPage = React.lazy(() =>
  import("@/pages/research/ResearcherPages").then((m) => ({ default: m.ModelInformationPage }))
);
const ResearchAnalysisResultsPage = React.lazy(() =>
  import("@/pages/research/ResearcherPages").then((m) => ({ default: m.ResearchAnalysisResultsPage }))
);
const ResearchAnalyticsPage = React.lazy(() =>
  import("@/pages/research/ResearcherPages").then((m) => ({ default: m.ResearchAnalyticsPage }))
);
const ResearchOverviewPage = React.lazy(() =>
  import("@/pages/research/ResearcherPages").then((m) => ({ default: m.ResearchOverviewPage }))
);
const ResearchReportsPage = React.lazy(() =>
  import("@/pages/research/ResearcherPages").then((m) => ({ default: m.ResearchReportsPage }))
);

const EvidenceManagementPage = React.lazy(() =>
  import("@/pages/investigator/InvestigatorPages").then((m) => ({ default: m.EvidenceManagementPage }))
);
const EvidenceTimelinePage = React.lazy(() =>
  import("@/pages/investigator/InvestigatorPages").then((m) => ({ default: m.EvidenceTimelinePage }))
);
const InvestigationCasesPage = React.lazy(() =>
  import("@/pages/investigator/InvestigatorPages").then((m) => ({ default: m.InvestigationCasesPage }))
);
const InvestigatorAuditActivityPage = React.lazy(() =>
  import("@/pages/investigator/InvestigatorPages").then((m) => ({ default: m.InvestigatorAuditActivityPage }))
);
const InvestigatorMediaVerificationPage = React.lazy(() =>
  import("@/pages/investigator/InvestigatorPages").then((m) => ({ default: m.InvestigatorMediaVerificationPage }))
);
const InvestigatorOverviewPage = React.lazy(() =>
  import("@/pages/investigator/InvestigatorPages").then((m) => ({ default: m.InvestigatorOverviewPage }))
);
const InvestigatorReportsPage = React.lazy(() =>
  import("@/pages/investigator/InvestigatorPages").then((m) => ({ default: m.InvestigatorReportsPage }))
);

const ForensicsDashboardPage = React.lazy(() =>
  import("@/pages/forensics/ForensicsDashboardPage").then((m) => ({ default: m.ForensicsDashboardPage }))
);
const NotificationCenter = React.lazy(() =>
  import("@/pages/notifications/NotificationPages").then((m) => ({ default: m.NotificationCenter }))
);
const NotificationPreferencesPage = React.lazy(() =>
  import("@/pages/notifications/NotificationPages").then((m) => ({ default: m.NotificationPreferencesPage }))
);

const AdminAnalysisMonitoringPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.AdminAnalysisMonitoringPage }))
);
const AdminAuditLogsPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.AdminAuditLogsPage }))
);
const AdminBlockchainMonitoringPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.AdminBlockchainMonitoringPage }))
);
const AdminConfigPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.AdminConfigPage }))
);
const AdminModelsMonitoringPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.AdminModelsMonitoringPage }))
);
const AdminOverviewPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.AdminOverviewPage }))
);
const AdminRolesPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.AdminRolesPage }))
);
const AdminUsersPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.AdminUsersPage }))
);
const PracticalAIToolsPage = React.lazy(() =>
  import("@/pages/admin/AdminPages").then((m) => ({ default: m.PracticalAIToolsPage }))
);
const AdminAnalyticsPage = React.lazy(() =>
  import("@/pages/admin/AdminTelemetryPages").then((m) => ({ default: m.AdminAnalyticsPage }))
);
const AdminNotificationsPage = React.lazy(() =>
  import("@/pages/admin/AdminTelemetryPages").then((m) => ({ default: m.AdminNotificationsPage }))
);
const AdminReportsPage = React.lazy(() =>
  import("@/pages/admin/AdminTelemetryPages").then((m) => ({ default: m.AdminReportsPage }))
);
const AdminSystemHealthPage = React.lazy(() =>
  import("@/pages/admin/AdminTelemetryPages").then((m) => ({ default: m.AdminSystemHealthPage }))
);

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100 p-6">
          <div className="max-w-md w-full rounded-xl border border-slate-800 bg-slate-900 p-6 space-y-3">
            <h1 className="text-lg font-semibold text-rose-400">TruthLedger UI Recovery</h1>
            <p className="text-sm text-slate-300">
              An unexpected rendering error occurred. Reload the view to recover cleanly.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-sm hover:bg-cyan-400"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function RouteLoadingFallback() {
  return (
    <div className="min-h-[50vh] flex items-center justify-center text-sm text-slate-400">
      Loading TruthLedger workspace module...
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
    },
  },
});

export function App() {
  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <BrowserRouter>
            <Suspense fallback={<RouteLoadingFallback />}>
              <Routes>
            {/* Public Pages (9) */}
            <Route element={<PublicLayout />}>
              <Route path="/" element={<LandingPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/features" element={<FeaturesPage />} />
              <Route path="/how-it-works" element={<HowItWorksPage />} />
              <Route path="/security" element={<SecurityPrivacyPage />} />
              <Route path="/contact" element={<ContactPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            </Route>

            {/* User Dashboard (9) */}
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<UserOverviewPage />} />
              <Route path="analyze" element={<NewAnalysisPage />} />
              <Route path="image" element={<ImageDetectionPage />} />
              <Route path="video" element={<VideoDetectionPage />} />
              <Route path="audio" element={<AudioDetectionPage />} />
              <Route path="history" element={<AnalysisHistoryPage />} />
              <Route path="forensics" element={<ForensicsDashboardPage />} />
              <Route path="forensics/:id" element={<ForensicsDashboardPage />} />
              <Route path="verifications" element={<VerificationHistoryPage />} />
              <Route path="reports" element={<ReportsPage />} />
              <Route path="notifications" element={<NotificationCenter />} />
              <Route path="settings" element={<ProfileSettingsPage />} />
              <Route path="settings/notifications" element={<NotificationPreferencesPage />} />
            </Route>

            {/* Researcher Dashboard Routes */}
            <Route
              path="/researcher"
              element={
                <ProtectedRoute allowedRoles={["RESEARCHER", "INVESTIGATOR", "ADMIN"]}>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route path="dashboard" element={<ResearchOverviewPage />} />
              <Route path="analytics" element={<ResearchAnalyticsPage />} />
            </Route>

            <Route
              path="/research"
              element={
                <ProtectedRoute allowedRoles={["RESEARCHER", "INVESTIGATOR", "ADMIN"]}>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<ResearchOverviewPage />} />
              <Route path="analytics" element={<ResearchAnalyticsPage />} />
              <Route path="batch" element={<BatchAnalysisPage />} />
              <Route path="datasets" element={<DatasetManagementPage />} />
              <Route path="results" element={<ResearchAnalysisResultsPage />} />
              <Route path="models" element={<ModelInformationPage />} />
              <Route path="reports" element={<ResearchReportsPage />} />
            </Route>

            {/* Investigator Dashboard Routes */}
            <Route
              path="/investigator"
              element={
                <ProtectedRoute allowedRoles={["INVESTIGATOR", "ADMIN"]}>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<InvestigatorOverviewPage />} />
              <Route path="dashboard" element={<InvestigatorOverviewPage />} />
              <Route path="cases" element={<InvestigationCasesPage />} />
              <Route path="evidence" element={<EvidenceManagementPage />} />
              <Route path="forensics" element={<ForensicsDashboardPage />} />
              <Route path="forensics/:id" element={<ForensicsDashboardPage />} />
              <Route path="verification" element={<InvestigatorMediaVerificationPage />} />
              <Route path="timeline" element={<EvidenceTimelinePage />} />
              <Route path="audit-logs" element={<InvestigatorAuditActivityPage />} />
              <Route path="reports" element={<InvestigatorReportsPage />} />
            </Route>

            {/* Admin Dashboard Routes */}
            <Route
              path="/admin"
              element={
                <ProtectedRoute allowedRoles={["ADMIN"]}>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<AdminOverviewPage />} />
              <Route path="dashboard" element={<AdminOverviewPage />} />
              <Route path="analytics" element={<AdminAnalyticsPage />} />
              <Route path="system-health" element={<AdminSystemHealthPage />} />
              <Route path="users" element={<AdminUsersPage />} />
              <Route path="roles" element={<AdminRolesPage />} />
              <Route path="analyses" element={<AdminAnalysisMonitoringPage />} />
              <Route path="models" element={<AdminModelsMonitoringPage />} />
              <Route path="blockchain" element={<AdminBlockchainMonitoringPage />} />
              <Route path="reports" element={<AdminReportsPage />} />
              <Route path="notifications" element={<AdminNotificationsPage />} />
              <Route path="audit-logs" element={<AdminAuditLogsPage />} />
              <Route path="config" element={<AdminConfigPage />} />
              <Route path="ai-tools" element={<PracticalAIToolsPage />} />
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </AuthProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}

export default App;
