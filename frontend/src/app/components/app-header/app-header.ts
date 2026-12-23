import { Component, inject, Injector, signal } from '@angular/core';
import { AuthStateService } from '../../auth/state/auth-state.service';
import { AuthLogoutService } from '../../auth/services/auth-logout.service';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { ThemeToggle } from '../theme-toggle/theme-toggle';

@Component({
  selector: 'app-header',
  imports: [RouterLink, RouterLinkActive, ThemeToggle],
  templateUrl: './app-header.html',
  styleUrl: './app-header.css',
})
export class AppHeader {
  readonly authState = inject(AuthStateService);

  private readonly injector = inject(Injector);

  readonly logoutPending = signal(false);
  readonly logoutError = signal('');

  async logout(): Promise<void> {
    if (this.logoutPending() || !this.authState.isAuthenticated()) {
      return;
    }

    this.logoutPending.set(true);
    this.logoutError.set('');

    try {
      const result = await this.injector.get(AuthLogoutService).logout();

      switch (result.kind) {
        case 'LOGGED_OUT':
        case 'ALREADY_ANONYMOUS':
          break;

        case 'SUPERSEDED':
          this.logoutError.set('Account state changed. Check your account before trying again.');
          break;

        case 'BUSY':
        case 'NOT_INITIALIZED':
          this.logoutError.set('Authentication is currently busy. Please try again later.');
          break;

        case 'REVOCATION_UNCONFIRMED':
          this.logoutError.set('Logout could not be confirmed. Follow any recovery instructions.');
          break;
      }
    } catch {
      this.logoutError.set('Logout could not be confirmed. Follow any recovery instructions.');
    } finally {
      this.logoutPending.set(false);
    }
  }
}
