/**
 * Socket.IO Realtime Multi-User 1-on-1 Chat & WebRTC Calling Controller
 */

const { Server } = require("socket.io");
const crypto = require("crypto");
const { checkRateLimit, verifyToken } = require("../utils/security");
const {
  saveDirectMessage,
  getDirectMessages,
  markConversationSeen,
  updateUserLastSeen,
  deleteDirectMessages,
  clearDirectConversation,
  editDirectMessage,
  getUserById,
  getUserSettings,
  saveUserSettings
} = require("../database/database");

const { initAttachmentRelay, clearConversationAttachments } = require("./attachmentRelay");

// Active Online Users: Map<userId, socketId>
const onlineUsers = new Map();
// Socket to User ID lookup: Map<socketId, userId>
const socketToUser = new Map();

let ioInstance = null;

function setupSocketIO(httpServer) {
  const io = new Server(httpServer, {
    maxHttpBufferSize: 50 * 1024 * 1024, // 50 MB buffer for real-time uncompressed image streaming
    cors: {
      origin: "*",
      methods: ["GET", "POST"]
    }
  });

  ioInstance = io;

  io.on("connection", (socket) => {
    // Register attachment & picture relay
    initAttachmentRelay(io, socket, onlineUsers);

    /**
     * Authenticate Socket on Connection
     */
    socket.on("authenticate", async (payload = {}, reply = () => {}) => {
      try {
        const { token, userId } = payload;
        let authUser = null;

        if (token) {
          authUser = verifyToken(token);
        }

        const effectiveUserId = (authUser && authUser.id) || userId;
        if (!effectiveUserId) {
          return reply({ ok: false, error: "Authentication failed. Invalid user." });
        }

        const user = await getUserById(effectiveUserId);
        if (!user) {
          return reply({ ok: false, error: "User not found in database." });
        }

        // Store user context on socket
        socket.data.userId = user.id;
        socket.data.email = user.email;
        socket.data.name = user.name;

        // Register online presence
        onlineUsers.set(user.id, socket.id);
        socketToUser.set(socket.id, user.id);

        const now = Date.now();
        await updateUserLastSeen(user.id, now);

        console.log(`🟢 [Socket Online] ${user.name} (${user.email}) connected. Total online: ${onlineUsers.size}`);

        // Broadcast presence to all connected sockets
        io.emit("user-presence", {
          userId: user.id,
          isOnline: true,
          lastSeen: now
        });

        reply({
          ok: true,
          user,
          onlineUsers: Array.from(onlineUsers.keys())
        });
      } catch (err) {
        console.error("❌ socket authenticate error:", err.message);
        reply({ ok: false, error: "Internal error during socket authentication." });
      }
    });

    /**
     * Join 1-on-1 Conversation Room
     */
    socket.on("join-conversation", async (payload = {}, reply = () => {}) => {
      try {
        const { conversationId, partnerId } = payload;
        const currentUserId = socket.data.userId;

        if (!currentUserId) {
          return reply({ ok: false, error: "Please authenticate socket first." });
        }

        if (!conversationId) {
          return reply({ ok: false, error: "Conversation ID required." });
        }

        socket.data.conversationId = conversationId;
        socket.join(conversationId);

        // Mark all messages as seen in this conversation
        const seenResult = await markConversationSeen(conversationId, currentUserId);
        const now = Date.now();

        // Notify partner that messages have been seen
        socket.to(conversationId).emit("messages-seen", {
          conversationId,
          seenBy: currentUserId,
          seenAt: (seenResult && seenResult.seenAt) || now
        });

        // Load conversation message history
        const messages = await getDirectMessages(conversationId, 200);
        const partnerOnline = partnerId ? onlineUsers.has(partnerId) : false;

        console.log(`💬 [Socket] ${socket.data.name} joined conversation ${conversationId}. Partner online: ${partnerOnline}`);

        reply({
          ok: true,
          conversationId,
          partnerOnline,
          messages
        });
      } catch (err) {
        console.error("❌ join-conversation error:", err.message);
        reply({ ok: false, error: "Failed to join conversation." });
      }
    });

    /**
     * Send Real-Time Text Message (1-on-1)
     */
    socket.on("chat-message", async (payload, reply = () => {}) => {
      try {
        const senderId = socket.data.userId;
        const senderEmail = socket.data.email || "";
        const senderName = socket.data.name || senderEmail.split("@")[0];

        if (!senderId) {
          return reply({ ok: false, error: "Unauthorized socket." });
        }

        const rl = checkRateLimit(`chat:${senderId}`, 20, 5000);
        if (!rl.allowed) {
          return reply({ ok: false, error: `Sending too fast. Please wait ${rl.retryAfterSeconds}s.` });
        }

        const { conversationId, receiverId, text, replyTo, id, sentAt } = payload || {};
        const cleanText = typeof text === "string" ? text.trim() : "";

        if (!conversationId || !cleanText) {
          return reply({ ok: false, error: "Message text and conversation ID required." });
        }

        const messageId = id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const messageTime = Number(sentAt) || Date.now();

        // 1. Save permanently to database
        await saveDirectMessage({
          id: messageId,
          conversationId,
          senderId,
          senderEmail,
          text: cleanText,
          replyTo,
          isAttachment: false,
          createdAt: messageTime
        });

        const msgObj = {
          id: messageId,
          conversationId,
          senderId,
          senderEmail,
          senderName,
          text: cleanText,
          replyTo,
          isAttachment: false,
          sentAt: messageTime,
          seen: false
        };

        // 2. Broadcast to conversation room
        socket.to(conversationId).emit("chat-message", msgObj);

        // 3. If receiver is online outside this active tab, push notification / update conversation list
        if (receiverId) {
          const receiverSocketId = onlineUsers.get(receiverId);
          if (receiverSocketId && receiverSocketId !== socket.id) {
            io.to(receiverSocketId).emit("conversation-updated", {
              conversationId,
              lastMessage: {
                id: messageId,
                text: cleanText,
                senderId,
                sentAt: messageTime,
                seen: false
              },
              unreadDelta: 1
            });
          }
        }

        reply({ ok: true, id: messageId, sentAt: messageTime });
      } catch (err) {
        console.error("❌ chat-message error:", err.message);
        reply({ ok: false, error: "Failed to send message." });
      }
    });

    /**
     * Send Real-Time Picture / Image (100% Original Lossless Quality)
     */
    socket.on("chat-image", async (payload, reply = () => {}) => {
      try {
        const senderId = socket.data.userId;
        const senderEmail = socket.data.email || "";
        const senderName = socket.data.name || senderEmail.split("@")[0];

        if (!senderId || !payload || !payload.data) {
          return reply({ ok: false, error: "Invalid image payload or unauthorized." });
        }

        const { conversationId, receiverId, fileName, fileType, fileSize, data, caption, id, sentAt } = payload;
        const messageId = id || `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const messageTime = Number(sentAt) || Date.now();
        const cleanCaption = typeof caption === "string" ? caption.trim() : "";

        console.log(`🖼️ [Socket Image] Received image "${fileName}" (${fileSize} bytes) from ${senderName} in ${conversationId}`);

        // Save permanently in database
        await saveDirectMessage({
          id: messageId,
          conversationId,
          senderId,
          senderEmail,
          text: cleanCaption,
          isAttachment: true,
          attachment: {
            fileName: fileName || "image.jpg",
            fileType: fileType || "image/jpeg",
            fileSize: fileSize || 0,
            isImage: true,
            data,
            caption: cleanCaption
          },
          createdAt: messageTime
        });

        const imageMsgObj = {
          id: messageId,
          conversationId,
          senderId,
          senderEmail,
          senderName,
          text: cleanCaption || undefined,
          isAttachment: true,
          attachment: {
            id: messageId,
            fileName: fileName || "image.jpg",
            fileType: fileType || "image/jpeg",
            fileSize: fileSize || 0,
            isImage: true,
            data,
            caption: cleanCaption
          },
          sentAt: messageTime,
          seen: false
        };

        // Broadcast to conversation room
        socket.to(conversationId).emit("chat-image", imageMsgObj);

        // Notify receiver
        if (receiverId) {
          const receiverSocketId = onlineUsers.get(receiverId);
          if (receiverSocketId && receiverSocketId !== socket.id) {
            io.to(receiverSocketId).emit("conversation-updated", {
              conversationId,
              lastMessage: {
                id: messageId,
                text: "📷 Photo",
                senderId,
                sentAt: messageTime,
                seen: false
              },
              unreadDelta: 1
            });
          }
        }

        reply({ ok: true, id: messageId, sentAt: messageTime });
      } catch (err) {
        console.error("❌ chat-image error:", err.message);
        reply({ ok: false, error: "Failed to send image." });
      }
    });

    /**
     * Mark Messages as Seen
     */
    socket.on("mark-seen", async (payload = {}) => {
      const { conversationId } = payload;
      const currentUserId = socket.data.userId;
      if (!conversationId || !currentUserId) return;

      const res = await markConversationSeen(conversationId, currentUserId);
      socket.to(conversationId).emit("messages-seen", {
        conversationId,
        seenBy: currentUserId,
        seenAt: (res && res.seenAt) || Date.now()
      });
    });

    /**
     * Typing Indicators
     */
    socket.on("typing", ({ conversationId }) => {
      const convId = conversationId || socket.data.conversationId;
      if (convId) {
        socket.to(convId).emit("typing", {
          conversationId: convId,
          userId: socket.data.userId,
          name: socket.data.name
        });
      }
    });

    socket.on("stop-typing", ({ conversationId }) => {
      const convId = conversationId || socket.data.conversationId;
      if (convId) {
        socket.to(convId).emit("stop-typing", {
          conversationId: convId,
          userId: socket.data.userId
        });
      }
    });

    /**
     * Edit Message
     */
    socket.on("edit-message", async (payload = {}, reply = () => {}) => {
      const { id, conversationId, newText } = payload;
      if (!id || !newText) return reply({ ok: false, error: "Invalid edit payload." });

      const res = await editDirectMessage(id, newText);
      const targetConvId = conversationId || socket.data.conversationId;
      if (targetConvId) {
        io.to(targetConvId).emit("message-edited", {
          id,
          conversationId: targetConvId,
          text: newText,
          editedAt: res.editedAt
        });
      }
      reply({ ok: true });
    });

    /**
     * Delete Messages
     */
    socket.on("delete-messages", async (payload = {}, reply = () => {}) => {
      const { conversationId, messageIds } = payload;
      const targetConvId = conversationId || socket.data.conversationId;
      if (!targetConvId || !messageIds || messageIds.length === 0) {
        return reply({ ok: false, error: "Missing message IDs." });
      }

      await deleteDirectMessages(targetConvId, messageIds);
      io.to(targetConvId).emit("messages-deleted", {
        conversationId: targetConvId,
        messageIds
      });
      reply({ ok: true });
    });

    /**
     * Clear All Chat History in Conversation
     */
    socket.on("clear-chat", async (payload = {}, reply = () => {}) => {
      const { conversationId } = payload;
      const targetConvId = conversationId || socket.data.conversationId;
      if (!targetConvId) return reply({ ok: false, error: "Missing conversation ID." });

      await clearDirectConversation(targetConvId);
      clearConversationAttachments(targetConvId);
      io.to(targetConvId).emit("chat-cleared", { conversationId: targetConvId });
      reply({ ok: true });
    });

    /**
     * User Settings Persistence (Notification Sound & Alerts saved in Database)
     */
    socket.on("update-settings", async (data = {}, reply = () => {}) => {
      const userId = socket.data.userId;
      if (!userId) {
        if (typeof reply === "function") reply({ ok: false, error: "Not authenticated." });
        return;
      }

      const res = await saveUserSettings(userId, {
        soundEnabled: data?.soundEnabled,
        notificationsEnabled: data?.notificationsEnabled
      });
      console.log(`⚙️ [Settings] User ${userId} updated settings:`, res.settings);
      if (typeof reply === "function") reply({ ok: true, settings: res.settings });
    });

    socket.on("get-settings", async (reply = () => {}) => {
      const userId = socket.data.userId;
      if (!userId) {
        if (typeof reply === "function") reply({ ok: false, error: "Not authenticated." });
        return;
      }

      const settings = await getUserSettings(userId);
      if (typeof reply === "function") reply({ ok: true, settings });
    });

    socket.on("profile-updated", (payload = {}) => {
      const userId = socket.data.userId;
      if (!userId) return;
      socket.broadcast.emit("user-profile-updated", {
        userId,
        name: payload.name,
        avatar: payload.avatar
      });
    });

    // -------------------------------------------------------------
    // WebRTC 1-on-1 Voice & Video Call Signalling
    // -------------------------------------------------------------

    socket.on("call-offer", (payload) => {
      const { receiverId, conversationId, offer, callType } = payload || {};
      const targetSocketId = onlineUsers.get(receiverId);

      if (targetSocketId) {
        io.to(targetSocketId).emit("call-offer", {
          fromUserId: socket.data.userId,
          fromName: socket.data.name || "Caller",
          conversationId,
          offer,
          callType: callType || "audio"
        });
      } else {
        socket.emit("call-rejected", { reason: "User is currently offline." });
      }
    });

    socket.on("call-answer", (payload) => {
      const { receiverId, answer } = payload || {};
      const targetSocketId = onlineUsers.get(receiverId);
      if (targetSocketId) {
        io.to(targetSocketId).emit("call-answer", {
          fromUserId: socket.data.userId,
          answer
        });
      }
    });

    socket.on("ice-candidate", (payload) => {
      const { receiverId, candidate } = payload || {};
      const targetSocketId = onlineUsers.get(receiverId);
      if (targetSocketId) {
        io.to(targetSocketId).emit("ice-candidate", {
          fromUserId: socket.data.userId,
          candidate
        });
      }
    });

    socket.on("call-end", (payload) => {
      const { receiverId } = payload || {};
      const targetSocketId = onlineUsers.get(receiverId);
      if (targetSocketId) {
        io.to(targetSocketId).emit("call-end", { fromUserId: socket.data.userId });
      }
    });

    socket.on("call-rejected", (payload) => {
      const { receiverId, reason } = payload || {};
      const targetSocketId = onlineUsers.get(receiverId);
      if (targetSocketId) {
        io.to(targetSocketId).emit("call-rejected", {
          fromUserId: socket.data.userId,
          reason: reason || "Call declined"
        });
      }
    });

    /**
     * Disconnect Handling
     */
    socket.on("disconnect", async () => {
      const userId = socketToUser.get(socket.id);
      if (userId) {
        onlineUsers.delete(userId);
        socketToUser.delete(socket.id);

        const now = Date.now();
        await updateUserLastSeen(userId, now);

        console.log(`🔴 [Socket Offline] User ${userId} disconnected. Remaining online: ${onlineUsers.size}`);

        io.emit("user-presence", {
          userId,
          isOnline: false,
          lastSeen: now
        });
      }
    });
  });

  return io;
}

function getOnlineUsers() {
  return onlineUsers;
}

module.exports = {
  setupSocketIO,
  getOnlineUsers
};
