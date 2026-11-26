import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';

import { User } from './models/chat.models';
import { AuthService } from './services/auth.service';
import { AuthComponent } from './pages/auth/auth.component';
import { ChatRoomComponent } from './pages/chat-room/chat-room.component';
import { CallModalComponent } from './components/call-modal/call-modal.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    AuthComponent,
    ChatRoomComponent,
    CallModalComponent
  ],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent implements OnInit {
  currentUser: User | null = null;

  constructor(private authService: AuthService) {}

  async ngOnInit(): Promise<void> {
    // Check existing stored session
    this.currentUser = this.authService.currentUser;
    if (this.authService.isLoggedIn) {
      const refreshed = await this.authService.checkSession();
      if (refreshed) {
        this.currentUser = refreshed;
      }
    }
    this.updateBodyClass();
  }

  onAuthenticated(user: User): void {
    this.currentUser = user;
    this.updateBodyClass();
  }

  onLogout(): void {
    this.currentUser = null;
    this.updateBodyClass();
  }

  private updateBodyClass(): void {
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('in-chat-stage', !!this.currentUser);
    }
  }
}
