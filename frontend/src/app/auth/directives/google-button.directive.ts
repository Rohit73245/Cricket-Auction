import {
  afterNextRender,
  DestroyRef,
  computed,
  Directive,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';

import {
  ThemeService,
} from '../../services/theme';

import {
  GoogleButtonCoordinatorService,
} from '../services/google-button-coordinator.service';

import type {
  GoogleAuthenticationResult,
} from '../services/google-auth-workflow.service';

@Directive({
  selector: '[appGoogleButton]',
  standalone: true,
  exportAs: "appGoogleButton",
})
export class GoogleButtonDirective {
  private readonly element =
    inject(ElementRef<HTMLElement>);

  private readonly coordinator =
    inject(GoogleButtonCoordinatorService);

  private readonly themeService =
    inject(ThemeService);

  private readonly destroyRef =
    inject(DestroyRef);

  readonly googleButtonEnabled = input(true);

  readonly googleResult =
    output<GoogleAuthenticationResult>();

  readonly googleStatus =
    this.coordinator.status;

  private readonly rendered = signal(false);

  private readonly preparing = signal(false);

  private readonly mountFailed = signal(false);

  readonly retryAvailable = computed(() => {
    if (
      !this.rendered() ||
      !this.googleButtonEnabled() ||
      this.preparing() ||
      this.width() <= 0
    ) {
      return false;
    }

    const status = this.coordinator.status();

    if (
      status === 'NOT_CONFIGURED' ||
      status === 'AUTHENTICATING' ||
      status === 'COMPLETED' ||
      status === 'PREPARING' ||
      status === 'READY'
    ) {
      return false;
    }

    return (
      this.mountFailed() ||
      status === 'EXPIRED' ||
      status === 'UNAVAILABLE'
    );
  });

  private destroyed = false;

  private mounted = false;

  private attempt = 0;

  private observer: ResizeObserver | null = null;

  private readonly width = signal(0);

  constructor() {
    afterNextRender(() => {
      if (this.destroyed) {
        return;
      }

      const parent = this.element.nativeElement;

      this.width.set(parent.clientWidth);

      if (typeof ResizeObserver !== 'undefined') {
        this.observer = new ResizeObserver(() => {
          if (!this.destroyed) {
            this.width.set(parent.clientWidth);
          }
        });

        this.observer.observe(parent);
      }

      this.rendered.set(true);
    });

    effect(() => {
      const rendered = this.rendered();
      const enabled = this.googleButtonEnabled();
      const theme = this.themeService.theme();
      const width = this.width();

      untracked(() => {
        if (this.destroyed || !rendered) {
          return;
        }

        if (!enabled) {
          this.release();
          return;
        }

        if (width <= 0) {
          return;
        }

        if (!this.mounted) {
          void this.prepare();
          return;
        }

        if (this.coordinator.status() === 'READY') {
          this.coordinator.rerender(
            this.element.nativeElement,
            theme,
            width,
          );
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;

      this.observer?.disconnect();

      this.observer = null;

      this.release();
    });
  }

  retry(): void {
    if (this.destroyed || !this.retryAvailable()) {
      return;
    }

    this.release();

    void this.prepare();
  }

  private async prepare(): Promise<void> {
    if (
      this.destroyed ||
      this.mounted ||
      !this.googleButtonEnabled() ||
      this.width() <= 0
    ) {
      return;
    }

    this.mounted = true;

    this.preparing.set(true);

    this.mountFailed.set(false);

    const attempt = ++this.attempt;
    let resultDelivered = false;

    const parent = this.element.nativeElement;

    try {
      const ready = await this.coordinator.mount({
        parent,
        theme: this.themeService.theme(),
        width: this.width(),
        onResult: result => {
          const successfulCompletion =
            this.coordinator.status() === 'COMPLETED' &&
            (
              result.kind === 'AUTHENTICATED' ||
              result.kind === 'REGISTRATION_REQUIRED'
            );

          if (
            !this.destroyed &&
            this.mounted &&
            this.attempt === attempt &&
            !resultDelivered &&
            (
              this.googleButtonEnabled() ||
              successfulCompletion
            )
          ) {
            resultDelivered = true;

            try {
              this.googleResult.emit(result);
            } finally {
              if (
                result.kind === 'REGISTRATION_REQUIRED' &&
                successfulCompletion &&
                !this.destroyed &&
                this.mounted &&
                this.attempt === attempt
              ) {
                this.release();
                this.mountFailed.set(true);
              }
            }
          }
        },
      });

      if (
        this.destroyed ||
        this.attempt !== attempt ||
        !this.googleButtonEnabled()
      ) {
        return;
      }

      if (ready) {
        const rendered = this.coordinator.rerender(
          parent,
          this.themeService.theme(),
          this.width(),
        );

        this.mountFailed.set(!rendered);
      } else {
        this.mountFailed.set(true);
      }
    } catch {
      if (
        !this.destroyed &&
        this.attempt === attempt
      ) {
        this.coordinator.unmount(parent);

        this.mountFailed.set(true);
      }
    } finally {
      if (
        !this.destroyed &&
        this.attempt === attempt
      ) {
        this.preparing.set(false);
      }
    }
  }

  private release(): void {
    ++this.attempt;

    this.preparing.set(false);

    this.mountFailed.set(false);

    if (!this.mounted) {
      return;
    }

    this.mounted = false;

    this.coordinator.unmount(
      this.element.nativeElement,
    );
  }
}
