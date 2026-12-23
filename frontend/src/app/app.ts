import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationEnd,
  Router,
  RouterOutlet,
} from '@angular/router';
import { AppHeader } from './components/app-header/app-header';
import { ThemeService } from './services/theme';
import { AuthHeader } from './components/auth-header/auth-header';
import { AuthenticatedRecoveryPanel } from './auth/components/authenticated-recovery-panel';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, AppHeader, AuthHeader, AuthenticatedRecoveryPanel],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  readonly themeService = inject(ThemeService);

  private readonly router = inject(Router);

  readonly minimalHeader = signal(
    this.isRegistrationRoute(this.router.url),
  );

  constructor() {
    this.router.events
      .pipe(takeUntilDestroyed())
      .subscribe(event => {
        if (event instanceof NavigationEnd) {
          this.minimalHeader.set(
            this.isRegistrationRoute(event.urlAfterRedirects),
          );
        }
      });
  }

  private isRegistrationRoute(url: string): boolean {
    const tree = this.router.parseUrl(url);

    const segments =
      tree.root.children['primary']?.segments ?? [];

    return (
      segments.length === 1 &&
      (segments[0].path === 'register' || segments[0].path === 'login')
    ) || (
      segments.length === 2 &&
      segments[0].path === 'auth' &&
      (
        segments[1].path === 'verify-email' ||
        segments[1].path === 'resend-verification' ||
        segments[1].path === 'forgot-password' ||
        segments[1].path === 'reset-password'
      )
    );
  }
}
