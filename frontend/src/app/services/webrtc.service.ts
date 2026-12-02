import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { BehaviorSubject, Subscription, firstValueFrom } from 'rxjs';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActiveCall } from '../models/chat.models';
import { SocketService } from './socket.service';
import { AuthService } from './auth.service';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.relay.metered.ca:80' }
];

@Injectable({
  providedIn: 'root'
})
export class WebRtcService {
  private peerConnection: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;

  public activeCall$ = new BehaviorSubject<ActiveCall | null>(null);
  public localStream$ = new BehaviorSubject<MediaStream | null>(null);
  public remoteStream$ = new BehaviorSubject<MediaStream | null>(null);

  private callTimer: any = null;
  private disconnectGraceTimer: any = null;
  private pendingOffer: any = null;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private cachedIceServers: RTCIceServer[] | null = null;
  private cachedIceFetchedAt = 0;
  private hasTurnConfigured = false;
  private subs = new Subscription();

  constructor(
    private socketService: SocketService,
    private authService: AuthService,
    private http: HttpClient,
    private snackBar: MatSnackBar
  ) {
    this.initSocketListeners();
  }

  private resolveApiUrl(): string {
    if (typeof window !== 'undefined' && window.location.port === '4200') {
      return 'http://localhost:3000/api';
    }
    return '/api';
  }

  private async getRtcConfiguration(): Promise<RTCConfiguration> {
    const now = Date.now();
    // Refresh cached TURN credentials every 5 minutes
    if (this.cachedIceServers && now - this.cachedIceFetchedAt < 5 * 60 * 1000) {
      return { iceServers: this.cachedIceServers, iceCandidatePoolSize: 4 };
    }

    try {
      const token = this.authService.token;
      const headers = token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : undefined;
      const res: any = await Promise.race([
        firstValueFrom(this.http.get(`${this.resolveApiUrl()}/webrtc/ice-servers`, { headers })),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500))
      ]);

      if (res?.ok && Array.isArray(res.iceServers) && res.iceServers.length > 0) {
        this.cachedIceServers = res.iceServers;
        this.cachedIceFetchedAt = now;
        this.hasTurnConfigured = !!res.hasTurn;
        return { iceServers: this.cachedIceServers!, iceCandidatePoolSize: 4 };
      }
    } catch (err) {
      console.warn('⚠️ Could not fetch TURN servers, falling back to default STUN:', err);
    }

    return { iceServers: DEFAULT_ICE_SERVERS, iceCandidatePoolSize: 4 };
  }

  showWarning(message: string): void {
    this.snackBar.open(message, 'Close', {
      duration: 4500,
      verticalPosition: 'top',
      horizontalPosition: 'center',
      panelClass: ['warning-snackbar']
    });
  }

  private initSocketListeners(): void {
    // 1. Incoming Call
    this.subs.add(
      this.socketService.incomingCall$.subscribe(async (incoming) => {
        const current = this.activeCall$.value;
        if (current && current.status !== 'idle' && current.status !== 'ended') {
          this.socketService.rejectCall(incoming.fromUserId, 'Busy on another call');
          return;
        }

        this.pendingOffer = incoming.offer;
        this.pendingRemoteCandidates = [];

        this.activeCall$.next({
          callId: `call-${Date.now()}`,
          partnerId: incoming.fromUserId,
          partnerName: incoming.fromName || 'User',
          isVideo: incoming.callType === 'video',
          status: 'incoming',
          durationSeconds: 0,
          isMuted: false,
          isVideoEnabled: incoming.callType === 'video'
        });
      })
    );

    // 2. Call Answered (Caller side)
    this.subs.add(
      this.socketService.callAnswered$.subscribe(async ({ answer }) => {
        if (!this.peerConnection) return;
        try {
          await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
          await this.flushPendingCandidates();
          this.setConnectedState();
        } catch (err) {
          console.error('Error setting remote description:', err);
        }
      })
    );

    // 3. ICE Candidate (queued safely until peerConnection & remoteDescription exist!)
    this.subs.add(
      this.socketService.iceCandidate$.subscribe(async ({ candidate }) => {
        if (!candidate) return;
        if (!this.peerConnection || !this.peerConnection.remoteDescription) {
          this.pendingRemoteCandidates.push(candidate);
          return;
        }
        try {
          await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn('Error adding ICE candidate:', err);
        }
      })
    );

    // 4. Call Ended / Rejected
    this.subs.add(
      this.socketService.callEnded$.subscribe(() => {
        this.cleanupCall('ended');
      })
    );

    this.subs.add(
      this.socketService.callRejected$.subscribe(({ reason }) => {
        this.showWarning(reason || 'Call was declined.');
        this.cleanupCall('ended');
      })
    );
  }

  private async flushPendingCandidates(): Promise<void> {
    if (!this.peerConnection || !this.peerConnection.remoteDescription) return;
    while (this.pendingRemoteCandidates.length > 0) {
      const candidate = this.pendingRemoteCandidates.shift();
      if (!candidate) continue;
      try {
        await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.warn('Error flushing queued ICE candidate:', err);
      }
    }
  }

  async startCall(partnerId: string, partnerName: string, conversationId: string, isVideo: boolean): Promise<void> {
    const callId = `call-${Date.now()}`;
    this.pendingRemoteCandidates = [];

    this.activeCall$.next({
      callId,
      partnerId,
      partnerName,
      isVideo,
      status: 'calling',
      durationSeconds: 0,
      isMuted: false,
      isVideoEnabled: isVideo
    });

    try {
      const [_, rtcConfig] = await Promise.all([
        this.acquireUserMedia(isVideo),
        this.getRtcConfiguration()
      ]);

      // Abort if user cancelled while permissions/ICE config were loading
      if (!this.activeCall$.value || this.activeCall$.value.callId !== callId) {
        this.cleanupCall('ended');
        return;
      }

      if (this.localStream) {
        this.localStream.getAudioTracks().forEach((track) => {
          track.enabled = false;
        });
      }

      this.createPeerConnection(partnerId, rtcConfig);

      if (this.localStream) {
        this.localStream.getTracks().forEach((track) => {
          this.peerConnection?.addTrack(track, this.localStream!);
        });
      }

      const offer = await this.peerConnection!.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: isVideo
      });

      await this.peerConnection!.setLocalDescription(offer);

      this.socketService.sendCallOffer({
        receiverId: partnerId,
        conversationId,
        offer,
        callType: isVideo ? 'video' : 'audio'
      });
    } catch (err: any) {
      console.error('Failed to start call:', err);
      this.showWarning('Could not access microphone/camera: ' + (err.message || err));
      this.cleanupCall('ended');
    }
  }

  async acceptCall(incomingOffer?: any): Promise<void> {
    const call = this.activeCall$.value;
    if (!call) return;

    const offerToUse = incomingOffer || this.pendingOffer;
    if (!offerToUse) return;

    try {
      const [_, rtcConfig] = await Promise.all([
        this.acquireUserMedia(call.isVideo),
        this.getRtcConfiguration()
      ]);

      if (!this.activeCall$.value) {
        this.cleanupCall('ended');
        return;
      }

      this.createPeerConnection(call.partnerId, rtcConfig);

      if (this.localStream) {
        this.localStream.getTracks().forEach((track) => {
          this.peerConnection?.addTrack(track, this.localStream!);
        });
      }

      await this.peerConnection!.setRemoteDescription(new RTCSessionDescription(offerToUse));
      await this.flushPendingCandidates();

      const answer = await this.peerConnection!.createAnswer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: call.isVideo
      });
      await this.peerConnection!.setLocalDescription(answer);

      this.socketService.sendCallAnswer({
        receiverId: call.partnerId,
        answer
      });

      this.setConnectedState();
    } catch (err: any) {
      console.error('Failed to accept call:', err);
      this.showWarning('Error accepting call: ' + (err.message || err));
      this.rejectCall();
    }
  }

  rejectCall(): void {
    const call = this.activeCall$.value;
    if (call) {
      this.socketService.rejectCall(call.partnerId);
    }
    this.cleanupCall('ended');
  }

  endCall(): void {
    const call = this.activeCall$.value;
    if (call) {
      this.socketService.endCall(call.partnerId);
    }
    this.cleanupCall('ended');
  }

  toggleAudio(): boolean {
    if (!this.localStream) return false;
    const audioTrack = this.localStream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = !audioTrack.enabled;
      const call = this.activeCall$.value;
      if (call) {
        this.activeCall$.next({ ...call, isMuted: !audioTrack.enabled });
      }
      return audioTrack.enabled;
    }
    return false;
  }

  toggleVideo(): boolean {
    if (!this.localStream) return false;
    const videoTrack = this.localStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.enabled = !videoTrack.enabled;
      const call = this.activeCall$.value;
      if (call) {
        this.activeCall$.next({ ...call, isVideoEnabled: videoTrack.enabled });
      }
      return videoTrack.enabled;
    }
    return false;
  }

  private async acquireUserMedia(video: boolean): Promise<void> {
    this.localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: video ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } : false
    });
    this.localStream$.next(this.localStream);
  }

  private createPeerConnection(partnerId: string, rtcConfig: RTCConfiguration): void {
    this.peerConnection = new RTCPeerConnection(rtcConfig);
    this.remoteStream = new MediaStream();
    this.remoteStream$.next(this.remoteStream);

    this.peerConnection.ontrack = (event) => {
      if (event.streams && event.streams[0]) {
        this.remoteStream = event.streams[0];
      } else {
        if (!this.remoteStream) this.remoteStream = new MediaStream();
        if (!this.remoteStream.getTracks().some((t) => t.id === event.track.id)) {
          this.remoteStream.addTrack(event.track);
        }
      }
      this.remoteStream$.next(new MediaStream(this.remoteStream.getTracks()));
    };

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        this.socketService.sendIceCandidate({
          receiverId: partnerId,
          candidate: event.candidate
        });
      }
    };

    this.peerConnection.onconnectionstatechange = () => {
      const state = this.peerConnection?.connectionState;
      if (state === 'connected') {
        if (this.disconnectGraceTimer) {
          clearTimeout(this.disconnectGraceTimer);
          this.disconnectGraceTimer = null;
        }
        return;
      }

      if (state === 'disconnected') {
        // Give transient network switches / TURN negotiation 6s before closing
        if (!this.disconnectGraceTimer) {
          this.disconnectGraceTimer = setTimeout(() => {
            if (this.peerConnection?.connectionState === 'disconnected') {
              this.cleanupCall('ended');
            }
          }, 6000);
        }
        return;
      }

      if (state === 'failed') {
        if (!this.hasTurnConfigured) {
          this.showWarning('Call failed across different networks. Add Metered TURN keys in server environment variables.');
        } else {
          this.showWarning('Call connection failed due to strict network firewall.');
        }
        this.cleanupCall('ended');
      }
    };
  }

  private setConnectedState(): void {
    const call = this.activeCall$.value;
    if (call) {
      this.activeCall$.next({ ...call, status: 'connected' });
    }

    if (this.localStream) {
      const isMuted = this.activeCall$.value?.isMuted || false;
      this.localStream.getAudioTracks().forEach((track) => {
        track.enabled = !isMuted;
      });
    }

    if (this.callTimer) clearInterval(this.callTimer);
    this.callTimer = setInterval(() => {
      const c = this.activeCall$.value;
      if (c && c.status === 'connected') {
        this.activeCall$.next({ ...c, durationSeconds: c.durationSeconds + 1 });
      }
    }, 1000);
  }

  private cleanupCall(status: 'idle' | 'ended' = 'idle'): void {
    if (this.callTimer) {
      clearInterval(this.callTimer);
      this.callTimer = null;
    }
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }

    this.pendingOffer = null;
    this.pendingRemoteCandidates = [];

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => {
        track.stop();
        track.enabled = false;
      });
      this.localStream = null;
      this.localStream$.next(null);
    }

    if (this.peerConnection) {
      this.peerConnection.ontrack = null;
      this.peerConnection.onicecandidate = null;
      this.peerConnection.onconnectionstatechange = null;
      this.peerConnection.close();
      this.peerConnection = null;
    }

    this.remoteStream = null;
    this.remoteStream$.next(null);

    const call = this.activeCall$.value;
    if (call) {
      this.activeCall$.next({ ...call, status: 'ended' });
      setTimeout(() => {
        this.activeCall$.next(null);
      }, 1000);
    } else {
      this.activeCall$.next(null);
    }
  }

  formatDuration(seconds: number): string {
    const mins = Math.floor(seconds / 60).toString().padStart(2, '0');
    const secs = (seconds % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
  }
}
