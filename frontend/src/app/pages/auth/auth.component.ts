import { Component, EventEmitter, OnInit, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService } from '../../services/auth.service';
import { User } from '../../models/chat.models';

export type AuthMode = 'signin' | 'signup' | 'otp' | 'forgot' | 'reset-password';

@Component({
  selector: 'app-auth',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './auth.component.html',
  styleUrls: ['./auth.component.css']
})
export class AuthComponent implements OnInit {
  @Output() authenticated = new EventEmitter<User>();

  mode: AuthMode = 'signin';

  // Sign In form
  signInEmail = '';
  signInPassword = '';

  // Sign Up form
  signUpName = '';
  signUpEmail = '';
  signUpPassword = '';

  // OTP Verification
  otpCode = '';
  otpTargetEmail = '';
  devOtpCode = '';

  // Forgot / Reset Password form
  forgotEmail = '';
  resetOtpCode = '';
  resetNewPassword = '';

  // States
  isLoading = false;
  errorMessage = '';
  successMessage = '';

  // Resend Countdown
  resendCountdown = 0;
  private resendTimer: any = null;

  constructor(
    private authService: AuthService,
    private snackBar: MatSnackBar
  ) {}

  ngOnInit(): void {
    // Check if session already exists
    const existingUser = this.authService.currentUser;
    if (existingUser && this.authService.token) {
      this.authenticated.emit(existingUser);
    }
  }

  setMode(mode: AuthMode): void {
    this.mode = mode;
    this.errorMessage = '';
    this.successMessage = '';
  }

  /**
   * Handle Sign In Submission
   */
  async onSignInSubmit(): Promise<void> {
    const email = this.signInEmail.trim();
    const pass = this.signInPassword.trim();

    if (!email || !pass) {
      this.errorMessage = 'Please enter both your email and password.';
      return;
    }

    this.isLoading = true;
    this.errorMessage = '';

    try {
      const res = await this.authService.login(email, pass);
      if (res.ok && res.user) {
        this.snackBar.open(`Welcome back, ${res.user.name || res.user.email}! 👋`, 'Close', { duration: 3000 });
        this.authenticated.emit(res.user);
      } else {
        this.errorMessage = res.error || 'Failed to sign in. Please check your credentials.';
      }
    } catch (err: any) {
      this.errorMessage = err.error?.error || err.message || 'Server connection error. Please try again.';
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Handle Sign Up (Send OTP via EmailJS)
   */
  async onSignUpSubmit(): Promise<void> {
    const name = this.signUpName.trim();
    const email = this.signUpEmail.trim().toLowerCase();
    const pass = this.signUpPassword.trim();

    if (!name) {
      this.errorMessage = 'Please enter your display name.';
      return;
    }

    if (!email || !email.includes('@') || !email.includes('.')) {
      this.errorMessage = 'Please enter a valid email address.';
      return;
    }

    if (!pass || pass.length < 6) {
      this.errorMessage = 'Password must be at least 6 characters.';
      return;
    }

    this.isLoading = true;
    this.errorMessage = '';

    try {
      const res = await this.authService.sendSignupOtp(email, pass, name);
      if (res.ok) {
        this.otpTargetEmail = email;
        this.devOtpCode = res.devOtp || '';
        this.setMode('otp');
        this.startResendCountdown(60);
        this.snackBar.open('Verification code sent to your email! ✉️', 'OK', { duration: 4000 });
      } else {
        this.errorMessage = res.error || 'Failed to send verification code.';
      }
    } catch (err: any) {
      this.errorMessage = err.error?.error || err.message || 'Error sending verification code.';
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Handle OTP Verification and Account Creation
   */
  async onVerifyOtpSubmit(): Promise<void> {
    const email = this.otpTargetEmail.trim().toLowerCase();
    const otp = this.otpCode.trim();

    if (!otp || otp.length < 6) {
      this.errorMessage = 'Please enter the 6-digit verification code.';
      return;
    }

    this.isLoading = true;
    this.errorMessage = '';

    try {
      const res = await this.authService.verifyOtp(email, otp);
      if (res.ok && res.user) {
        this.snackBar.open('Email verified successfully! Welcome to QuickChat 🎉', 'Great!', { duration: 3500 });
        this.authenticated.emit(res.user);
      } else {
        this.errorMessage = res.error || 'Invalid or expired verification code.';
      }
    } catch (err: any) {
      this.errorMessage = err.error?.error || err.message || 'Verification error. Please try again.';
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Resend OTP code
   */
  async resendOtp(): Promise<void> {
    if (this.resendCountdown > 0 || this.isLoading) return;

    this.isLoading = true;
    this.errorMessage = '';

    try {
      const res = await this.authService.sendSignupOtp(this.otpTargetEmail, this.signUpPassword, this.signUpName);
      if (res.ok) {
        this.devOtpCode = res.devOtp || '';
        this.startResendCountdown(60);
        this.snackBar.open('New verification code sent! ✉️', 'OK', { duration: 3000 });
      } else {
        this.errorMessage = res.error || 'Failed to resend code.';
      }
    } catch (err: any) {
      this.errorMessage = err.error?.error || err.message || 'Error resending code.';
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Request Forgot Password OTP
   */
  async onForgotPasswordSubmit(): Promise<void> {
    const email = this.forgotEmail.trim().toLowerCase();
    if (!email || !email.includes('@') || !email.includes('.')) {
      this.errorMessage = 'Please enter a valid registered email address.';
      return;
    }

    this.isLoading = true;
    this.errorMessage = '';

    try {
      const res = await this.authService.sendForgotPasswordOtp(email);
      if (res.ok) {
        this.otpTargetEmail = email;
        this.devOtpCode = res.devOtp || '';
        this.resetOtpCode = '';
        this.resetNewPassword = '';
        this.setMode('reset-password');
        this.startResendCountdown(60);
        this.snackBar.open('Password reset code sent to your email! ✉️', 'OK', { duration: 4000 });
      } else {
        this.errorMessage = res.error || 'Failed to send reset code.';
      }
    } catch (err: any) {
      this.errorMessage = err.error?.error || err.message || 'Error sending reset code.';
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Verify Reset OTP and Update Password
   */
  async onResetPasswordSubmit(): Promise<void> {
    const email = this.otpTargetEmail.trim().toLowerCase();
    const otp = this.resetOtpCode.trim();
    const newPass = this.resetNewPassword.trim();

    if (!otp || otp.length < 6) {
      this.errorMessage = 'Please enter the 6-digit reset code.';
      return;
    }

    if (!newPass || newPass.length < 6) {
      this.errorMessage = 'New password must be at least 6 characters.';
      return;
    }

    this.isLoading = true;
    this.errorMessage = '';

    try {
      const res = await this.authService.resetPassword(email, otp, newPass);
      if (res.ok && res.user) {
        this.snackBar.open('Password reset successfully! Welcome 🎉', 'Great!', { duration: 3500 });
        this.authenticated.emit(res.user);
      } else {
        this.errorMessage = res.error || 'Invalid or expired reset code.';
      }
    } catch (err: any) {
      this.errorMessage = err.error?.error || err.message || 'Error resetting password.';
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Resend Reset OTP
   */
  async resendResetOtp(): Promise<void> {
    if (this.resendCountdown > 0 || this.isLoading) return;

    this.isLoading = true;
    this.errorMessage = '';

    try {
      const res = await this.authService.sendForgotPasswordOtp(this.otpTargetEmail);
      if (res.ok) {
        this.devOtpCode = res.devOtp || '';
        this.startResendCountdown(60);
        this.snackBar.open('New reset code sent to your email! ✉️', 'OK', { duration: 3000 });
      } else {
        this.errorMessage = res.error || 'Failed to resend code.';
      }
    } catch (err: any) {
      this.errorMessage = err.error?.error || err.message || 'Error resending code.';
    } finally {
      this.isLoading = false;
    }
  }

  fillDevOtp(): void {
    if (this.devOtpCode) {
      if (this.mode === 'reset-password') {
        this.resetOtpCode = this.devOtpCode;
      } else {
        this.otpCode = this.devOtpCode;
      }
    }
  }

  private startResendCountdown(seconds: number): void {
    this.resendCountdown = seconds;
    if (this.resendTimer) clearInterval(this.resendTimer);
    this.resendTimer = setInterval(() => {
      this.resendCountdown--;
      if (this.resendCountdown <= 0) {
        clearInterval(this.resendTimer);
      }
    }, 1000);
  }
}
