/**
 * Resend Email Service for Email OTP Verification (resend.com)
 * 
 * Uses Resend REST API (https://api.resend.com/emails) to send 
 * high-deliverability verification emails with OTP codes.
 */

async function sendOtpEmail({ email, name, otp, type = "signup" }) {
  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL || "QuickChat <onboarding@resend.dev>";

  console.log(`\n======================================================`);
  console.log(`📧 [Resend Email OTP] Verification code for ${email} (${name || "User"}):`);
  console.log(`👉 OTP CODE: ${otp}`);
  console.log(`======================================================\n`);

  if (!apiKey) {
    console.warn("⚠️ [Resend] RESEND_API_KEY is not set in environment variables (.env).");
    console.warn("ℹ️ The OTP code above was logged to server terminal for testing.");
    console.warn("👉 To deliver real emails, get your free API key at: https://resend.com\n");
    return {
      sent: false,
      simulated: true,
      otp,
      message: "RESEND_API_KEY not configured yet; OTP logged to server terminal."
    };
  }

  const isReset = type === "reset";
  const subject = isReset 
    ? `QuickChat - Password Reset Code: ${otp}` 
    : `QuickChat - Email Verification Code: ${otp}`;

  const htmlContent = `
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
          &copy; ${new Date().getFullYear()} QuickChat Messenger &bull; Powered by Resend
        </div>
      </div>
    </body>
    </html>
  `;

  const textContent = `Hello ${name || "there"},\n\nYour QuickChat verification code is: ${otp}\n\nThis code is valid for 10 minutes. If you did not request this, please ignore this email.`;

  try {
    const payload = {
      from: fromEmail,
      to: [email],
      subject,
      html: htmlContent,
      text: textContent
    };

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const resData = await response.json().catch(() => ({}));

    if (!response.ok) {
      console.error(`❌ [Resend] API returned error ${response.status}:`, resData);
      return {
        sent: false,
        simulated: true,
        otp,
        error: resData.message || `Resend error status ${response.status}`
      };
    }

    console.log(`✅ [Resend] Verification email with OTP successfully sent to ${email} (ID: ${resData.id || "ok"})`);
    return { sent: true, id: resData.id };
  } catch (err) {
    console.error("❌ [Resend] Network error while sending OTP email:", err.message);
    return {
      sent: false,
      simulated: true,
      otp,
      error: err.message
    };
  }
}

module.exports = {
  sendOtpEmail
};
