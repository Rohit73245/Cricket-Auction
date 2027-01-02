
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';

import { PrismaService } from '../prisma.service.js';

@Injectable()
export class PlayersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(data: {
    name: string;
    role: 'BATTER' | 'BOWLER' | 'ALL_ROUNDER' | 'WICKET_KEEPER';
    nationality: string;
    basePrice: number;
    photoUrl?: string;
    statistics?: Record<string, unknown>;
  }) {
    return this.prisma.player.create({
      data: {
        name: data.name,
        role: data.role,
        nationality: data.nationality,
        basePrice: data.basePrice,
        photoUrl: data.photoUrl,
        statistics: data.statistics as any,
      },
    });
  }

  async findAll() {
    return this.prisma.player.findMany({
      where: {
        customRetentionInventoryIdentity: { is: null },
        customFreshInventoryIdentity: { is: null },
      },
      orderBy: { name: 'asc' },
    });
  }

  async findOne(id: string) {
    const player = await this.prisma.player.findUnique({
      where: {
        id: id,
        customRetentionInventoryIdentity: { is: null },
        customFreshInventoryIdentity: { is: null },
      },
    });

    if (!player) {
      throw new NotFoundException('Player not found');
    }

    return player;
  }

  async saveSeasonStats(data: {
    playerId: string;
    season: string;
    sourceType: 'IPL' | 'T20' | 'SMAT' | 'DOMESTIC_T20'
      | 'VIJAY_HAZARE' | 'LIST_A' | 'ODI' | 'U19_T20' | 'U19_ODI';
    careerComplete?: boolean;
    asOfDate?: string;
    statistics: Record<string, unknown>;
    sourceName?: string;
    sourceUrl?: string;
    verified?: boolean;
    iplCareerExists?: boolean;
  }) {
    const player = await this.prisma.player.findUnique({
      where: {
        id: data.playerId,
        customRetentionInventoryIdentity: { is: null },
        customFreshInventoryIdentity: { is: null },
      },
    });

    if (!player) {
      throw new NotFoundException('Player not found');
    }

    if (!data.season?.trim()) {
      throw new BadRequestException('Season is required');
    }

    const validSources = [
      'IPL', 'T20', 'SMAT', 'DOMESTIC_T20',
      'VIJAY_HAZARE', 'LIST_A', 'ODI', 'U19_T20', 'U19_ODI',
    ];

    if (!validSources.includes(data.sourceType)) {
      throw new BadRequestException('Invalid statistics source type');
    }

    if (
      !data.statistics ||
      typeof data.statistics !== 'object' ||
      Array.isArray(data.statistics)
    ) {
      throw new BadRequestException('Statistics must be an object');
    }

    const decimalFields = new Set([
      'battingAverage', 'battingStrikeRate', 'strikeRate',
      'bowlingAverage', 'economy', 'bowlingStrikeRate',
    ]);

    for (const [key, value] of Object.entries(data.statistics)) {
      if (value === null) continue;

      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        (!decimalFields.has(key) && !Number.isSafeInteger(value))
      ) {
        throw new BadRequestException(`Invalid statistics value: ${key}`);
      }
    }

    const matches = data.statistics.matches;

    if (
      typeof matches !== 'number' ||
      !Number.isSafeInteger(matches) ||
      matches < 0
    ) {
      throw new BadRequestException('Matches must be a non-negative integer');
    }

    if (data.asOfDate) {
      const parsedDate = new Date(`${data.asOfDate}T00:00:00.000Z`);

      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(data.asOfDate) ||
        Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== data.asOfDate
      ) {
        throw new BadRequestException(
          'asOfDate must be a valid YYYY-MM-DD date',
        );
      }
    }

    const config = await this.prisma.auctionSeasonConfig.findUnique({
      where: {
        leagueId_season: {
          leagueId: 'IPL',
          season: data.season,
        },
      },
    });

    if (!config) {
      throw new BadRequestException('Season statistics cutoff is not configured');
    }

    if (!data.asOfDate) {
      throw new BadRequestException('Statistics cutoff date is required');
    }

    const cutoff = data.sourceType === 'IPL'
      ? config.iplStatsCutoffDate
      : config.domesticStatsCutoffDate;

    if (data.asOfDate > cutoff.toISOString().slice(0, 10)) {
      throw new BadRequestException('Statistics exceed the season cutoff date');
    }

    return this.prisma.playerSeasonStats.upsert({
      where: {
        playerId_season_sourceType: {
          playerId: data.playerId,
          season: data.season,
          sourceType: data.sourceType,
        },
      },

      update: {
        asOfDate: data.asOfDate
          ? new Date(`${data.asOfDate}T00:00:00.000Z`)
          : null,
        statistics: data.statistics as any,
        sourceName: data.sourceName,
        sourceUrl: data.sourceUrl,
        verified: data.verified ?? false,
        careerComplete: data.careerComplete ?? false,
        iplCareerExists:
          data.sourceType === 'IPL'
            ? data.iplCareerExists ?? null
            : null,
      },

      create: {
        playerId: data.playerId,
        season: data.season,
        sourceType: data.sourceType,
        asOfDate: data.asOfDate
          ? new Date(`${data.asOfDate}T00:00:00.000Z`)
          : null,
        statistics: data.statistics as any,
        sourceName: data.sourceName,
        sourceUrl: data.sourceUrl,
        verified: data.verified ?? false,
        careerComplete: data.careerComplete ?? false,
        iplCareerExists:
          data.sourceType === 'IPL'
            ? data.iplCareerExists ?? null
            : null,
      },
    });
  }

  async getSeasonStats(playerId: string, season: string) {
    const player = await this.prisma.player.findUnique({
      where: {
        id: playerId,
        customRetentionInventoryIdentity: { is: null },
        customFreshInventoryIdentity: { is: null },
      },
    });

    if (!player) {
      throw new NotFoundException('Player not found');
    }

    const [records, config] = await Promise.all([
      this.prisma.playerSeasonStats.findMany({
        where: {
          playerId,
          season,
        },
      }),

      this.prisma.auctionSeasonConfig.findUnique({
        where: {
          leagueId_season: {
            leagueId: 'IPL',
            season,
          },
        },
      }),
    ]);

    const priority = [
      'IPL', 'T20', 'SMAT', 'DOMESTIC_T20',
      'VIJAY_HAZARE', 'LIST_A', 'ODI', 'U19_T20', 'U19_ODI',
    ];

    const selectedStats = priority
      .map(source => records.find(record => {
        const cutoff = source === 'IPL'
          ? config?.iplStatsCutoffDate
          : config?.domesticStatsCutoffDate;

        const stats = record.statistics as Record<string, unknown>;

        return record.sourceType === source &&
          record.verified &&
          record.asOfDate &&
          cutoff &&
          record.asOfDate <= cutoff &&
          typeof stats?.matches === 'number' &&
          stats.matches > 0;
      }))
      .find(record => record !== undefined) ?? null;

    const displayStatus = selectedStats
      ? selectedStats.sourceType === 'DOMESTIC_T20'
        ? 'DOMESTIC_T20'
        : 'AVAILABLE'
      : 'N/A';

    return {
      playerId,
      playerName: player.name,
      season,
      sourceType: selectedStats?.sourceType ?? null,
      asOfDate: selectedStats?.asOfDate ?? null,
      statistics: selectedStats?.statistics ?? null,
      sourceName: selectedStats?.sourceName ?? null,
      sourceUrl: selectedStats?.sourceUrl ?? null,
      verified: selectedStats?.verified ?? false,
      careerComplete: selectedStats?.careerComplete ?? false,
      displayStatus,
    };
  }
}
