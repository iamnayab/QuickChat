import {
  Component,
  OnInit,
  OnDestroy,
  ElementRef,
  ViewChild,
  HostListener,
  Input,
  Output,
  EventEmitter
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { MatSnackBar } from '@angular/material/snack-bar';

import {
  User,
  DisplayMessage,
  AttachmentMeta,
  ReplyQuote,
  Conversation
} from '../../models/chat.models';
import { AuthService } from '../../services/auth.service';
import { SocketService } from '../../services/socket.service';
import { AudioService } from '../../services/audio.service';
import { WebRtcService } from '../../services/webrtc.service';
import { AttachmentModalComponent } from '../../components/attachment-modal/attachment-modal.component';
import { LightboxComponent } from '../../components/lightbox/lightbox.component';

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB max limit

@Component({
  selector: 'app-chat-room',
  standalone: true,
  imports: [CommonModule, FormsModule, AttachmentModalComponent, LightboxComponent],
  templateUrl: './chat-room.component.html',
  styleUrls: ['./chat-room.component.css']
})
export class ChatRoomComponent implements OnInit, OnDestroy {
  @Input({ required: true }) currentUser!: User;
  @Output() logout = new EventEmitter<void>();

  @ViewChild('messagesContainer') private messagesContainer!: ElementRef<HTMLDivElement>;
  @ViewChild('fileInput') private fileInput!: ElementRef<HTMLInputElement>;
  @ViewChild('messageInputField') private messageInputField!: ElementRef<HTMLInputElement>;

  // Conversation & Partner State
  conversations: Conversation[] = [];
  activeConversation: Conversation | null = null;
  activePartner: User | null = null;
  isPartnerOnline = false;
  partnerLastSeen: number | null = null;

  // Search State
  searchQuery = '';
  searchResults: User[] = [];
  isSearching = false;

  // Mobile View Toggle: 'sidebar' | 'chat'
  mobileView: 'sidebar' | 'chat' = 'sidebar';

  // Messages State
  messages: DisplayMessage[] = [];
  inputMessage = '';
  isTyping = false;
  partnerIsTyping = false;
  private typingTimeout: any = null;

  // Edit & Reply State
  editingMessage: DisplayMessage | null = null;
  replyingTo: DisplayMessage | null = null;

  // Multi-select / Delete State
  isSelectionMode = false;
  selectedMessageIds: Set<string> = new Set();

  // Attachments State
  showPreviewModal = false;
  stagedFile: File | null = null;
  stagedFilePreviewUrl: string | null = null;
  stagedFileIsImage = false;
  stagedFileName = '';
  stagedFileMetaText = '';
  stagedFileIcon = '📎';
  isSendingAttachment = false;
  attachmentModalError = '';
  isDragOver = false;

  // Lightbox
  showLightbox = false;
  lightboxUrl = '';
  lightboxTitle = '';

  // Menu Dropdown & Settings
  isMenuOpen = false;
  isSoundEnabled = true;
  isNotificationsEnabled = true;

  // About / My Profile Modal State
  showAboutModal = false;
  aboutTab: 'profile' | 'security' | 'account' = 'profile';
  editName = '';
  editEmail = '';
  editCurrentPassword = '';
  editNewPassword = '';
  editConfirmPassword = '';
  isUpdatingProfile = false;
  profileFeedback: { type: 'success' | 'error' | ''; text: string } = { type: '', text: '' };

  // Swipe-to-reply on mobile
  activeSwipeMsgId: string | null = null;
  swipeStartX = 0;
  swipeOffset = 0;

  private subs = new Subscription();

  constructor(
    private authService: AuthService,
    private socketService: SocketService,
    private audioService: AudioService,
    private webrtcService: WebRtcService,
    private snackBar: MatSnackBar
  ) {}

  async ngOnInit(): Promise<void> {
    // 0. Load cached notification & sound settings from localStorage
    try {
      const savedSound = localStorage.getItem('qc_sound_enabled');
      if (savedSound !== null) {
        this.isSoundEnabled = savedSound !== 'false';
      }
      const savedNotif = localStorage.getItem('qc_notifications_enabled');
      if (savedNotif !== null) {
        this.isNotificationsEnabled = savedNotif !== 'false';
      }
      this.audioService.setSoundEnabled(this.isSoundEnabled);
    } catch {}

    // Authenticate socket with backend
    if (this.authService.token && this.currentUser) {
      await this.socketService.authenticate(this.authService.token, this.currentUser.id);
      
      // Fetch permanent user settings from database
      this.socketService.getUserSettings().then((res) => {
        if (res?.ok && res.settings) {
          this.isSoundEnabled = res.settings.soundEnabled !== false;
          this.isNotificationsEnabled = res.settings.notificationsEnabled !== false;
          this.audioService.setSoundEnabled(this.isSoundEnabled);
          try {
            localStorage.setItem('qc_sound_enabled', this.isSoundEnabled ? 'true' : 'false');
            localStorage.setItem('qc_notifications_enabled', this.isNotificationsEnabled ? 'true' : 'false');
          } catch {}
        }
      });
    }

    // Load initial conversations
    await this.loadConversations();

    // Setup Socket.IO Event Listeners
    this.setupSocketListeners();
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    if (this.typingTimeout) clearTimeout(this.typingTimeout);
  }

  // -------------------------------------------------------------
  // Socket.IO Real-Time Handlers
  // -------------------------------------------------------------
  private setupSocketListeners(): void {
    // 1. Incoming Real-Time Chat Message
    this.subs.add(
      this.socketService.chatMessage$.subscribe((msg) => {
        if (!msg) return;

        // If message belongs to active conversation
        if (this.activeConversation && msg.conversationId === this.activeConversation.conversationId) {
          if (!this.messages.some((m) => m.id === msg.id)) {
            this.messages.push(msg);
            this.scrollToBottom();
            this.socketService.markSeen(msg.conversationId);
          }
        }

        // Play chime and update conversation preview
        if (msg.senderId !== this.currentUser.id) {
          if (this.isSoundEnabled) this.audioService.playMessageChime();
          this.updateConversationLastMessage(msg.conversationId!, msg.text || 'Message', msg.senderId, msg.sentAt);
        }
      })
    );

    // 2. Incoming Real-Time Image / Attachment
    this.subs.add(
      this.socketService.chatImage$.subscribe((msg) => {
        if (!msg) return;

        if (this.activeConversation && msg.conversationId === this.activeConversation.conversationId) {
          if (!this.messages.some((m) => m.id === msg.id)) {
            this.messages.push(msg);
            this.scrollToBottom();
            this.socketService.markSeen(msg.conversationId);
          }
        }

        if (msg.senderId !== this.currentUser.id) {
          if (this.isSoundEnabled) this.audioService.playMessageChime();
          this.updateConversationLastMessage(msg.conversationId!, '📷 Photo', msg.senderId, msg.sentAt);
        }
      })
    );

    // 3. User Presence (Online / Offline)
    this.subs.add(
      this.socketService.userPresence$.subscribe(({ userId, isOnline, lastSeen }) => {
        if (this.activePartner && this.activePartner.id === userId) {
          this.isPartnerOnline = isOnline;
          if (lastSeen) this.partnerLastSeen = lastSeen;
        }

        // Update in conversation list
        const conv = this.conversations.find((c) => c.partner.id === userId);
        if (conv) {
          conv.partner.isOnline = isOnline;
          if (lastSeen) conv.partner.lastSeen = lastSeen;
        }
      })
    );

    // 4. Conversation Updated / Push Notification
    this.subs.add(
      this.socketService.conversationUpdated$.subscribe(({ conversationId, lastMessage }) => {
        this.updateConversationLastMessage(
          conversationId,
          lastMessage.text,
          lastMessage.senderId,
          lastMessage.sentAt
        );
      })
    );

    // 5. Messages Read / Seen Receipts
    this.subs.add(
      this.socketService.messagesSeen$.subscribe(({ conversationId, seenBy, seenAt }) => {
        if (this.activeConversation && conversationId === this.activeConversation.conversationId) {
          if (seenBy !== this.currentUser.id) {
            this.messages.forEach((m) => {
              if (m.senderId === this.currentUser.id) {
                m.seen = true;
                m.seenAt = seenAt;
              }
            });
          }
        }
      })
    );

    // 6. Typing Indicators
    this.subs.add(
      this.socketService.typing$.subscribe(({ conversationId, userId }) => {
        if (this.activeConversation && conversationId === this.activeConversation.conversationId) {
          if (userId !== this.currentUser.id) {
            this.partnerIsTyping = true;
          }
        }
      })
    );

    this.subs.add(
      this.socketService.stopTyping$.subscribe(({ conversationId, userId }) => {
        if (this.activeConversation && conversationId === this.activeConversation.conversationId) {
          if (userId !== this.currentUser.id) {
            this.partnerIsTyping = false;
          }
        }
      })
    );

    // 7. Message Edited
    this.subs.add(
      this.socketService.messageEdited$.subscribe(({ id, text, editedAt }) => {
        const msg = this.messages.find((m) => m.id === id);
        if (msg) {
          msg.text = text;
          msg.isEdited = true;
          msg.editedAt = editedAt;
        }
      })
    );

    // 8. Messages Deleted
    this.subs.add(
      this.socketService.messagesDeleted$.subscribe(({ messageIds }) => {
        const idSet = new Set(messageIds);
        this.messages = this.messages.filter((m) => !idSet.has(m.id));
      })
    );

    // 9. Chat Cleared
    this.subs.add(
      this.socketService.chatCleared$.subscribe(({ conversationId }) => {
        if (this.activeConversation && conversationId === this.activeConversation.conversationId) {
          this.messages = [];
        }
      })
    );

    // 10. User Profile Updated in Real Time
    this.subs.add(
      this.socketService.profileUpdated$.subscribe(({ userId, name, avatar }) => {
        if (this.activePartner && this.activePartner.id === userId) {
          if (name) this.activePartner.name = name;
          this.activePartner.avatar = avatar;
        }
        const conv = this.conversations.find((c) => c.partner.id === userId);
        if (conv) {
          if (name) conv.partner.name = name;
          conv.partner.avatar = avatar;
        }
      })
    );
  }

  // -------------------------------------------------------------
  // Conversation & User Search Methods
  // -------------------------------------------------------------
  async loadConversations(): Promise<void> {
    try {
      this.conversations = await this.authService.getConversations();
    } catch (e) {
      console.error('Failed to load conversations:', e);
    }
  }

  async onSearchInput(): Promise<void> {
    const q = this.searchQuery.trim();
    if (!q) {
      this.searchResults = [];
      return;
    }

    this.isSearching = true;
    try {
      this.searchResults = await this.authService.searchUsers(q);
    } catch (e) {
      this.searchResults = [];
    } finally {
      this.isSearching = false;
    }
  }

  clearSearch(): void {
    this.searchQuery = '';
    this.searchResults = [];
  }

  /**
   * Start or open a conversation with selected user
   */
  async selectUserToChat(user: User): Promise<void> {
    this.clearSearch();

    // Deterministic conversation ID for two users: user1Id___user2Id (alphabetical sort)
    const convId = [this.currentUser.id, user.id].sort().join('___');

    let conv = this.conversations.find((c) => c.conversationId === convId);
    if (!conv) {
      conv = {
        conversationId: convId,
        partner: user,
        lastMessage: {
          text: 'Start a conversation',
          senderId: '',
          sentAt: Date.now()
        },
        unreadCount: 0
      };
      this.conversations.unshift(conv);
    }

    await this.openConversation(conv);
  }

  async openConversation(conv: Conversation): Promise<void> {
    this.activeConversation = conv;
    this.activePartner = conv.partner;
    this.isPartnerOnline = Boolean(conv.partner.isOnline);
    this.partnerLastSeen = conv.partner.lastSeen || null;
    conv.unreadCount = 0;

    // Switch view to chat on mobile
    this.mobileView = 'chat';

    // Join conversation socket room
    const res = await this.socketService.joinConversation(conv.conversationId, conv.partner.id);
    if (res && res.messages) {
      this.messages = res.messages;
      this.isPartnerOnline = res.partnerOnline !== undefined ? res.partnerOnline : this.isPartnerOnline;
    } else {
      // Fallback: fetch via REST
      this.messages = await this.authService.getConversationMessages(conv.conversationId);
    }

    this.scrollToBottom();
  }

  backToSidebar(): void {
    this.mobileView = 'sidebar';
  }

  private updateConversationLastMessage(
    conversationId: string,
    text: string,
    senderId: string,
    sentAt: number
  ): void {
    const conv = this.conversations.find((c) => c.conversationId === conversationId);
    if (conv) {
      conv.lastMessage = {
        text,
        senderId,
        sentAt
      };
      if (this.activeConversation?.conversationId !== conversationId && senderId !== this.currentUser.id) {
        conv.unreadCount += 1;
      }
      // Move to top of conversations list
      this.conversations = [conv, ...this.conversations.filter((c) => c.conversationId !== conversationId)];
    } else {
      this.loadConversations();
    }
  }

  // -------------------------------------------------------------
  // Message Sending & Input Handlers
  // -------------------------------------------------------------
  onMessageInput(): void {
    if (!this.activeConversation) return;

    if (!this.isTyping) {
      this.isTyping = true;
      this.socketService.sendTyping(this.activeConversation.conversationId);
    }

    if (this.typingTimeout) clearTimeout(this.typingTimeout);
    this.typingTimeout = setTimeout(() => {
      this.isTyping = false;
      if (this.activeConversation) {
        this.socketService.sendStopTyping(this.activeConversation.conversationId);
      }
    }, 2500);
  }

  async sendMessage(): Promise<void> {
    const text = this.inputMessage.trim();
    if (!text || !this.activeConversation || !this.activePartner) return;

    // Editing an existing message
    if (this.editingMessage) {
      const msgId = this.editingMessage.id;
      this.editingMessage.text = text;
      this.editingMessage.isEdited = true;
      this.editingMessage.editedAt = Date.now();

      await this.socketService.editChatMessage({
        id: msgId,
        conversationId: this.activeConversation.conversationId,
        newText: text
      });

      this.cancelEdit();
      this.inputMessage = '';
      return;
    }

    const convId = this.activeConversation.conversationId;
    const sentAt = Date.now();
    const id = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const replyToData = this.replyingTo
      ? {
          id: this.replyingTo.id,
          senderId: this.replyingTo.senderId,
          senderName: this.replyingTo.senderName || (this.replyingTo.senderId === this.currentUser.id ? this.currentUser.name : this.activePartner.name),
          text: this.replyingTo.text || 'Attachment'
        }
      : undefined;

    const newMsg: DisplayMessage = {
      id,
      conversationId: convId,
      senderId: this.currentUser.id,
      senderEmail: this.currentUser.email,
      senderName: this.currentUser.name,
      sentAt,
      text,
      replyTo: replyToData,
      seen: false
    };

    this.messages.push(newMsg);
    this.inputMessage = '';
    this.cancelReply();
    this.scrollToBottom();

    // Update conversation sidebar preview
    this.updateConversationLastMessage(convId, text, this.currentUser.id, sentAt);

    // Send via socket
    await this.socketService.sendChatMessage({
      conversationId: convId,
      receiverId: this.activePartner.id,
      text,
      replyTo: replyToData,
      id,
      sentAt
    });
  }

  onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.sendMessage();
    }
  }

  // -------------------------------------------------------------
  // Reply & Edit Message
  // -------------------------------------------------------------
  setReplyTo(msg: DisplayMessage): void {
    this.replyingTo = msg;
    this.editingMessage = null;
    this.focusInput();
  }

  cancelReply(): void {
    this.replyingTo = null;
  }

  startEdit(msg: DisplayMessage): void {
    if (msg.senderId !== this.currentUser.id) return;
    this.editingMessage = msg;
    this.replyingTo = null;
    this.inputMessage = msg.text || '';
    this.focusInput();
  }

  cancelEdit(): void {
    this.editingMessage = null;
    this.inputMessage = '';
  }

  // -------------------------------------------------------------
  // Multi-Select & Delete Messages
  // -------------------------------------------------------------
  toggleMessageSelection(msgId: string, event?: Event): void {
    if (event) event.stopPropagation();
    if (this.selectedMessageIds.has(msgId)) {
      this.selectedMessageIds.delete(msgId);
      if (this.selectedMessageIds.size === 0) {
        this.isSelectionMode = false;
      }
    } else {
      this.selectedMessageIds.add(msgId);
      this.isSelectionMode = true;
    }
  }

  isMessageSelected(msgId: string): boolean {
    return this.selectedMessageIds.has(msgId);
  }

  selectAllMessages(): void {
    this.selectedMessageIds = new Set(this.messages.map((m) => m.id));
  }

  cancelSelection(): void {
    this.isSelectionMode = false;
    this.selectedMessageIds.clear();
  }

  async deleteSelectedMessages(): Promise<void> {
    if (this.selectedMessageIds.size === 0 || !this.activeConversation) return;

    const idsToDelete = Array.from(this.selectedMessageIds);
    this.messages = this.messages.filter((m) => !this.selectedMessageIds.has(m.id));
    this.cancelSelection();

    await this.socketService.deleteMessages(this.activeConversation.conversationId, idsToDelete);
  }

  async confirmDeleteSingleMessage(msg: DisplayMessage, event?: Event): Promise<void> {
    if (event) event.stopPropagation();
    if (!this.activeConversation) return;

    this.messages = this.messages.filter((m) => m.id !== msg.id);
    await this.socketService.deleteMessages(this.activeConversation.conversationId, [msg.id]);
  }

  // -------------------------------------------------------------
  // Attachments & Original Quality Image Sending
  // -------------------------------------------------------------
  triggerFileInput(): void {
    this.fileInput.nativeElement.click();
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      this.handleFileSelection(file);
    }
  }

  handleFileSelection(file: File): void {
    if (file.size > MAX_FILE_SIZE) {
      this.showWarning(`File is too large (${this.formatBytes(file.size)}). Max allowed is 25 MB.`);
      return;
    }

    this.stagedFile = file;
    this.stagedFileIsImage = file.type.startsWith('image/');
    this.stagedFileName = file.name;
    this.stagedFileMetaText = `${this.formatBytes(file.size)} • ${file.type || 'File'}`;
    this.stagedFileIcon = this.getFileEmoji(file.type, file.name);
    this.attachmentModalError = '';

    if (this.stagedFileIsImage) {
      this.stagedFilePreviewUrl = URL.createObjectURL(file);
    } else {
      this.stagedFilePreviewUrl = null;
    }

    this.showPreviewModal = true;
  }

  closePreviewModal(): void {
    this.showPreviewModal = false;
    if (this.stagedFilePreviewUrl) {
      URL.revokeObjectURL(this.stagedFilePreviewUrl);
      this.stagedFilePreviewUrl = null;
    }
    this.stagedFile = null;
    this.isSendingAttachment = false;
  }

  /**
   * Send uncompressed original image/file
   */
  async sendStagedAttachment(caption: string = ''): Promise<void> {
    const file = this.stagedFile;
    if (!file || !this.activeConversation || !this.activePartner) return;

    this.isSendingAttachment = true;
    const convId = this.activeConversation.conversationId;
    const trimmedCaption = (caption || '').trim();
    const fileName = file.name;
    const fileType = file.type || 'application/octet-stream';
    const fileSize = file.size;
    const isImage = this.stagedFileIsImage || file.type.startsWith('image/');
    const sentAt = Date.now();
    const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      // 100% Original Lossless Data URL
      const dataUrl = await this.readImageAsDataUrl(file);
      this.closePreviewModal();

      const newMsg: DisplayMessage = {
        id,
        conversationId: convId,
        senderId: this.currentUser.id,
        senderEmail: this.currentUser.email,
        senderName: this.currentUser.name,
        sentAt,
        text: trimmedCaption || undefined,
        isAttachment: true,
        attachment: {
          meta: {
            id,
            fileName,
            fileType,
            fileSize,
            totalChunks: 1,
            isImage,
            senderId: this.currentUser.id,
            sentAt,
            caption: trimmedCaption
          },
          progress: 100,
          statusText: 'Sent',
          isComplete: true,
          blobUrl: dataUrl
        }
      };

      this.messages.push(newMsg);
      this.scrollToBottom();
      this.updateConversationLastMessage(convId, isImage ? '📷 Photo' : '📎 ' + fileName, this.currentUser.id, sentAt);

      await this.socketService.sendImageMessage({
        conversationId: convId,
        receiverId: this.activePartner.id,
        fileName,
        fileType,
        fileSize,
        data: dataUrl,
        caption: trimmedCaption,
        id,
        sentAt
      });
    } catch (err: any) {
      console.error('Attachment send error:', err);
      this.showWarning('Failed to send attachment: ' + (err.message || err));
    } finally {
      this.isSendingAttachment = false;
    }
  }

  private readImageAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  }

  // -------------------------------------------------------------
  // WebRTC Audio / Video Calling
  // -------------------------------------------------------------
  startCall(callType: 'audio' | 'video'): void {
    if (!this.activePartner || !this.activeConversation) return;

    if (!this.isPartnerOnline) {
      this.showWarning(`${this.activePartner.name} is currently offline.`);
      return;
    }

    this.webrtcService.startCall(
      this.activePartner.id,
      this.activePartner.name,
      this.activeConversation.conversationId,
      callType === 'video'
    );
  }

  // -------------------------------------------------------------
  // Lightbox & File Saving
  // -------------------------------------------------------------
  openLightbox(blobUrl: string, title: string): void {
    this.lightboxUrl = blobUrl;
    this.lightboxTitle = title;
    this.showLightbox = true;
  }

  closeLightbox(): void {
    this.showLightbox = false;
    this.lightboxUrl = '';
    this.lightboxTitle = '';
  }

  downloadBlob(blobUrl?: string, fileName?: string): void {
    if (!blobUrl) return;
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName || 'attachment';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
    }, 100);
  }

  // -------------------------------------------------------------
  // Menu Actions
  // -------------------------------------------------------------
  toggleMenu(event: MouseEvent): void {
    event.stopPropagation();
    this.isMenuOpen = !this.isMenuOpen;
  }

  closeMenu(): void {
    this.isMenuOpen = false;
  }

  onMenuSelectMessages(): void {
    this.isSelectionMode = !this.isSelectionMode;
    if (!this.isSelectionMode) {
      this.selectedMessageIds.clear();
    }
    this.closeMenu();
  }

  onMenuToggleSound(): void {
    this.closeMenu();
    this.isSoundEnabled = !this.isSoundEnabled;
    this.audioService.setSoundEnabled(this.isSoundEnabled);
    try {
      localStorage.setItem('qc_sound_enabled', this.isSoundEnabled ? 'true' : 'false');
    } catch {}

    // Persist permanently in database
    this.socketService.updateUserSettings({ soundEnabled: this.isSoundEnabled });

    this.snackBar.open(
      this.isSoundEnabled ? '🔔 Notification sound turned ON (Saved in DB)' : '🔕 Notification sound MUTED (Saved in DB)',
      'OK',
      { duration: 2500, verticalPosition: 'top', horizontalPosition: 'center' }
    );
  }

  async onMenuToggleNotifications(): Promise<void> {
    this.closeMenu();
    if (!this.isNotificationsEnabled) {
      if (typeof window !== 'undefined' && 'Notification' in window) {
        if (Notification.permission === 'default') {
          const perm = await Notification.requestPermission();
          if (perm !== 'granted') {
            this.snackBar.open('⚠️ Browser notification permission denied', 'OK', {
              duration: 3000,
              verticalPosition: 'top',
              horizontalPosition: 'center'
            });
            return;
          }
        } else if (Notification.permission === 'denied') {
          this.snackBar.open('⚠️ Notifications blocked in browser settings', 'OK', {
            duration: 3000,
            verticalPosition: 'top',
            horizontalPosition: 'center'
          });
          return;
        }
      }
    }

    this.isNotificationsEnabled = !this.isNotificationsEnabled;
    try {
      localStorage.setItem('qc_notifications_enabled', this.isNotificationsEnabled ? 'true' : 'false');
    } catch {}

    // Persist permanently in database
    this.socketService.updateUserSettings({ notificationsEnabled: this.isNotificationsEnabled });

    this.snackBar.open(
      this.isNotificationsEnabled ? '🔔 Notifications turned ON (Saved in DB)' : '🔕 Notifications MUTED (Saved in DB)',
      'OK',
      { duration: 2500, verticalPosition: 'top', horizontalPosition: 'center' }
    );
  }

  onMenuClearChat(): void {
    this.closeMenu();
    if (!this.activeConversation) return;

    const snackRef = this.snackBar.open(
      '⚠️ Permanently delete all chat history in this conversation?',
      'CLEAR ALL',
      {
        duration: 6000,
        verticalPosition: 'top',
        horizontalPosition: 'center',
        panelClass: ['warning-snackbar', 'danger-snackbar']
      }
    );

    snackRef.onAction().subscribe(async () => {
      if (!this.activeConversation) return;
      const res = await this.socketService.clearChat(this.activeConversation.conversationId);
      if (res?.ok) {
        this.messages = [];
        this.cancelSelection();
        this.snackBar.open('Chat history has been cleared permanently.', 'OK', {
          duration: 3000,
          verticalPosition: 'top',
          horizontalPosition: 'center'
        });
      }
    });
  }

  onSignOut(): void {
    this.authService.logout();
    this.logout.emit();
  }

  // -------------------------------------------------------------
  // Swipe to reply (Mobile touch handlers)
  // -------------------------------------------------------------
  onTouchStart(event: TouchEvent, msg: DisplayMessage): void {
    if (this.isSelectionMode) return;
    this.activeSwipeMsgId = msg.id;
    this.swipeStartX = event.touches[0].clientX;
    this.swipeOffset = 0;
  }

  onTouchMove(event: TouchEvent, msg: DisplayMessage): void {
    if (this.isSelectionMode || this.activeSwipeMsgId !== msg.id) return;
    const diff = event.touches[0].clientX - this.swipeStartX;
    if (diff > 0 && diff < 80) {
      this.swipeOffset = diff;
    }
  }

  onTouchEnd(event: TouchEvent, msg: DisplayMessage): void {
    if (this.swipeOffset > 45) {
      this.setReplyTo(msg);
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(25);
      }
    }
    this.activeSwipeMsgId = null;
    this.swipeOffset = 0;
  }

  // -------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------
  private scrollToBottom(): void {
    setTimeout(() => {
      if (this.messagesContainer?.nativeElement) {
        this.messagesContainer.nativeElement.scrollTop =
          this.messagesContainer.nativeElement.scrollHeight;
      }
    }, 50);
  }

  private focusInput(): void {
    setTimeout(() => {
      this.messageInputField?.nativeElement?.focus();
    }, 100);
  }

  showWarning(msg: string): void {
    this.snackBar.open(msg, 'Close', { duration: 3000 });
  }

  formatTime(sentAt: number): string {
    const d = new Date(sentAt);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  formatLastSeen(lastSeen?: number | null): string {
    if (!lastSeen) return 'Offline';
    const diff = Date.now() - lastSeen;
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    return new Date(lastSeen).toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  formatBytes(bytes: number): string {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  getFileEmoji(type?: string, name?: string): string {
    const ext = name?.split('.').pop()?.toLowerCase() || '';
    if (['pdf'].includes(ext)) return '📕';
    if (['doc', 'docx'].includes(ext)) return '📘';
    if (['xls', 'xlsx'].includes(ext)) return '📗';
    if (['zip', 'rar', '7z'].includes(ext)) return '🗜️';
    if (['mp3', 'wav'].includes(ext)) return '🎵';
    if (['mp4', 'mov'].includes(ext)) return '🎥';
    return '📄';
  }

  // -------------------------------------------------------------
  // About / My Profile & Settings Methods
  // -------------------------------------------------------------
  openAboutModal(): void {
    this.editName = this.currentUser.name || '';
    this.editEmail = this.currentUser.email || '';
    this.editCurrentPassword = '';
    this.editNewPassword = '';
    this.editConfirmPassword = '';
    this.profileFeedback = { type: '', text: '' };
    this.aboutTab = 'profile';
    this.showAboutModal = true;
  }

  closeAboutModal(): void {
    this.showAboutModal = false;
    this.profileFeedback = { type: '', text: '' };
  }

  async onAvatarFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];

    if (!file.type.startsWith('image/')) {
      this.profileFeedback = { type: 'error', text: 'Please select an image file (PNG, JPEG, WebP, GIF).' };
      return;
    }

    // Support up to 25 MB high quality original files
    if (file.size > 25 * 1024 * 1024) {
      this.profileFeedback = { type: 'error', text: 'Image file size must be under 25 MB.' };
      return;
    }

    this.isUpdatingProfile = true;
    this.profileFeedback = { type: '', text: '' };

    try {
      // 100% Original Lossless Quality DataURL
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = (e) => reject(e);
        reader.readAsDataURL(file);
      });

      const res = await this.authService.updateProfile(this.editName || this.currentUser.name, dataUrl);
      if (res.ok && res.user) {
        this.currentUser.avatar = res.user.avatar;
        if (res.user.name) this.currentUser.name = res.user.name;
        this.socketService.sendProfileUpdated(this.currentUser.name, this.currentUser.avatar);
        this.profileFeedback = { type: 'success', text: 'Profile picture updated in original quality!' };
        this.snackBar.open('Profile picture updated successfully! 📷', 'Close', { duration: 3500 });
      } else {
        this.profileFeedback = { type: 'error', text: res.error || 'Failed to update profile picture.' };
      }
    } catch (err: any) {
      this.profileFeedback = { type: 'error', text: err?.message || 'Error processing photo.' };
    } finally {
      this.isUpdatingProfile = false;
      input.value = '';
    }
  }

  async removeAvatar(): Promise<void> {
    if (!this.currentUser.avatar) return;
    this.isUpdatingProfile = true;
    this.profileFeedback = { type: '', text: '' };

    try {
      const res = await this.authService.updateProfile(this.editName || this.currentUser.name, null);
      if (res.ok) {
        this.currentUser.avatar = null;
        this.socketService.sendProfileUpdated(this.currentUser.name, null);
        this.profileFeedback = { type: 'success', text: 'Profile picture removed.' };
        this.snackBar.open('Profile picture removed.', 'Close', { duration: 3000 });
      } else {
        this.profileFeedback = { type: 'error', text: res.error || 'Failed to remove picture.' };
      }
    } catch (err: any) {
      this.profileFeedback = { type: 'error', text: err?.message || 'Error removing picture.' };
    } finally {
      this.isUpdatingProfile = false;
    }
  }

  async saveProfileName(): Promise<void> {
    const trimmed = (this.editName || '').trim();
    if (!trimmed) {
      this.profileFeedback = { type: 'error', text: 'Display name cannot be empty.' };
      return;
    }
    this.isUpdatingProfile = true;
    this.profileFeedback = { type: '', text: '' };

    try {
      const res = await this.authService.updateProfile(trimmed, this.currentUser.avatar);
      if (res.ok && res.user) {
        this.currentUser.name = res.user.name;
        this.socketService.sendProfileUpdated(this.currentUser.name, this.currentUser.avatar);
        this.profileFeedback = { type: 'success', text: 'Display name updated successfully!' };
        this.snackBar.open('Display name updated!', 'Close', { duration: 3000 });
      } else {
        this.profileFeedback = { type: 'error', text: res.error || 'Failed to update name.' };
      }
    } catch (err: any) {
      this.profileFeedback = { type: 'error', text: err?.message || 'Error saving name.' };
    } finally {
      this.isUpdatingProfile = false;
    }
  }

  async saveProfileEmail(): Promise<void> {
    const trimmed = (this.editEmail || '').trim().toLowerCase();
    if (!trimmed || !trimmed.includes('@')) {
      this.profileFeedback = { type: 'error', text: 'Please enter a valid email address.' };
      return;
    }
    if (trimmed === this.currentUser.email.toLowerCase()) {
      this.profileFeedback = { type: 'error', text: 'New email must be different from current email.' };
      return;
    }
    this.isUpdatingProfile = true;
    this.profileFeedback = { type: '', text: '' };

    try {
      const res = await this.authService.updateEmail(trimmed);
      if (res.ok && res.user) {
        this.currentUser.email = res.user.email;
        this.profileFeedback = { type: 'success', text: 'Email updated successfully!' };
        this.snackBar.open('Email address updated!', 'Close', { duration: 3000 });
      } else {
        this.profileFeedback = { type: 'error', text: res.error || 'Failed to update email.' };
      }
    } catch (err: any) {
      this.profileFeedback = { type: 'error', text: err?.message || 'Error updating email.' };
    } finally {
      this.isUpdatingProfile = false;
    }
  }

  async saveProfilePassword(): Promise<void> {
    if (!this.editCurrentPassword) {
      this.profileFeedback = { type: 'error', text: 'Please enter your current password.' };
      return;
    }
    if (!this.editNewPassword || this.editNewPassword.length < 6) {
      this.profileFeedback = { type: 'error', text: 'New password must be at least 6 characters.' };
      return;
    }
    if (this.editNewPassword !== this.editConfirmPassword) {
      this.profileFeedback = { type: 'error', text: 'New passwords do not match.' };
      return;
    }
    this.isUpdatingProfile = true;
    this.profileFeedback = { type: '', text: '' };

    try {
      const res = await this.authService.updatePassword(this.editCurrentPassword, this.editNewPassword);
      if (res.ok) {
        this.editCurrentPassword = '';
        this.editNewPassword = '';
        this.editConfirmPassword = '';
        this.profileFeedback = { type: 'success', text: 'Password changed successfully! 🔐' };
        this.snackBar.open('Password changed successfully!', 'Close', { duration: 3500 });
      } else {
        this.profileFeedback = { type: 'error', text: res.error || 'Failed to update password.' };
      }
    } catch (err: any) {
      this.profileFeedback = { type: 'error', text: err?.message || 'Error updating password.' };
    } finally {
      this.isUpdatingProfile = false;
    }
  }

  viewPartnerProfilePic(partner?: User | null, event?: Event): void {
    if (event) event.stopPropagation();
    const targetUser = partner || this.activePartner;
    if (!targetUser) return;

    if (targetUser.avatar) {
      this.openLightbox(targetUser.avatar, `${targetUser.name} - Profile Photo`);
    } else {
      this.snackBar.open(`${targetUser.name} has not set a profile photo yet.`, 'Close', { duration: 3000 });
    }
  }

  viewOwnProfilePic(event?: Event): void {
    if (event) event.stopPropagation();
    if (this.currentUser.avatar) {
      this.openLightbox(this.currentUser.avatar, `${this.currentUser.name} (You) - Profile Photo`);
    } else {
      this.openAboutModal();
    }
  }
}
