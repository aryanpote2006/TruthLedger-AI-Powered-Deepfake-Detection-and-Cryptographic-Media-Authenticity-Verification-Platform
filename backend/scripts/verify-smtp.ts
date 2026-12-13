import { env } from "../src/config/env";
import { checkSmtpHealth, sendMail } from "../src/services/emailService";

async function main() {
  const sendArg = process.argv.find((arg) => arg.startsWith("--send-test="));
  const testRecipient = sendArg ? sendArg.slice("--send-test=".length).trim() : "";

  console.log(
    JSON.stringify({
      event: "smtp_preflight_start",
      host: env.smtpHost,
      port: env.smtpPort,
      secure: env.smtpSecure,
      hasAuth: Boolean(env.smtpUser),
      from: env.smtpFrom,
    })
  );

  const health = await checkSmtpHealth();
  if (!health.reachable) {
    console.error(
      JSON.stringify({
        event: "smtp_preflight_failed",
        host: health.host,
        port: health.port,
        error: health.error,
      })
    );
    process.exit(1);
  }

  console.log(JSON.stringify({ event: "smtp_handshake_ok", host: health.host, port: health.port }));

  if (testRecipient) {
    const sent = await sendMail({
      to: testRecipient,
      subject: "TruthLedger SMTP Verification Preflight",
      text: "TruthLedger SMTP connectivity verification succeeded.",
    });
    if (!sent.delivered) {
      console.error(JSON.stringify({ event: "smtp_send_test_failed", error: sent.error }));
      process.exit(1);
    }
    console.log(JSON.stringify({ event: "smtp_send_test_ok", messageId: sent.messageId }));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
