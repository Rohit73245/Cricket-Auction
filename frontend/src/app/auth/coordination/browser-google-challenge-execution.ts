import { firstValueFrom } from 'rxjs';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

import {
  parseCoordinatedGoogleChallengeResponse,
  parseCoordinatedGoogleChallengeAcknowledgementResponse,
} from '../models/auth-response.validation';

import {
  parseBrowserCoordinationMetadata,
  type BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  BrowserDurablePreparation,
} from './browser-durable-preparation';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  operationReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

type ChallengeApi = Pick<
  CoordinatedAuthApiService,
  'issueGoogleChallenge' |
  'acknowledgeGoogleChallenge'
>;

export class BrowserGoogleChallengeExecution {
  constructor(
    private readonly preparation: BrowserDurablePreparation,
    private readonly storage: BrowserCoordinationStorage,
    private readonly notification: Readonly<{
      publish(): boolean;
    }>,
    private readonly api: ChallengeApi,
    private readonly now: () => number = Date.now,
  ) {}

  issue() {
    return this.preparation.prepareAndExecute(
      'GOOGLE_CHALLENGE',
      async original => {
        try {
          const operation = original.operation;

          if (
            operation === null ||
            operation.kind !== 'GOOGLE_CHALLENGE' ||
            original.preparation != null ||
            !this.matches(original)
          ) {
            return this.required();
          }

          const reference = operationReference(original);

          const challenge =
            parseCoordinatedGoogleChallengeResponse(
              await firstValueFrom(
                this.api.issueGoogleChallenge(reference),
              ),
            );

          if (
            !this.matches(original) ||
            challenge.operationId !== operation.id ||
            challenge.challengeSlot === operation.slot ||
            challenge.challengeSlot === original.context.slot ||
            challenge.challengeSlot === original.refresh?.slot ||
            !this.challengeAvailable(challenge.expiresAt) ||
            Date.parse(challenge.expiresAt) >
              Date.parse(operation.expiresAt)
          ) {
            return this.required();
          }

          const acknowledgement =
            parseCoordinatedGoogleChallengeAcknowledgementResponse(
              await firstValueFrom(
                this.api.acknowledgeGoogleChallenge(
                  reference,
                  challenge.challengeSlot,
                ),
              ),
            );

          if (
            acknowledgement.acknowledged !== true ||
            !this.matches(original) ||
            !this.challengeAvailable(challenge.expiresAt)
          ) {
            return this.required();
          }

          const candidate =
            parseBrowserCoordinationMetadata({
              ...original,
              operation: null,
            });

          if (
            !candidate ||
            !this.matches(original) ||
            this.storage.write(candidate) !== 'SAVED' ||
            !this.notification.publish()
          ) {
            return this.required();
          }

          const persisted = this.storage.read();

          if (
            persisted.kind !== 'AVAILABLE' ||
            !sameBrowserMetadata(
              persisted.metadata,
              candidate,
            ) ||
            !this.contextAvailable(candidate) ||
            !this.challengeAvailable(challenge.expiresAt)
          ) {
            return this.required();
          }

          // The nonce is returned only in memory.
          // It is never written to persistent metadata
          // or included in browser notifications.
          return Object.freeze({
            kind: 'CHALLENGE_AVAILABLE' as const,
            contextSlot: candidate.context.slot,
            contextRevision: candidate.context.revision,
            challengeSlot: challenge.challengeSlot,
            nonce: challenge.nonce,
            expiresAt: challenge.expiresAt,
          });
        } catch {
          return this.required();
        }
      },
    );
  }

  private contextAvailable(
    metadata: BrowserCoordinationMetadata,
  ): boolean {
    const now = this.now();

    return (
      Number.isFinite(now) &&
      now < Date.parse(metadata.context.expiresAt)
    );
  }

  private challengeAvailable(expiresAt: string): boolean {
    const now = this.now();

    return (
      Number.isFinite(now) &&
      now < Date.parse(expiresAt)
    );
  }

  private matches(
    expected: BrowserCoordinationMetadata,
  ): boolean {
    const current = this.storage.read();
    const now = this.now();

    return (
      current.kind === 'AVAILABLE' &&
      sameBrowserMetadata(current.metadata, expected) &&
      this.contextAvailable(expected) &&
      Number.isFinite(now) &&
      expected.operation !== null &&
      now < Date.parse(expected.operation.expiresAt)
    );
  }

  private required() {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED' as const,
    });
  }
}
