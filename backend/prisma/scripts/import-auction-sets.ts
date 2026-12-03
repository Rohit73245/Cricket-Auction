import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';
import { readFileSync } from 'node:fs';

const [file, leagueId, season, ...args] = process.argv.slice(2);

if (!file || !leagueId || !season || args.some(a => a !== '--apply')) {
  throw new Error('Usage: import-auction-sets.ts FILE LEAGUE SEASON [--apply]');
}

const apply = args.includes('--apply');
const data = JSON.parse(readFileSync(file, 'utf8'));

if (!Array.isArray(data) || !data.length) {
  throw new Error('Empty or invalid dataset.');
}

function identity(name: string, nationality: string, dob: string) {
  return JSON.stringify([
    name.trim().toLowerCase(),
    nationality.trim().toLowerCase(),
    dob,
  ]);
}

const positiveInt = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

const validCode = (s: unknown) =>
  typeof s === 'string' && /^[A-Z]+\d+$/.test(s);

const seen = new Set<string>();
const serials = new Set<number>();
const sets = new Map<number, string>();

for (const p of data) {
  if (!p.name?.trim() || !p.nationality?.trim() ||
      !/^\d{4}-\d{2}-\d{2}$/.test(p.dateOfBirth)) {
    throw new Error('Invalid player identity.');
  }

  const key = identity(p.name, p.nationality, p.dateOfBirth);

  if (seen.has(key)) {
    throw new Error(`Duplicate identity: ${p.name}`);
  }
  seen.add(key);

  if (!positiveInt(p.setNumber) || !validCode(p.setCode)) {
    throw new Error(`Invalid set: ${p.name}`);
  }

  if (sets.has(p.setNumber) && sets.get(p.setNumber) !== p.setCode) {
    throw new Error(`Conflicting set code: ${p.setNumber}`);
  }
  sets.set(p.setNumber, p.setCode);

  if (p.setAssignmentSource === 'MOCK_RETAINED') {
    if (p.isRetained !== 't' ||
        p.officialSerial !== null ||
        p.officialSetNumber !== null ||
        p.officialSetCode !== null) {
      throw new Error(`Invalid retained assignment: ${p.name}`);
    }
  } else if (['OFFICIAL', 'MOCK_ADJUSTMENT'].includes(p.setAssignmentSource)) {
    if (p.isRetained !== 'f' ||
        !positiveInt(p.officialSerial) ||
        !positiveInt(p.officialSetNumber) ||
        !validCode(p.officialSetCode) ||
        serials.has(p.officialSerial)) {
      throw new Error(`Invalid official assignment: ${p.name}`);
    }

    serials.add(p.officialSerial);

    const unchanged =
      p.setNumber === p.officialSetNumber &&
      p.setCode === p.officialSetCode;

    if (unchanged !== (p.setAssignmentSource === 'OFFICIAL')) {
      throw new Error(`Incorrect assignment source: ${p.name}`);
    }
  } else {
    throw new Error(`Unknown assignment source: ${p.name}`);
  }
}

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required.');

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: url }),
});

async function main() {
  try {
    await prisma.$transaction(async tx => {
      const records = await tx.leagueAuctionPlayer.findMany({
        where: { leagueId, season, verified: true },
        include: { player: true },
      });

      if (records.length !== data.length) {
        throw new Error('Dataset and verified pool counts differ.');
      }

      const index = new Map<string, typeof records[number]>();

      for (const r of records) {
        if (!r.player.dateOfBirth) {
          throw new Error(`Missing DOB: ${r.player.name}`);
        }

        const key = identity(
          r.player.name,
          r.player.nationality,
          r.player.dateOfBirth.toISOString().slice(0, 10),
        );

        if (index.has(key)) {
          throw new Error(`Ambiguous database identity: ${r.player.name}`);
        }
        index.set(key, r);
      }

      let unchanged = 0;
      let pending = 0;

      for (const p of data) {
        const r = index.get(identity(p.name, p.nationality, p.dateOfBirth));

        if (!r) throw new Error(`Player not found: ${p.name}`);

        if (r.player.role !== p.role ||
            r.classification !== p.classification ||
            r.isRetained !== (p.isRetained === 't') ||
            r.priceSource !== p.priceSource ||
            !r.basePrice.equals(p.basePrice)) {
          throw new Error(`Player metadata conflict: ${p.name}`);
        }

        const metadata = {
          officialSerial: p.officialSerial,
          officialSetNumber: p.officialSetNumber,
          officialSetCode: p.officialSetCode,
          setNumber: p.setNumber,
          setCode: p.setCode,
          setAssignmentSource: p.setAssignmentSource,
        };

        const fields = Object.keys(metadata) as (keyof typeof metadata)[];

        for (const field of fields) {
          if (r[field] !== null && r[field] !== metadata[field]) {
            throw new Error(`Set metadata conflict: ${p.name} (${field})`);
          }
        }

        if (fields.every(field => r[field] === metadata[field])) {
          unchanged++;
          continue;
        }

        pending++;

        if (apply) {
          await tx.leagueAuctionPlayer.update({
            where: { id: r.id },
            data: metadata,
          });
        }
      }

      console.log({
        leagueId,
        season,
        mode: apply ? 'APPLY' : 'DRY RUN',
        players: data.length,
        sets: sets.size,
        unchanged,
        pending,
      });
    }, {
      isolationLevel: 'Serializable',
      maxWait: 30000,
      timeout: 120000,
    });

    console.log(apply ? 'Import completed.' : 'Dry run passed. No changes made.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
