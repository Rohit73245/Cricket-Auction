/**
 * Internal Fresh Squad timer orchestration.
 *
 * No production scheduler registration.
 * Each processor must independently enforce database eligibility,
 * transaction locking and lifecycle integrity.
 */

export type FreshSquadTimerStage =
  | 'BIDDING'
  | 'SET_PREPARATION'
  | 'FINAL_REVIEW';

export interface FreshSquadTimerProcessors {
  readonly bidding: () => Promise<unknown>;
  readonly preparation: () => Promise<unknown>;
  readonly finalReview: () => Promise<unknown>;
}

export type FreshSquadTimerOutcome =
  | Readonly<{
      stage: FreshSquadTimerStage;
      kind: 'PROCESSED';
      result: unknown;
    }>
  | Readonly<{
      stage: FreshSquadTimerStage;
      kind: 'FAILED';
      error: unknown;
    }>;

export type FreshSquadTimerCycleResult =
  | Readonly<{ kind: 'BUSY' }>
  | Readonly<{
      kind: 'PROCESSED';
      outcomes: readonly FreshSquadTimerOutcome[];
    }>;

export class FreshSquadTimerOrchestrator {
  private running = false;

  constructor(
    private readonly processors: FreshSquadTimerProcessors,
  ) {}

  async run(): Promise<FreshSquadTimerCycleResult> {
    if (this.running) {
      return Object.freeze({ kind: 'BUSY' as const });
    }

    this.running = true;

    try {
      const stages: ReadonlyArray<
        readonly [
          FreshSquadTimerStage,
          () => Promise<unknown>,
        ]
      > = [
        ['BIDDING', () => this.processors.bidding()],
        [
          'SET_PREPARATION',
          () => this.processors.preparation(),
        ],
        [
          'FINAL_REVIEW',
          () => this.processors.finalReview(),
        ],
      ];

      const outcomes: FreshSquadTimerOutcome[] = [];

      for (const [stage, process] of stages) {
        try {
          const result = await process();

          outcomes.push(Object.freeze({
            stage,
            kind: 'PROCESSED' as const,
            result,
          }));
        } catch (error) {
          outcomes.push(Object.freeze({
            stage,
            kind: 'FAILED' as const,
            error,
          }));
        }
      }

      return Object.freeze({
        kind: 'PROCESSED' as const,
        outcomes: Object.freeze(outcomes),
      });
    } finally {
      this.running = false;
    }
  }
}
