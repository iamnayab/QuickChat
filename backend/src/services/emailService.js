/**
 * Email Service for 6-Digit OTP Delivery
 *
 * Supports two methods:
 * 1. HTTPS Email Webhook (`EMAIL_WEBHOOK_URL`) — Recommended for Render Free Tier!
 *    Render's free tier blocks outbound SMTP ports (25, 465, 587), so HTTPS (port 443)
 *    via a Google Apps Script Web App sends emails from your Gmail reliably & free.
 * 2. Direct Gmail SMTP via Nodemailer (`EMAIL_USER` + `EMAIL_PASS`) — Works locally
 *    and on paid hosting / VPS where ports 465/587 are open.
 */

const nodemailer = require("nodemailer");

function createTransporter() {
  const user = process.env.EMAIL_USER;
  const pass = process.env.EMAIL_PASS;

  if (!user || !pass) {
    return null;
  }

  const commonOptions = {
    auth: {
      user: user.trim(),
      pass: pass.trim().replace(/\s+/g, "") // removes spaces if pasted as "abcd efgh ijkl mnop"
    },
    family: 4, // Force IPv4 to avoid broken IPv6 hangs
    connectionTimeout: 10000, // Fail fast in 10s instead of hanging 2 minutes
    greetingTimeout: 10000,
    socketTimeout: 15000
  };

  if (process.env.SMTP_HOST) {
    return nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === "true",
      ...commonOptions
    });
  }

  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    ...commonOptions
  });
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildEmailTemplates({ email, name, otp, type = "signup" }) {
  const isReset = type === "reset";
  const safeName = escapeHtml(name || "there");
  const subject = isReset
    ? "QuickChat password reset code"
    : "QuickChat verification code";

  const actionLine = isReset
    ? "Use the code below to reset your QuickChat password:"
    : "Use the code below to verify your email address for QuickChat:";

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${subject}</title>
</head>
<body style="margin:0;padding:24px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:28px 24px;">
    <div style="font-size:18px;font-weight:700;color:#0f172a;margin-bottom:16px;">QuickChat</div>
    <p style="font-size:15px;line-height:1.5;margin:0 0 12px;color:#334155;">Hi ${safeName},</p>
    <p style="font-size:15px;line-height:1.5;margin:0 0 20px;color:#334155;">${actionLine}</p>
    <div style="background:#f1f5f9;border:1px solid #cbd5e1;border-radius:8px;padding:16px;text-align:center;margin:0 0 20px;">
      <span style="font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:6px;color:#0f172a;">${otp}</span>
    </div>
    <p style="font-size:13px;line-height:1.5;margin:0 0 8px;color:#64748b;">This code expires in 10 minutes.</p>
    <p style="font-size:13px;line-height:1.5;margin:0;color:#64748b;">If you did not request this email, you can safely ignore it.</p>
  </div>
</body>
</html>`;

  const text = `Hi ${name || "there"},\n\n${actionLine}\n\n${otp}\n\nThis code expires in 10 minutes.\nIf you did not request this email, you can safely ignore it.`;

  return { subject, html, text };
}

async function sendViaWebhook({ webhookUrl, email, subject, html, text, otp, name }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(webhookUrl.trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to: email,
        subject,
        html,
        text,
        otp,
        name: name || "there",
        secret: process.env.EMAIL_WEBHOOK_SECRET || ""
      }),
      redirect: "follow",
      signal: controller.signal
    });

    const rawText = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {}

    if (!response.ok || (parsed && parsed.ok === false)) {
      const errDetail = parsed?.error || rawText.slice(0, 200) || `HTTP ${response.status}`;
      console.error(`❌ [Email Webhook] Delivery failed for ${email}:`, errDetail);
      return { sent: false, simulated: false, error: `Email webhook failed: ${errDetail}` };
    }

    console.log(`✅ [Email Webhook] Verification email with OTP sent to ${email}`);
    return { sent: true, provider: "webhook" };
  } catch (err) {
    const msg = err.name === "AbortError" ? "Email webhook request timed out." : err.message;
    console.error("❌ [Email Webhook] Error:", msg);
    return { sent: false, simulated: false, error: msg };
  } finally {
    clearTimeout(timeout);
  }
}

async function sendOtpEmail({ email, name, otp, type = "signup" }) {
  const webhookUrl = process.env.EMAIL_WEBHOOK_URL;
  const user = process.env.EMAIL_USER;
  const pass = process.env.EMAIL_PASS;

  console.log(`\n======================================================`);
  console.log(`📧 [Email OTP] Verification code for ${email} (${name || "User"}):`);
  console.log(`👉 OTP CODE: ${otp}`);
  console.log(`======================================================\n`);

  const { subject, html, text } = buildEmailTemplates({ email, name, otp, type });

  // 1. Prefer HTTPS Email Webhook (works on Render Free Tier over port 443)
  if (webhookUrl && webhookUrl.trim()) {
    return await sendViaWebhook({ webhookUrl, email, subject, html, text, otp, name });
  }

  // 2. Fallback to Direct Gmail SMTP (works locally & on paid hosting where 465/587 are open)
  if (!user || !pass) {
    if (process.env.NODE_ENV === "production") {
      console.error("❌ [Email] No email provider configured in production (set EMAIL_WEBHOOK_URL or EMAIL_USER + EMAIL_PASS).");
      return {
        sent: false,
        simulated: false,
        error: "Email service is not configured on the server."
      };
    }

    console.warn("⚠️ [Email] EMAIL_WEBHOOK_URL or EMAIL_USER/EMAIL_PASS not set in .env.");
    console.warn("ℹ️ The OTP code above was logged to server terminal for local testing.\n");
    return {
      sent: false,
      simulated: true,
      otp,
      message: "Email credentials not configured yet; OTP logged to server terminal."
    };
  }

  try {
    const transporter = createTransporter();
    const info = await transporter.sendMail({
      from: `"QuickChat" <${user.trim()}>`,
      to: email,
      subject,
      text,
      html
    });

    console.log(`✅ [Gmail SMTP] Verification email with OTP successfully sent to ${email} (MessageId: ${info.messageId})`);
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error(`❌ [Gmail SMTP] Error (${err.code || "ERR"}):`, err.message);

    let friendlyError = `Failed to send verification email: ${err.message}`;
    if (err.code === "ETIMEDOUT" || err.code === "ECONNECTION" || /timeout/i.test(err.message)) {
      friendlyError =
        "SMTP connection timed out. Render Free Tier blocks outgoing SMTP ports (465/587). Use EMAIL_WEBHOOK_URL (Google Apps Script HTTPS) or a paid Render instance.";
    } else if (err.code === "EAUTH" || err.responseCode === 535) {
      friendlyError =
        "Gmail authentication failed. Please verify EMAIL_USER and your 16-digit Google App Password (EMAIL_PASS).";
    }

    return {
      sent: false,
      simulated: false,
      error: friendlyError
    };
  }
}

module.exports = {
  sendOtpEmail
};
