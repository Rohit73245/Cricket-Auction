import {
  getProtectedTokenRoute,
} from './verification-url-boundary.policy';

import {
  Injectable,
  inject,
} from '@angular/core';

import {
  Router,
  UrlTree,
  type NavigationBehaviorOptions,
  type NavigationExtras,
} from '@angular/router';

import {
  VerificationUrlSerializer,
} from './verification-url-serializer';

/**
 * Sanitize imperative navigation inputs before Angular
 * retains them in its navigation state.
 *
 * Initial document credential capture remains exclusively
 * the responsibility of the verification bootstrap.
 */
@Injectable()
export class VerificationRouter extends Router {
  readonly #verificationSerializer = inject(
    VerificationUrlSerializer,
  );

  override navigateByUrl(
    url: string | UrlTree,
    extras: NavigationBehaviorOptions = {
      skipLocationChange: false,
    },
  ): Promise<boolean> {
    const serializer = this.#verificationSerializer;

    const safeUrl =
      typeof url === 'string'
        ? this.parseUrl(url)
        : serializer.sanitizeTree(url);

    const browserUrl = extras.browserUrl;

    const safeExtras: NavigationExtras = {
      ...extras,
      ...(browserUrl === undefined
        ? {}
        : {
            browserUrl:
              typeof browserUrl === 'string'
                ? serializer.serialize(
                    this.parseUrl(browserUrl),
                  )
                : serializer.sanitizeTree(browserUrl),
          }),
    };

    // Router.navigate forwards URL-creation options
    // alongside navigation behavior options.
    // Do not retain those URL inputs for verification.
    if (
      getProtectedTokenRoute(
        serializer.serialize(safeUrl),
      ) !== null ||
      (
        safeExtras.browserUrl !== undefined &&
        getProtectedTokenRoute(
          typeof safeExtras.browserUrl === 'string'
            ? safeExtras.browserUrl
            : serializer.serialize(safeExtras.browserUrl),
        ) !== null
      )
    ) {
      delete safeExtras.fragment;
      delete safeExtras.queryParams;
      delete safeExtras.preserveFragment;
      delete safeExtras.queryParamsHandling;
    }

    return super.navigateByUrl(
      safeUrl,
      safeExtras,
    );
  }
}
