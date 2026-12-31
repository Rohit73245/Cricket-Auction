import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { map, Observable } from 'rxjs';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';

export type FreshSquadQueueMode =
  | 'ALL_PLAYERS'
  | 'SET_WISE';

export interface FreshSquadDraftInput {
  readonly name: string;
  readonly leagueId: string;
  readonly season: string;
}

export interface FreshSquadDraftResult {
  readonly auction: {
    readonly id: string;
    readonly hostUserId: string;
    readonly name: string;
    readonly leagueId: string;
    readonly season: string;
    readonly mode: 'EXISTING_LEAGUE';
    readonly format: 'FRESH_SQUAD';
    readonly status: 'DRAFT';
    readonly phase: 'IDLE';
    readonly visibility: 'PRIVATE';
    readonly rulebookId: string;
    readonly datasetId: string;
    readonly leagueRulesId: null;
    readonly queueMode: null;
    readonly excludedPlayerIds: null;
    readonly configurationLockedAt: null;
  };
  readonly snapshots: {
    readonly format: 'FRESH_SQUAD';
    readonly leagueId: string;
    readonly season: string;
    readonly rulebookId: string;
    readonly datasetId: string;
    readonly rulebookVersion: number;
    readonly datasetVersion: number;
    readonly rulebookDigest: string;
    readonly datasetDigest: string;
  };
}

export interface FreshSquadConfigurationInput {
  readonly selectedTeamCodes: readonly string[];
  readonly excludedPlayerIds: readonly string[];
  readonly queueMode: FreshSquadQueueMode;
}

export interface FreshSquadOfficialTeam {
  readonly teamCode: string;
  readonly teamName: string;
}

export interface FreshSquadOfficialPlayer {
  readonly playerId: string;
  readonly playerName: string;
  readonly nationality: string | null;
  readonly role: string | null;
  readonly classification: string | null;
  readonly isOverseas: boolean;
  readonly isIndianUncapped: boolean;
  readonly historicalTeamCode: string | null;
  readonly officialRetainedTeamCode: string | null;
  readonly isOfficialAuctionListed: boolean;
  readonly isEligibleReleasedPlayer: boolean;
  readonly basePrice: string | null;
  readonly priceSource: string | null;
  readonly officialSerial: number | null;
  readonly officialSetNumber: number | null;
  readonly officialSetCode: string | null;
}

export interface FreshSquadInitializedTeam
  extends FreshSquadOfficialTeam {
  readonly id: string;
  readonly totalPurse: string;
  readonly remainingPurse: string;
  readonly retentionDeduction: string;
}

export interface FreshSquadSetupResult {
  readonly auction: {
    readonly id: string;
    readonly name: string;
    readonly hostUserId: string;
    readonly mode: 'EXISTING_LEAGUE';
    readonly format: 'FRESH_SQUAD';
    readonly status: 'DRAFT';
    readonly phase: 'IDLE';
    readonly visibility: 'PRIVATE';
    readonly leagueId: string;
    readonly season: string;
    readonly rulebookId: string;
    readonly datasetId: string;
    readonly selectedTeams: unknown;
    readonly queueMode: FreshSquadQueueMode | null;
    readonly excludedPlayerIds: unknown;
    readonly configurationLockedAt: string | null;
    readonly queueFinalizedAt: string | null;
  };
  readonly rulebook: {
    readonly id: string;
    readonly version: number;
    readonly contentDigest: string;
    readonly currency: string;
    readonly teamPurse: string;
    readonly minimumSquadSize: number | null;
    readonly maximumSquadSize: number | null;
    readonly maximumOverseasPlayers: number | null;
    readonly minimumLocalPlayers: number | null;
    readonly minimumUnder22Players: number | null;
    readonly bidIncrements: unknown;
    readonly eligibilityPolicy: unknown;
  };
  readonly dataset: {
    readonly id: string;
    readonly version: number;
    readonly contentDigest: string;
  };
  readonly officialTeams:
    readonly FreshSquadOfficialTeam[];
  readonly officialPlayers:
    readonly FreshSquadOfficialPlayer[];
  readonly initializedTeams:
    readonly FreshSquadInitializedTeam[];
  readonly initializedPlayerCount: number;
}

export interface FreshSquadFinalizationResult {
  readonly auctionId: string;
  readonly datasetId: string;
  readonly queueMode: FreshSquadQueueMode;
  readonly playerCount: number;
  readonly firstSetNumber: number | null;
  readonly queueFinalizedAt: string;
  readonly status: 'DRAFT';
  readonly phase: 'IDLE';
}

export function validateFreshSquadDraftResponse(
  value: unknown,
  input: FreshSquadDraftInput,
): FreshSquadDraftResult {
  const fail = (): never => {
    throw new Error('Invalid Fresh Squad draft response.');
  };

  const record = (
    item: unknown,
  ): Record<string, unknown> => {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item)
    ) {
      return fail();
    }

    return item as Record<string, unknown>;
  };

  const text = (item: unknown): item is string =>
    typeof item === 'string' &&
    item.length > 0 &&
    item.trim() === item;

  const uuid = (item: unknown): boolean =>
    typeof item === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item);

  const version = (item: unknown): boolean =>
    typeof item === 'number' &&
    Number.isSafeInteger(item) &&
    item > 0;

  const response = record(value);
  const auction = record(response['auction']);
  const snapshots = record(response['snapshots']);

  if (
    !uuid(auction['id']) ||
    !uuid(auction['hostUserId']) ||
    auction['name'] !== input.name.trim() ||
    auction['leagueId'] !== input.leagueId ||
    auction['season'] !== input.season ||
    auction['mode'] !== 'EXISTING_LEAGUE' ||
    auction['format'] !== 'FRESH_SQUAD' ||
    auction['status'] !== 'DRAFT' ||
    auction['phase'] !== 'IDLE' ||
    auction['visibility'] !== 'PRIVATE' ||
    auction['leagueRulesId'] !== null ||
    auction['queueMode'] !== null ||
    auction['excludedPlayerIds'] !== null ||
    auction['configurationLockedAt'] !== null ||
    !text(auction['rulebookId']) ||
    !text(auction['datasetId']) ||
    snapshots['format'] !== 'FRESH_SQUAD' ||
    snapshots['leagueId'] !== input.leagueId ||
    snapshots['season'] !== input.season ||
    snapshots['rulebookId'] !== auction['rulebookId'] ||
    snapshots['datasetId'] !== auction['datasetId'] ||
    !version(snapshots['rulebookVersion']) ||
    !version(snapshots['datasetVersion']) ||
    !text(snapshots['rulebookDigest']) ||
    !text(snapshots['datasetDigest'])
  ) {
    return fail();
  }

  return value as FreshSquadDraftResult;
}

export function validateFreshSquadSetupResponse(
  value: unknown,
  auctionId: string,
): FreshSquadSetupResult {
  const fail = (): never => {
    throw new Error('Invalid Fresh Squad setup response.');
  };

  const record = (
    item: unknown,
  ): Record<string, unknown> => {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item)
    ) {
      return fail();
    }

    return item as Record<string, unknown>;
  };

  const text = (item: unknown): item is string =>
    typeof item === 'string' &&
    item.length > 0 &&
    item.trim() === item;

  const nullableText = (item: unknown): boolean =>
    item === null || text(item);

  const integer = (item: unknown): boolean =>
    typeof item === 'number' &&
    Number.isSafeInteger(item) &&
    item >= 0;

  const money = (item: unknown): boolean =>
    typeof item === 'string' &&
    /^[0-9]+(?:[.][0-9]{1,2})?$/.test(item);

  const version = (item: unknown): boolean =>
    typeof item === 'number' &&
    Number.isSafeInteger(item) &&
    item > 0;

  const uuid = (item: unknown): boolean =>
    typeof item === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item);

  const nullableInteger = (item: unknown): boolean =>
    item === null || integer(item);

  const nullableDate = (item: unknown): boolean =>
    item === null ||
    (
      typeof item === 'string' &&
      Number.isFinite(Date.parse(item))
    );

  const response = record(value);
  const auction = record(response['auction']);
  const rulebook = record(response['rulebook']);
  const dataset = record(response['dataset']);

  if (
    auction['id'] !== auctionId.toLowerCase() ||
    !uuid(auction['id']) ||
    !uuid(auction['hostUserId']) ||
    !text(auction['name']) ||
    !text(auction['leagueId']) ||
    !text(auction['season']) ||
    auction['format'] !== 'FRESH_SQUAD' ||
    auction['mode'] !== 'EXISTING_LEAGUE' ||
    auction['status'] !== 'DRAFT' ||
    auction['phase'] !== 'IDLE' ||
    auction['visibility'] !== 'PRIVATE' ||
    !text(auction['rulebookId']) ||
    !text(auction['datasetId']) ||
    rulebook['id'] !== auction['rulebookId'] ||
    dataset['id'] !== auction['datasetId'] ||
    !version(rulebook['version']) ||
    !version(dataset['version']) ||
    !text(rulebook['contentDigest']) ||
    !text(dataset['contentDigest']) ||
    !text(rulebook['currency']) ||
    !money(rulebook['teamPurse']) ||
    !nullableInteger(rulebook['minimumSquadSize']) ||
    !nullableInteger(rulebook['maximumSquadSize']) ||
    !nullableInteger(rulebook['maximumOverseasPlayers']) ||
    !nullableInteger(rulebook['minimumLocalPlayers']) ||
    !nullableInteger(rulebook['minimumUnder22Players']) ||
    !nullableDate(auction['configurationLockedAt']) ||
    !nullableDate(auction['queueFinalizedAt']) ||
    ![null, 'ALL_PLAYERS', 'SET_WISE'].includes(
      auction['queueMode'] as string | null,
    ) ||
    !Array.isArray(response['officialTeams']) ||
    !Array.isArray(response['officialPlayers']) ||
    !Array.isArray(response['initializedTeams']) ||
    !integer(response['initializedPlayerCount'])
  ) {
    return fail();
  }

  const teamCodes = new Set<string>();

  for (const item of response['officialTeams']) {
    const team = record(item);
    const code = team['teamCode'];

    if (
      !text(code) ||
      !text(team['teamName']) ||
      teamCodes.has(code)
    ) {
      return fail();
    }

    teamCodes.add(code);
  }

  const playerIds = new Set<string>();

  for (const item of response['officialPlayers']) {
    const player = record(item);
    const id = player['playerId'];

    if (
      !text(id) ||
      !text(player['playerName']) ||
      playerIds.has(id) ||
      !nullableText(player['nationality']) ||
      !nullableText(player['role']) ||
      !nullableText(player['classification']) ||
      !nullableText(player['historicalTeamCode']) ||
      !nullableText(player['officialRetainedTeamCode']) ||
      !nullableText(player['priceSource']) ||
      !nullableText(player['officialSetCode']) ||
      !nullableInteger(player['officialSerial']) ||
      !nullableInteger(player['officialSetNumber']) ||
      typeof player['isOverseas'] !== 'boolean' ||
      typeof player['isIndianUncapped'] !== 'boolean' ||
      typeof player['isOfficialAuctionListed'] !== 'boolean' ||
      typeof player['isEligibleReleasedPlayer'] !== 'boolean' ||
      (
        player['basePrice'] !== null &&
        !money(player['basePrice'])
      )
    ) {
      return fail();
    }

    playerIds.add(id);
  }

  const initializedCodes = new Set<string>();

  for (const item of response['initializedTeams']) {
    const team = record(item);
    const code = team['teamCode'];

    if (
      !text(code) ||
      !teamCodes.has(code) ||
      initializedCodes.has(code) ||
      !text(team['id']) ||
      !text(team['teamName']) ||
      !money(team['totalPurse']) ||
      !money(team['remainingPurse']) ||
      !money(team['retentionDeduction'])
    ) {
      return fail();
    }

    initializedCodes.add(code);
  }

  return value as FreshSquadSetupResult;
}


export type FreshSquadDraftStage =
  'CONFIGURATION' | 'INITIALIZED' | 'FINALIZED';

export interface FreshSquadDraftSummary {
  readonly id: string;
  readonly name: string;
  readonly leagueId: string;
  readonly season: string;
  readonly status: 'DRAFT';
  readonly stage: FreshSquadDraftStage;
}

export function validateFreshSquadDraftList(
  value: unknown,
): readonly FreshSquadDraftSummary[] {
  if (!Array.isArray(value)) {
    throw new Error('Invalid Fresh Squad draft list.');
  }

  const ids = new Set<string>();

  const text = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.trim() === v;

  return Object.freeze(value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid Fresh Squad draft.');
    }

    const row = item as Record<string, unknown>;

    if (
      !text(row['id']) ||
      row['id'].length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row['id']) ||
      !text(row['name']) ||
      !text(row['leagueId']) ||
      !text(row['season']) ||
      row['status'] !== 'DRAFT' ||
      (
        row['stage'] !== 'CONFIGURATION' &&
        row['stage'] !== 'INITIALIZED' &&
        row['stage'] !== 'FINALIZED'
      )
    ) {
      throw new Error('Invalid Fresh Squad draft.');
    }

    const id = row['id'].toLowerCase();

    if (ids.has(id)) {
      throw new Error('Duplicate Fresh Squad draft.');
    }

    ids.add(id);

    return Object.freeze({
      id,
      name: row['name'],
      leagueId: row['leagueId'],
      season: row['season'],
      status: 'DRAFT' as const,
      stage: row['stage'],
    });
  }));
}

@Injectable({ providedIn: 'root' })
export class FreshSquadApiService {

  listDrafts(): Observable<readonly FreshSquadDraftSummary[]> {
    return this.http.get<unknown>(
      `${this.apiUrl}/fresh-squad/drafts`,
      { context: this.protectedContext() },
    ).pipe(map(validateFreshSquadDraftList));
  }


  private readonly http = inject(HttpClient);

  private readonly apiUrl =
    'http://localhost:3000/api/v1/auctions';

  private protectedContext(): HttpContext {
    return new HttpContext().set(AUTH_REQUIRED, true);
  }

  private auctionUrl(auctionId: string): string {
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
      typeof auctionId !== 'string' ||
      auctionId.length !== 36 ||
      !uuid.test(auctionId)
    ) {
      throw new Error('Invalid auction ID.');
    }

    return `${this.apiUrl}/${auctionId.toLowerCase()}`;
  }

  createDraft(
    input: FreshSquadDraftInput,
  ): Observable<FreshSquadDraftResult> {
    return this.http.post<unknown>(
      `${this.apiUrl}/fresh-squad`,
      {
        name: input.name,
        leagueId: input.leagueId,
        season: input.season,
      },
      { context: this.protectedContext() },
    ).pipe(
      map(response =>
        validateFreshSquadDraftResponse(response, input),
      ),
    );
  }

  getSetup(
    auctionId: string,
  ): Observable<FreshSquadSetupResult> {
    const url = this.auctionUrl(auctionId);

    return this.http.get<unknown>(
      `${url}/fresh-squad/setup`,
      { context: this.protectedContext() },
    ).pipe(
      map(response =>
        validateFreshSquadSetupResponse(
          response,
          auctionId,
        ),
      ),
    );
  }

  saveConfiguration(
    auctionId: string,
    input: FreshSquadConfigurationInput,
  ): Observable<FreshSquadConfigurationInput> {
    return this.http.put<FreshSquadConfigurationInput>(
      `${this.auctionUrl(auctionId)}/configuration`,
      {
        selectedTeamCodes: [...input.selectedTeamCodes],
        excludedPlayerIds: [...input.excludedPlayerIds],
        queueMode: input.queueMode,
      },
      { context: this.protectedContext() },
    );
  }

  initializeDraft(
    auctionId: string,
  ): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.auctionUrl(auctionId)}/initialize`,
      {},
      { context: this.protectedContext() },
    );
  }

  finalizeQueue(
    auctionId: string,
  ): Observable<FreshSquadFinalizationResult> {
    return this.http.post<FreshSquadFinalizationResult>(
      `${this.auctionUrl(auctionId)}/finalize-queue`,
      {},
      { context: this.protectedContext() },
    );
  }
}
