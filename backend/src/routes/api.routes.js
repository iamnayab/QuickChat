/**
 * API Routes Module
 * 
 * Multi-user Email & Password Authentication with Gmail SMTP OTP Verification,
 * User Search by Email, and 1-on-1 Direct Chat REST Endpoints.
 */

const express = require("express");
const router = express.Router();

const {
  saveUser,
  getUserByEmail,
  getUserById,
  searchUsers,
  saveOtp,
  getOtp,
  deleteOtp,
  updateUserPassword,
  updateUserProfile,
  updateUserPasswordById,
  updateUserEmail,
  getUserConversations,
  getDirectMessages,
  getDatabaseStatus
} = require("../database/database");

const {
  hashPassword,
  verifyPassword,
  generateToken,
  verifyToken,
  checkRateLimit
} = require("../utils/security");

const { sendOtpEmail } = require("../services/emailService");

/**
 * Authentication Middleware
 */
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ ok: false, error: "Authentication required." });
  }

  const token = authHeader.split(" ")[1];
  const decoded = verifyToken(token);
  if (!decoded || !decoded.id) {
    return res.status(401).json({ ok: false, error: "Invalid or expired session token." });
  }

  req.user = decoded;
  next();
}

// -------------------------------------------------------------
// 1. Auth & OTP Endpoints
// -------------------------------------------------------------

/**
 * POST /api/auth/send-signup-otp
 * Step 1 of registration: validates info, generates OTP, sends email via EmailJS
 */
router.post("/auth/send-signup-otp", async (req, res) => {
  try {
    const { email, password, name } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanName = String(name || "").trim();
    const cleanPass = String(password || "").trim();

    if (!cleanEmail || !cleanEmail.includes("@") || !cleanEmail.includes(".")) {
      return res.status(400).json({ ok: false, error: "Please enter a valid email address." });
    }

    if (!cleanPass || cleanPass.length < 6) {
      return res.status(400).json({ ok: false, error: "Password must be at least 6 characters long." });
    }

    // Rate limit OTP requests by email
    const rl = checkRateLimit(`otp:${cleanEmail}`, 3, 60000);
    if (!rl.allowed) {
      return res.status(429).json({ ok: false, error: `Too many attempts. Please wait ${rl.retryAfterSeconds}s.` });
    }

    // Check if user already exists
    const existingUser = await getUserByEmail(cleanEmail);
    if (existingUser && existingUser.isVerified) {
      return res.status(400).json({ ok: false, error: "An account with this email already exists. Please sign in." });
    }

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes expiry

    // Hash password before storing in pending registration
    const passwordHash = hashPassword(cleanPass);
    const tempData = {
      name: cleanName || cleanEmail.split("@")[0],
      passwordHash
    };

    await saveOtp(cleanEmail, otp, expiresAt, tempData);

    // Send OTP using Email Service
    const emailResult = await sendOtpEmail({
      email: cleanEmail,
      name: tempData.name,
      otp,
      type: "signup"
    });

    if (!emailResult.sent && !emailResult.simulated) {
      return res.status(502).json({
        ok: false,
        error: emailResult.error || "Failed to send verification email. Please check server email settings."
      });
    }

    res.json({
      ok: true,
      message: "Verification code sent to your email. Please check your inbox or spam folder.",
      email: cleanEmail
    });
  } catch (err) {
    console.error("❌ /api/auth/send-signup-otp error:", err.message);
    res.status(500).json({ ok: false, error: "Server error sending verification code." });
  }
});

/**
 * POST /api/auth/verify-otp
 * Step 2 of registration: verifies OTP and activates account
 */
router.post("/auth/verify-otp", async (req, res) => {
  try {
    const { email, otp } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanOtp = String(otp || "").trim();

    if (!cleanEmail || !cleanOtp) {
      return res.status(400).json({ ok: false, error: "Email and verification code are required." });
    }

    const record = await getOtp(cleanEmail);
    if (!record) {
      return res.status(400).json({ ok: false, error: "No verification code found. Please request a new code." });
    }

    if (Date.now() > record.expiresAt) {
      await deleteOtp(cleanEmail);
      return res.status(400).json({ ok: false, error: "Verification code has expired. Please request a new code." });
    }

    if (record.otp !== cleanOtp) {
      return res.status(400).json({ ok: false, error: "Incorrect verification code. Please check and try again." });
    }

    const tempData = record.tempData || {};
    const user = await saveUser({
      email: cleanEmail,
      passwordHash: tempData.passwordHash,
      name: tempData.name || cleanEmail.split("@")[0],
      isVerified: true
    });

    await deleteOtp(cleanEmail);

    const token = generateToken({
      id: user.id,
      email: user.email,
      name: user.name
    });

    console.log(`🎉 [User Verified] Account activated for: ${user.email} (${user.name})`);

    res.json({
      ok: true,
      message: "Account verified and created successfully!",
      user,
      token
    });
  } catch (err) {
    console.error("❌ /api/auth/verify-otp error:", err.message);
    res.status(500).json({ ok: false, error: "Server error verifying code." });
  }
});

/**
 * POST /api/auth/login
 * Standard Email & Password Sign In
 */
router.post("/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanPass = String(password || "").trim();

    if (!cleanEmail || !cleanPass) {
      return res.status(400).json({ ok: false, error: "Email and password are required." });
    }

    const user = await getUserByEmail(cleanEmail);
    if (!user) {
      return res.status(401).json({ ok: false, error: "No account found with this email. Please sign up." });
    }

    if (!user.isVerified) {
      return res.status(403).json({ ok: false, error: "Email not verified. Please complete verification." });
    }

    const isValid = verifyPassword(cleanPass, user.passwordHash);
    if (!isValid) {
      return res.status(401).json({ ok: false, error: "Incorrect password. Please try again." });
    }

    const token = generateToken({
      id: user.id,
      email: user.email,
      name: user.name
    });

    console.log(`🔑 [User Login] ${user.email} signed in successfully.`);

    const safeUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      avatar: user.avatar,
      createdAt: user.createdAt,
      lastSeen: user.lastSeen
    };

    res.json({
      ok: true,
      message: "Signed in successfully!",
      user: safeUser,
      token
    });
  } catch (err) {
    console.error("❌ /api/auth/login error:", err.message);
    res.status(500).json({ ok: false, error: "Server error signing in." });
  }
});

/**
 * POST /api/auth/forgot-password-otp
 * Step 1 of password reset: verifies user exists and sends OTP via EmailJS
 */
router.post("/auth/forgot-password-otp", async (req, res) => {
  try {
    const { email } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();

    if (!cleanEmail || !cleanEmail.includes("@") || !cleanEmail.includes(".")) {
      return res.status(400).json({ ok: false, error: "Please enter a valid email address." });
    }

    // Rate limit OTP requests by email
    const rl = checkRateLimit(`forgot:${cleanEmail}`, 3, 60000);
    if (!rl.allowed) {
      return res.status(429).json({ ok: false, error: `Too many attempts. Please wait ${rl.retryAfterSeconds}s.` });
    }

    const user = await getUserByEmail(cleanEmail);
    if (!user) {
      return res.status(404).json({ ok: false, error: "No account found with this email address." });
    }

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes expiry

    await saveOtp(cleanEmail, otp, expiresAt, {
      type: "reset-password",
      userId: user.id,
      name: user.name
    });

    const emailResult = await sendOtpEmail({
      email: cleanEmail,
      name: user.name,
      otp,
      type: "reset"
    });

    if (!emailResult.sent && !emailResult.simulated) {
      return res.status(502).json({
        ok: false,
        error: emailResult.error || "Failed to send password reset email. Please check server email settings."
      });
    }

    res.json({
      ok: true,
      message: "Password reset code sent to your email. Please check your inbox or spam folder.",
      email: cleanEmail
    });
  } catch (err) {
    console.error("❌ /api/auth/forgot-password-otp error:", err.message);
    res.status(500).json({ ok: false, error: "Server error sending reset code." });
  }
});

/**
 * POST /api/auth/reset-password
 * Step 2 of password reset: verifies OTP and updates password
 */
router.post("/auth/reset-password", async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanOtp = String(otp || "").trim();
    const cleanPass = String(newPassword || "").trim();

    if (!cleanEmail || !cleanOtp || !cleanPass) {
      return res.status(400).json({ ok: false, error: "Email, reset code, and new password are required." });
    }

    if (cleanPass.length < 6) {
      return res.status(400).json({ ok: false, error: "New password must be at least 6 characters long." });
    }

    const record = await getOtp(cleanEmail);
    if (!record) {
      return res.status(400).json({ ok: false, error: "No reset request found or code expired. Please request a new code." });
    }

    if (Date.now() > record.expiresAt) {
      await deleteOtp(cleanEmail);
      return res.status(400).json({ ok: false, error: "Reset code has expired. Please request a new code." });
    }

    if (record.otp !== cleanOtp) {
      return res.status(400).json({ ok: false, error: "Incorrect reset code. Please check and try again." });
    }

    const user = await getUserByEmail(cleanEmail);
    if (!user) {
      return res.status(404).json({ ok: false, error: "User account not found." });
    }

    const newHash = hashPassword(cleanPass);
    await updateUserPassword(cleanEmail, newHash);
    await deleteOtp(cleanEmail);

    const token = generateToken({
      id: user.id,
      email: user.email,
      name: user.name
    });

    console.log(`🔐 [Password Reset] Password updated successfully for: ${cleanEmail}`);

    res.json({
      ok: true,
      message: "Password reset successfully! You are now signed in.",
      user: {
        id: user.id,
        email: user.email,
        name: user.name
      },
      token
    });
  } catch (err) {
    console.error("❌ /api/auth/reset-password error:", err.message);
    res.status(500).json({ ok: false, error: "Server error resetting password." });
  }
});

/**
 * GET /api/auth/me
 * Profile of current logged-in user
 */
router.get("/auth/me", requireAuth, async (req, res) => {
  try {
    const user = await getUserById(req.user.id);
    if (!user) {
      return res.status(404).json({ ok: false, error: "User not found." });
    }
    res.json({ ok: true, user });
  } catch (err) {
    res.status(500).json({ ok: false, error: "Server error retrieving profile." });
  }
});

// -------------------------------------------------------------
// 2. User Search Endpoints
// -------------------------------------------------------------

/**
 * GET /api/users/search?q=example@gmail.com
 * Search users by email or name to start a new chat
 */
router.get("/users/search", requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) {
      return res.json({ ok: true, users: [] });
    }

    const users = await searchUsers(q, req.user.id);
    res.json({ ok: true, users });
  } catch (err) {
    console.error("❌ /api/users/search error:", err.message);
    res.status(500).json({ ok: false, error: "Server error searching users." });
  }
});

/**
 * PUT /api/users/profile
 * Update user display name and/or original quality profile picture (avatar)
 */
router.put("/users/profile", requireAuth, async (req, res) => {
  try {
    const { name, avatar } = req.body || {};
    const userId = req.user.id;

    const updatedUser = await updateUserProfile(userId, { name, avatar });
    if (!updatedUser) {
      return res.status(404).json({ ok: false, error: "User not found." });
    }

    res.json({
      ok: true,
      message: "Profile updated successfully!",
      user: updatedUser
    });
  } catch (err) {
    console.error("❌ PUT /api/users/profile error:", err.message);
    res.status(500).json({ ok: false, error: "Server error updating profile." });
  }
});

/**
 * PUT /api/users/password
 * Update user password (requires current password verification)
 */
router.put("/users/password", requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const userId = req.user.id;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ ok: false, error: "Current password and new password are required." });
    }

    if (String(newPassword).trim().length < 6) {
      return res.status(400).json({ ok: false, error: "New password must be at least 6 characters long." });
    }

    const user = await getUserByEmail(req.user.email);
    if (!user) {
      return res.status(404).json({ ok: false, error: "User not found." });
    }

    const isValid = verifyPassword(String(currentPassword).trim(), user.passwordHash);
    if (!isValid) {
      return res.status(401).json({ ok: false, error: "Current password is incorrect." });
    }

    const newHash = hashPassword(String(newPassword).trim());
    await updateUserPasswordById(userId, newHash);

    res.json({ ok: true, message: "Password updated successfully!" });
  } catch (err) {
    console.error("❌ PUT /api/users/password error:", err.message);
    res.status(500).json({ ok: false, error: "Server error updating password." });
  }
});

/**
 * PUT /api/users/email
 * Update user email address
 */
router.put("/users/email", requireAuth, async (req, res) => {
  try {
    const { newEmail } = req.body || {};
    const cleanEmail = String(newEmail || "").trim().toLowerCase();

    if (!cleanEmail || !cleanEmail.includes("@") || !cleanEmail.includes(".")) {
      return res.status(400).json({ ok: false, error: "Please provide a valid email address." });
    }

    const result = await updateUserEmail(req.user.id, cleanEmail);
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.error });
    }

    const newToken = generateToken({
      id: result.user.id,
      email: result.user.email,
      name: result.user.name
    });

    res.json({
      ok: true,
      message: "Email updated successfully!",
      user: result.user,
      token: newToken
    });
  } catch (err) {
    console.error("❌ PUT /api/users/email error:", err.message);
    res.status(500).json({ ok: false, error: "Server error updating email." });
  }
});

/**
 * GET /api/users/:id
 * Get user public profile (to view partner's full profile & avatar)
 */
router.get("/users/:id", requireAuth, async (req, res) => {
  try {
    const targetUser = await getUserById(req.params.id);
    if (!targetUser) {
      return res.status(404).json({ ok: false, error: "User not found." });
    }
    res.json({ ok: true, user: targetUser });
  } catch (err) {
    res.status(500).json({ ok: false, error: "Server error fetching user details." });
  }
});

// -------------------------------------------------------------
// 3. Conversations & Messages Endpoints
// -------------------------------------------------------------

/**
 * GET /api/conversations
 * Retrieve all recent chats / conversations for the logged in user
 */
router.get("/conversations", requireAuth, async (req, res) => {
  try {
    const conversations = await getUserConversations(req.user.id);
    res.json({ ok: true, conversations });
  } catch (err) {
    console.error("❌ /api/conversations error:", err.message);
    res.status(500).json({ ok: false, error: "Server error retrieving conversations." });
  }
});

/**
 * GET /api/conversations/:id/messages
 * Retrieve messages for a specific conversation
 */
router.get("/conversations/:id/messages", requireAuth, async (req, res) => {
  try {
    const convId = req.params.id;
    // Security check: ensure current user is part of this conversation
    if (!convId.includes(req.user.id)) {
      return res.status(403).json({ ok: false, error: "Unauthorized access to this conversation." });
    }

    const limit = Math.min(Number(req.query.limit) || 200, 500);
    const messages = await getDirectMessages(convId, limit);
    res.json({ ok: true, messages });
  } catch (err) {
    console.error("❌ /api/conversations/:id/messages error:", err.message);
    res.status(500).json({ ok: false, error: "Server error retrieving messages." });
  }
});

// -------------------------------------------------------------
// 4. WebRTC ICE Servers (STUN + Dynamic TURN Relay)
// -------------------------------------------------------------

/**
 * GET /api/webrtc/ice-servers
 * Provides STUN and TURN relay servers so audio/video calls work across different networks (Wi-Fi <-> 4G/5G).
 */
router.get("/webrtc/ice-servers", requireAuth, async (req, res) => {
  const iceServers = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.relay.metered.ca:80" }
  ];
  let hasTurn = false;

  // 1. Dynamic TURN credentials from Metered.ca (https://www.metered.ca/tools/openrelay/)
  const meteredApp = (process.env.METERED_APP_NAME || "").trim();
  const meteredKey = (process.env.METERED_API_KEY || "").trim();
  if (meteredApp && meteredKey) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const url = `https://${meteredApp}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredKey)}`;
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);

      if (response.ok) {
        const list = await response.json();
        if (Array.isArray(list) && list.length > 0) {
          iceServers.push(...list);
          hasTurn = list.some((s) => {
            const u = Array.isArray(s.urls) ? s.urls.join(",") : String(s.urls || "");
            return u.includes("turn:") || u.includes("turns:");
          });
        }
      } else {
        console.warn(`⚠️ [WebRTC] Metered TURN API returned status ${response.status}`);
      }
    } catch (err) {
      console.warn("⚠️ [WebRTC] Failed fetching Metered TURN credentials:", err.message);
    }
  }

  // 2. Optional Static / Custom TURN Server (Coturn, Xirsys, Twilio, etc.)
  const customTurnUrls = (process.env.TURN_URLS || "").trim();
  if (customTurnUrls) {
    const urls = customTurnUrls.split(",").map((u) => u.trim()).filter(Boolean);
    if (urls.length > 0) {
      const turnEntry = { urls };
      if (process.env.TURN_USERNAME) turnEntry.username = process.env.TURN_USERNAME.trim();
      if (process.env.TURN_CREDENTIAL) turnEntry.credential = process.env.TURN_CREDENTIAL.trim();
      iceServers.push(turnEntry);
      hasTurn = true;
    }
  }

  res.json({ ok: true, hasTurn, iceServers });
});

// -------------------------------------------------------------
// 5. System Status
// -------------------------------------------------------------

router.get("/status", (req, res) => {
  const dbStatus = getDatabaseStatus();
  res.json({
    status: "ok",
    appName: "QuickChat Multi-User",
    database: dbStatus.usePostgres ? "PostgreSQL" : "Local JSON",
    emailService: "Gmail SMTP",
    timestamp: Date.now()
  });
});

module.exports = { router };
