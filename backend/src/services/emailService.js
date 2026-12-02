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

function buildEmailTemplates({ email, name, otp, type = "signup" }) {
  const isReset = type === "reset";
  const subject = isReset
    ? `QuickChat - Password Reset Code: ${otp}`
    : `QuickChat - Email Verification Code: ${otp}`;

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>${subject}</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0b1220; color: #e2e8f0; margin: 0; padding: 24px; }
        .container { max-width: 520px; margin: 0 auto; background: #111c2e; border: 1px solid #1e293b; border-radius: 16px; padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
        .logo { font-size: 22px; font-weight: 800; color: #60a5fa; margin-bottom: 20px; }
        .logo span { background: #2563eb; color: #fff; padding: 3px 8px; border-radius: 6px; font-size: 13px; margin-left: 8px; }
        h1 { font-size: 20px; color: #f8fafc; margin-top: 0; margin-bottom: 12px; }
        p { font-size: 14px; line-height: 1.6; color: #94a3b8; margin: 0 0 16px; }
        .otp-box { background: #0f172a; border: 1px dashed #3b82f6; border-radius: 12px; padding: 20px; text-align: center; margin: 24px 0; }
        .otp-code { font-family: 'Courier New', Courier, monospace; font-size: 34px; font-weight: 800; letter-spacing: 8px; color: #38bdf8; }
        .expiry { font-size: 12px; color: #64748b; margin-top: 8px; }
        .footer { font-size: 11px; color: #475569; border-top: 1px solid #1e293b; padding-top: 18px; margin-top: 24px; text-align: center; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="logo">💬 QuickChat <span>Verification</span></div>
        <h1>Hello ${name || "there"},</h1>
        <p>${isReset ? "You requested to reset your password on QuickChat." : "Thank you for joining QuickChat. Please verify your email address to complete your registration."}</p>
        
        <div class="otp-box">
          <div class="otp-code">${otp}</div>
          <div class="expiry">⏱️ Valid for 10 minutes. Do not share this code with anyone.</div>
        </div>

        <p>If you did not request this verification code, please ignore this email.</p>
        
        <div class="footer">
          &copy; ${new Date().getFullYear()} QuickChat Messenger. All rights reserved.
        </div>
      </div>
    </body>
    </html>
  `;

  const text = `Hello ${name || "there"},\n\nYour QuickChat verification code is: ${otp}\n\nThis code is valid for 10 minutes. If you did not request this, please ignore this email.`;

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
