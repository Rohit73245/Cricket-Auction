import type { PrismaService } from '../prisma.service.js';

import type {
  DatasetPublication,
  SnapshotPublication,
  SnapshotPublicationStore,
  SnapshotPublicationTransaction,
} from './auction-snapshot-publication.js';

interface ExactDecimal {
  toFixed(decimalPlaces: number): string;
  equals(value: string): boolean;
}

/**
 * Convert database Decimal values without accepting
 * floating-point arithmetic or silently rounding money.
 */
export function exactSnapshotDecimal(
  value: ExactDecimal | null,
): string | null {
  if (value === null) {
    return null;
  }

  const text = value.toFixed(2);

  if (
    typeof text !== 'string' ||
    !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(text) ||
    !value.equals(text)
  ) {
    throw new Error('Invalid or inexact snapshot Decimal.');
  }

  return text;
}

function requirePublicationMetadata(
  publication: SnapshotPublication,
): void {
  if (
    !(publication.verifiedAt instanceof Date) ||
    !Number.isFinite(publication.verifiedAt.getTime()) ||
    typeof publication.contentDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(publication.contentDigest)
  ) {
    throw new Error('Invalid snapshot publication metadata.');
  }
}

/**
 * Internal Prisma implementation.
 *
 * The caller supplies an already-authorized database client.
 * This adapter does not initialize a connection, establish
 * maintainer authorization or expose a public entry point.
 */
export class PrismaSnapshotPublicationStore
  implements SnapshotPublicationStore {
  constructor(
    private readonly prisma: Pick<PrismaService, '$transaction'>,
  ) {}

  async transaction<T>(
    work: (tx: SnapshotPublicationTransaction) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT set_config('lock_timeout', '3s', true)
        `;

        let active = true;
        let lockAttempted = false;
        let writeAttempted = false;

        let locked: {
          kind: 'rulebook' | 'dataset';
          id: string;
        } | null = null;

        function requireActive(): void {
          if (!active) {
            throw new Error('Publication transaction is closed.');
          }
        }

        function beginLock(): void {
          requireActive();

          if (lockAttempted) {
            throw new Error('Snapshot lock already attempted.');
          }

          lockAttempted = true;
        }

        function requireLock(
          kind: 'rulebook' | 'dataset',
          id: string,
        ): void {
          requireActive();

          if (
            !locked ||
            locked.kind !== kind ||
            locked.id !== id
          ) {
            throw new Error('Required snapshot lock is absent.');
          }
        }

        function beginWrite(
          kind: 'rulebook' | 'dataset',
          id: string,
        ): void {
          requireLock(kind, id);

          if (writeAttempted) {
            throw new Error('Publication update already attempted.');
          }

          writeAttempted = true;
        }

        const adapter: SnapshotPublicationTransaction = {
          async lockRulebook(id) {
            beginLock();

            const rows = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT "id"
              FROM public."AuctionRulebook"
              WHERE "id" = ${id}::uuid
              FOR UPDATE
            `;

            if (rows.length === 0) {
              return null;
            }

            if (rows.length !== 1 || rows[0]?.id !== id) {
              throw new Error('Unexpected locked rulebook identity.');
            }

            locked = { kind: 'rulebook', id };

            const row = await tx.auctionRulebook.findUnique({
              where: { id },
            });

            if (!row || row.id !== id) {
              throw new Error('Locked rulebook cannot be read.');
            }

            return {
              ...row,
              teamPurse: exactSnapshotDecimal(row.teamPurse),
            };
          },

          async lockDataset(id) {
            beginLock();

            const rows = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT "id"
              FROM public."AuctionDataset"
              WHERE "id" = ${id}::uuid
              FOR UPDATE
            `;

            if (rows.length === 0) {
              return null;
            }

            if (rows.length !== 1 || rows[0]?.id !== id) {
              throw new Error('Unexpected locked dataset identity.');
            }

            locked = { kind: 'dataset', id };

            const row = await tx.auctionDataset.findUnique({
              where: { id },
            });

            if (!row || row.id !== id) {
              throw new Error('Locked dataset cannot be read.');
            }

            return { ...row };
          },

          async readDatasetTeams(id) {
            requireLock('dataset', id);

            const rows = await tx.auctionDatasetTeam.findMany({
              where: { datasetId: id },
            });

            return rows.map((row) => ({
              ...row,
              officialTotalSpent: exactSnapshotDecimal(
                row.officialTotalSpent,
              ),
              officialRemainingPurse: exactSnapshotDecimal(
                row.officialRemainingPurse,
              ),
            }));
          },

          async readDatasetPlayers(id) {
            requireLock('dataset', id);

            const rows = await tx.auctionDatasetPlayer.findMany({
              where: { datasetId: id },
            });

            return rows.map((row) => ({
              ...row,
              basePrice: exactSnapshotDecimal(row.basePrice),
              officialSalary: exactSnapshotDecimal(
                row.officialSalary,
              ),
              officialRetentionDeduction: exactSnapshotDecimal(
                row.officialRetentionDeduction,
              ),
            }));
          },

          async publishRulebookIfDraft(id, publication) {
            beginWrite('rulebook', id);

            requirePublicationMetadata(publication);

            const result = await tx.auctionRulebook.updateMany({
              where: {
                id,
                format: 'FRESH_SQUAD',
                verifiedAt: null,
                contentDigest: null,
              },
              data: {
                verifiedAt: publication.verifiedAt,
                contentDigest: publication.contentDigest,
              },
            });

            return result.count;
          },

          async publishDatasetIfDraft(
            id,
            expectedRevision,
            publication,
          ) {
            beginWrite('dataset', id);

            requirePublicationMetadata(publication);

            if (
              typeof expectedRevision !== 'bigint' ||
              expectedRevision < 0n ||
              expectedRevision > 9223372036854775807n ||
              publication.freshSquadReady !== true ||
              publication.officialRetentionReady !== false ||
              publication.customRetentionReady !== false
            ) {
              throw new Error('Invalid dataset publication state.');
            }

            const result = await tx.auctionDataset.updateMany({
              where: {
                id,
                contentRevision: expectedRevision,
                verifiedAt: null,
                contentDigest: null,
                freshSquadReady: false,
                officialRetentionReady: false,
                customRetentionReady: false,
              },
              data: {
                verifiedAt: publication.verifiedAt,
                contentDigest: publication.contentDigest,
                freshSquadReady: true,
                officialRetentionReady: false,
                customRetentionReady: false,
              },
            });

            return result.count;
          },
        };

        try {
          return await work(adapter);
        } finally {
          active = false;
        }
      },
      {
        isolationLevel: 'ReadCommitted',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  }
}
