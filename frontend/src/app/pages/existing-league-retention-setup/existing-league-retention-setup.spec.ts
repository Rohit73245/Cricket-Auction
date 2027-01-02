import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
} from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExistingLeagueRetentionSetup } from './existing-league-retention-setup';
import { ExistingLeagueRetentionApiService } from '../../services/existing-league-retention-api';

describe('ExistingLeagueRetentionSetup', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const api = {
    readSetup: vi.fn(),
    saveConfiguration: vi.fn(),
    createInvitation: vi.fn(),
    listInvitations: vi.fn(),
    revokeInvitation: vi.fn(),
    acceptInvitation: vi.fn(),
    readReadiness: vi.fn(),
    readTeamDecision: vi.fn(),
    submitTeamDecision: vi.fn(),
    finalizeDraft: vi.fn(),
    readInitialized: vi.fn(),
    finalizeQueue: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    api.readSetup.mockReturnValue(
      of({
        auctionId: id,
        name: 'League Custom Retention',
        revision: 1,
        contentDigest: 'a'.repeat(64),
        configuration: {
          selectedTeamCodes: ['MI', 'CSK'],
          excludedPlayerIds: [],
          queueMode: 'SET_WISE',
        },
        rulebookId: 'rb-1',
        datasetId: 'ds-1',
        teams: [
          { teamCode: 'MI', teamName: 'Mumbai Indians' },
          { teamCode: 'CSK', teamName: 'Chennai Super Kings' },
        ],
        players: [],
        rulebook: {
          currency: 'INR',
          teamPurse: '1200000000.00',
          maximumSquadSize: 25,
          retentionPolicy: { maximumTotal: 6 },
        },
      }),
    );
    api.readReadiness.mockReturnValue(
      of({
        auctionId: id,
        draftRevision: 1,
        draftDigest: 'a'.repeat(64),
        teams: [
          {
            teamCode: 'MI',
            ownerUserId: 'u-1',
            invitationId: 'i-1',
            invitationStatus: 'ACCEPTED',
            recipientId: 'u-1',
            finalized: true,
          },
          {
            teamCode: 'CSK',
            ownerUserId: 'u-2',
            invitationId: 'i-2',
            invitationStatus: 'ACCEPTED',
            recipientId: 'u-2',
            finalized: true,
          },
        ],
        readyToInitialize: true,
      }),
    );
    api.listInvitations.mockReturnValue(of({ auctionId: id, invitations: [] }));
    api.finalizeDraft.mockReturnValue(of({ auctionId: id, initialized: true }));
    api.readInitialized.mockReturnValue(
      of({
        auctionId: id,
        name: 'League Custom Retention',
        format: 'CUSTOM_RETENTION',
        mode: 'EXISTING_LEAGUE',
        status: 'DRAFT',
        phase: 'IDLE',
        initialized: true,
        configurationLockedAt: '2027-01-01T12:00:00.000Z',
        queueFinalized: false,
        queueFinalizedAt: null,
        rulebookId: 'rb-1',
        datasetId: 'ds-1',
        configuration: {
          selectedTeamCodes: ['MI', 'CSK'],
          excludedPlayerIds: [],
          queueMode: 'SET_WISE',
        },
        rulebook: {
          currency: 'INR',
          teamPurse: '1200000000.00',
          maximumSquadSize: 25,
          retentionPolicy: { maximumTotal: 6 },
        },
        teams: [],
        retainedPlayerCount: 0,
        releasedPoolCount: 10,
      }),
    );
    api.finalizeQueue.mockReturnValue(
      of({
        auctionId: id,
        format: 'CUSTOM_RETENTION',
        mode: 'EXISTING_LEAGUE',
        queueMode: 'SET_WISE',
        participatingTeamCount: 2,
        retainedPlayerCount: 0,
        queuedPlayerCount: 10,
        setCount: 2,
        queueFinalizedAt: '2027-01-01T12:05:00.000Z',
      }),
    );

    await TestBed.configureTestingModule({
      imports: [ExistingLeagueRetentionSetup],
      providers: [
        provideRouter([]),
        { provide: ExistingLeagueRetentionApiService, useValue: api },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({ id })).asObservable(),
            snapshot: { paramMap: { get: () => id } },
          },
        },
      ],
    }).compileComponents();
  });

  it('loads league setup, readiness, and finalizes to locked read-only view without activation controls', () => {
    const fixture = TestBed.createComponent(ExistingLeagueRetentionSetup);
    fixture.detectChanges();

    expect(fixture.componentInstance.canFinalize()).toBe(true);
    fixture.componentInstance.finalizeDraft();
    fixture.detectChanges();

    expect(api.finalizeDraft).toHaveBeenCalledWith(id);
    expect(api.readInitialized).toHaveBeenCalledWith(id);
    expect(fixture.componentInstance.finalized()).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('permanently initialized and locked');
    expect(fixture.nativeElement.textContent).toContain('Finalize & Lock Auction Queue');
  });

  it('recovers finalized/locked draft via readInitialized on 409 conflict', () => {
    api.readSetup.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 409 })),
    );

    const fixture = TestBed.createComponent(ExistingLeagueRetentionSetup);
    fixture.detectChanges();

    expect(api.readInitialized).toHaveBeenCalledWith(id);
    expect(fixture.componentInstance.finalized()).toBe(true);
    expect(fixture.componentInstance.initializedState()?.releasedPoolCount).toBe(10);
  });
});
