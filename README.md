# QuickChat — Fullstack Multi-User Angular 19 + Node.js App

A fullstack real-time chat application built with **Angular 19 (Standalone)** and **Node.js (Express + Socket.IO)**. Features user authentication with **Email OTP verification using Resend (resend.com)**, search users by email, 1-on-1 real-time messaging, original quality file/photo sharing, and WebRTC peer-to-peer audio/video calls.

---

## 🏗️ Architecture & Tech Stack

- **Frontend**: Pure **Angular 19** (Standalone Components, RxJS, Signals, HttpClient, zero external CSS bloat).
- **Backend**: **Node.js** + **Express** + **Socket.IO**.
- **Auth & Security**: PBKDF2 password hashing (100,000 iterations, 32-byte salt), HMAC-SHA256 session tokens, sliding window rate-limiting.
- **Email Service**: **Resend (resend.com)** REST API integration for delivering 6-digit OTP codes directly to user emails.
- **Database**: PostgreSQL (Supabase / Render / Neon with automatic SSL) with local JSON (`chat_data.json`) fallback.
- **Media Transfer**: High-speed chunked binary streaming over WebSockets preserving **100% original lossless quality** (no compression or resizing).
- **Calling**: WebRTC peer-to-peer HD audio & video calling with picture-in-picture floating stage and draggable controls.

---

## 🚀 Key Features

1. **📧 User Signup & Email OTP Verification**:
   - Register with Email, Full Name, and Password.
   - 6-digit one-time password (OTP) generated on backend and dispatched via Resend.
   - Account is activated only after entering valid OTP before expiry.

2. **🔑 Secure Sign In**:
   - Authenticate with verified Email and Password.
   - PBKDF2 verification against stored hashes.
   - Issues HMAC session token stored securely in client state.

3. **🔍 Search Users by Email & 1-on-1 Conversations**:
   - Instant search bar in the left sidebar to locate registered users by email.
   - Start or resume 1-on-1 real-time conversations.
   - Real-time online/offline presence indicator and last-seen timestamps.

4. **📎 Lossless Original Media Sharing**:
   - Send pictures and attachments in their original raw bytes without lossy compression.
   - Interactive modal preview for photos, videos, audio, and documents.
   - One-click file download.

5. **📞 WebRTC Voice & Video Calls**:
   - Peer-to-peer HD video and audio calling.
   - Minimize call window to floating draggable PiP while continuing to chat simultaneously.

---

## ⚙️ Configuration (`.env`)

In `backend/.env`:

```env
PORT=3000
NODE_ENV=development

# JWT Secret
JWT_SECRET=your_super_secret_jwt_key

# Resend Email API Key (from https://resend.com/api-keys)
RESEND_API_KEY=re_123456789
RESEND_FROM_EMAIL=QuickChat <onboarding@resend.dev>
EMAILJS_PUBLIC_KEY=your_public_key
EMAILJS_PRIVATE_KEY=your_private_key

# Optional PostgreSQL Connection (falls back to local chat_data.json if omitted)
DATABASE_URL=
```

---

## 💻 Running the App

### 1. Start Node.js Backend:
```bash
cd backend
npm install
npm start
```
Server starts on `http://localhost:3000`.

### 2. Start Angular Frontend:
```bash
cd frontend
npm install
npm start
```
Frontend serves at `http://localhost:4200` (or served statically by backend when built).
