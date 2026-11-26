/**
 * Security & Validation Module
 */

const crypto = require("crypto");

// Sliding window rate limiter for chat actions
const rateLimits = new Map();

function checkRateLimit(key, maxEvents = 15, windowMs = 5000) {
  const now = Date.now();
  let timestamps = rateLimits.get(key) || [];
  timestamps = timestamps.filter(ts => now - ts < windowMs);

  if (timestamps.length >= maxEvents) {
    const oldest = timestamps[0];
    const retryAfter = Math.ceil((oldest + windowMs - now) / 1000);
    return { allowed: false, retryAfterSeconds: Math.max(1, retryAfter) };
  }

  timestamps.push(now);
  rateLimits.set(key, timestamps);
  return { allowed: true };
}

/**
 * Secure PBKDF2 Password Hashing
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(String(password), salt, 1000, 64, "sha512").toString("hex");
  return `${salt}:${hash}`;
}

/**
 * Secure PBKDF2 Password Verification
 */
function verifyPassword(password, storedPasswordHash) {
  if (!storedPasswordHash || !storedPasswordHash.includes(":")) return false;
  const [salt, originalHash] = storedPasswordHash.split(":");
  const hash = crypto.pbkdf2Sync(String(password), salt, 1000, 64, "sha512").toString("hex");
  return hash === originalHash;
}

/**
 * Lightweight & secure HMAC-SHA256 Auth Token
 */
function generateToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const secret = process.env.JWT_SECRET || "quickchat-ultra-secure-key-2026";
  const signature = crypto.createHmac("sha256", secret).update(data).digest("base64url");
  return `${data}.${signature}`;
}

/**
 * Verify and decode HMAC-SHA256 Auth Token
 */
function verifyToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [data, signature] = token.split(".");
  const secret = process.env.JWT_SECRET || "quickchat-ultra-secure-key-2026";
  const expectedSig = crypto.createHmac("sha256", secret).update(data).digest("base64url");
  if (signature !== expectedSig) return null;
  try {
    return JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch (e) {
    return null;
  }
}

/**
 * Generate a deterministic conversation ID for two users
 */
function getConversationId(user1Id, user2Id) {
  return [String(user1Id).trim(), String(user2Id).trim()].sort().join("___");
}

module.exports = {
  checkRateLimit,
  hashPassword,
  verifyPassword,
  generateToken,
  verifyToken,
  getConversationId
};
