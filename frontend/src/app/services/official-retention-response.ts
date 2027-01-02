import type {
  FreshSquadConfigurationInput,
  FreshSquadDraftInput,
  FreshSquadQueueMode,
} from './fresh-squad-api';

export type OfficialRetentionPlayerRole =
  | 'BATTER'
  | 'BOWLER'
  | 'ALL_ROUNDER'
  | 'WICKET_KEEPER';

export type OfficialRetentionPlayerClassification =
  | 'CAPPED'
  | 'UNCAPPED'
  | 'ASSOCIATE';

export interface OfficialRetentionSnapshots {
  readonly format: 'OFFICIAL_RETENTION';
  readonly leagueId: string;
  readonly season: string;
  readonly rulebookId: string;
  readonly datasetId: string;
  readonly rulebookVersion: number;
  readonly datasetVersion: number;
  readonly rulebookDigest: string;
  readonly datasetDigest: string;
}

export interface OfficialRetentionDraftResult {
  readonly auctionId: string;
  readonly name: string;
  readonly format: 'OFFICIAL_RETENTION';
  readonly status: 'DRAFT';
  readonly snapshots: OfficialRetentionSnapshots;
}

export interface OfficialRetentionConfiguration {
  readonly selectedTeamCodes: readonly string[];
  readonly excludedPlayerIds: readonly [];
  readonly queueMode: FreshSquadQueueMode;
}

export interface OfficialRetentionRulebook {
  readonly currency: string;
  readonly teamPurse: string;
  readonly minimumSquadSize: number;
  readonly maximumSquadSize: number | null;
  readonly maximumOverseasPlayers: number | null;
}

export interface OfficialRetentionTeam {
  readonly teamCode: string;
  readonly teamName: string;
  readonly officialTotalSpent: string | null;
  readonly officialRemainingPurse: string | null;
  readonly officialRetainedCount: number | null;
}

export interface OfficialRetentionPlayer {
  readonly playerId: string;
  readonly playerName: string;
  readonly role: OfficialRetentionPlayerRole;
  readonly nationality: string;
  readonly classification: OfficialRetentionPlayerClassification | null;
  readonly isOverseas: boolean | null;
  readonly officialRetainedTeamCode: string | null;
  readonly officialSalary: string | null;
  readonly officialRetentionDeduction: string | null;
  readonly basePrice: string | null;
  readonly isOfficialAuctionListed: boolean;
  readonly officialSerial: number | null;
  readonly officialSetNumber: number | null;
  readonly officialSetCode: string | null;
}

export interface OfficialRetentionSetupResult {
  readonly auctionId: string;
  readonly name: string;
  readonly snapshots: OfficialRetentionSnapshots;
  readonly configuration: OfficialRetentionConfiguration | null;
  readonly rulebook: OfficialRetentionRulebook;
  readonly teams: readonly OfficialRetentionTeam[];
  readonly players: readonly OfficialRetentionPlayer[];
}

export interface OfficialRetentionInitializeResult {
  readonly auctionId: string;
  readonly initialized: true;
}

export interface OfficialRetentionInitializedRetainedPlayer {
  readonly playerId: string;
  readonly playerName: string;
  readonly role: OfficialRetentionPlayerRole;
  readonly nationality: string;
  readonly classification: OfficialRetentionPlayerClassification | null;
  readonly isOverseas: boolean;
  readonly officialSalary: string;
  readonly officialRetentionDeduction: string;
}

export interface OfficialRetentionInitializedTeam {
  readonly teamCode: string;
  readonly teamName: string;
  readonly officialTotalSpent: string;
  readonly officialRemainingPurse: string;
  readonly officialRetainedCount: number;
  readonly retainedPlayers: readonly OfficialRetentionInitializedRetainedPlayer[];
}

export interface OfficialRetentionInitializedState {
  readonly auctionId: string;
  readonly name: string;
  readonly format: 'OFFICIAL_RETENTION';
  readonly status: 'DRAFT';
  readonly phase: 'IDLE';
  readonly initialized: true;
  readonly configurationLockedAt: string;
  readonly queueFinalized: false;
  readonly snapshots: OfficialRetentionSnapshots;
  readonly configuration: OfficialRetentionConfiguration;
  readonly rulebook: OfficialRetentionRulebook;
  readonly teams: readonly OfficialRetentionInitializedTeam[];
  readonly retainedPlayerCount: number;
  readonly excludedNonParticipatingRetainedCount: number;
  readonly eligiblePoolCount: number;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const DIGEST = /^[0-9a-f]{64}$/i;
const DECIMAL = /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

const ROLES: ReadonlySet<string> = new Set<OfficialRetentionPlayerRole>([
  'BATTER',
  'BOWLER',
  'ALL_ROUNDER',
  'WICKET_KEEPER',
]);

const CLASSIFICATIONS: ReadonlySet<string> = new Set<OfficialRetentionPlayerClassification>([
  'CAPPED',
  'UNCAPPED',
  'ASSOCIATE',
]);

const QUEUE_MODES: ReadonlySet<string> = new Set<FreshSquadQueueMode>([
  'ALL_PLAYERS',
  'SET_WISE',
]);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  row: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const actual = Object.keys(row).sort();
  const wanted = [...expected].sort();

  if (
    actual.length !== wanted.length ||
    actual.some((key, index) => key !== wanted[index])
  ) {
    throw new Error(`Invalid ${label} fields.`);
  }
}

function uuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    UUID.test(value) &&
    value.toLowerCase() !== NIL_UUID
  );
}

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    !value.includes('\0')
  );
}

function nullableText(value: unknown): value is string | null {
  return value === null || text(value);
}

function positiveInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function nonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function nullablePositiveInteger(value: unknown): value is number | null {
  return value === null || positiveInteger(value);
}

function nullableNonNegativeInteger(value: unknown): value is number | null {
  return value === null || nonNegativeInteger(value);
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && DIGEST.test(value);
}

function decimal(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL.test(value);
}

function nullableDecimal(value: unknown): value is string | null {
  return value === null || decimal(value);
}

export function decimalToMinorUnits(value: string): bigint {
  if (!decimal(value)) {
    throw new Error('Invalid monetary amount.');
  }
  const [whole, fraction] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction);
}

function positiveDecimal(value: unknown): value is string {
  return decimal(value) && decimalToMinorUnits(value) > 0n;
}

function sameTeamSet(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  if (actual.length !== expected.length) {
    return false;
  }
  const set = new Set(expected);
  return actual.every(code => set.has(code));
}

function validateSnapshots(value: unknown): OfficialRetentionSnapshots {
  const snapshot = record(value, 'Official Retention snapshots');
  exactKeys(
    snapshot,
    [
      'format',
      'leagueId',
      'season',
      'rulebookId',
      'datasetId',
      'rulebookVersion',
      'datasetVersion',
      'rulebookDigest',
      'datasetDigest',
    ],
    'Official Retention snapshots',
  );

  if (
    snapshot['format'] !== 'OFFICIAL_RETENTION' ||
    !text(snapshot['leagueId']) ||
    !text(snapshot['season']) ||
    !text(snapshot['rulebookId']) ||
    !text(snapshot['datasetId']) ||
    !positiveInteger(snapshot['rulebookVersion']) ||
    !positiveInteger(snapshot['datasetVersion']) ||
    !digest(snapshot['rulebookDigest']) ||
    !digest(snapshot['datasetDigest'])
  ) {
    throw new Error('Invalid Official Retention snapshots.');
  }

  return Object.freeze({
    format: 'OFFICIAL_RETENTION' as const,
    leagueId: snapshot['leagueId'],
    season: snapshot['season'],
    rulebookId: snapshot['rulebookId'],
    datasetId: snapshot['datasetId'],
    rulebookVersion: snapshot['rulebookVersion'],
    datasetVersion: snapshot['datasetVersion'],
    rulebookDigest: snapshot['rulebookDigest'],
    datasetDigest: snapshot['datasetDigest'],
  });
}

function validateConfiguration(
  value: unknown,
  allowedTeamCodes?: ReadonlySet<string>,
): OfficialRetentionConfiguration {
  const config = record(value, 'Official Retention configuration');
  exactKeys(
    config,
    ['selectedTeamCodes', 'excludedPlayerIds', 'queueMode'],
    'Official Retention configuration',
  );

  const selected = config['selectedTeamCodes'];
  const excluded = config['excludedPlayerIds'];
  const queueMode = config['queueMode'];

  if (
    !Array.isArray(selected) ||
    selected.length < 2 ||
    !Array.isArray(excluded) ||
    excluded.length !== 0 ||
    typeof queueMode !== 'string' ||
    !QUEUE_MODES.has(queueMode)
  ) {
    throw new Error('Invalid Official Retention configuration.');
  }

  const seen = new Set<string>();
  const normalizedTeams: string[] = [];

  for (const item of selected) {
    if (
      !text(item) ||
      seen.has(item) ||
      (allowedTeamCodes !== undefined && !allowedTeamCodes.has(item))
    ) {
      throw new Error('Invalid Official Retention team selection.');
    }
    seen.add(item);
    normalizedTeams.push(item);
  }

  return Object.freeze({
    selectedTeamCodes: Object.freeze(normalizedTeams),
    excludedPlayerIds: Object.freeze([]) as readonly [],
    queueMode: queueMode as FreshSquadQueueMode,
  });
}

export function validateOfficialRetentionDraftResponse(
  value: unknown,
  input: FreshSquadDraftInput,
): OfficialRetentionDraftResult {
  const row = record(value, 'Official Retention response');
  const snapshot = record(row['snapshots'], 'Official Retention response');

  if (
    !uuid(row['auctionId']) ||
    row['name'] !== input.name.trim() ||
    row['format'] !== 'OFFICIAL_RETENTION' ||
    row['status'] !== 'DRAFT' ||
    snapshot['format'] !== 'OFFICIAL_RETENTION' ||
    snapshot['leagueId'] !== input.leagueId.trim() ||
    snapshot['season'] !== input.season.trim() ||
    !text(snapshot['rulebookId']) ||
    !text(snapshot['datasetId']) ||
    !positiveInteger(snapshot['rulebookVersion']) ||
    !positiveInteger(snapshot['datasetVersion']) ||
    !digest(snapshot['rulebookDigest']) ||
    !digest(snapshot['datasetDigest'])
  ) {
    throw new Error('Invalid Official Retention draft response.');
  }

  return value as OfficialRetentionDraftResult;
}

export function validateOfficialRetentionConfigurationResponse(
  value: unknown,
  expected: FreshSquadConfigurationInput,
): OfficialRetentionConfiguration {
  if (
    !Array.isArray(expected.excludedPlayerIds) ||
    expected.excludedPlayerIds.length !== 0
  ) {
    throw new Error('Official Retention player exclusions are not supported.');
  }

  const validated = validateConfiguration(value);

  if (
    validated.queueMode !== expected.queueMode ||
    !sameTeamSet(validated.selectedTeamCodes, expected.selectedTeamCodes)
  ) {
    throw new Error('Official Retention configuration response mismatch.');
  }

  return validated;
}

export function validateOfficialRetentionInitializeResponse(
  value: unknown,
  expectedAuctionId: string,
): OfficialRetentionInitializeResult {
  if (!uuid(expectedAuctionId)) {
    throw new Error('Invalid auction ID.');
  }

  const row = record(value, 'Official Retention initialize response');
  exactKeys(
    row,
    ['auctionId', 'initialized'],
    'Official Retention initialize response',
  );

  if (
    !uuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    row['initialized'] !== true
  ) {
    throw new Error('Invalid Official Retention initialize response.');
  }

  return Object.freeze({
    auctionId: row['auctionId'].toLowerCase(),
    initialized: true as const,
  });
}

export function validateOfficialRetentionSetupResponse(
  value: unknown,
  expectedAuctionId: string,
): OfficialRetentionSetupResult {
  if (!uuid(expectedAuctionId)) {
    throw new Error('Invalid auction ID.');
  }

  const row = record(value, 'Official Retention setup response');
  exactKeys(
    row,
    [
      'auctionId',
      'name',
      'snapshots',
      'configuration',
      'rulebook',
      'teams',
      'players',
    ],
    'Official Retention setup response',
  );

  if (
    !uuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    !text(row['name'])
  ) {
    throw new Error('Invalid Official Retention draft identity.');
  }

  const snapshots = validateSnapshots(row['snapshots']);

  const rulebookRow = record(row['rulebook'], 'Official Retention rulebook');
  exactKeys(
    rulebookRow,
    [
      'currency',
      'teamPurse',
      'minimumSquadSize',
      'maximumSquadSize',
      'maximumOverseasPlayers',
    ],
    'Official Retention rulebook',
  );

  if (
    !text(rulebookRow['currency']) ||
    !positiveDecimal(rulebookRow['teamPurse']) ||
    !nonNegativeInteger(rulebookRow['minimumSquadSize']) ||
    !nullablePositiveInteger(rulebookRow['maximumSquadSize']) ||
    !nullableNonNegativeInteger(rulebookRow['maximumOverseasPlayers']) ||
    (
      rulebookRow['maximumSquadSize'] !== null &&
      rulebookRow['maximumSquadSize'] < rulebookRow['minimumSquadSize']
    )
  ) {
    throw new Error('Invalid Official Retention rulebook.');
  }

  const rulebook: OfficialRetentionRulebook = Object.freeze({
    currency: rulebookRow['currency'],
    teamPurse: rulebookRow['teamPurse'],
    minimumSquadSize: rulebookRow['minimumSquadSize'],
    maximumSquadSize: rulebookRow['maximumSquadSize'],
    maximumOverseasPlayers: rulebookRow['maximumOverseasPlayers'],
  });

  const purseMinor = decimalToMinorUnits(rulebook.teamPurse);

  if (!Array.isArray(row['teams']) || row['teams'].length === 0) {
    throw new Error('Invalid Official Retention teams.');
  }

  const teamCodes = new Set<string>();
  const teams: OfficialRetentionTeam[] = [];

  for (const item of row['teams']) {
    const team = record(item, 'Official Retention team');
    exactKeys(
      team,
      [
        'teamCode',
        'teamName',
        'officialTotalSpent',
        'officialRemainingPurse',
        'officialRetainedCount',
      ],
      'Official Retention team',
    );

    if (
      !text(team['teamCode']) ||
      !text(team['teamName']) ||
      teamCodes.has(team['teamCode']) ||
      !nullableDecimal(team['officialTotalSpent']) ||
      !nullableDecimal(team['officialRemainingPurse']) ||
      !nullableNonNegativeInteger(team['officialRetainedCount'])
    ) {
      throw new Error('Invalid Official Retention team.');
    }

    if (
      team['officialTotalSpent'] !== null &&
      team['officialRemainingPurse'] !== null &&
      decimalToMinorUnits(team['officialTotalSpent']) +
        decimalToMinorUnits(team['officialRemainingPurse']) !== purseMinor
    ) {
      throw new Error('Official team purse reconciliation mismatch.');
    }

    teamCodes.add(team['teamCode']);
    teams.push(Object.freeze({
      teamCode: team['teamCode'],
      teamName: team['teamName'],
      officialTotalSpent: team['officialTotalSpent'],
      officialRemainingPurse: team['officialRemainingPurse'],
      officialRetainedCount: team['officialRetainedCount'],
    }));
  }

  if (!Array.isArray(row['players'])) {
    throw new Error('Invalid Official Retention players.');
  }

  const playerIds = new Set<string>();
  const players: OfficialRetentionPlayer[] = [];

  for (const item of row['players']) {
    const player = record(item, 'Official Retention player');
    exactKeys(
      player,
      [
        'playerId',
        'playerName',
        'role',
        'nationality',
        'classification',
        'isOverseas',
        'officialRetainedTeamCode',
        'officialSalary',
        'officialRetentionDeduction',
        'basePrice',
        'isOfficialAuctionListed',
        'officialSerial',
        'officialSetNumber',
        'officialSetCode',
      ],
      'Official Retention player',
    );

    if (
      !uuid(player['playerId']) ||
      !text(player['playerName']) ||
      typeof player['role'] !== 'string' ||
      !ROLES.has(player['role']) ||
      !text(player['nationality']) ||
      (
        player['classification'] !== null &&
        (
          typeof player['classification'] !== 'string' ||
          !CLASSIFICATIONS.has(player['classification'])
        )
      ) ||
      (player['isOverseas'] !== null && typeof player['isOverseas'] !== 'boolean') ||
      !nullableText(player['officialRetainedTeamCode']) ||
      !nullableDecimal(player['officialSalary']) ||
      !nullableDecimal(player['officialRetentionDeduction']) ||
      !nullableDecimal(player['basePrice']) ||
      typeof player['isOfficialAuctionListed'] !== 'boolean' ||
      !nullablePositiveInteger(player['officialSerial']) ||
      !nullablePositiveInteger(player['officialSetNumber']) ||
      !nullableText(player['officialSetCode'])
    ) {
      throw new Error('Invalid Official Retention player.');
    }

    const normalizedPlayerId = player['playerId'].toLowerCase();

    if (playerIds.has(normalizedPlayerId)) {
      throw new Error('Duplicate Official Retention player.');
    }

    if (
      player['officialRetainedTeamCode'] !== null &&
      !teamCodes.has(player['officialRetainedTeamCode'])
    ) {
      throw new Error('Unknown official retained team.');
    }

    if (
      player['officialRetainedTeamCode'] === null &&
      player['isOfficialAuctionListed'] &&
      !positiveDecimal(player['basePrice'])
    ) {
      throw new Error('Invalid official auction base price.');
    }

    playerIds.add(normalizedPlayerId);
    players.push(Object.freeze({
      playerId: normalizedPlayerId,
      playerName: player['playerName'],
      role: player['role'] as OfficialRetentionPlayerRole,
      nationality: player['nationality'],
      classification:
        player['classification'] as OfficialRetentionPlayerClassification | null,
      isOverseas: player['isOverseas'],
      officialRetainedTeamCode: player['officialRetainedTeamCode'],
      officialSalary: player['officialSalary'],
      officialRetentionDeduction: player['officialRetentionDeduction'],
      basePrice: player['basePrice'],
      isOfficialAuctionListed: player['isOfficialAuctionListed'],
      officialSerial: player['officialSerial'],
      officialSetNumber: player['officialSetNumber'],
      officialSetCode: player['officialSetCode'],
    }));
  }

  const configuration =
    row['configuration'] === null
      ? null
      : validateConfiguration(row['configuration'], teamCodes);

  return Object.freeze({
    auctionId: row['auctionId'].toLowerCase(),
    name: row['name'],
    snapshots,
    configuration,
    rulebook,
    teams: Object.freeze(teams),
    players: Object.freeze(players),
  });
}

function isoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

export function validateOfficialRetentionInitializedResponse(
  value: unknown,
  expectedAuctionId: string,
): OfficialRetentionInitializedState {
  if (!uuid(expectedAuctionId)) {
    throw new Error('Invalid auction ID.');
  }

  const row = record(value, 'Official Retention initialized response');
  exactKeys(
    row,
    [
      'auctionId',
      'name',
      'format',
      'status',
      'phase',
      'initialized',
      'configurationLockedAt',
      'queueFinalized',
      'snapshots',
      'configuration',
      'rulebook',
      'teams',
      'retainedPlayerCount',
      'excludedNonParticipatingRetainedCount',
      'eligiblePoolCount',
    ],
    'Official Retention initialized response',
  );

  if (
    !uuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    !text(row['name']) ||
    row['format'] !== 'OFFICIAL_RETENTION' ||
    row['status'] !== 'DRAFT' ||
    row['phase'] !== 'IDLE' ||
    row['initialized'] !== true ||
    !isoTimestamp(row['configurationLockedAt']) ||
    row['queueFinalized'] !== false ||
    !nonNegativeInteger(row['retainedPlayerCount']) ||
    !nonNegativeInteger(row['excludedNonParticipatingRetainedCount']) ||
    !positiveInteger(row['eligiblePoolCount'])
  ) {
    throw new Error('Invalid Official Retention initialized state.');
  }

  const snapshots = validateSnapshots(row['snapshots']);

  const rulebookRow = record(row['rulebook'], 'Official Retention rulebook');
  exactKeys(
    rulebookRow,
    [
      'currency',
      'teamPurse',
      'minimumSquadSize',
      'maximumSquadSize',
      'maximumOverseasPlayers',
    ],
    'Official Retention rulebook',
  );

  if (
    !text(rulebookRow['currency']) ||
    !positiveDecimal(rulebookRow['teamPurse']) ||
    !nonNegativeInteger(rulebookRow['minimumSquadSize']) ||
    !positiveInteger(rulebookRow['maximumSquadSize']) ||
    !nullableNonNegativeInteger(rulebookRow['maximumOverseasPlayers']) ||
    rulebookRow['maximumSquadSize'] < rulebookRow['minimumSquadSize']
  ) {
    throw new Error('Invalid Official Retention rulebook.');
  }

  const rulebook: OfficialRetentionRulebook = Object.freeze({
    currency: rulebookRow['currency'],
    teamPurse: rulebookRow['teamPurse'],
    minimumSquadSize: rulebookRow['minimumSquadSize'],
    maximumSquadSize: rulebookRow['maximumSquadSize'],
    maximumOverseasPlayers: rulebookRow['maximumOverseasPlayers'],
  });

  const purseMinor = decimalToMinorUnits(rulebook.teamPurse);

  if (!Array.isArray(row['teams']) || row['teams'].length < 2) {
    throw new Error('Invalid Official Retention initialized teams.');
  }

  const teamCodes = new Set<string>();
  const seenRetainedIds = new Set<string>();
  const teams: OfficialRetentionInitializedTeam[] = [];
  let totalRetainedCount = 0;

  for (const item of row['teams']) {
    const team = record(item, 'Official Retention initialized team');
    exactKeys(
      team,
      [
        'teamCode',
        'teamName',
        'officialTotalSpent',
        'officialRemainingPurse',
        'officialRetainedCount',
        'retainedPlayers',
      ],
      'Official Retention initialized team',
    );

    if (
      !text(team['teamCode']) ||
      !text(team['teamName']) ||
      teamCodes.has(team['teamCode']) ||
      !decimal(team['officialTotalSpent']) ||
      !decimal(team['officialRemainingPurse']) ||
      !nonNegativeInteger(team['officialRetainedCount']) ||
      !Array.isArray(team['retainedPlayers'])
    ) {
      throw new Error('Invalid Official Retention initialized team.');
    }

    const totalSpentMinor = decimalToMinorUnits(team['officialTotalSpent']);
    const remainingMinor = decimalToMinorUnits(team['officialRemainingPurse']);
    if (totalSpentMinor + remainingMinor !== purseMinor) {
      throw new Error('Official initialized team purse reconciliation mismatch.');
    }

    const retainedPlayers: OfficialRetentionInitializedRetainedPlayer[] = [];
    let teamDeductionSum = 0n;

    for (const playerItem of team['retainedPlayers']) {
      const player = record(playerItem, 'Official Retention retained player');
      exactKeys(
        player,
        [
          'playerId',
          'playerName',
          'role',
          'nationality',
          'classification',
          'isOverseas',
          'officialSalary',
          'officialRetentionDeduction',
        ],
        'Official Retention retained player',
      );

      if (
        !uuid(player['playerId']) ||
        !text(player['playerName']) ||
        typeof player['role'] !== 'string' ||
        !ROLES.has(player['role']) ||
        !text(player['nationality']) ||
        (
          player['classification'] !== null &&
          (
            typeof player['classification'] !== 'string' ||
            !CLASSIFICATIONS.has(player['classification'])
          )
        ) ||
        typeof player['isOverseas'] !== 'boolean' ||
        !decimal(player['officialSalary']) ||
        !decimal(player['officialRetentionDeduction'])
      ) {
        throw new Error('Invalid Official Retention retained player.');
      }

      const playerId = player['playerId'].toLowerCase();
      if (seenRetainedIds.has(playerId)) {
        throw new Error('Duplicate Official Retention retained player.');
      }

      seenRetainedIds.add(playerId);
      teamDeductionSum += decimalToMinorUnits(player['officialRetentionDeduction']);

      retainedPlayers.push(Object.freeze({
        playerId,
        playerName: player['playerName'],
        role: player['role'] as OfficialRetentionPlayerRole,
        nationality: player['nationality'],
        classification:
          player['classification'] as OfficialRetentionPlayerClassification | null,
        isOverseas: player['isOverseas'],
        officialSalary: player['officialSalary'],
        officialRetentionDeduction: player['officialRetentionDeduction'],
      }));
    }

    if (
      retainedPlayers.length !== team['officialRetainedCount'] ||
      teamDeductionSum !== totalSpentMinor
    ) {
      throw new Error('Official initialized retained roster reconciliation mismatch.');
    }

    totalRetainedCount += retainedPlayers.length;
    teamCodes.add(team['teamCode']);

    teams.push(Object.freeze({
      teamCode: team['teamCode'],
      teamName: team['teamName'],
      officialTotalSpent: team['officialTotalSpent'],
      officialRemainingPurse: team['officialRemainingPurse'],
      officialRetainedCount: team['officialRetainedCount'],
      retainedPlayers: Object.freeze(retainedPlayers),
    }));
  }

  if (totalRetainedCount !== row['retainedPlayerCount']) {
    throw new Error('Official initialized retained player count mismatch.');
  }

  const configuration = validateConfiguration(row['configuration'], teamCodes);
  if (!sameTeamSet(configuration.selectedTeamCodes, [...teamCodes])) {
    throw new Error('Official initialized team selection mismatch.');
  }

  return Object.freeze({
    auctionId: row['auctionId'].toLowerCase(),
    name: row['name'],
    format: 'OFFICIAL_RETENTION' as const,
    status: 'DRAFT' as const,
    phase: 'IDLE' as const,
    initialized: true as const,
    configurationLockedAt: row['configurationLockedAt'],
    queueFinalized: false as const,
    snapshots,
    configuration,
    rulebook,
    teams: Object.freeze(teams),
    retainedPlayerCount: row['retainedPlayerCount'],
    excludedNonParticipatingRetainedCount:
      row['excludedNonParticipatingRetainedCount'],
    eligiblePoolCount: row['eligiblePoolCount'],
  });
}
