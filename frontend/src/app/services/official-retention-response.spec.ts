import {
  validateOfficialRetentionConfigurationResponse,
  validateOfficialRetentionDraftResponse,
  validateOfficialRetentionInitializeResponse,
  validateOfficialRetentionInitializedResponse,
  validateOfficialRetentionSetupResponse,
} from './official-retention-response';

describe('Official Retention response validation', () => {
  const auctionId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const player1 = 'bbbbbbbb-1111-4111-8111-111111111111';
  const player2 = 'cccccccc-1111-4111-8111-111111111111';
  const player3 = 'dddddddd-1111-4111-8111-111111111111';

  const input = {
    name: 'Retention Auction',
    leagueId: 'IPL',
    season: '2026',
  };

  const validSnapshots = () => ({
    format: 'OFFICIAL_RETENTION' as const,
    leagueId: input.leagueId,
    season: input.season,
    rulebookId: 'rulebook-1',
    datasetId: 'dataset-1',
    rulebookVersion: 1,
    datasetVersion: 1,
    rulebookDigest: 'a'.repeat(64),
    datasetDigest: 'b'.repeat(64),
  });

  const valid = () => ({
    auctionId,
    name: input.name,
    format: 'OFFICIAL_RETENTION',
    status: 'DRAFT',
    snapshots: validSnapshots(),
  });

  const validSetup = () => ({
    auctionId,
    name: input.name,
    snapshots: validSnapshots(),
    configuration: {
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: 'SET_WISE' as const,
    },
    rulebook: {
      currency: 'INR',
      teamPurse: '1200000000.00',
      minimumSquadSize: 18,
      maximumSquadSize: 25,
      maximumOverseasPlayers: 8,
    },
    teams: [
      {
        teamCode: 'MI',
        teamName: 'Mumbai Indians',
        officialTotalSpent: '750000000.00',
        officialRemainingPurse: '450000000.00',
        officialRetainedCount: 1,
      },
      {
        teamCode: 'CSK',
        teamName: 'Chennai Super Kings',
        officialTotalSpent: '0.00',
        officialRemainingPurse: '1200000000.00',
        officialRetainedCount: 0,
      },
      {
        teamCode: 'RCB',
        teamName: 'Royal Challengers Bengaluru',
        officialTotalSpent: null,
        officialRemainingPurse: null,
        officialRetainedCount: null,
      },
    ],
    players: [
      {
        playerId: player1,
        playerName: 'Retained Star',
        role: 'BATTER' as const,
        nationality: 'India',
        classification: 'CAPPED' as const,
        isOverseas: false,
        officialRetainedTeamCode: 'MI',
        officialSalary: '180000000.00',
        officialRetentionDeduction: '750000000.00',
        basePrice: null,
        isOfficialAuctionListed: false,
        officialSerial: null,
        officialSetNumber: null,
        officialSetCode: null,
      },
      {
        playerId: player2,
        playerName: 'Non-participating Retained',
        role: 'ALL_ROUNDER' as const,
        nationality: 'India',
        classification: null,
        isOverseas: null,
        officialRetainedTeamCode: 'RCB',
        officialSalary: '120000000.00',
        officialRetentionDeduction: '120000000.00',
        basePrice: null,
        isOfficialAuctionListed: false,
        officialSerial: null,
        officialSetNumber: null,
        officialSetCode: null,
      },
      {
        playerId: player3,
        playerName: 'Listed Bowler',
        role: 'BOWLER' as const,
        nationality: 'Australia',
        classification: 'CAPPED' as const,
        isOverseas: true,
        officialRetainedTeamCode: null,
        officialSalary: null,
        officialRetentionDeduction: null,
        basePrice: '20000000.00',
        isOfficialAuctionListed: true,
        officialSerial: 1,
        officialSetNumber: 1,
        officialSetCode: 'M1',
      },
    ],
  });

  it('accepts a valid bound draft', () => {
    const response = valid();
    expect(validateOfficialRetentionDraftResponse(
      response, input,
    )).toEqual(response);
  });

  for (const [field, value] of [
    ['auctionId', 'invalid'],
    ['auctionId', '00000000-0000-0000-0000-000000000000'],
    ['name', 'Wrong auction'],
    ['format', 'FRESH_SQUAD'],
    ['status', 'ACTIVE'],
    ['snapshots', null],
  ] as const) {
    it('rejects invalid ' + field, () => {
      expect(() => validateOfficialRetentionDraftResponse(
        { ...valid(), [field]: value }, input,
      )).toThrow();
    });
  }

  for (const [field, value] of [
    ['format', 'CUSTOM_RETENTION'],
    ['leagueId', 'PSL'],
    ['season', '2025'],
    ['rulebookId', ''],
    ['datasetId', ''],
    ['rulebookVersion', 0],
    ['datasetVersion', -1],
    ['rulebookDigest', 'invalid'],
    ['datasetDigest', 'invalid'],
  ] as const) {
    it('rejects invalid snapshot ' + field, () => {
      const response = valid();
      expect(() => validateOfficialRetentionDraftResponse({
        ...response,
        snapshots: {
          ...response.snapshots,
          [field]: value,
        },
      }, input)).toThrow();
    });
  }

  describe('setup response validation', () => {
    it('accepts a valid setup response including nullable nonparticipating fields', () => {
      const setup = validSetup();
      expect(validateOfficialRetentionSetupResponse(setup, auctionId)).toEqual(setup);
    });

    it('accepts a valid setup response with null configuration and nullable rulebook limits', () => {
      const setup = {
        ...validSetup(),
        configuration: null,
        rulebook: {
          ...validSetup().rulebook,
          maximumSquadSize: null,
          maximumOverseasPlayers: null,
        },
      };
      expect(validateOfficialRetentionSetupResponse(setup, auctionId.toUpperCase()))
        .toEqual({ ...setup, auctionId });
    });

    it('rejects mismatched auction ID', () => {
      expect(() => validateOfficialRetentionSetupResponse(
        validSetup(),
        'eeeeeeee-1111-4111-8111-111111111111',
      )).toThrow();
    });

    it('rejects unexpected top-level fields', () => {
      expect(() => validateOfficialRetentionSetupResponse(
        { ...validSetup(), extra: true },
        auctionId,
      )).toThrow();
    });

    it('rejects invalid rulebook purse or squad limits', () => {
      const setup = validSetup();
      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        rulebook: { ...setup.rulebook, teamPurse: '0.00' },
      }, auctionId)).toThrow();

      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        rulebook: { ...setup.rulebook, maximumSquadSize: 10 },
      }, auctionId)).toThrow();
    });

    it('rejects non-reconciling official team purse', () => {
      const setup = validSetup();
      const teams = setup.teams.map((team, index) =>
        index === 0 ? { ...team, officialRemainingPurse: '1.00' } : team,
      );
      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        teams,
      }, auctionId)).toThrow();
    });

    it('rejects duplicate team codes', () => {
      const setup = validSetup();
      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        teams: [setup.teams[0], { ...setup.teams[0] }],
      }, auctionId)).toThrow();
    });

    it('rejects unknown officialRetainedTeamCode on player', () => {
      const setup = validSetup();
      const players = setup.players.map((player, index) =>
        index === 0 ? { ...player, officialRetainedTeamCode: 'GT' } : player,
      );
      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        players,
      }, auctionId)).toThrow();
    });

    it('rejects duplicate player IDs', () => {
      const setup = validSetup();
      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        players: [setup.players[0], { ...setup.players[0] }],
      }, auctionId)).toThrow();
    });

    it('rejects auction-listed unretained player without positive base price', () => {
      const setup = validSetup();
      const players = setup.players.map((player, index) =>
        index === 2 ? { ...player, basePrice: null } : player,
      );
      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        players,
      }, auctionId)).toThrow();
    });

    it('rejects invalid saved configuration with excluded players or unknown team', () => {
      const setup = validSetup();
      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        configuration: {
          selectedTeamCodes: ['MI', 'CSK'],
          excludedPlayerIds: [player3],
          queueMode: 'ALL_PLAYERS',
        },
      }, auctionId)).toThrow();

      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        configuration: {
          selectedTeamCodes: ['MI', 'GT'],
          excludedPlayerIds: [],
          queueMode: 'ALL_PLAYERS',
        },
      }, auctionId)).toThrow();
    });

    it('rejects invalid snapshot format or digest', () => {
      const setup = validSetup();
      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        snapshots: { ...setup.snapshots, format: 'FRESH_SQUAD' },
      }, auctionId)).toThrow();

      expect(() => validateOfficialRetentionSetupResponse({
        ...setup,
        snapshots: { ...setup.snapshots, datasetDigest: 'bad' },
      }, auctionId)).toThrow();
    });
  });

  describe('configuration response validation', () => {
    const expected = {
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [] as const,
      queueMode: 'SET_WISE' as const,
    };

    it('accepts matching configuration regardless of team order', () => {
      expect(validateOfficialRetentionConfigurationResponse(
        {
          selectedTeamCodes: ['CSK', 'MI'],
          excludedPlayerIds: [],
          queueMode: 'SET_WISE',
        },
        expected,
      )).toEqual({
        selectedTeamCodes: ['CSK', 'MI'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
      });
    });

    it('rejects mismatched team codes, queue mode, extra keys, or exclusions', () => {
      expect(() => validateOfficialRetentionConfigurationResponse(
        { ...expected, selectedTeamCodes: ['MI', 'RCB'] },
        expected,
      )).toThrow();

      expect(() => validateOfficialRetentionConfigurationResponse(
        { ...expected, queueMode: 'ALL_PLAYERS' },
        expected,
      )).toThrow();

      expect(() => validateOfficialRetentionConfigurationResponse(
        { ...expected, excludedPlayerIds: [player3] },
        expected,
      )).toThrow();

      expect(() => validateOfficialRetentionConfigurationResponse(
        { ...expected, extra: 'nope' },
        expected,
      )).toThrow();
    });
  });

  describe('initialize response validation', () => {
    it('accepts matching initialized confirmation', () => {
      expect(validateOfficialRetentionInitializeResponse(
        { auctionId: auctionId.toUpperCase(), initialized: true },
        auctionId,
      )).toEqual({ auctionId, initialized: true });
    });

    it('rejects wrong auctionId, initialized=false, or unexpected fields', () => {
      expect(() => validateOfficialRetentionInitializeResponse(
        { auctionId: player1, initialized: true },
        auctionId,
      )).toThrow();

      expect(() => validateOfficialRetentionInitializeResponse(
        { auctionId, initialized: false },
        auctionId,
      )).toThrow();

      expect(() => validateOfficialRetentionInitializeResponse(
        { auctionId, initialized: true, status: 'ACTIVE' },
        auctionId,
      )).toThrow();
    });
  });

  describe('initialized recovery response validation', () => {
    const validInitialized = () => ({
      auctionId,
      name: input.name,
      format: 'OFFICIAL_RETENTION' as const,
      status: 'DRAFT' as const,
      phase: 'IDLE' as const,
      initialized: true as const,
      configurationLockedAt: '2027-01-01T12:00:00.000Z',
      queueFinalized: false as const,
      snapshots: validSnapshots(),
      configuration: {
        selectedTeamCodes: ['MI', 'CSK'],
        excludedPlayerIds: [] as const,
        queueMode: 'SET_WISE' as const,
      },
      rulebook: {
        currency: 'INR',
        teamPurse: '1200000000.00',
        minimumSquadSize: 18,
        maximumSquadSize: 25,
        maximumOverseasPlayers: 8,
      },
      teams: [
        {
          teamCode: 'MI',
          teamName: 'Mumbai Indians',
          officialTotalSpent: '180000000.00',
          officialRemainingPurse: '1020000000.00',
          officialRetainedCount: 1,
          retainedPlayers: [
            {
              playerId: player1,
              playerName: 'Retained Star',
              role: 'BATTER' as const,
              nationality: 'India',
              classification: 'CAPPED' as const,
              isOverseas: false,
              officialSalary: '180000000.00',
              officialRetentionDeduction: '180000000.00',
            },
          ],
        },
        {
          teamCode: 'CSK',
          teamName: 'Chennai Super Kings',
          officialTotalSpent: '0.00',
          officialRemainingPurse: '1200000000.00',
          officialRetainedCount: 0,
          retainedPlayers: [],
        },
      ],
      retainedPlayerCount: 1,
      excludedNonParticipatingRetainedCount: 1,
      eligiblePoolCount: 10,
    });

    it('accepts a valid reconciled initialized recovery response', () => {
      const response = validInitialized();
      expect(
        validateOfficialRetentionInitializedResponse(response, auctionId.toUpperCase()),
      ).toEqual(response);
    });

    it('rejects malformed status, activation flags, or extra fields', () => {
      expect(() =>
        validateOfficialRetentionInitializedResponse(
          { ...validInitialized(), status: 'ACTIVE' },
          auctionId,
        ),
      ).toThrow();

      expect(() =>
        validateOfficialRetentionInitializedResponse(
          { ...validInitialized(), queueFinalized: true },
          auctionId,
        ),
      ).toThrow();

      expect(() =>
        validateOfficialRetentionInitializedResponse(
          { ...validInitialized(), canActivate: true },
          auctionId,
        ),
      ).toThrow();
    });

    it('rejects team purse or retained deduction reconciliation mismatches', () => {
      const badPurse = validInitialized();
      badPurse.teams[0].officialRemainingPurse = '1.00';
      expect(() =>
        validateOfficialRetentionInitializedResponse(badPurse, auctionId),
      ).toThrow();

      const badDeduction = validInitialized();
      badDeduction.teams[0].retainedPlayers[0].officialRetentionDeduction = '10000000.00';
      expect(() =>
        validateOfficialRetentionInitializedResponse(badDeduction, auctionId),
      ).toThrow();

      const badCount = validInitialized();
      badCount.retainedPlayerCount = 2;
      expect(() =>
        validateOfficialRetentionInitializedResponse(badCount, auctionId),
      ).toThrow();
    });

    it('rejects team selection mismatch with returned teams', () => {
      const mismatch = validInitialized();
      mismatch.configuration.selectedTeamCodes = ['MI', 'RCB'];
      expect(() =>
        validateOfficialRetentionInitializedResponse(mismatch, auctionId),
      ).toThrow();
    });
  });
});
