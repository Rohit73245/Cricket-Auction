import {
  isVerificationRelatedUrl,
} from './verification-url-boundary.policy';

import {
  Injectable,
  inject,
} from '@angular/core';

import {
  DefaultUrlSerializer,
  UrlTree,
} from '@angular/router';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from './verification-bootstrap';

const VERIFICATION_ROUTE = '/auth/verify-email';

@Injectable()
export class VerificationUrlSerializer
  extends DefaultUrlSerializer {

  readonly #handoff = inject(
    VERIFICATION_TOKEN_HANDOFF,
  );

  override parse(url: string): UrlTree {
    // Reject noncanonical verification URL suffixes
    // before Angular attempts to decode them.
    if (
      url !== VERIFICATION_ROUTE &&
      isVerificationRelatedUrl(url)
    ) {
      this.#handoff.discard();

      return super.parse(VERIFICATION_ROUTE);
    }

    const tree = super.parse(url);

    // Also handle successfully parsed encoded paths.
    if (this.isUnsafeVerificationTree(tree)) {
      this.#handoff.discard();

      return super.parse(VERIFICATION_ROUTE);
    }

    return tree;
  }

  override serialize(tree: UrlTree): string {
    if (this.isUnsafeVerificationTree(tree)) {
      this.#handoff.discard();

      return VERIFICATION_ROUTE;
    }

    return super.serialize(tree);
  }

  sanitizeTree(tree: UrlTree): UrlTree {
    if (this.isUnsafeVerificationTree(tree)) {
      this.#handoff.discard();

      return super.parse(VERIFICATION_ROUTE);
    }

    return tree;
  }

  private isUnsafeVerificationTree(
    tree: UrlTree,
  ): boolean {
    const primary = tree.root.children['primary'];

    if (primary === undefined) {
      return false;
    }

    const segments = primary.segments;

    if (
      segments.length !== 2 ||
      segments[0].path !== 'auth' ||
      segments[1].path !== 'verify-email'
    ) {
      return false;
    }

    return (
      tree.fragment !== null ||
      Object.keys(tree.queryParams).length > 0 ||
      segments.some(
        segment =>
          Object.keys(segment.parameters).length > 0,
      ) ||
      Object.keys(primary.children).length > 0 ||
      Object.keys(tree.root.children).length !== 1
    );
  }
}
