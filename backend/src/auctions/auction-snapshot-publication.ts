import {
  calculateDatasetDigest,
  calculateRulebookDigest,
  matchesSnapshotDigest,
} from './auction-snapshot-digest.js';

type Row = Readonly<Record<string, unknown>>;

export interface ReviewedSnapshot {
  id: string;
  reviewedDigest: string;
}

export interface ReviewedDataset extends ReviewedSnapshot {
  expectedRevision: bigint;
}

export interface SnapshotPublication {
  verifiedAt: Date;
  contentDigest: string;
}

export interface DatasetPublication extends SnapshotPublication {
  freshSquadReady: true;
  officialRetentionReady: false;
  customRetentionReady: false;
}

/**
 * Internal transaction adapter contract.
 *
 * Lock methods must acquire database row locks and return
 * current content after acquisition.
 *
 * Dataset child reads must share the parent transaction.
 *
 * Conditional publication methods must update exactly one
 * still-unverified row. Dataset publication must additionally
 * enforce the expected content revision.
 */
export interface SnapshotPublicationTransaction {
  lockRulebook(id: string): Promise<Row | null>;

  lockDataset(id: string): Promise<Row | null>;

  readDatasetTeams(id: string): Promise<readonly Row[]>;

  readDatasetPlayers(id: string): Promise<readonly Row[]>;

  publishRulebookIfDraft(
    id: string,
    publication: SnapshotPublication,
  ): Promise<number>;

  publishDatasetIfDraft(
    id: string,
    expectedRevision: bigint,
    publication: DatasetPublication,
  ): Promise<number>;
}

export interface SnapshotPublicationStore {
  transaction<T>(
    work: (tx: SnapshotPublicationTransaction) => Promise<T>,
  ): Promise<T>;
}

/**
 * Mandatory trusted, read-only validators.
 *
 * Production implementations must validate complete business
 * content and reviewed source evidence independently.
 */
export interface SnapshotPublicationValidation {
  validateRulebook(rulebook: Row): void | Promise<void>;

  validateDataset(
    dataset: Row,
    teams: readonly Row[],
    players: readonly Row[],
  ): void | Promise<void>;
}

function assertReview(id: string, reviewedDigest: string): void {
  if (
    typeof id !== 'string' ||
    !id ||
    id.trim() !== id ||
    typeof reviewedDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(reviewedDigest)
  ) {
    throw new Error('Invalid snapshot review.');
  }
}

function requireDraft(
  row: Row | null,
  id: string,
): asserts row is Row {
  if (!row || row.id !== id) {
    throw new Error('Requested snapshot is unavailable.');
  }

  if (row.verifiedAt !== null || row.contentDigest !== null) {
    throw new Error('Snapshot is already published.');
  }
}

function assertReviewedDigest(
  expected: string,
  actual: string,
): void {
  if (!matchesSnapshotDigest(expected, actual)) {
    throw new Error('Reviewed snapshot digest mismatch.');
  }
}

function requireSinglePublication(count: number): void {
  if (count !== 1) {
    throw new Error('Conditional snapshot publication failed.');
  }
}

/**
 * Internal Fresh Squad publication transaction core.
 *
 * This class is deliberately not registered with NestJS,
 * exposed through a controller or connected to a CLI.
 *
 * The supplied store and validators are trusted internal
 * dependencies, not request-controlled authorization.
 */
export class FreshSquadSnapshotPublisher {
  constructor(
    private readonly store: SnapshotPublicationStore,
    private readonly validation: SnapshotPublicationValidation,
  ) {}

  async publishRulebook(
    review: ReviewedSnapshot,
  ): Promise<SnapshotPublication> {
    const { id, reviewedDigest } = review;

    assertReview(id, reviewedDigest);

    return this.store.transaction(async (tx) => {
      const row = await tx.lockRulebook(id);

      requireDraft(row, id);

      if (row.format !== 'FRESH_SQUAD') {
        throw new Error('Rulebook format is not supported.');
      }

      const initialDigest = calculateRulebookDigest(row);

      assertReviewedDigest(reviewedDigest, initialDigest);

      await this.validation.validateRulebook(row);

      requireDraft(row, id);

      const finalDigest = calculateRulebookDigest(row);

      assertReviewedDigest(initialDigest, finalDigest);

      const publication: SnapshotPublication = {
        verifiedAt: new Date(),
        contentDigest: finalDigest,
      };

      const count = await tx.publishRulebookIfDraft(
        id,
        publication,
      );

      requireSinglePublication(count);

      return publication;
    });
  }

  async publishDataset(
    review: ReviewedDataset,
  ): Promise<DatasetPublication> {
    const { id, reviewedDigest, expectedRevision } = review;

    assertReview(id, reviewedDigest);

    if (
      typeof expectedRevision !== 'bigint' ||
      expectedRevision < 0n ||
      expectedRevision > 9223372036854775807n
    ) {
      throw new Error('Invalid expected content revision.');
    }

    return this.store.transaction(async (tx) => {
      const row = await tx.lockDataset(id);

      requireDraft(row, id);

      if (row.contentRevision !== expectedRevision) {
        throw new Error('Stale dataset content revision.');
      }

      if (
        row.freshSquadReady !== false ||
        row.officialRetentionReady !== false ||
        row.customRetentionReady !== false
      ) {
        throw new Error('Invalid draft dataset readiness.');
      }

      const teams = await tx.readDatasetTeams(id);
      const players = await tx.readDatasetPlayers(id);

      const candidate: Row = {
        ...row,
        freshSquadReady: true,
        officialRetentionReady: false,
        customRetentionReady: false,
      };

      const initialDigest = calculateDatasetDigest(
        candidate,
        teams,
        players,
      );

      assertReviewedDigest(reviewedDigest, initialDigest);

      await this.validation.validateDataset(
        candidate,
        teams,
        players,
      );

      requireDraft(row, id);

      if (row.contentRevision !== expectedRevision) {
        throw new Error('Stale dataset content revision.');
      }

      const finalDigest = calculateDatasetDigest(
        candidate,
        teams,
        players,
      );

      assertReviewedDigest(initialDigest, finalDigest);

      const publication: DatasetPublication = {
        verifiedAt: new Date(),
        contentDigest: finalDigest,
        freshSquadReady: true,
        officialRetentionReady: false,
        customRetentionReady: false,
      };

      const count = await tx.publishDatasetIfDraft(
        id,
        expectedRevision,
        publication,
      );

      requireSinglePublication(count);

      return publication;
    });
  }
}
