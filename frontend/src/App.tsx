import React from "react";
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
import {
  BatchAnalysisPage,
  DatasetManagementPage,
  ModelInformationPage,
  ResearchAnalysisResultsPage,
  ResearchOverviewPage,
  ResearchReportsPage,
} from "@/pages/research/ResearcherPages";
import {
  EvidenceManagementPage,
  EvidenceTimelinePage,
  InvestigationCasesPage,
  InvestigatorMediaVerificationPage,
  InvestigatorOverviewPage,
  InvestigatorReportsPage,
} from "@/pages/investigator/InvestigatorPages";
import {
  AdminAnalysisMonitoringPage,
  AdminAuditLogsPage,
  AdminBlockchainMonitoringPage,
  AdminConfigPage,
  AdminModelsMonitoringPage,
  AdminOverviewPage,
  AdminRolesPage,
  AdminUsersPage,
  PracticalAIToolsPage,
} from "@/pages/admin/AdminPages";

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
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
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
              <Route path="verifications" element={<VerificationHistoryPage />} />
              <Route path="reports" element={<ReportsPage />} />
              <Route path="settings" element={<ProfileSettingsPage />} />
            </Route>

            {/* Researcher Dashboard (6) */}
            <Route
              path="/research"
              element={
                <ProtectedRoute allowedRoles={["RESEARCHER", "INVESTIGATOR", "ADMIN"]}>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<ResearchOverviewPage />} />
              <Route path="batch" element={<BatchAnalysisPage />} />
              <Route path="datasets" element={<DatasetManagementPage />} />
              <Route path="results" element={<ResearchAnalysisResultsPage />} />
              <Route path="models" element={<ModelInformationPage />} />
              <Route path="reports" element={<ResearchReportsPage />} />
            </Route>

            {/* Investigator Dashboard (6) */}
            <Route
              path="/investigator"
              element={
                <ProtectedRoute allowedRoles={["INVESTIGATOR", "ADMIN"]}>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<InvestigatorOverviewPage />} />
              <Route path="cases" element={<InvestigationCasesPage />} />
              <Route path="evidence" element={<EvidenceManagementPage />} />
              <Route path="verification" element={<InvestigatorMediaVerificationPage />} />
              <Route path="timeline" element={<EvidenceTimelinePage />} />
              <Route path="reports" element={<InvestigatorReportsPage />} />
            </Route>

            {/* Admin Dashboard (9) */}
            <Route
              path="/admin"
              element={
                <ProtectedRoute allowedRoles={["ADMIN"]}>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<AdminOverviewPage />} />
              <Route path="users" element={<AdminUsersPage />} />
              <Route path="roles" element={<AdminRolesPage />} />
              <Route path="analyses" element={<AdminAnalysisMonitoringPage />} />
              <Route path="models" element={<AdminModelsMonitoringPage />} />
              <Route path="blockchain" element={<AdminBlockchainMonitoringPage />} />
              <Route path="audit-logs" element={<AdminAuditLogsPage />} />
              <Route path="config" element={<AdminConfigPage />} />
              <Route path="ai-tools" element={<PracticalAIToolsPage />} />
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
