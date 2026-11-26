/**
 * attachmentRelay.js - Dedicated Attachment & Picture Relay with Multi-User Support
 * 
 * Flow:
 * 1. Chunks are relayed in real-time via WebSockets.
 * 2. On completion ("attachment:complete"), the full file/attachment is saved
 *    permanently in database.
 * 3. Ephemeral RAM buffer is freed once transfer finishes or upon recipient ack.
 */

const { saveDirectMessage } = require("../database/database");

// Active in-memory transfers: Map<id, { meta, chunks, expiresAt, conversationId, senderId }>
const activeTransfers = new Map();

// Max allowed file size: 25 MB
const MAX_ATTACHMENT_SIZE = 25 * 1024 * 1024;
// Transfer TTL: 5 minutes for in-progress chunk streaming
const TRANSFER_TTL_MS = 5 * 60 * 1000;

// Periodic cleanup of stale in-progress transfers
setInterval(() => {
  const now = Date.now();
  for (const [id, item] of activeTransfers.entries()) {
    if (now > item.expiresAt) {
      activeTransfers.delete(id);
    }
  }
}, 60 * 1000);

/**
 * Registers attachment relay handlers for an authenticated socket.
 */
function initAttachmentRelay(io, socket, onlineUsers) {
  function getAuthenticatedContext() {
    const userId = socket.data.userId;
    const conversationId = socket.data.conversationId;
    if (!userId) {
      return null;
    }
    return { userId, conversationId };
  }

  // 1. Start Attachment Transfer
  socket.on("attachment:start", (payload, reply = () => {}) => {
    const ctx = getAuthenticatedContext();
    if (!ctx) {
      return reply({ ok: false, error: "Unauthorized. Please authenticate first." });
    }

    const { id, fileName, fileType, fileSize, totalChunks, isImage, conversationId, receiverId } = payload || {};
    const targetConvId = conversationId || ctx.conversationId;

    if (!id || !fileName || !fileSize || !totalChunks || !targetConvId) {
      return reply({ ok: false, error: "Invalid attachment metadata." });
    }

    if (fileSize > MAX_ATTACHMENT_SIZE) {
      return reply({ ok: false, error: "File exceeds 25 MB maximum allowed size." });
    }

    // Allocate in-memory transfer record
    activeTransfers.set(id, {
      meta: {
        id,
        fileName,
        fileType: fileType || "application/octet-stream",
        fileSize,
        totalChunks,
        isImage: Boolean(isImage),
        senderId: ctx.userId,
        sentAt: Date.now(),
        caption: payload.caption || ""
      },
      chunks: new Array(totalChunks),
      receivedCount: 0,
      expiresAt: Date.now() + TRANSFER_TTL_MS,
      conversationId: targetConvId,
      receiverId
    });

    console.log(`📎 [Attachment Relay] Started transfer for "${fileName}" (${fileSize} bytes, ${totalChunks} chunks) in conversation ${targetConvId}`);

    // Relay metadata to partner in the room
    socket.to(targetConvId).emit("attachment:start", {
      id,
      fileName,
      fileType,
      fileSize,
      totalChunks,
      isImage: Boolean(isImage),
      senderId: ctx.userId,
      sentAt: Date.now(),
      caption: payload.caption || ""
    });

    // Also send directly to receiver if online
    if (receiverId) {
      const receiverSocketId = onlineUsers.get(receiverId);
      if (receiverSocketId && receiverSocketId !== socket.id) {
        io.to(receiverSocketId).emit("attachment:start", {
          id,
          fileName,
          fileType,
          fileSize,
          totalChunks,
          isImage: Boolean(isImage),
          senderId: ctx.userId,
          sentAt: Date.now(),
          caption: payload.caption || ""
        });
      }
    }

    reply({ ok: true, id });
  });

  // 2. Stream Binary Chunk
  socket.on("attachment:chunk", (payload, reply = () => {}) => {
    const ctx = getAuthenticatedContext();
    if (!ctx) return;

    const { id, chunkIndex, totalChunks, data, conversationId } = payload || {};
    const targetConvId = conversationId || ctx.conversationId;
    const transfer = activeTransfers.get(id);

    if (!transfer || !data) return;

    if (chunkIndex >= 0 && chunkIndex < transfer.chunks.length && !transfer.chunks[chunkIndex]) {
      transfer.chunks[chunkIndex] = data;
      transfer.receivedCount++;
      transfer.expiresAt = Date.now() + TRANSFER_TTL_MS;
    }

    socket.to(targetConvId).emit("attachment:chunk", {
      id,
      chunkIndex,
      totalChunks,
      data
    });

    if (typeof reply === "function") reply({ ok: true });
  });

  // 3. Complete Attachment Transfer
  socket.on("attachment:complete", async (payload, reply = () => {}) => {
    const ctx = getAuthenticatedContext();
    if (!ctx) return;

    const { id, conversationId } = payload || {};
    const targetConvId = conversationId || ctx.conversationId;
    const transfer = activeTransfers.get(id);

    if (!transfer) {
      return reply({ ok: false, error: "Transfer record not found or expired." });
    }

    try {
      const fullBase64 = transfer.chunks.join("");
      const fullDataUrl = `data:${transfer.meta.fileType};base64,${fullBase64}`;

      await saveDirectMessage({
        id,
        conversationId: targetConvId,
        senderId: ctx.userId,
        senderEmail: socket.data.email || "",
        text: transfer.meta.caption || "",
        isAttachment: true,
        attachment: {
          fileName: transfer.meta.fileName,
          fileType: transfer.meta.fileType,
          fileSize: transfer.meta.fileSize,
          isImage: transfer.meta.isImage,
          data: fullDataUrl,
          caption: transfer.meta.caption || ""
        },
        createdAt: transfer.meta.sentAt
      });

      console.log(`💾 [Attachment Saved] Completed and persisted attachment ${id} (${transfer.meta.fileName}) in database.`);
    } catch (err) {
      console.error("❌ Failed to save attachment to database:", err.message);
    }

    socket.to(targetConvId).emit("attachment:complete", {
      id,
      senderId: ctx.userId
    });

    reply({ ok: true });
  });

  // 4. Recipient ACK: Free in-memory buffer
  socket.on("attachment:ack", (payload) => {
    const { id } = payload || {};
    if (id && activeTransfers.has(id)) {
      activeTransfers.delete(id);
      console.log(`🧹 [Attachment Relay] Stream RAM buffer freed for attachment ${id}.`);
    }
  });

  // 5. Cancel Transfer
  socket.on("attachment:cancel", (payload) => {
    const ctx = getAuthenticatedContext();
    if (!ctx) return;
    const { id, conversationId } = payload || {};
    const targetConvId = conversationId || ctx.conversationId;
    if (id && activeTransfers.has(id)) {
      activeTransfers.delete(id);
      socket.to(targetConvId).emit("attachment:cancelled", { id });
    }
  });
}

function clearConversationAttachments(conversationId) {
  for (const [id, item] of activeTransfers.entries()) {
    if (item.conversationId === conversationId) {
      activeTransfers.delete(id);
    }
  }
}

module.exports = {
  initAttachmentRelay,
  clearConversationAttachments
};
