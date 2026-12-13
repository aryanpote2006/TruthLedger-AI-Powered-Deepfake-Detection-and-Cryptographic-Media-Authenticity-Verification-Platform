import nodemailer from "nodemailer";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import { stripHeaderCrlf } from "../utils/securityHelpers";

const transporter = nodemailer.createTransport({
  host: env.smtpHost,
  port: env.smtpPort,
  secure: env.smtpSecure,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 15_000,
  auth: env.smtpUser
    ? {
        user: env.smtpUser,
        pass: env.smtpPass,
      }
    : undefined,
});

export interface SendMailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export async function sendMail(
  opts: SendMailOptions
): Promise<{ delivered: boolean; messageId?: string; error?: string }> {
  try {
    const cleanTo = stripHeaderCrlf(opts.to);
    const cleanSubject = stripHeaderCrlf(opts.subject);
    const info = await transporter.sendMail({
      from: env.smtpFrom,
      to: cleanTo,
      subject: cleanSubject,
      text: opts.text,
      html: opts.html,
    });
    logger.info("email_sent", {
      to: opts.to,
      subject: opts.subject,
      messageId: info.messageId,
    });
    return { delivered: true, messageId: info.messageId };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.warn("email_send_failed", {
      to: opts.to,
      subject: opts.subject,
      error,
    });
    return { delivered: false, error };
  }
}

export async function checkSmtpHealth(): Promise<{
  reachable: boolean;
  host: string;
  port: number;
  error?: string;
}> {
  try {
    await transporter.verify();
    return { reachable: true, host: env.smtpHost, port: env.smtpPort };
  } catch (err) {
    return {
      reachable: false,
      host: env.smtpHost,
      port: env.smtpPort,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
