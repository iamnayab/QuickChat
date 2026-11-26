export interface User {
  id: string;
  email: string;
  name: string;
  avatar?: string | null;
  isOnline?: boolean;
  lastSeen?: number | null;
  createdAt?: number;
}

export interface AuthResponse {
  ok: boolean;
  user?: User;
  token?: string;
  error?: string;
  message?: string;
  email?: string;
  devOtp?: string;
}

export interface AttachmentMeta {
  id: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  totalChunks: number;
  isImage: boolean;
  senderId?: string;
  senderName?: string;
  sentAt: number;
  caption?: string;
}

export interface AttachmentState {
  meta: AttachmentMeta;
  progress: number;
  statusText: string;
  isComplete: boolean;
  blobUrl?: string;
  error?: string;
}

export interface ReplyQuote {
  id: string;
  senderId?: string;
  senderName?: string;
  text: string;
}

export interface DisplayMessage {
  id: string;
  conversationId?: string;
  senderId: string;
  senderEmail?: string;
  senderName?: string;
  sentAt: number;
  text?: string;
  seen?: boolean;
  seenAt?: number;
  isSystem?: boolean;
  isAttachment?: boolean;
  attachment?: AttachmentState;
  replyTo?: ReplyQuote;
  isEdited?: boolean;
  editedAt?: number;
}

export interface Conversation {
  conversationId: string;
  partner: User;
  lastMessage: {
    id?: string;
    text: string;
    senderId: string;
    sentAt: number;
    seen?: boolean;
  };
  unreadCount: number;
}

export type CallType = 'audio' | 'video';
export type CallStatus = 'idle' | 'calling' | 'incoming' | 'connected' | 'ended';

export interface ActiveCall {
  callId: string;
  partnerId: string;
  partnerName: string;
  isVideo: boolean;
  status: CallStatus;
  durationSeconds: number;
  isMuted: boolean;
  isVideoEnabled: boolean;
}
