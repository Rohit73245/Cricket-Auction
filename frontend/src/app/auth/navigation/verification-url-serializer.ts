import {
  getProtectedTokenRoute,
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

import type {
  OneTimeTokenRoute,
} from '../validation/one-time-token-capture.policy';

@Injectable()
export class VerificationUrlSerializer
  extends DefaultUrlSerializer {

  readonly #handoff = inject(
    VERIFICATION_TOKEN_HANDOFF,
  );

  override parse(url: string): UrlTree {
    // Reject noncanonical verification URL suffixes
    // before Angular attempts to decode them.
    const route = getProtectedTokenRoute(url);

    if (route !== null && url !== route) {
      this.#handoff.discard();

      return super.parse(route);
    }

    const tree = super.parse(url);

    // Also handle successfully parsed encoded paths.
    return this.sanitizeTree(tree);
  }

  override serialize(tree: UrlTree): string {
    const route = this.unsafeTokenTreeRoute(tree);

    if (route !== null) {
      this.#handoff.discard();

      return route;
    }

    return super.serialize(tree);
  }

  sanitizeTree(tree: UrlTree): UrlTree {
    const route = this.unsafeTokenTreeRoute(tree);

    if (route !== null) {
      this.#handoff.discard();

      return super.parse(route);
    }

    return tree;
  }

  private unsafeTokenTreeRoute(
    tree: UrlTree,
  ): OneTimeTokenRoute | null {
    const primary = tree.root.children['primary'];

    if (primary === undefined) {
      return null;
    }

    const segments = primary.segments;

    if (
      segments.length < 2 ||
      segments[0].path !== 'auth'
    ) {
      return null;
    }

    const route = getProtectedTokenRoute(
      '/' + segments[0].path + '/' + segments[1].path,
    );

    if (route === null) {
      return null;
    }

    const unsafe = (
      segments.length !== 2 ||
      tree.fragment !== null ||
      Object.keys(tree.queryParams).length > 0 ||
      segments.some(
        segment =>
          Object.keys(segment.parameters).length > 0,
      ) ||
      Object.keys(primary.children).length > 0 ||
      Object.keys(tree.root.children).length !== 1
    );

    return unsafe ? route : null;
  }
}
