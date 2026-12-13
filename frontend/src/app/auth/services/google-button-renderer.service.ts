import { Injectable } from '@angular/core';

import type {
  GoogleIdentityApi,
} from './google-sdk-loader.service';

export type GoogleButtonTheme = 'light' | 'dark';

@Injectable({ providedIn: 'root' })
export class GoogleButtonRendererService {
  render(
    api: GoogleIdentityApi,
    parent: HTMLElement,
    theme: GoogleButtonTheme,
    availableWidth: number,
  ): boolean {
    parent.replaceChildren();

    if (
      !parent.isConnected ||
      !Number.isFinite(availableWidth) ||
      availableWidth <= 0 ||
      (theme !== 'light' && theme !== 'dark')
    ) {
      return false;
    }

    const width = Math.min(
      400,
      Math.floor(availableWidth),
    );

    if (width < 1) {
      return false;
    }

    try {
      api.renderButton(parent, {
        type: 'standard',
        theme: theme === 'dark'
          ? 'filled_black'
          : 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'rectangular',
        width,
      });

      return true;
    } catch {
      parent.replaceChildren();
      return false;
    }
  }

  clear(parent: HTMLElement): void {
    parent.replaceChildren();
  }
}
