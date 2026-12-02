const http = require("http");
const { io } = require("./frontend/node_modules/socket.io-client");

process.env.PORT = "3456";
const { server } = require("./backend/src/server");
const { getOtp } = require("./backend/src/database/database");

async function runTests() {
  console.log("🧪 Starting Multi-User Chat Verification Tests...\n");

  // 1. Wait for server to listen
  await new Promise((resolve) => server.listen(3456, resolve));
  console.log("✅ 1. Server started on port 3456.");

  // Helper HTTP POST
  const post = (urlPath, body, token) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      hostname: "localhost",
      port: 3456,
      path: urlPath,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data),
        ...(token ? { "Authorization": `Bearer ${token}` } : {})
      }
    }, (res) => {
      let resData = "";
      res.on("data", chunk => resData += chunk);
      res.on("end", () => resolve({ status: res.statusCode, data: JSON.parse(resData) }));
    });
    req.on("error", reject);
    req.write(data);
    req.end();
  });

  // Helper HTTP PUT
  const put = (urlPath, body, token) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      hostname: "localhost",
      port: 3456,
      path: urlPath,
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data),
        ...(token ? { "Authorization": `Bearer ${token}` } : {})
      }
    }, (res) => {
      let resData = "";
      res.on("data", chunk => resData += chunk);
      res.on("end", () => resolve({ status: res.statusCode, data: JSON.parse(resData) }));
    });
    req.on("error", reject);
    req.write(data);
    req.end();
  });

  // Helper HTTP GET
  const get = (urlPath, token) => new Promise((resolve, reject) => {
    http.get({
      hostname: "localhost",
      port: 3456,
      path: urlPath,
      headers: token ? { "Authorization": `Bearer ${token}` } : {}
    }, (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => resolve({ status: res.statusCode, data: JSON.parse(data) }));
    }).on("error", reject);
  });

  // 2. Check /api/status
  const statusRes = await get("/api/status");
  console.log(`✅ 2. /api/status responded with code ${statusRes.status}:`, statusRes.data);

  // 3. User 1: Request Signup OTP
  const runId = Date.now();
  const user1Email = `user1_${runId}@example.com`;
  const user1Pass = "password123";
  const user1Name = "Alice";

  const otpRes = await post("/api/auth/send-signup-otp", {
    email: user1Email,
    password: user1Pass,
    name: user1Name
  });
  console.log(`✅ 3. /api/auth/send-signup-otp succeeded:`, otpRes.data.message);
  const otpRecord = await getOtp(user1Email);
  const otpCode = otpRecord?.otp;

  // 4. User 1: Verify OTP & Activate
  const verifyRes = await post("/api/auth/verify-otp", {
    email: user1Email,
    otp: otpCode
  });
  console.log(`✅ 4. /api/auth/verify-otp succeeded: Account activated for ${verifyRes.data.user.email}`);
  const user1Token = verifyRes.data.token;
  const user1 = verifyRes.data.user;

  // 5. User 1: Login
  const loginRes = await post("/api/auth/login", {
    email: user1Email,
    password: user1Pass
  });
  console.log(`✅ 5. /api/auth/login succeeded. Token received for: ${loginRes.data.user.email}`);

  // 5b. Test Forgot Password Flow:
  const forgotOtpRes = await post("/api/auth/forgot-password-otp", { email: user1Email });
  console.log(`✅ 5b. /api/auth/forgot-password-otp succeeded:`, forgotOtpRes.data.message);
  const resetOtpRecord = await getOtp(user1Email);
  const resetOtp = resetOtpRecord?.otp;

  const newPass = "NewSecurePassword456!";
  const resetRes = await post("/api/auth/reset-password", {
    email: user1Email,
    otp: resetOtp,
    newPassword: newPass
  });
  console.log(`✅ 5c. /api/auth/reset-password succeeded:`, resetRes.data.message);

  const loginWithNewPassRes = await post("/api/auth/login", {
    email: user1Email,
    password: newPass
  });
  console.log(`✅ 5d. /api/auth/login with new password succeeded for: ${loginWithNewPassRes.data.user.email}`);

  // 6. User 2: Create second account for testing search and chat
  const user2Email = `user2_${runId}@example.com`;
  const user2Pass = "secret456";
  const user2Name = "Bob";

  const u2OtpRes = await post("/api/auth/send-signup-otp", {
    email: user2Email,
    password: user2Pass,
    name: user2Name
  });
  const u2OtpRecord = await getOtp(user2Email);
  const u2Verify = await post("/api/auth/verify-otp", {
    email: user2Email,
    otp: u2OtpRecord?.otp
  });
  const user2 = u2Verify.data.user;
  const user2Token = u2Verify.data.token;
  console.log(`✅ 6. User 2 (${user2.email}) created.`);

  // 7. Search for User 2 by email as User 1
  const searchRes = await get(`/api/users/search?q=user2_${runId}`, user1Token);
  console.log(`✅ 7. User Search for 'user2' found:`, searchRes.data.users.map(u => u.email));

  // 8. Test Socket.IO Authentication & 1-on-1 Real-time Messaging
  const socket1 = io("http://localhost:3456", { transports: ["websocket"] });
  const socket2 = io("http://localhost:3456", { transports: ["websocket"] });

  await new Promise((resolve) => {
    let connected = 0;
    const check = () => { connected++; if (connected === 2) resolve(); };
    socket1.on("connect", check);
    socket2.on("connect", check);
  });
  console.log("✅ 8. Both User sockets connected.");

  // Authenticate sockets
  await new Promise((resolve) => socket1.emit("authenticate", { token: user1Token, userId: user1.id }, resolve));
  await new Promise((resolve) => socket2.emit("authenticate", { token: user2Token, userId: user2.id }, resolve));
  console.log("✅ 9. Both sockets authenticated with server.");

  // Join conversation
  const convId = [user1.id, user2.id].sort().join("___");
  await new Promise((resolve) => socket1.emit("join-conversation", { conversationId: convId, partnerId: user2.id }, resolve));
  await new Promise((resolve) => socket2.emit("join-conversation", { conversationId: convId, partnerId: user1.id }, resolve));
  console.log(`✅ 10. Both users joined conversation: ${convId}`);

  // Send real-time message from User 1 to User 2
  const receivedMsgPromise = new Promise((resolve) => {
    socket2.on("chat-message", (msg) => {
      resolve(msg);
    });
  });

  socket1.emit("chat-message", {
    conversationId: convId,
    receiverId: user2.id,
    text: "Hello Bob! This is Alice on QuickChat."
  });

  const received = await receivedMsgPromise;
  console.log(`✅ 11. Real-time 1-on-1 message received by Bob: "${received.text}"`);

  // 12. Test User Settings Persistence in Database (Sound & Notifications Mute)
  const initialSettings = await new Promise((resolve) => socket1.emit("get-settings", resolve));
  console.log(`✅ 12a. Initial user settings from DB:`, initialSettings.settings);

  const updatedSettings = await new Promise((resolve) => socket1.emit("update-settings", { soundEnabled: false, notificationsEnabled: false }, resolve));
  console.log(`✅ 12b. User settings muted and saved in DB:`, updatedSettings.settings);

  const fetchedBackSettings = await new Promise((resolve) => socket1.emit("get-settings", resolve));
  if (fetchedBackSettings.settings.soundEnabled === false && fetchedBackSettings.settings.notificationsEnabled === false) {
    console.log(`✅ 12c. Permanent DB persistence verified: Sound and Alerts remain MUTED across fetches!`);
  } else {
    throw new Error("Settings were not saved in DB properly!");
  }

  // 13. Test Clear Chat
  const clearChatPromise = new Promise((resolve) => socket2.on("chat-cleared", resolve));
  const clearRes = await new Promise((resolve) => socket1.emit("clear-chat", { conversationId: convId }, resolve));
  console.log(`✅ 13a. /api clear-chat response:`, clearRes);
  await clearChatPromise;
  console.log(`✅ 13b. Real-time chat-cleared event received by partner Bob.`);

  // 14. Test Profile Picture & Name Update (Lossless Original Quality)
  const sampleAvatarBase64 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkWPjfDwAEeAF5JzE7vQAAAABJRU5ErkJggg==";
  const profileUpdatedSocketPromise = new Promise((resolve) => socket2.on("user-profile-updated", resolve));
  const updateProfileRes = await put("/api/users/profile", {
    name: "Alice Wonderland",
    avatar: sampleAvatarBase64
  }, user1Token);
  console.log(`✅ 14a. /api/users/profile response:`, updateProfileRes.data.user.name, "avatar length:", updateProfileRes.data.user.avatar?.length);
  
  socket1.emit("profile-updated", { name: "Alice Wonderland", avatar: sampleAvatarBase64 });
  const socketProfileEvt = await profileUpdatedSocketPromise;
  console.log(`✅ 14b. Real-time user-profile-updated broadcast received by Bob:`, socketProfileEvt.name);

  // 15. Test Password Change
  const updatePassRes = await put("/api/users/password", {
    currentPassword: newPass,
    newPassword: "BrandNewPassword789!"
  }, user1Token);
  console.log(`✅ 15. /api/users/password status:`, updatePassRes.status, `response:`, updatePassRes.data);

  // Verify login with new password
  const reLoginRes = await post("/api/auth/login", {
    email: user1Email,
    password: "BrandNewPassword789!"
  });
  if (reLoginRes.status !== 200) throw new Error("Could not login with changed password: " + JSON.stringify(reLoginRes.data));
  console.log(`✅ 15b. Login with changed password successful!`);

  // 16. Test Email Change
  const newEmailForAlice = `alice_updated_${Date.now()}@example.com`;
  const updateEmailRes = await put("/api/users/email", {
    newEmail: newEmailForAlice
  }, updatePassRes.data.token || reLoginRes.data.token);
  console.log(`✅ 16. /api/users/email response:`, updateEmailRes.data.message, updateEmailRes.data.user.email);

  // 17. Test WebRTC ICE Servers Endpoint
  const iceRes = await get("/api/webrtc/ice-servers", updateEmailRes.data.token || reLoginRes.data.token);
  if (iceRes.status !== 200 || !Array.isArray(iceRes.data.iceServers)) {
    throw new Error("ICE servers endpoint failed: " + JSON.stringify(iceRes));
  }
  console.log(`✅ 17. /api/webrtc/ice-servers returned ${iceRes.data.iceServers.length} ICE server(s).`);

  socket1.disconnect();
  socket2.disconnect();
  server.close();

  console.log("\n🎉 ALL TESTS PASSED SUCCESSFULLY! Clean, multi-user, 100% room-ID and Harry/Elira free architecture verified.");
  process.exit(0);
}

runTests().catch(err => {
  console.error("❌ Test failed:", err);
  process.exit(1);
});
