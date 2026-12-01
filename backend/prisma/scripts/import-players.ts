import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';
import { readFileSync } from 'node:fs';

const file = process.argv[2];

const args = process.argv.slice(3);

if (args.some(arg => arg !== '--apply')) {
  throw new Error('Unknown argument.');
}

const apply = args.includes('--apply');




if (!file) {
  throw new Error('Dataset file is required.');
}

const data = JSON.parse(readFileSync(file, 'utf8'));

if (
  !data.leagueId ||
  !data.season ||
  !data.sourceName ||
  !data.sourceUrl ||
  !Array.isArray(data.players) ||
  data.players.length === 0
) {
  throw new Error('Dataset is incomplete.');
}

try {
  if (
    typeof data.sourceUrl !== 'string' ||
    !/^https?:\/\/[^\s]+$/i.test(data.sourceUrl)
  ) {
    throw new Error();
  }

  const url = new URL(data.sourceUrl);

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error();
  }
} catch {
  throw new Error('Invalid source URL.');
}

const roles = [
  'BATTER',
  'BOWLER',
  'ALL_ROUNDER',
  'WICKET_KEEPER',
];


function matchesPlayerIdentity(existing: any, incoming: any) {
  return Boolean(
    existing.dateOfBirth &&
    incoming.dateOfBirth &&
    existing.name.trim().toLowerCase() ===
      incoming.name.trim().toLowerCase() &&
    existing.nationality.trim().toLowerCase() ===
      incoming.nationality.trim().toLowerCase() &&
    existing.dateOfBirth.toISOString().slice(0, 10) ===
      incoming.dateOfBirth
  );
}

function validateDateOfBirth(player: any) {
  const dob = player.dateOfBirth;

  if (dob == null) return;

  if (typeof dob !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    throw new Error(`Invalid date of birth: ${player.name}`);
  }

  const date = new Date(dob);

  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== dob ||
    date > new Date()
  ) {
    throw new Error(`Invalid date of birth: ${player.name}`);
  }
}

function validateClassification(player: any) {
  const classification = player.classification;

  if (classification == null) return;

  if (!['CAPPED', 'UNCAPPED', 'ASSOCIATE'].includes(classification)) {
    throw new Error(`Invalid classification: ${player.name}`);
  }

  const expected = classification === 'ASSOCIATE'
    ? null
    : classification === 'CAPPED';

  if ((player.isCapped ?? null) !== expected) {
    throw new Error(`Classification conflict: ${player.name}`);
  }
}

function resolveBasePrice(player: any) {
  validateDateOfBirth(player);
  validateClassification(player);
  for (const field of ['isCapped', 'isRetained']) {
    if (
      player[field] != null &&
      typeof player[field] !== 'boolean'
    ) {
      throw new Error(`Invalid ${field}: ${player.name}`);
    }
  }

  if (player.basePrice != null) {
    if (
      !Number.isSafeInteger(player.basePrice) ||
      player.basePrice <= 0 ||
      player.basePrice > 9999999999
    ) {
      throw new Error(`Invalid base price: ${player.name}`);
    }

    return {
      basePrice: player.basePrice,
      priceSource: 'OFFICIAL',
    };
  }

  if (
    data.leagueId === 'IPL' &&
    player.isRetained === true &&
    typeof player.isCapped === 'boolean'
  ) {
    return {
      basePrice: player.isCapped ? 20000000 : 5000000,
      priceSource: 'RETAINED_FALLBACK',
    };
  }

  throw new Error(`Missing valid base price: ${player.name}`);
}

function hasExternalIdentity(player: any): boolean {
  return typeof player.provider === 'string' &&
    Boolean(player.provider.trim()) &&
    typeof player.externalId === 'string' &&
    Boolean(player.externalId.trim());
}

const identities = new Set<string>();
const metadataIdentities = new Set<string>();

for (const player of data.players) {
  if (player.provider != null || player.externalId != null) {
    if (!hasExternalIdentity(player)) {
      throw new Error(`Incomplete external identity: ${player.name}`);
    }

    const key = JSON.stringify([
      player.provider.trim().toLowerCase(),
      player.externalId.trim()
    ]);

    if (identities.has(key)) {
      throw new Error(`Duplicate player identity: ${player.name}`);
    }

    identities.add(key);
  }

  if (
    player.approvedNewPlayer !== undefined &&
    typeof player.approvedNewPlayer !== 'boolean'
  ) {
    throw new Error(`Invalid new player approval: ${player.name}`);
  }


  if (
    !player.name?.trim() ||
    !player.nationality?.trim() ||
    !roles.includes(player.role)
  ) {
    throw new Error(`Invalid player: ${player.name}`);
  }

  if (!hasExternalIdentity(player) && !player.dateOfBirth) {
    throw new Error(`DOB required without external identity: ${player.name}`);
  }

  validateDateOfBirth(player);

  const metadataKey = JSON.stringify([
    player.name.trim().toLowerCase(),
    player.nationality.trim().toLowerCase(),
    player.dateOfBirth ?? null
  ]);

  if (metadataIdentities.has(metadataKey)) {
    throw new Error(`Duplicate player metadata: ${player.name}`);
  }

  metadataIdentities.add(metadataKey);

}


for (const player of data.players) {
  const pricing = resolveBasePrice(player);
  console.log('PRICE:', player.name, pricing.basePrice, pricing.priceSource);
}

console.log('Dataset validation successful.');
console.log('League:', data.leagueId);
console.log('Season:', data.season);
console.log('Total players:', data.players.length);

async function main() {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured.');
  }

  const adapter = new PrismaPg({ connectionString });
  const prisma = new PrismaClient({ adapter });

  try {
    await prisma.$connect();
    console.log('Database connection successful.');
    console.log('Existing players:', await prisma.player.count());

    let conflicts = 0;
    console.log('Mode:', apply ? 'APPLY' : 'DRY RUN');

    for (const player of data.players) {
      const identity = hasExternalIdentity(player)
        ? await prisma.playerExternalIdentity.findUnique({
        where: {
          provider_externalId: {
            provider: player.provider.trim().toLowerCase(),
            externalId: player.externalId.trim(),
          },
        },
        include: { player: true },
      }) : null;

      if (identity) {
        if (
          identity.player.nationality.trim().toLowerCase() !==
          player.nationality.trim().toLowerCase()
        ) {
          conflicts++;
          console.log('NATIONALITY CONFLICT:', player.name);
          continue;
        }

        if (
          identity.player.dateOfBirth &&
          player.dateOfBirth &&
          identity.player.dateOfBirth.toISOString().slice(0, 10) !== player.dateOfBirth
        ) {
          conflicts++;
          console.log('DOB CONFLICT:', player.name);
          continue;
        }

        if (
          identity.player.name.trim().toLowerCase() !==
          player.name.trim().toLowerCase()
        ) {
          conflicts++;
          console.log('CONFLICT:', player.name, '->', identity.player.name);
        } else {

          const existing = await prisma.leagueAuctionPlayer.findUnique({
            where: {
              playerId_leagueId_season: {
                playerId: identity.playerId,
                leagueId: data.leagueId,
                season: data.season,
              },
            },
          });


          const metadata = {
            classification: player.classification ?? null,
            isCapped: player.isCapped ?? null,
            isRetained: player.isRetained ?? null,
            priceSource: resolveBasePrice(player).priceSource,
          };

          if (existing && Object.keys(metadata).some(key => {
            const field = key as keyof typeof metadata;
            return existing[field] !== null &&
              existing[field] !== metadata[field];
          })) {
            conflicts++;
            console.log('METADATA CONFLICT:', player.name);
            continue;
          }

          if (
            existing &&
            !existing.basePrice.equals(resolveBasePrice(player).basePrice)
          ) {
            conflicts++;
            console.log('BASE PRICE CONFLICT:', player.name);
          } else {
            console.log('MATCHED:', identity.player.name);
          }

        }
      } else {
        const candidates = await prisma.player.findMany({
          where: {
            name: {
              equals: player.name.trim(),
              mode: 'insensitive',
            },
          },
        });

        const matches = candidates.filter(candidate =>
          matchesPlayerIdentity(candidate, player)
        );

        if (candidates.length === 1 && matches.length === 1) {
          const existing = await prisma.leagueAuctionPlayer.findUnique({
            where: {
              playerId_leagueId_season: {
                playerId: matches[0].id,
                leagueId: data.leagueId,
                season: data.season,
              },
            },
          });

          const pricing = resolveBasePrice(player);

          if (existing && !existing.basePrice.equals(pricing.basePrice)) {
            conflicts++;
            console.log('BASE PRICE CONFLICT:', player.name);
            continue;
          }

          const metadata = {
            classification: player.classification ?? null,
            isCapped: player.isCapped ?? null,
            isRetained: player.isRetained ?? null,
            priceSource: pricing.priceSource,
          };

          if (existing && Object.keys(metadata).some(key => {
            const field = key as keyof typeof metadata;
            return existing[field] !== null &&
              existing[field] !== metadata[field];
          })) {
            conflicts++;
            console.log('METADATA CONFLICT:', player.name);
            continue;
          }

          console.log('IDENTITY MATCH FOUND:', matches[0].name);
        } else if (candidates.length > 0) {
          conflicts++;
          console.log('POSSIBLE DUPLICATE:', player.name);
        } else {
          if (player.approvedNewPlayer !== true) {
            conflicts++;
          }

          console.log(
            player.approvedNewPlayer === true
              ? 'APPROVED NEW PLAYER:'
              : 'NEW PLAYER - REVIEW REQUIRED:',
            player.name
          );
        }
      }
    }

    if (conflicts > 0) {
      throw new Error(`${conflicts} data conflict(s). Import blocked.`);
    }


    if (!apply) {
      console.log('Dry run completed. No records modified.');
      return;
    }

    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(73245001)::text`;

      for (const player of data.players) {
        let identity = hasExternalIdentity(player)
          ? await tx.playerExternalIdentity.findUnique({
          where: {
            provider_externalId: {
              provider: player.provider.trim().toLowerCase(),
              externalId: player.externalId.trim(),
            },
          },
          include: { player: true },
        }) : null;

        let dbPlayer = identity?.player;

        if (!dbPlayer) {
          const candidates = await tx.player.findMany({
            where: {
              name: {
                equals: player.name.trim(),
                mode: 'insensitive',
              },
            },
          });

          const matches = candidates.filter(candidate =>
            matchesPlayerIdentity(candidate, player)
          );

          if (candidates.length === 1 && matches.length === 1) {
            dbPlayer = matches[0];
          } else {
            if (candidates.length > 0) {
              throw new Error(`Possible duplicate: ${player.name}`);
            }

            if (player.approvedNewPlayer !== true) {
              throw new Error(`Unmapped player: ${player.name}`);
            }

            dbPlayer = await tx.player.create({
              data: {
                name: player.name.trim(),
                role: player.role,
                nationality: player.nationality.trim(),
                dateOfBirth: player.dateOfBirth
                  ? new Date(player.dateOfBirth)
                  : null,
                basePrice: resolveBasePrice(player).basePrice,
              },
            });
          }

          if (hasExternalIdentity(player)) {
            await tx.playerExternalIdentity.create({
              data: {
                provider: player.provider.trim().toLowerCase(),
                externalId: player.externalId.trim(),
                playerId: dbPlayer.id,
              },
            });
          }
        }

        if (
          dbPlayer.name.trim().toLowerCase() !==
          player.name.trim().toLowerCase()
        ) {
          throw new Error(`Identity conflict: ${player.name}`);
        }


        if (
          dbPlayer.dateOfBirth &&
          player.dateOfBirth &&
          dbPlayer.dateOfBirth.toISOString().slice(0, 10) !== player.dateOfBirth
        ) {
          throw new Error(`DOB conflict: ${player.name}`);
        }

        if (
          dbPlayer.nationality.trim().toLowerCase() !==
          player.nationality.trim().toLowerCase()
        ) {
          throw new Error(`Nationality conflict: ${player.name}`);
        }

        const pricing = resolveBasePrice(player);

        const existing = await tx.leagueAuctionPlayer.findUnique({
          where: {
            playerId_leagueId_season: {
              playerId: dbPlayer.id,
              leagueId: data.leagueId,
              season: data.season,
            },
          },
        });

        if (
          existing &&
          !existing.basePrice.equals(pricing.basePrice)
        ) {
          throw new Error(`Base price conflict: ${player.name}`);
        }


        if (existing) {
          const metadata = {
            classification: player.classification ?? null,
            isCapped: player.isCapped ?? null,
            isRetained: player.isRetained ?? null,
            priceSource: pricing.priceSource,
          };

          for (const field of Object.keys(metadata) as (keyof typeof metadata)[]) {
            if (
              existing[field] !== null &&
              existing[field] !== metadata[field]
            ) {
              throw new Error(`Metadata conflict (${field}): ${player.name}`);
            }
          }
        }

        if (!dbPlayer.dateOfBirth && player.dateOfBirth) {
          await tx.player.updateMany({
            where: {
              id: dbPlayer.id,
              dateOfBirth: null,
            },
            data: {
              dateOfBirth: new Date(player.dateOfBirth),
            },
          });
        }

        await tx.leagueAuctionPlayer.upsert({
          where: {
            playerId_leagueId_season: {
              playerId: dbPlayer.id,
              leagueId: data.leagueId,
              season: data.season,
            },
          },
          update: {},
          create: {
            playerId: dbPlayer.id,
            leagueId: data.leagueId,
            season: data.season,
            basePrice: resolveBasePrice(player).basePrice,
            priceSource: resolveBasePrice(player).priceSource as 'OFFICIAL' | 'RETAINED_FALLBACK',
            classification: player.classification ?? null,
            isCapped: player.isCapped ?? null,
            isRetained: player.isRetained ?? null,
            sourceName: data.sourceName,
            sourceUrl: data.sourceUrl,
            verified: false,
          },
        });
      }
    }, {
      maxWait: 30000,
      timeout: 120000,
    });

    console.log('Import completed successfully.');


  } finally {
    await prisma.$disconnect();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
