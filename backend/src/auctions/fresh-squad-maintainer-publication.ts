import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';

import {
  isAbsolute,
  join,
  resolve,
} from 'node:path';

import { TextDecoder } from 'node:util';

import {
  canonicalSnapshotJson,
} from './auction-snapshot-digest.js';

import {
  FreshSquadSnapshotPublisher,
  type SnapshotPublicationStore,
  type SnapshotPublication,
  type DatasetPublication,
} from './auction-snapshot-publication.js';

import {
  FreshSquadBusinessValidation,
  type TrustedRulebookReview,
  type TrustedDatasetReview,
} from './fresh-squad-business-validation.js';

const MAX_REVIEW_BYTES = 4 * 1024 * 1024;

const REVIEW_SCHEMA =
  'cricket-auction:fresh-squad-review:v1';

type Row = Readonly<Record<string, unknown>>;

export type MaintainerPublicationReview =
  | {
      kind: 'RULEBOOK';
      review: TrustedRulebookReview;
    }
  | {
      kind: 'DATASET';
      review: TrustedDatasetReview;
    };

function fail(message: string): never {
  throw new Error(
    `Maintainer publication rejected: ${message}`,
  );
}

function record(value: unknown): Row {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    fail('Invalid review object.');
  }

  return value as Row;
}

function exactKeys(
  row: Row,
  expected: readonly string[],
): void {
  const keys = Object.keys(row);

  if (
    keys.length !== expected.length ||
    expected.some(
      key => !Object.prototype.hasOwnProperty.call(row, key),
    )
  ) {
    fail('Unexpected or missing manifest fields.');
  }
}

function text(
  value: unknown,
  field: string,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 4096 ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    fail(`Invalid ${field}.`);
  }

  return value;
}

function reviewIdentifier(value: unknown): string {
  const id = text(value, 'review ID');

  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
    fail('Unsafe review ID.');
  }

  return id;
}

function uuid(value: unknown): string {
  const id = text(value, 'snapshot ID');

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
  ) {
    fail('Invalid snapshot UUID.');
  }

  return id;
}

function digest(value: unknown): string {
  const hash = text(value, 'reviewed digest');

  if (!/^[0-9a-f]{64}$/.test(hash)) {
    fail('Invalid reviewed digest.');
  }

  return hash;
}

function version(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > 2147483647
  ) {
    fail('Invalid snapshot version.');
  }

  return value;
}

function revision(value: unknown): bigint {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(value)
  ) {
    fail('Invalid expected revision.');
  }

  const result = BigInt(value);

  if (result > 9223372036854775807n) {
    fail('Expected revision exceeds database range.');
  }

  return result;
}

function inventory(
  value: unknown,
  field: string,
  normalize: (value: unknown) => string,
): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail(`Missing ${field}.`);
  }

  const result = value.map(normalize);

  if (new Set(result).size !== result.length) {
    fail(`Duplicate ${field}.`);
  }

  return Object.freeze(result);
}

/**
 * Parses canonical review JSON.
 *
 * Canonical equality rejects duplicate JSON keys,
 * alternate encodings and ambiguous representations.
 *
 * This parser alone does not authenticate a maintainer
 * or establish the historical accuracy of the review.
 */
export function parseMaintainerPublicationReview(
  raw: string,
  expectedReviewId: string,
): MaintainerPublicationReview {
  const id = reviewIdentifier(expectedReviewId);

  if (
    typeof raw !== 'string' ||
    Buffer.byteLength(raw, 'utf8') > MAX_REVIEW_BYTES
  ) {
    fail('Invalid review document size.');
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('Malformed review JSON.');
  }

  const canonical = canonicalSnapshotJson(parsed);

  if (raw !== canonical && raw !== `${canonical}\n`) {
    fail('Review JSON must be canonical.');
  }

  const root = record(parsed);

  exactKeys(root, [
    'schema',
    'reviewId',
    'kind',
    'review',
  ]);

  if (
    root.schema !== REVIEW_SCHEMA ||
    root.reviewId !== id
  ) {
    fail('Review schema or identity mismatch.');
  }

  const data = record(root.review);

  const commonKeys = [
    'snapshotId',
    'leagueId',
    'season',
    'version',
    'reviewedDigest',
    'evidenceReference',
  ];

  if (root.kind === 'RULEBOOK') {
    exactKeys(data, commonKeys);
  } else if (root.kind === 'DATASET') {
    exactKeys(data, [
      ...commonKeys,
      'expectedRevision',
      'expectedTeamCodes',
      'expectedEligiblePlayerIds',
    ]);
  } else {
    fail('Unsupported review operation.');
  }

  const common: TrustedRulebookReview = {
    snapshotId: uuid(data.snapshotId),
    leagueId: text(data.leagueId, 'league ID'),
    season: text(data.season, 'season'),
    version: version(data.version),
    reviewedDigest: digest(data.reviewedDigest),
    evidenceReference: text(
      data.evidenceReference,
      'evidence reference',
    ),
  };

  if (root.kind === 'RULEBOOK') {
    return Object.freeze({
      kind: 'RULEBOOK',
      review: Object.freeze(common),
    });
  }

  const dataset: TrustedDatasetReview = {
    ...common,
    expectedRevision: revision(data.expectedRevision),
    expectedTeamCodes: inventory(
      data.expectedTeamCodes,
      'team inventory',
      value => text(value, 'team code'),
    ),
    expectedEligiblePlayerIds: inventory(
      data.expectedEligiblePlayerIds,
      'eligible player inventory',
      uuid,
    ),
  };

  return Object.freeze({
    kind: 'DATASET',
    review: Object.freeze(dataset),
  });
}

/**
 * Explicit local filesystem review boundary.
 *
 * No public request path, ambient database URL or
 * unrestricted caller-provided document is accepted.
 *
 * The directory must be provisioned by the authorized
 * local operator. This is not production role enforcement.
 */
export class PrivateMaintainerReviewDirectory {
  private readonly directory: string;
  private readonly owner: number;

  constructor(directory: string) {
    if (
      typeof process.getuid !== 'function' ||
      !isAbsolute(directory) ||
      resolve(directory) !== directory ||
      realpathSync(directory) !== directory
    ) {
      fail('Review directory must be absolute and canonical.');
    }

    this.owner = process.getuid();
    this.directory = directory;

    this.assertDirectory();
  }

  private assertDirectory(): void {
    const stat = lstatSync(this.directory);
    const permissions = stat.mode & 0o7777;

    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.uid !== this.owner ||
      ![0o700, 0o500].includes(permissions) ||
      realpathSync(this.directory) !== this.directory
    ) {
      fail('Review directory is not private.');
    }
  }

  read(reviewId: string): MaintainerPublicationReview {
    this.assertDirectory();

    const id = reviewIdentifier(reviewId);
    const filename = join(this.directory, `${id}.json`);

    const fd = openSync(
      filename,
      constants.O_RDONLY |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
    );

    try {
      const before = fstatSync(fd);

      if (
        !before.isFile() ||
        before.uid !== this.owner ||
        before.nlink !== 1 ||
        ![0o400, 0o600].includes(before.mode & 0o7777) ||
        before.size <= 0 ||
        before.size > MAX_REVIEW_BYTES
      ) {
        fail('Review file is not private or valid.');
      }

      const buffer = Buffer.alloc(before.size + 1);

      let offset = 0;

      while (offset < buffer.length) {
        const count = readSync(
          fd,
          buffer,
          offset,
          buffer.length - offset,
          null,
        );

        if (count === 0) {
          break;
        }

        offset += count;
      }

      const after = fstatSync(fd);

      if (
        offset !== before.size ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs ||
        after.uid !== before.uid ||
        after.mode !== before.mode ||
        after.nlink !== before.nlink
      ) {
        fail('Review file changed during reading.');
      }

      this.assertDirectory();

      const raw = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      }).decode(buffer.subarray(0, offset));

      return parseMaintainerPublicationReview(raw, id);
    } finally {
      closeSync(fd);
    }
  }
}

/**
 * Internal offline execution service.
 *
 * Only accepts a restricted review identifier. The
 * publication content is read from the private directory.
 *
 * Not registered with NestJS, HTTP routes, schedulers
 * or runtime command-line entrypoints.
 */
export class FreshSquadMaintainerPublication {
  constructor(
    private readonly store: SnapshotPublicationStore,
    private readonly reviews: PrivateMaintainerReviewDirectory,
  ) {}

  async execute(
    reviewId: string,
  ): Promise<SnapshotPublication | DatasetPublication> {
    const manifest = this.reviews.read(reviewId);

    if (manifest.kind === 'RULEBOOK') {
      const validator = new FreshSquadBusinessValidation({
        rulebook: manifest.review,
      });

      const publisher = new FreshSquadSnapshotPublisher(
        this.store,
        validator,
      );

      return publisher.publishRulebook({
        id: manifest.review.snapshotId,
        reviewedDigest: manifest.review.reviewedDigest,
      });
    }

    const validator = new FreshSquadBusinessValidation({
      dataset: manifest.review,
    });

    const publisher = new FreshSquadSnapshotPublisher(
      this.store,
      validator,
    );

    return publisher.publishDataset({
      id: manifest.review.snapshotId,
      reviewedDigest: manifest.review.reviewedDigest,
      expectedRevision: manifest.review.expectedRevision,
    });
  }
}
