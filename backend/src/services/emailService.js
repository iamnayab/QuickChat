/**
 * EmailJS Service for Email OTP Verification
 * 
 * Uses EmailJS REST API to send verification emails with OTP codes.
 * If credentials are not set in .env, it safely logs the OTP to console
 * so development/testing is smooth and instant.
 */

async function sendOtpEmail({ email, name, otp }) {
  const serviceId = process.env.EMAILJS_SERVICE_ID;
  const templateId = process.env.EMAILJS_TEMPLATE_ID;
  const publicKey = process.env.EMAILJS_PUBLIC_KEY;
  const privateKey = process.env.EMAILJS_PRIVATE_KEY;

  console.log(`\n======================================================`);
  console.log(`📧 [Email OTP] Verification code for ${email} (${name || "User"}):`);
  console.log(`👉 OTP CODE: ${otp}`);
  console.log(`======================================================\n`);

  if (!serviceId || !templateId || !publicKey) {
    if (process.env.NODE_ENV === "production") {
      console.error("❌ [EmailJS] Missing EMAILJS credentials in production environment! OTP cannot be delivered.");
      return {
        sent: false,
        simulated: false,
        error: "Email delivery service not configured. Please set EMAILJS keys in environment variables."
      };
    }

    console.warn("⚠️ [EmailJS] EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, or EMAILJS_PUBLIC_KEY not set in .env.");
    console.warn("ℹ️ The OTP code above was logged to console for testing.");
    return {
      sent: false,
      simulated: true,
      otp,
      message: "EmailJS keys not configured yet; OTP logged to server console for testing."
    };
  }

  try {
    const payload = {
      service_id: serviceId,
      template_id: templateId,
      user_id: publicKey,
      template_params: {
        to_email: email,
        user_name: name || "User",
        otp_code: otp,
        app_name: "QuickChat"
      }
    };

    if (privateKey) {
      payload.accessToken = privateKey;
    }

    const response = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error(`❌ [EmailJS] API returned status ${response.status}: ${errText}`);
      return {
        sent: false,
        simulated: true,
        otp,
        error: `EmailJS error: ${errText}`
      };
    }

    console.log(`✅ [EmailJS] Verification email with OTP successfully sent to ${email}`);
    return { sent: true };
  } catch (err) {
    console.error("❌ [EmailJS] Network error while sending OTP email:", err.message);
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
