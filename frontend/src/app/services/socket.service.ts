import { Injectable } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import { Subject } from 'rxjs';
import { DisplayMessage, AttachmentMeta } from '../models/chat.models';

@Injectable({
  providedIn: 'root'
})
export class SocketService {
  private socket!: Socket;

  public connect$ = new Subject<void>();
  public disconnect$ = new Subject<void>();
  public chatMessage$ = new Subject<DisplayMessage>();
  public chatImage$ = new Subject<DisplayMessage>();
  public messageEdited$ = new Subject<{ id: string; conversationId: string; text: string; editedAt?: number }>();
  public messagesSeen$ = new Subject<{ conversationId: string; seenBy: string; seenAt: number }>();
  public userPresence$ = new Subject<{ userId: string; isOnline: boolean; lastSeen?: number }>();
  public conversationUpdated$ = new Subject<{ conversationId: string; lastMessage: any; unreadDelta?: number }>();
  public typing$ = new Subject<{ conversationId: string; userId: string; name?: string }>();
  public stopTyping$ = new Subject<{ conversationId: string; userId: string }>();
  public chatCleared$ = new Subject<{ conversationId: string }>();
  public messagesDeleted$ = new Subject<{ conversationId: string; messageIds: string[] }>();
  public profileUpdated$ = new Subject<{ userId: string; name: string; avatar?: string }>();

  // Attachment Observables
  public attachmentStart$ = new Subject<AttachmentMeta>();
  public attachmentChunk$ = new Subject<{ id: string; chunkIndex: number; totalChunks: number; data: string }>();
  public attachmentComplete$ = new Subject<{ id: string; senderId: string }>();
  public attachmentCancelled$ = new Subject<{ id: string }>();

  // WebRTC Calling Observables
  public incomingCall$ = new Subject<{
    fromUserId: string;
    fromName: string;
    conversationId: string;
    offer: any;
    callType: 'audio' | 'video';
  }>();
  public callAnswered$ = new Subject<{ fromUserId: string; answer: any }>();
  public iceCandidate$ = new Subject<{ fromUserId: string; candidate: any }>();
  public callEnded$ = new Subject<{ fromUserId: string }>();
  public callRejected$ = new Subject<{ fromUserId: string; reason?: string }>();

  constructor() {
    this.initSocket();
  }

  private initSocket(): void {
    const serverUrl = window.location.port === '4200' ? 'http://localhost:3000' : '/';
    this.socket = io(serverUrl, {
      transports: ['websocket', 'polling'],
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000
    });

    this.socket.on('connect', () => this.connect$.next());
    this.socket.on('disconnect', () => this.disconnect$.next());

    this.socket.on('chat-message', (data: DisplayMessage) => this.chatMessage$.next(data));
    this.socket.on('chat-image', (data: DisplayMessage) => this.chatImage$.next(data));
    this.socket.on('message-edited', (data: any) => this.messageEdited$.next(data));
    this.socket.on('messages-seen', (data: any) => this.messagesSeen$.next(data));
    this.socket.on('user-presence', (data: any) => this.userPresence$.next(data));
    this.socket.on('conversation-updated', (data: any) => this.conversationUpdated$.next(data));
    this.socket.on('typing', (data: any) => this.typing$.next(data));
    this.socket.on('stop-typing', (data: any) => this.stopTyping$.next(data));
    this.socket.on('chat-cleared', (data: any) => this.chatCleared$.next(data));
    this.socket.on('messages-deleted', (data: any) => this.messagesDeleted$.next(data));
    this.socket.on('user-profile-updated', (data: any) => this.profileUpdated$.next(data));

    // Attachments
    this.socket.on('attachment:start', (meta: AttachmentMeta) => this.attachmentStart$.next(meta));
    this.socket.on('attachment:chunk', (data: any) => this.attachmentChunk$.next(data));
    this.socket.on('attachment:complete', (data: any) => this.attachmentComplete$.next(data));
    this.socket.on('attachment:cancelled', (data: any) => this.attachmentCancelled$.next(data));

    // WebRTC Signalling
    this.socket.on('call-offer', (data: any) => this.incomingCall$.next(data));
    this.socket.on('call-answer', (data: any) => this.callAnswered$.next(data));
    this.socket.on('ice-candidate', (data: any) => this.iceCandidate$.next(data));
    this.socket.on('call-end', (data: any) => this.callEnded$.next(data));
    this.socket.on('call-rejected', (data: any) => this.callRejected$.next(data));
  }

  get isConnected(): boolean {
    return Boolean(this.socket && this.socket.connected);
  }

  authenticate(token: string, userId: string): Promise<any> {
    return new Promise((resolve) => {
      this.socket.emit('authenticate', { token, userId }, (res: any) => {
        resolve(res);
      });
    });
  }

  joinConversation(conversationId: string, partnerId?: string): Promise<any> {
    return new Promise((resolve) => {
      this.socket.emit('join-conversation', { conversationId, partnerId }, (res: any) => {
        resolve(res);
      });
    });
  }

  sendChatMessage(payload: {
    conversationId: string;
    receiverId?: string;
    text: string;
    replyTo?: any;
    id?: string;
    sentAt?: number;
  }): Promise<{ ok: boolean; id?: string; sentAt?: number; error?: string }> {
    return new Promise((resolve) => {
      this.socket.emit('chat-message', payload, (res: any) => {
        resolve(res || { ok: false });
      });
    });
  }

  sendImageMessage(payload: {
    conversationId: string;
    receiverId?: string;
    fileName: string;
    fileType: string;
    fileSize: number;
    data: string;
    caption?: string;
    id?: string;
    sentAt?: number;
  }): Promise<{ ok: boolean; id?: string; sentAt?: number; error?: string }> {
    return new Promise((resolve) => {
      this.socket.emit('chat-image', payload, (res: any) => {
        resolve(res || { ok: false });
      });
    });
  }

  editChatMessage(payload: { id: string; conversationId: string; newText: string }): Promise<any> {
    return new Promise((resolve) => {
      this.socket.emit('edit-message', payload, (res: any) => {
        resolve(res || { ok: false });
      });
    });
  }

  deleteMessages(conversationId: string, messageIds: string[]): Promise<any> {
    return new Promise((resolve) => {
      this.socket.emit('delete-messages', { conversationId, messageIds }, (res: any) => {
        resolve(res || { ok: false });
      });
    });
  }

  clearChat(conversationId: string): Promise<any> {
    return new Promise((resolve) => {
      this.socket.emit('clear-chat', { conversationId }, (res: any) => {
        resolve(res || { ok: false });
      });
    });
  }

  updateUserSettings(settings: { soundEnabled?: boolean; notificationsEnabled?: boolean }): Promise<{ ok: boolean; settings?: any }> {
    return new Promise((resolve) => {
      this.socket.emit('update-settings', settings, (res: { ok: boolean; settings?: any }) => {
        resolve(res || { ok: false });
      });
    });
  }

  getUserSettings(): Promise<{ ok: boolean; settings?: { soundEnabled: boolean; notificationsEnabled: boolean } }> {
    return new Promise((resolve) => {
      this.socket.emit('get-settings', (res: { ok: boolean; settings?: { soundEnabled: boolean; notificationsEnabled: boolean } }) => {
        resolve(res || { ok: false });
      });
    });
  }

  sendProfileUpdated(name: string, avatar?: string | null): void {
    this.socket.emit('profile-updated', { name, avatar });
  }

  markSeen(conversationId: string): void {
    this.socket.emit('mark-seen', { conversationId });
  }

  sendTyping(conversationId: string): void {
    this.socket.emit('typing', { conversationId });
  }

  sendStopTyping(conversationId: string): void {
    this.socket.emit('stop-typing', { conversationId });
  }

  // Attachments
  startAttachment(meta: AttachmentMeta & { conversationId: string; receiverId?: string; caption?: string }): Promise<{ ok: boolean; id?: string; error?: string }> {
    return new Promise((resolve) => {
      this.socket.emit('attachment:start', meta, (res: any) => resolve(res || { ok: false }));
    });
  }

  sendAttachmentChunk(payload: { id: string; chunkIndex: number; totalChunks: number; data: string; conversationId: string }): void {
    this.socket.emit('attachment:chunk', payload);
  }

  completeAttachment(id: string, conversationId: string): Promise<{ ok: boolean }> {
    return new Promise((resolve) => {
      this.socket.emit('attachment:complete', { id, conversationId }, (res: any) => resolve(res || { ok: false }));
    });
  }

  ackAttachment(id: string): void {
    this.socket.emit('attachment:ack', { id });
  }

  cancelAttachment(id: string, conversationId: string): void {
    this.socket.emit('attachment:cancel', { id, conversationId });
  }

  // WebRTC Signalling
  sendCallOffer(payload: { receiverId: string; conversationId: string; offer: any; callType: 'audio' | 'video' }): void {
    this.socket.emit('call-offer', payload);
  }

  sendCallAnswer(payload: { receiverId: string; answer: any }): void {
    this.socket.emit('call-answer', payload);
  }

  sendIceCandidate(payload: { receiverId: string; candidate: any }): void {
    this.socket.emit('ice-candidate', payload);
  }

  endCall(receiverId: string): void {
    this.socket.emit('call-end', { receiverId });
  }

  rejectCall(receiverId: string, reason?: string): void {
    this.socket.emit('call-rejected', { receiverId, reason });
  }
}
