import { env } from "../config/env";
import { stripHeaderCrlf } from "../utils/securityHelpers";

function escapeHtml(input: unknown): string {
  return String(input ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(rawUrl: string): string {
  try {
    const u = new URL(stripHeaderCrlf(rawUrl));
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.toString();
    }
  } catch {
    // Fall back safely to configured app root
  }
  return env.appUrl;
}

function safeTextField(input: unknown): string {
  return stripHeaderCrlf(String(input ?? ""));
}

function renderBrandedHtmlLayout(params: {
  preheader: string;
  heading: string;
  badgeText: string;
  badgeColor: string;
  paragraphs: string[];
  details?: Array<{ label: string; value: string }>;
  ctaLabel?: string;
  ctaUrl?: string;
  disclaimer?: string;
}): string {
  const detailRows = (params.details || [])
    .map(
      (d) =>
        `<tr>
          <td style="padding:8px 12px;border-bottom:1px solid #1e293b;color:#94a3b8;font-size:13px;width:36%;">${escapeHtml(d.label)}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #1e293b;color:#f1f5f9;font-size:13px;font-family:ui-monospace,Consolas,monospace;word-break:break-all;">${escapeHtml(d.value)}</td>
        </tr>`
    )
    .join("");

  const ctaHtml =
    params.ctaLabel && params.ctaUrl
      ? `<div style="margin:24px 0 8px 0;">
          <a href="${escapeHtml(safeUrl(params.ctaUrl))}" style="display:inline-block;background-color:#06b6d4;color:#020617;font-weight:700;font-size:14px;text-decoration:none;padding:12px 22px;border-radius:8px;">
            ${escapeHtml(params.ctaLabel)}
          </a>
        </div>`
      : "";

  const paragraphHtml = params.paragraphs
    .map((p) => `<p style="margin:0 0 14px 0;color:#cbd5e1;font-size:14px;line-height:1.6;">${escapeHtml(p)}</p>`)
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>${escapeHtml(params.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#020617;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e2e8f0;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(params.preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#020617;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background-color:#0f172a;border:1px solid #1e293b;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:22px 26px;background-color:#0b1220;border-bottom:1px solid #1e293b;">
              <div style="font-size:18px;font-weight:700;color:#f8fafc;letter-spacing:-0.01em;">TruthLedger</div>
              <div style="font-size:12px;color:#38bdf8;margin-top:2px;">Verify What's Real. Protect What's Authentic.</div>
            </td>
          </tr>
          <tr>
            <td style="padding:26px;">
              <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background-color:${escapeHtml(params.badgeColor)};color:#020617;margin-bottom:12px;">
                ${escapeHtml(params.badgeText)}
              </span>
              <h1 style="margin:0 0 14px 0;font-size:20px;line-height:1.3;color:#ffffff;">${escapeHtml(params.heading)}</h1>
              ${paragraphHtml}
              ${
                detailRows
                  ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#020617;border:1px solid #1e293b;border-radius:8px;margin:16px 0;">${detailRows}</table>`
                  : ""
              }
              ${ctaHtml}
              ${
                params.disclaimer
                  ? `<div style="margin-top:20px;padding:12px 14px;background-color:#020617;border-left:3px solid #f59e0b;color:#94a3b8;font-size:12px;line-height:1.5;">
                      ${escapeHtml(params.disclaimer)}
                    </div>`
                  : ""
              }
            </td>
          </tr>
          <tr>
            <td style="padding:16px 26px;background-color:#0b1220;border-top:1px solid #1e293b;color:#64748b;font-size:11px;line-height:1.5;">
              Automated notification from TruthLedger Forensic Verification Platform. Never forward authentication links or verification tokens. Private files and sensitive EXIF/GPS metadata are never included in emails.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export type EmailTemplatePayload =
  | { kind: "welcome"; fullName: string; dashboardUrl?: string }
  | { kind: "email_verification"; fullName: string; verifyUrl: string; token: string }
  | { kind: "password_reset"; fullName: string; resetUrl: string; token: string }
  | {
      kind: "analysis_completed";
      filename: string;
      modality: string;
      analysisId: string;
      sha256Hash: string;
      prediction: string;
      uncertaintyStatus: string;
      confidence: number | null;
    }
  | {
      kind: "analysis_failed";
      filename: string;
      modality: string;
      analysisId: string;
      reason: string;
    }
  | {
      kind: "forensics_completed";
      filename: string;
      modality: string;
      forensicRecordId: string;
      summaryClassification: string;
    }
  | {
      kind: "blockchain_update";
      filename: string;
      sha256Hash: string;
      status: string;
      network: string;
      chainId: number;
      transactionHash?: string | null;
      reason?: string | null;
    }
  | {
      kind: "report_ready";
      reportCode: string;
      filename: string;
      reportId: string;
      sha256Hash: string;
      pdfSha256Hash?: string | null;
    }
  | {
      kind: "security_alert";
      fullName: string;
      eventSummary: string;
      actionTimeIso: string;
    };

export function renderEmailTemplate(payload: EmailTemplatePayload): {
  subject: string;
  text: string;
  html: string;
} {
  const dashboardBase = env.appUrl.replace(/\/+$/, "");

  switch (payload.kind) {
    case "welcome": {
      const url = safeUrl(payload.dashboardUrl || `${dashboardBase}/dashboard`);
      const name = safeTextField(payload.fullName);
      return {
        subject: "Welcome to TruthLedger",
        text: `Welcome to TruthLedger, ${name}.\n\nYour account email is verified and your forensic verification workspace is ready at: ${url}\n\nAI predictions are probabilistic indicators and never prove 100% authenticity.`,
        html: renderBrandedHtmlLayout({
          preheader: "Your TruthLedger verification workspace is ready.",
          heading: `Welcome to TruthLedger, ${name}`,
          badgeText: "ACCOUNT ACTIVE",
          badgeColor: "#10b981",
          paragraphs: [
            "Your email address has been verified. You can now submit image, video, and audio files for AI manipulation analysis, SHA-256 cryptographic hashing, digital forensics, and blockchain timestamping.",
          ],
          ctaLabel: "Open Dashboard",
          ctaUrl: url,
          disclaimer:
            "AI detection results and cryptographic hashes provide independent signals. Neither guarantees absolute media truthfulness.",
        }),
      };
    }

    case "email_verification": {
      const verifyUrl = safeUrl(payload.verifyUrl);
      const name = safeTextField(payload.fullName);
      const token = safeTextField(payload.token);
      return {
        subject: "Verify your TruthLedger account",
        text: `Welcome to TruthLedger, ${name}.\n\nVerify your email by opening: ${verifyUrl}\nOr use token: ${token}\n\nThis link expires in 24 hours.`,
        html: renderBrandedHtmlLayout({
          preheader: "Confirm your email address to activate TruthLedger.",
          heading: "Verify your TruthLedger account",
          badgeText: "EMAIL VERIFICATION",
          badgeColor: "#38bdf8",
          paragraphs: [
            `Hello ${name}, please confirm ownership of your email address to complete your TruthLedger account setup.`,
            "This verification link and token will expire automatically after 24 hours.",
          ],
          details: [{ label: "Verification Token", value: token }],
          ctaLabel: "Verify Email Address",
          ctaUrl: verifyUrl,
        }),
      };
    }

    case "password_reset": {
      const resetUrl = safeUrl(payload.resetUrl);
      const name = safeTextField(payload.fullName);
      const token = safeTextField(payload.token);
      return {
        subject: "TruthLedger Password Reset",
        text: `Hello ${name},\n\nReset your password at: ${resetUrl}\nReset token: ${token}\nExpires in 1 hour.`,
        html: renderBrandedHtmlLayout({
          preheader: "Password reset requested for your TruthLedger account.",
          heading: "Reset your password",
          badgeText: "SECURITY ACTION",
          badgeColor: "#f59e0b",
          paragraphs: [
            `We received a request to reset the password for ${name}'s TruthLedger account.`,
            "If you did not request this change, ignore this email and review your active sessions.",
          ],
          details: [{ label: "Reset Token (1h TTL)", value: token }],
          ctaLabel: "Reset Password",
          ctaUrl: resetUrl,
        }),
      };
    }

    case "analysis_completed": {
      const confStr = payload.confidence != null ? `${(payload.confidence * 100).toFixed(1)}%` : "N/A";
      const url = safeUrl(`${dashboardBase}/dashboard/history`);
      const filename = safeTextField(payload.filename);
      return {
        subject: `[TruthLedger] Analysis Complete: ${filename}`,
        text: `Your ${safeTextField(payload.modality)} analysis (${safeTextField(payload.analysisId)}) is complete.\nPrediction: ${safeTextField(payload.prediction)} (${safeTextField(payload.uncertaintyStatus)})\nConfidence: ${confStr}\nSHA-256: ${safeTextField(payload.sha256Hash)}\nInspect at: ${url}\n\nNote: AI classification is probabilistic and does not prove authenticity.`,
        html: renderBrandedHtmlLayout({
          preheader: `${safeTextField(payload.modality)} analysis completed: ${safeTextField(payload.prediction)}`,
          heading: `Analysis Complete: ${filename}`,
          badgeText: `AI RESULT: ${safeTextField(payload.prediction)}`,
          badgeColor: payload.prediction === "FAKE" ? "#fb7185" : payload.prediction === "REAL" ? "#10b981" : "#f59e0b",
          paragraphs: [
            `Background inference completed for your ${safeTextField(payload.modality)} submission.`,
          ],
          details: [
            { label: "Analysis ID", value: safeTextField(payload.analysisId) },
            { label: "AI Prediction", value: `${safeTextField(payload.prediction)} (${safeTextField(payload.uncertaintyStatus)})` },
            { label: "Confidence", value: confStr },
            { label: "Media SHA-256", value: safeTextField(payload.sha256Hash) },
          ],
          ctaLabel: "Inspect Full Findings",
          ctaUrl: url,
          disclaimer:
            "AI detection results are probabilistic indicators within supported model scope and must not be treated as sole proof of authenticity or forgery.",
        }),
      };
    }

    case "analysis_failed": {
      const url = safeUrl(`${dashboardBase}/dashboard/history`);
      const filename = safeTextField(payload.filename);
      const reason = safeTextField(payload.reason);
      return {
        subject: `[TruthLedger] Analysis Failed: ${filename}`,
        text: `Your ${safeTextField(payload.modality)} analysis (${safeTextField(payload.analysisId)}) could not complete.\nReason: ${reason}\nReview status at: ${url}`,
        html: renderBrandedHtmlLayout({
          preheader: `Analysis failed for ${filename}`,
          heading: `Analysis Failed: ${filename}`,
          badgeText: "ANALYSIS FAILED",
          badgeColor: "#fb7185",
          paragraphs: [
            "Automated processing halted without generating a deceptive or synthetic prediction.",
          ],
          details: [
            { label: "Analysis ID", value: safeTextField(payload.analysisId) },
            { label: "Modality", value: safeTextField(payload.modality) },
            { label: "Failure Detail", value: reason },
          ],
          ctaLabel: "View Analysis History",
          ctaUrl: url,
        }),
      };
    }

    case "forensics_completed": {
      const url = safeUrl(`${dashboardBase}/dashboard/forensics/${encodeURIComponent(payload.forensicRecordId)}`);
      const filename = safeTextField(payload.filename);
      return {
        subject: `[TruthLedger] Digital Forensics Ready: ${filename}`,
        text: `Digital forensic inspection (${payload.forensicRecordId}) completed for ${payload.filename}.\nClassification: ${payload.summaryClassification}\nView inspection at: ${url}`,
        html: renderBrandedHtmlLayout({
          preheader: "Digital forensics container and signal inspection completed.",
          heading: `Forensic Inspection Complete: ${payload.filename}`,
          badgeText: "FORENSICS COMPLETE",
          badgeColor: "#38bdf8",
          paragraphs: [
            "Container metadata, integrity hashes, and signal indicators were processed cleanly on a read-only working copy.",
          ],
          details: [
            { label: "Forensic Record", value: payload.forensicRecordId },
            { label: "Summary", value: payload.summaryClassification },
          ],
          ctaLabel: "Open Forensics Lab",
          ctaUrl: url,
        }),
      };
    }

    case "blockchain_update": {
      const url = safeUrl(`${dashboardBase}/dashboard/verifications`);
      const filename = safeTextField(payload.filename);
      const statusText = safeTextField(payload.status);
      const network = safeTextField(payload.network);
      const sha256 = safeTextField(payload.sha256Hash);
      const txHash = payload.transactionHash ? safeTextField(payload.transactionHash) : "";
      const reason = payload.reason ? safeTextField(payload.reason) : "";
      const isOk = payload.status === "CONFIRMED";
      return {
        subject: `[TruthLedger] Blockchain ${statusText}: ${filename}`,
        text: `Blockchain fingerprint status for ${filename}: ${statusText}\nNetwork: ${network} (Chain ${payload.chainId})\nSHA-256: ${sha256}\nTransaction: ${txHash || "N/A"}\n${reason ? `Detail: ${reason}\n` : ""}View at: ${url}\n\nNote: Blockchain registration records digest existence at a timestamp; it does not prove original media is genuine.`,
        html: renderBrandedHtmlLayout({
          preheader: `Blockchain status ${statusText} for ${filename}`,
          heading: `Blockchain Registration: ${statusText}`,
          badgeText: `BLOCKCHAIN ${statusText}`,
          badgeColor: isOk ? "#10b981" : payload.status === "SUBMITTED" ? "#f59e0b" : "#fb7185",
          paragraphs: [
            `Update regarding cryptographic fingerprint anchoring for ${filename}.`,
          ],
          details: [
            { label: "Network", value: `${network} (Chain ${payload.chainId})` },
            { label: "SHA-256 Digest", value: sha256 },
            { label: "Transaction Hash", value: txHash || "Pending / Unavailable" },
            ...(reason ? [{ label: "Details", value: reason }] : []),
          ],
          ctaLabel: "Inspect Blockchain Verification",
          ctaUrl: url,
          disclaimer:
            "Blockchain registration demonstrates that a particular cryptographic fingerprint was recorded on the configured network. It does not prove media truthfulness.",
        }),
      };
    }

    case "report_ready": {
      const url = safeUrl(`${dashboardBase}/dashboard/reports`);
      const reportCode = safeTextField(payload.reportCode);
      const filename = safeTextField(payload.filename);
      return {
        subject: `[TruthLedger] Verification Report Ready: ${reportCode}`,
        text: `Your verification dossier ${reportCode} for ${filename} has been generated.\nMedia SHA-256: ${safeTextField(payload.sha256Hash)}\nPDF Checksum (SHA-256): ${safeTextField(payload.pdfSha256Hash || "Verified")}\nDownload securely from your dashboard: ${url}`,
        html: renderBrandedHtmlLayout({
          preheader: `PDF report ${reportCode} is ready for secure download.`,
          heading: `Report Ready: ${reportCode}`,
          badgeText: "PDF REPORT READY",
          badgeColor: "#10b981",
          paragraphs: [
            `Your structured PDF verification report for ${filename} is stored in encrypted private storage.`,
          ],
          details: [
            { label: "Report Code", value: reportCode },
            { label: "Media SHA-256", value: safeTextField(payload.sha256Hash) },
            { label: "PDF Checksum", value: safeTextField(payload.pdfSha256Hash || "Computed at generation") },
          ],
          ctaLabel: "Open Reports Vault",
          ctaUrl: url,
        }),
      };
    }

    case "security_alert": {
      const url = safeUrl(`${dashboardBase}/dashboard/settings`);
      const fullName = safeTextField(payload.fullName);
      const summary = safeTextField(payload.eventSummary);
      const actionTimeIso = safeTextField(payload.actionTimeIso);
      return {
        subject: `[TruthLedger Security Alert] Account Security Activity`,
        text: `Security notice for ${fullName}:\nEvent: ${summary}\nTimestamp (UTC): ${actionTimeIso}\nReview your security sessions: ${url}`,
        html: renderBrandedHtmlLayout({
          preheader: summary,
          heading: "Account Security Notice",
          badgeText: "SECURITY ALERT",
          badgeColor: "#f59e0b",
          paragraphs: [
            `A security-relevant action occurred on ${fullName}'s TruthLedger account.`,
            "If this action was authorized by you, no further action is needed. Otherwise, revoke unrecognized active sessions immediately.",
          ],
          details: [
            { label: "Event", value: summary },
            { label: "Time (UTC)", value: actionTimeIso },
          ],
          ctaLabel: "Manage Security & Sessions",
          ctaUrl: url,
        }),
      };
    }
  }
}
