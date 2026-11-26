/**
 * Database Module for PostgreSQL (Supabase / Render Cloud / Remote) & Local JSON File Fallback
 * 
 * Manages:
 * 1. User Profiles & Authentication
 * 2. OTP Storage & Verification
 * 3. 1-on-1 Direct Chat Conversations & Messages
 * 4. Image & File Attachments (original lossless quality)
 */

const fs = require("fs");
const path = require("path");
const dns = require("dns");

if (dns.setDefaultResultOrder) {
  dns.setDefaultResultOrder("ipv4first");
}

let pgPool = null;
let usePostgres = false;
let lastDbError = null;

// Local fallback storage file
const LOCAL_DB_PATH = path.join(__dirname, "../chat_data.json");
let localDb = {
  users: [],
  otps: {},
  messages: [],
  attachments: [],
  userStatus: {},
  fcmTokens: {},
  userSettings: {}
};

function loadLocalDb() {
  if (fs.existsSync(LOCAL_DB_PATH)) {
    try {
      const content = fs.readFileSync(LOCAL_DB_PATH, "utf8");
      localDb = JSON.parse(content);
      if (!localDb.users) localDb.users = [];
      if (!localDb.otps) localDb.otps = {};
      if (!localDb.messages) localDb.messages = [];
      if (!localDb.attachments) localDb.attachments = [];
      if (!localDb.userStatus) localDb.userStatus = {};
      if (!localDb.fcmTokens) localDb.fcmTokens = {};
      if (!localDb.userSettings) localDb.userSettings = {};
    } catch (e) {
      console.warn("⚠️ Failed reading local db file, initializing fresh store:", e.message);
      localDb = { users: [], otps: {}, messages: [], attachments: [], userStatus: {}, fcmTokens: {}, userSettings: {} };
    }
  }
}

function persistLocalDb() {
  try {
    fs.writeFileSync(LOCAL_DB_PATH, JSON.stringify(localDb, null, 2), "utf8");
  } catch (e) {
    console.error("❌ Failed writing to local db:", e.message);
  }
}

// Pre-load local db immediately
loadLocalDb();

async function createPgPoolWithAutoSsl(databaseUrl) {
  const { Pool, types } = require("pg");
  types.setTypeParser(20, (val) => (val === null ? null : parseInt(val, 10)));

  const isExternalInitial = 
    databaseUrl.includes(".render.com") || 
    databaseUrl.includes("supabase.co") || 
    databaseUrl.includes("supabase.com") || 
    databaseUrl.includes("pooler.supabase.com") || 
    databaseUrl.includes("sslmode=require");

  try {
    console.log(`🔌 Initializing PostgreSQL connection (SSL: ${isExternalInitial ? "enabled" : "disabled"})...`);
    let pool = new Pool({
      connectionString: databaseUrl,
      ssl: isExternalInitial ? { rejectUnauthorized: false } : false,
      connectionTimeoutMillis: 10000
    });

    const client = await pool.connect();
    client.release();
    return pool;
  } catch (err1) {
    console.warn(`⚠️ PostgreSQL initial connection attempt failed (${err1.message}). Retrying with alternate SSL setting...`);
    try {
      const alternateSsl = !isExternalInitial ? { rejectUnauthorized: false } : false;
      let pool = new Pool({
        connectionString: databaseUrl,
        ssl: alternateSsl,
        connectionTimeoutMillis: 10000
      });
      const client = await pool.connect();
      client.release();
      return pool;
    } catch (err2) {
      throw new Error(`Both SSL and non-SSL connections failed: ${err1.message} | ${err2.message}`);
    }
  }
}

async function initDatabase() {
  const databaseUrl = process.env.DATABASE_URL;

  if (databaseUrl && (databaseUrl.startsWith("postgres://") || databaseUrl.startsWith("postgresql://"))) {
    try {
      pgPool = await createPgPoolWithAutoSsl(databaseUrl);
      const client = await pgPool.connect();

      try {
        // 1. Users Table
        await client.query(`
          CREATE TABLE IF NOT EXISTS users (
            id VARCHAR(64) PRIMARY KEY,
            email VARCHAR(255) UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            name VARCHAR(255) NOT NULL,
            avatar TEXT,
            is_verified BOOLEAN DEFAULT TRUE,
            created_at BIGINT NOT NULL,
            last_seen BIGINT
          )
        `);
        try {
          await client.query(`CREATE INDEX IF NOT EXISTS idx_users_email ON users(LOWER(email))`);
        } catch (e) {}

        // 2. OTPs Table
        await client.query(`
          CREATE TABLE IF NOT EXISTS otps (
            email VARCHAR(255) PRIMARY KEY,
            otp VARCHAR(10) NOT NULL,
            expires_at BIGINT NOT NULL,
            temp_data TEXT
          )
        `);

        // 3. Direct Messages Table
        await client.query(`
          CREATE TABLE IF NOT EXISTS direct_messages (
            id VARCHAR(64) PRIMARY KEY,
            conversation_id VARCHAR(128) NOT NULL,
            sender_id VARCHAR(64) NOT NULL,
            sender_email VARCHAR(255) NOT NULL,
            text TEXT NOT NULL,
            reply_to TEXT,
            is_attachment BOOLEAN DEFAULT FALSE,
            seen BOOLEAN DEFAULT FALSE,
            seen_at BIGINT,
            edited_at BIGINT,
            created_at BIGINT NOT NULL
          )
        `);
        try {
          await client.query(`CREATE INDEX IF NOT EXISTS idx_dm_conv ON direct_messages(conversation_id, created_at)`);
        } catch (e) {}

        // 4. Attachments Table
        await client.query(`
          CREATE TABLE IF NOT EXISTS direct_attachments (
            id VARCHAR(64) PRIMARY KEY,
            conversation_id VARCHAR(128) NOT NULL,
            sender_id VARCHAR(64) NOT NULL,
            file_name TEXT NOT NULL,
            file_type TEXT NOT NULL,
            file_size BIGINT NOT NULL,
            is_image BOOLEAN DEFAULT FALSE,
            data TEXT NOT NULL,
            caption TEXT,
            created_at BIGINT NOT NULL
          )
        `);

        // 5. User Settings Table
        await client.query(`
          CREATE TABLE IF NOT EXISTS user_settings (
            user_id VARCHAR(64) PRIMARY KEY,
            sound_enabled BOOLEAN DEFAULT TRUE,
            notifications_enabled BOOLEAN DEFAULT TRUE,
            updated_at BIGINT NOT NULL
          )
        `);

        console.log("✅ PostgreSQL (Supabase) Database connected & all multi-user tables verified.");
        usePostgres = true;
        lastDbError = null;
      } finally {
        client.release();
      }
      return;
    } catch (err) {
      lastDbError = err.message;
      console.error("❌ PostgreSQL connection failed:", err.message);
      console.warn("⚠️ Falling back to local storage (chat_data.json)");
      usePostgres = false;
    }
  }

  loadLocalDb();
  console.log("📁 Using Local File Database (chat_data.json). Free & zero-setup.");
}

// -------------------------------------------------------------
// USER MANAGEMENT & AUTHENTICATION
// -------------------------------------------------------------

async function saveUser({ id, email, passwordHash, name, avatar = null, isVerified = true, createdAt = Date.now() }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const userId = id || `usr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const cleanName = String(name || cleanEmail.split("@")[0]).trim();

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(
        `INSERT INTO users (id, email, password_hash, name, avatar, is_verified, created_at, last_seen)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
         ON CONFLICT (email) DO UPDATE SET
           password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name,
           avatar = EXCLUDED.avatar,
           is_verified = EXCLUDED.is_verified,
           last_seen = EXCLUDED.last_seen`,
        [userId, cleanEmail, passwordHash, cleanName, avatar, isVerified, Number(createdAt)]
      );
      return { id: userId, email: cleanEmail, name: cleanName, avatar, isVerified };
    } catch (err) {
      console.error("❌ Postgres saveUser error:", err.message);
    }
  }

  loadLocalDb();
  const existingIdx = (localDb.users || []).findIndex(u => u.email.toLowerCase() === cleanEmail);
  const userObj = {
    id: existingIdx >= 0 ? localDb.users[existingIdx].id : userId,
    email: cleanEmail,
    passwordHash,
    name: cleanName,
    avatar,
    isVerified,
    createdAt: Number(createdAt),
    lastSeen: Number(createdAt)
  };

  if (existingIdx >= 0) {
    localDb.users[existingIdx] = userObj;
  } else {
    localDb.users.push(userObj);
  }
  persistLocalDb();
  return { id: userObj.id, email: userObj.email, name: userObj.name, avatar: userObj.avatar, isVerified: userObj.isVerified };
}

async function getUserByEmail(email) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(`SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`, [cleanEmail]);
      if (res.rows.length > 0) {
        const row = res.rows[0];
        return {
          id: row.id,
          email: row.email,
          passwordHash: row.password_hash,
          name: row.name,
          avatar: row.avatar,
          isVerified: Boolean(row.is_verified),
          createdAt: Number(row.created_at),
          lastSeen: row.last_seen ? Number(row.last_seen) : null
        };
      }
      return null;
    } catch (err) {
      console.error("❌ Postgres getUserByEmail error:", err.message);
    }
  }

  loadLocalDb();
  const user = (localDb.users || []).find(u => u.email.toLowerCase() === cleanEmail);
  if (!user) return null;
  return { ...user };
}

async function getUserById(id) {
  const cleanId = String(id || "").trim();
  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(`SELECT id, email, name, avatar, is_verified, created_at, last_seen FROM users WHERE id = $1 LIMIT 1`, [cleanId]);
      if (res.rows.length > 0) {
        const row = res.rows[0];
        return {
          id: row.id,
          email: row.email,
          name: row.name,
          avatar: row.avatar,
          isVerified: Boolean(row.is_verified),
          createdAt: Number(row.created_at),
          lastSeen: row.last_seen ? Number(row.last_seen) : null
        };
      }
      return null;
    } catch (err) {
      console.error("❌ Postgres getUserById error:", err.message);
    }
  }

  loadLocalDb();
  const user = (localDb.users || []).find(u => u.id === cleanId);
  if (!user) return null;
  const { passwordHash, ...safeUser } = user;
  return safeUser;
}

async function updateUserProfile(userId, { name, avatar }) {
  const cleanId = String(userId || "").trim();
  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(
        `UPDATE users
         SET name = COALESCE($1, name),
             avatar = $2
         WHERE id = $3
         RETURNING id, email, name, avatar, is_verified, created_at, last_seen`,
        [name !== undefined ? String(name).trim() : null, avatar !== undefined ? avatar : null, cleanId]
      );
      if (res.rows.length > 0) {
        const row = res.rows[0];
        return {
          id: row.id,
          email: row.email,
          name: row.name,
          avatar: row.avatar,
          isVerified: Boolean(row.is_verified),
          createdAt: Number(row.created_at),
          lastSeen: row.last_seen ? Number(row.last_seen) : null
        };
      }
    } catch (err) {
      console.error("❌ Postgres updateUserProfile error:", err.message);
    }
  }

  loadLocalDb();
  const user = (localDb.users || []).find(u => u.id === cleanId);
  if (!user) return null;
  if (name !== undefined) user.name = String(name).trim();
  if (avatar !== undefined) user.avatar = avatar;
  persistLocalDb();
  const { passwordHash, ...safeUser } = user;
  return safeUser;
}

async function updateUserPasswordById(userId, newPasswordHash) {
  const cleanId = String(userId || "").trim();
  if (usePostgres && pgPool) {
    try {
      await pgPool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [newPasswordHash, cleanId]);
      return true;
    } catch (err) {
      console.error("❌ Postgres updateUserPasswordById error:", err.message);
    }
  }

  loadLocalDb();
  const user = (localDb.users || []).find(u => u.id === cleanId);
  if (user) {
    user.passwordHash = newPasswordHash;
    persistLocalDb();
    return true;
  }
  return false;
}

async function updateUserEmail(userId, newEmail) {
  const cleanId = String(userId || "").trim();
  const cleanEmail = String(newEmail || "").trim().toLowerCase();

  // Check uniqueness
  const existing = await getUserByEmail(cleanEmail);
  if (existing && existing.id !== cleanId) {
    return { ok: false, error: "This email address is already in use by another account." };
  }

  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(
        `UPDATE users SET email = $1 WHERE id = $2 RETURNING id, email, name, avatar, is_verified, created_at, last_seen`,
        [cleanEmail, cleanId]
      );
      if (res.rows.length > 0) {
        const row = res.rows[0];
        return {
          ok: true,
          user: {
            id: row.id,
            email: row.email,
            name: row.name,
            avatar: row.avatar,
            isVerified: Boolean(row.is_verified),
            createdAt: Number(row.created_at),
            lastSeen: row.last_seen ? Number(row.last_seen) : null
          }
        };
      }
    } catch (err) {
      console.error("❌ Postgres updateUserEmail error:", err.message);
      return { ok: false, error: err.message };
    }
  }

  loadLocalDb();
  const user = (localDb.users || []).find(u => u.id === cleanId);
  if (!user) return { ok: false, error: "User not found." };
  user.email = cleanEmail;
  persistLocalDb();
  const { passwordHash, ...safeUser } = user;
  return { ok: true, user: safeUser };
}

async function updateUserPassword(email, newPasswordHash) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (usePostgres && pgPool) {
    try {
      await pgPool.query(`UPDATE users SET password_hash = $1 WHERE LOWER(email) = LOWER($2)`, [newPasswordHash, cleanEmail]);
      return true;
    } catch (err) {
      console.error("❌ Postgres updateUserPassword error:", err.message);
    }
  }

  loadLocalDb();
  const user = (localDb.users || []).find(u => u.email.toLowerCase() === cleanEmail);
  if (user) {
    user.passwordHash = newPasswordHash;
    persistLocalDb();
    return true;
  }
  return false;
}

// -------------------------------------------------------------
// USER SETTINGS (SOUND & NOTIFICATIONS)
// -------------------------------------------------------------

async function getUserSettings(userId) {
  const cleanId = String(userId || "").trim();
  if (!cleanId) return { soundEnabled: true, notificationsEnabled: true };

  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(
        `SELECT sound_enabled, notifications_enabled FROM user_settings WHERE user_id = $1 LIMIT 1`,
        [cleanId]
      );
      if (res.rows.length > 0) {
        return {
          soundEnabled: Boolean(res.rows[0].sound_enabled),
          notificationsEnabled: Boolean(res.rows[0].notifications_enabled)
        };
      }
      return { soundEnabled: true, notificationsEnabled: true };
    } catch (err) {
      console.error("❌ Postgres getUserSettings error:", err.message);
    }
  }

  loadLocalDb();
  const settings = localDb.userSettings && localDb.userSettings[cleanId];
  if (settings) {
    return {
      soundEnabled: settings.soundEnabled !== false,
      notificationsEnabled: settings.notificationsEnabled !== false
    };
  }
  return { soundEnabled: true, notificationsEnabled: true };
}

async function saveUserSettings(userId, { soundEnabled, notificationsEnabled }) {
  const cleanId = String(userId || "").trim();
  if (!cleanId) return { ok: false, error: "Missing user ID." };
  const now = Date.now();

  const current = await getUserSettings(cleanId);
  const newSound = soundEnabled !== undefined ? Boolean(soundEnabled) : current.soundEnabled;
  const newNotif = notificationsEnabled !== undefined ? Boolean(notificationsEnabled) : current.notificationsEnabled;

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(
        `INSERT INTO user_settings (user_id, sound_enabled, notifications_enabled, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET
           sound_enabled = EXCLUDED.sound_enabled,
           notifications_enabled = EXCLUDED.notifications_enabled,
           updated_at = EXCLUDED.updated_at`,
        [cleanId, newSound, newNotif, now]
      );
      return { ok: true, settings: { soundEnabled: newSound, notificationsEnabled: newNotif } };
    } catch (err) {
      console.error("❌ Postgres saveUserSettings error:", err.message);
    }
  }

  loadLocalDb();
  if (!localDb.userSettings) localDb.userSettings = {};
  localDb.userSettings[cleanId] = {
    soundEnabled: newSound,
    notificationsEnabled: newNotif,
    updatedAt: now
  };
  persistLocalDb();
  return { ok: true, settings: { soundEnabled: newSound, notificationsEnabled: newNotif } };
}

async function searchUsers(query, currentUserId) {
  const q = String(query || "").trim().toLowerCase();
  const excludeId = String(currentUserId || "").trim();

  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(
        `SELECT id, email, name, avatar, last_seen 
         FROM users 
         WHERE id != $1 AND (LOWER(email) LIKE $2 OR LOWER(name) LIKE $2)
         ORDER BY last_seen DESC NULLS LAST
         LIMIT 25`,
        [excludeId, `%${q}%`]
      );
      return res.rows.map(r => ({
        id: r.id,
        email: r.email,
        name: r.name,
        avatar: r.avatar,
        lastSeen: r.last_seen ? Number(r.last_seen) : null
      }));
    } catch (err) {
      console.error("❌ Postgres searchUsers error:", err.message);
    }
  }

  loadLocalDb();
  return (localDb.users || [])
    .filter(u => u.id !== excludeId && (u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)))
    .slice(0, 25)
    .map(u => ({
      id: u.id,
      email: u.email,
      name: u.name,
      avatar: u.avatar,
      lastSeen: u.lastSeen || null
    }));
}

async function updateUserLastSeen(userId, timestamp = Date.now()) {
  const cleanId = String(userId || "").trim();
  const ts = Number(timestamp) || Date.now();

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(`UPDATE users SET last_seen = $1 WHERE id = $2`, [ts, cleanId]);
    } catch (e) {}
  }

  loadLocalDb();
  const user = (localDb.users || []).find(u => u.id === cleanId);
  if (user) {
    user.lastSeen = ts;
    persistLocalDb();
  }
}

// -------------------------------------------------------------
// OTP VERIFICATION
// -------------------------------------------------------------

async function saveOtp(email, otp, expiresAt, tempData = null) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const exp = Number(expiresAt);
  const dataStr = tempData ? JSON.stringify(tempData) : null;

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(
        `INSERT INTO otps (email, otp, expires_at, temp_data)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO UPDATE SET
           otp = EXCLUDED.otp,
           expires_at = EXCLUDED.expires_at,
           temp_data = EXCLUDED.temp_data`,
        [cleanEmail, String(otp), exp, dataStr]
      );
      return true;
    } catch (err) {
      console.error("❌ Postgres saveOtp error:", err.message);
    }
  }

  loadLocalDb();
  localDb.otps[cleanEmail] = {
    otp: String(otp),
    expiresAt: exp,
    tempData: dataStr
  };
  persistLocalDb();
  return true;
}

async function getOtp(email) {
  const cleanEmail = String(email || "").trim().toLowerCase();

  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(`SELECT * FROM otps WHERE LOWER(email) = LOWER($1) LIMIT 1`, [cleanEmail]);
      if (res.rows.length > 0) {
        const row = res.rows[0];
        let parsed = null;
        try { parsed = row.temp_data ? JSON.parse(row.temp_data) : null; } catch (e) {}
        return {
          email: row.email,
          otp: row.otp,
          expiresAt: Number(row.expires_at),
          tempData: parsed
        };
      }
      return null;
    } catch (err) {
      console.error("❌ Postgres getOtp error:", err.message);
    }
  }

  loadLocalDb();
  const record = localDb.otps[cleanEmail];
  if (!record) return null;
  let parsed = null;
  try { parsed = record.tempData ? JSON.parse(record.tempData) : null; } catch (e) {}
  return {
    email: cleanEmail,
    otp: record.otp,
    expiresAt: Number(record.expiresAt),
    tempData: parsed
  };
}

async function deleteOtp(email) {
  const cleanEmail = String(email || "").trim().toLowerCase();

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(`DELETE FROM otps WHERE LOWER(email) = LOWER($1)`, [cleanEmail]);
    } catch (e) {}
  }

  loadLocalDb();
  delete localDb.otps[cleanEmail];
  persistLocalDb();
}

// -------------------------------------------------------------
// DIRECT 1-ON-1 MESSAGES & ATTACHMENTS
// -------------------------------------------------------------

async function saveDirectMessage({
  id,
  conversationId,
  senderId,
  senderEmail,
  text,
  replyTo = null,
  isAttachment = false,
  attachment = null,
  createdAt = Date.now()
}) {
  const msgId = id || `dm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ts = Number(createdAt) || Date.now();
  const replyToStr = replyTo ? (typeof replyTo === "string" ? replyTo : JSON.stringify(replyTo)) : null;

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(
        `INSERT INTO direct_messages (id, conversation_id, sender_id, sender_email, text, reply_to, is_attachment, seen, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE, $8)
         ON CONFLICT (id) DO UPDATE SET
           text = EXCLUDED.text,
           edited_at = $8`,
        [msgId, conversationId, senderId, senderEmail, text || "", replyToStr, Boolean(isAttachment), ts]
      );

      if (isAttachment && attachment && attachment.data) {
        await pgPool.query(
          `INSERT INTO direct_attachments (id, conversation_id, sender_id, file_name, file_type, file_size, is_image, data, caption, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (id) DO UPDATE SET
             caption = EXCLUDED.caption`,
          [
            msgId,
            conversationId,
            senderId,
            attachment.fileName || "attachment",
            attachment.fileType || "application/octet-stream",
            attachment.fileSize || 0,
            Boolean(attachment.isImage),
            attachment.data,
            attachment.caption || text || "",
            ts
          ]
        );
      }
      return { success: true };
    } catch (err) {
      console.error("❌ Postgres saveDirectMessage error:", err.message);
    }
  }

  loadLocalDb();
  const newMsg = {
    id: msgId,
    conversationId,
    senderId,
    senderEmail,
    text: text || "",
    replyTo: replyToStr ? JSON.parse(replyToStr) : null,
    isAttachment: Boolean(isAttachment),
    attachment: isAttachment && attachment ? {
      id: msgId,
      fileName: attachment.fileName || "attachment",
      fileType: attachment.fileType || "application/octet-stream",
      fileSize: attachment.fileSize || 0,
      isImage: Boolean(attachment.isImage),
      data: attachment.data,
      caption: attachment.caption || text || ""
    } : null,
    seen: false,
    createdAt: ts
  };

  const existingIdx = (localDb.messages || []).findIndex(m => m.id === msgId);
  if (existingIdx >= 0) {
    localDb.messages[existingIdx] = { ...localDb.messages[existingIdx], ...newMsg };
  } else {
    localDb.messages.push(newMsg);
  }
  persistLocalDb();
  return { success: true };
}

async function getDirectMessages(conversationId, limit = 200) {
  const convId = String(conversationId || "").trim();

  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(
        `SELECT m.id, m.conversation_id, m.sender_id, m.sender_email, m.text, m.reply_to, 
                m.is_attachment, m.seen, m.seen_at, m.edited_at, m.created_at,
                a.file_name, a.file_type, a.file_size, a.is_image, a.data AS att_data, a.caption AS att_caption
         FROM direct_messages m
         LEFT JOIN direct_attachments a ON m.id = a.id
         WHERE m.conversation_id = $1
         ORDER BY m.created_at ASC
         LIMIT $2`,
        [convId, limit]
      );

      return res.rows.map(r => {
        let replyTo = null;
        try { replyTo = r.reply_to ? JSON.parse(r.reply_to) : null; } catch (e) {}

        return {
          id: r.id,
          conversationId: r.conversation_id,
          senderId: r.sender_id,
          senderEmail: r.sender_email,
          text: r.text,
          replyTo,
          isAttachment: Boolean(r.is_attachment),
          attachment: r.is_attachment && r.att_data ? {
            id: r.id,
            fileName: r.file_name || "file",
            fileType: r.file_type || "application/octet-stream",
            fileSize: Number(r.file_size || 0),
            isImage: Boolean(r.is_image),
            data: r.att_data,
            caption: r.att_caption || ""
          } : null,
          seen: Boolean(r.seen),
          seenAt: r.seen_at ? Number(r.seen_at) : null,
          editedAt: r.edited_at ? Number(r.edited_at) : null,
          createdAt: Number(r.created_at)
        };
      });
    } catch (err) {
      console.error("❌ Postgres getDirectMessages error:", err.message);
    }
  }

  loadLocalDb();
  return (localDb.messages || [])
    .filter(m => m.conversationId === convId)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .slice(-limit);
}

async function getUserConversations(userId) {
  const cleanId = String(userId || "").trim();

  // Find all distinct conversation IDs where userId is part of the conversation ID
  // conversationId format: userAId___userBId
  let allMsgs = [];

  if (usePostgres && pgPool) {
    try {
      const res = await pgPool.query(
        `SELECT id, conversation_id, sender_id, sender_email, text, is_attachment, seen, created_at
         FROM direct_messages
         WHERE conversation_id LIKE $1 OR conversation_id LIKE $2
         ORDER BY created_at DESC`,
        [`%${cleanId}___%`, `%___${cleanId}%`]
      );
      allMsgs = res.rows;
    } catch (err) {
      console.error("❌ Postgres getUserConversations error:", err.message);
    }
  } else {
    loadLocalDb();
    allMsgs = (localDb.messages || []).filter(m => 
      m.conversationId && m.conversationId.includes(cleanId)
    ).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  const convMap = new Map();

  for (const msg of allMsgs) {
    const convId = msg.conversation_id || msg.conversationId;
    if (!convId || !convId.includes("___")) continue;

    const parts = convId.split("___");
    const partnerId = parts[0] === cleanId ? parts[1] : parts[0];
    if (!partnerId) continue;

    if (!convMap.has(convId)) {
      convMap.set(convId, {
        conversationId: convId,
        partnerId,
        lastMessage: {
          id: msg.id,
          text: msg.is_attachment || msg.isAttachment ? "📎 Attachment" : (msg.text || ""),
          senderId: msg.sender_id || msg.senderId,
          sentAt: Number(msg.created_at || msg.createdAt),
          seen: Boolean(msg.seen)
        },
        unreadCount: 0
      });
    }

    // Calculate unread count (messages sent by partner that I haven't seen)
    const sender = msg.sender_id || msg.senderId;
    const isSeen = Boolean(msg.seen);
    if (sender === partnerId && !isSeen) {
      convMap.get(convId).unreadCount += 1;
    }
  }

  // Hydrate partner user details
  const result = [];
  for (const [convId, item] of convMap.entries()) {
    const partner = await getUserById(item.partnerId);
    if (partner) {
      result.push({
        conversationId: convId,
        partner,
        lastMessage: item.lastMessage,
        unreadCount: item.unreadCount
      });
    }
  }

  return result.sort((a, b) => (b.lastMessage.sentAt || 0) - (a.lastMessage.sentAt || 0));
}

async function markConversationSeen(conversationId, readerId) {
  const convId = String(conversationId || "").trim();
  const cleanReaderId = String(readerId || "").trim();
  const now = Date.now();

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(
        `UPDATE direct_messages 
         SET seen = TRUE, seen_at = $1 
         WHERE conversation_id = $2 AND sender_id != $3 AND seen = FALSE`,
        [now, convId, cleanReaderId]
      );
      return { success: true, seenAt: now };
    } catch (err) {
      console.error("❌ Postgres markConversationSeen error:", err.message);
    }
  }

  loadLocalDb();
  let modified = false;
  (localDb.messages || []).forEach(m => {
    if (m.conversationId === convId && m.senderId !== cleanReaderId && !m.seen) {
      m.seen = true;
      m.seenAt = now;
      modified = true;
    }
  });
  if (modified) persistLocalDb();
  return { success: true, seenAt: now };
}

async function deleteDirectMessages(conversationId, messageIds) {
  const convId = String(conversationId || "").trim();
  const idArray = Array.isArray(messageIds) ? messageIds : [messageIds];

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(
        `DELETE FROM direct_messages WHERE conversation_id = $1 AND id = ANY($2::text[])`,
        [convId, idArray]
      );
      await pgPool.query(
        `DELETE FROM direct_attachments WHERE conversation_id = $1 AND id = ANY($2::text[])`,
        [convId, idArray]
      );
      return { success: true };
    } catch (err) {
      console.error("❌ Postgres deleteDirectMessages error:", err.message);
    }
  }

  loadLocalDb();
  const idSet = new Set(idArray);
  localDb.messages = (localDb.messages || []).filter(m => !(m.conversationId === convId && idSet.has(m.id)));
  persistLocalDb();
  return { success: true };
}

async function clearDirectConversation(conversationId) {
  const convId = String(conversationId || "").trim();

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(`DELETE FROM direct_messages WHERE conversation_id = $1`, [convId]);
      await pgPool.query(`DELETE FROM direct_attachments WHERE conversation_id = $1`, [convId]);
      return { success: true };
    } catch (err) {
      console.error("❌ Postgres clearDirectConversation error:", err.message);
    }
  }

  loadLocalDb();
  localDb.messages = (localDb.messages || []).filter(m => m.conversationId !== convId);
  persistLocalDb();
  return { success: true };
}

async function editDirectMessage(messageId, newText) {
  const msgId = String(messageId || "").trim();
  const now = Date.now();

  if (usePostgres && pgPool) {
    try {
      await pgPool.query(
        `UPDATE direct_messages SET text = $1, edited_at = $2 WHERE id = $3`,
        [newText, now, msgId]
      );
      return { success: true, editedAt: now };
    } catch (err) {
      console.error("❌ Postgres editDirectMessage error:", err.message);
    }
  }

  loadLocalDb();
  const msg = (localDb.messages || []).find(m => m.id === msgId);
  if (msg) {
    msg.text = newText;
    msg.editedAt = now;
    persistLocalDb();
  }
  return { success: true, editedAt: now };
}

function getDatabaseStatus() {
  return {
    usePostgres,
    hasDatabaseUrl: Boolean(process.env.DATABASE_URL),
    lastDbError
  };
}

module.exports = {
  initDatabase,
  getDatabaseStatus,

  // Users
  saveUser,
  getUserByEmail,
  getUserById,
  searchUsers,
  updateUserLastSeen,
  updateUserPassword,
  updateUserProfile,
  updateUserPasswordById,
  updateUserEmail,

  // OTP
  saveOtp,
  getOtp,
  deleteOtp,

  // User Settings (Sound & Notifications)
  getUserSettings,
  saveUserSettings,

  // Direct 1-on-1 Chat
  saveDirectMessage,
  getDirectMessages,
  getUserConversations,
  markConversationSeen,
  deleteDirectMessages,
  clearDirectConversation,
  editDirectMessage
};
