import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import {
  ResendVerificationForm,
} from './resend-verification-form';

@Component({
  selector: 'app-resend-verification-page',
  imports: [RouterLink, ResendVerificationForm],
  template: `
    <main class="verification-page">
      <section
        class="verification-card"
        aria-labelledby="verification-title"
      >
        <div class="verification-symbol" aria-hidden="true">
          <svg
            width="32"
            height="32"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="3" y="5" width="18" height="14" rx="2"/>
            <path d="m3 7 9 6 9-6"/>
          </svg>
        </div>

        <h1 id="verification-title">Verify your email</h1>

        <p>
          Enter your email address to request another
          verification email.
        </p>

        <p>
          Check your inbox and spam folder for the
          verification link.
        </p>

        <app-resend-verification-form />

        <a class="verification-action" routerLink="/login">
          Back to login
        </a>
      </section>
    </main>
  `,
  styleUrl: './email-verification.css',
})
export class ResendVerificationPage {}
