import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { BehaviorSubject, Observable, firstValueFrom } from 'rxjs';
import { User, AuthResponse, Conversation, DisplayMessage } from '../models/chat.models';

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly baseUrl = this.resolveApiUrl();

  private currentUserSubject = new BehaviorSubject<User | null>(this.getStoredUser());
  public currentUser$ = this.currentUserSubject.asObservable();

  private tokenSubject = new BehaviorSubject<string | null>(this.getStoredToken());
  public token$ = this.tokenSubject.asObservable();

  constructor(private http: HttpClient) {}

  public get currentUser(): User | null {
    return this.currentUserSubject.value;
  }

  public get token(): string | null {
    return this.tokenSubject.value;
  }

  public get isLoggedIn(): boolean {
    return !!this.currentUser && !!this.token;
  }

  private resolveApiUrl(): string {
    if (typeof window !== 'undefined') {
      const port = window.location.port;
      // If running on Angular dev server port 4200, point to backend on 3000
      if (port === '4200') {
        return 'http://localhost:3000/api';
      }
      return `${window.location.origin}/api`;
    }
    return 'http://localhost:3000/api';
  }

  private getAuthHeaders(): HttpHeaders {
    const token = this.token;
    return new HttpHeaders({
      'Content-Type': 'application/json',
      Authorization: token ? `Bearer ${token}` : ''
    });
  }

  /**
   * Step 1: Send 6-Digit OTP via Gmail SMTP to verify email
   */
  async sendSignupOtp(email: string, password: string, name?: string): Promise<AuthResponse> {
    const res = await firstValueFrom(
      this.http.post<AuthResponse>(`${this.baseUrl}/auth/send-signup-otp`, {
        email,
        password,
        name
      })
    );
    return res;
  }

  /**
   * Step 2: Verify OTP code and complete signup
   */
  async verifyOtp(email: string, otp: string): Promise<AuthResponse> {
    const res = await firstValueFrom(
      this.http.post<AuthResponse>(`${this.baseUrl}/auth/verify-otp`, {
        email,
        otp
      })
    );
    if (res.ok && res.user && res.token) {
      this.setSession(res.user, res.token);
    }
    return res;
  }

  /**
   * Standard Sign In with Email & Password
   */
  async login(email: string, password: string): Promise<AuthResponse> {
    const res = await firstValueFrom(
      this.http.post<AuthResponse>(`${this.baseUrl}/auth/login`, {
        email,
        password
      })
    );
    if (res.ok && res.user && res.token) {
      this.setSession(res.user, res.token);
    }
    return res;
  }

  /**
   * Request password reset OTP code
   */
  async sendForgotPasswordOtp(email: string): Promise<AuthResponse> {
    const res = await firstValueFrom(
      this.http.post<AuthResponse>(`${this.baseUrl}/auth/forgot-password-otp`, {
        email
      })
    );
    return res;
  }

  /**
   * Reset password with verified OTP code
   */
  async resetPassword(email: string, otp: string, newPassword: string): Promise<AuthResponse> {
    const res = await firstValueFrom(
      this.http.post<AuthResponse>(`${this.baseUrl}/auth/reset-password`, {
        email,
        otp,
        newPassword
      })
    );
    if (res.ok && res.user && res.token) {
      this.setSession(res.user, res.token);
    }
    return res;
  }

  /**
   * Update Profile (Name & original quality Avatar)
   */
  async updateProfile(name?: string, avatar?: string | null): Promise<AuthResponse> {
    const res = await firstValueFrom(
      this.http.put<AuthResponse>(`${this.baseUrl}/users/profile`, { name, avatar }, {
        headers: this.getAuthHeaders()
      })
    );
    if (res.ok && res.user) {
      this.currentUserSubject.next(res.user);
      this.saveStoredUser(res.user);
    }
    return res;
  }

  /**
   * Update Password
   */
  async updatePassword(currentPassword: string, newPassword: string): Promise<AuthResponse> {
    const res = await firstValueFrom(
      this.http.put<AuthResponse>(`${this.baseUrl}/users/password`, { currentPassword, newPassword }, {
        headers: this.getAuthHeaders()
      })
    );
    return res;
  }

  /**
   * Update Email
   */
  async updateEmail(newEmail: string): Promise<AuthResponse> {
    const res = await firstValueFrom(
      this.http.put<AuthResponse>(`${this.baseUrl}/users/email`, { newEmail }, {
        headers: this.getAuthHeaders()
      })
    );
    if (res.ok && res.user && res.token) {
      this.setSession(res.user, res.token);
    }
    return res;
  }

  /**
   * Get user public profile by ID
   */
  async getUserById(id: string): Promise<User | null> {
    try {
      const res = await firstValueFrom(
        this.http.get<{ ok: boolean; user: User }>(`${this.baseUrl}/users/${id}`, {
          headers: this.getAuthHeaders()
        })
      );
      return res.ok && res.user ? res.user : null;
    } catch {
      return null;
    }
  }

  /**
   * Check session on app load
   */
  async checkSession(): Promise<User | null> {
    const token = this.token;
    if (!token) return null;

    try {
      const res = await firstValueFrom(
        this.http.get<{ ok: boolean; user: User }>(`${this.baseUrl}/auth/me`, {
          headers: this.getAuthHeaders()
        })
      );
      if (res.ok && res.user) {
        this.currentUserSubject.next(res.user);
        this.saveStoredUser(res.user);
        return res.user;
      }
    } catch (e) {
      this.logout();
    }
    return null;
  }

  /**
   * Search users by email or name to start a new chat
   */
  async searchUsers(query: string): Promise<User[]> {
    if (!query.trim()) return [];
    try {
      const res = await firstValueFrom(
        this.http.get<{ ok: boolean; users: User[] }>(
          `${this.baseUrl}/users/search?q=${encodeURIComponent(query)}`,
          { headers: this.getAuthHeaders() }
        )
      );
      return res.ok && res.users ? res.users : [];
    } catch (e) {
      console.error('Error searching users:', e);
      return [];
    }
  }

  /**
   * Get user's conversation list
   */
  async getConversations(): Promise<Conversation[]> {
    try {
      const res = await firstValueFrom(
        this.http.get<{ ok: boolean; conversations: Conversation[] }>(
          `${this.baseUrl}/conversations`,
          { headers: this.getAuthHeaders() }
        )
      );
      return res.ok && res.conversations ? res.conversations : [];
    } catch (e) {
      console.error('Error getting conversations:', e);
      return [];
    }
  }

  /**
   * Get message history for a conversation
   */
  async getConversationMessages(conversationId: string): Promise<DisplayMessage[]> {
    try {
      const res = await firstValueFrom(
        this.http.get<{ ok: boolean; messages: DisplayMessage[] }>(
          `${this.baseUrl}/conversations/${encodeURIComponent(conversationId)}/messages`,
          { headers: this.getAuthHeaders() }
        )
      );
      return res.ok && res.messages ? res.messages : [];
    } catch (e) {
      console.error('Error getting conversation messages:', e);
      return [];
    }
  }

  /**
   * Sign Out
   */
  logout(): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('qc_user');
      localStorage.removeItem('qc_token');
    }
    this.currentUserSubject.next(null);
    this.tokenSubject.next(null);
  }

  private setSession(user: User, token: string): void {
    this.saveStoredUser(user);
    this.saveStoredToken(token);
    this.currentUserSubject.next(user);
    this.tokenSubject.next(token);
  }

  private getStoredUser(): User | null {
    if (typeof localStorage !== 'undefined') {
      try {
        const item = localStorage.getItem('qc_user');
        return item ? JSON.parse(item) : null;
      } catch (e) {}
    }
    return null;
  }

  private saveStoredUser(user: User): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('qc_user', JSON.stringify(user));
    }
  }

  private getStoredToken(): string | null {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem('qc_token');
    }
    return null;
  }

  private saveStoredToken(token: string): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('qc_token', token);
    }
  }
}
