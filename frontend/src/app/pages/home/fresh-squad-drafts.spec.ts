import { signal } from '@angular/core';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { EMPTY, of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FreshSquadDrafts } from './fresh-squad-drafts';
import { AuthStateService } from '../../auth/state/auth-state.service';
import { AuthSessionService } from '../../auth/services/auth-session.service';
import {
  SessionValidationRestrictionService,
} from '../../auth/services/session-validation-restriction.service';

import {
  FreshSquadApiService,
  FreshSquadDraftSummary,
} from '../../services/fresh-squad-api';

describe('Fresh Squad Home draft discovery', () => {
  const draft: FreshSquadDraftSummary = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'First host auction',
    leagueId: 'IPL',
    season: '2026',
    status: 'DRAFT',
    stage: 'CONFIGURATION',
  };

  const otherDraft: FreshSquadDraftSummary = {
    ...draft,
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Second host auction',
  };

  const status = signal('AUTHENTICATED');
  const lifecycle = signal<number | null>(1);
  const verified = signal(true);
  const restricted = signal(false);
  const exclusive = signal(false);

  const listDrafts = vi.fn();

  let fixture: ComponentFixture<FreshSquadDrafts>;
  let component: FreshSquadDrafts;

  function sync(): void {
    fixture.detectChanges();
    TestBed.tick();
    fixture.detectChanges();
  }

  function create(): void {
    fixture = TestBed.createComponent(FreshSquadDrafts);
    component = fixture.componentInstance;
    sync();
  }

  beforeEach(() => {
    status.set('AUTHENTICATED');
    lifecycle.set(1);
    verified.set(true);
    restricted.set(false);
    exclusive.set(false);

    listDrafts.mockReset();
    listDrafts.mockReturnValue(of([draft]));

    TestBed.configureTestingModule({
      imports: [FreshSquadDrafts],
      providers: [
        provideRouter([]),
        {
          provide: FreshSquadApiService,
          useValue: { listDrafts },
        },
        {
          provide: AuthStateService,
          useValue: {
            state: () => ({
              status: status(),
              lifecycle: lifecycle(),
            }),
            status,
            isEmailVerified: verified,
            getSessionLifecycleId: lifecycle,
          },
        },
        {
          provide: AuthSessionService,
          useValue: {
            isExclusiveOperationPending: exclusive,
          },
        },
        {
          provide: SessionValidationRestrictionService,
          useValue: {
            isRestricted: () => restricted(),
          },
        },
      ],
    });
  });

  it('loads the authenticated host drafts', () => {
    create();
    expect(component.drafts()).toEqual([draft]);
    expect(listDrafts).toHaveBeenCalledTimes(1);
  });

  it('does not load anonymous drafts', () => {
    status.set('ANONYMOUS');
    lifecycle.set(null);
    create();
    expect(component.available()).toBe(false);
    expect(listDrafts).not.toHaveBeenCalled();
  });

  it('does not load unverified account drafts', () => {
    verified.set(false);
    create();
    expect(component.available()).toBe(false);
    expect(listDrafts).not.toHaveBeenCalled();
  });

  it('does not load restricted session drafts', () => {
    restricted.set(true);
    create();
    expect(component.available()).toBe(false);
    expect(listDrafts).not.toHaveBeenCalled();
  });

  it('does not load during an exclusive operation', () => {
    exclusive.set(true);
    create();
    expect(component.available()).toBe(false);
    expect(listDrafts).not.toHaveBeenCalled();
  });

  it('clears visible drafts immediately on logout', () => {
    create();
    status.set('ANONYMOUS');
    lifecycle.set(null);
    expect(component.drafts()).toEqual([]);
    sync();
    expect(fixture.nativeElement.textContent)
      .not.toContain(draft.name);
  });

  it('clears previous drafts when switching accounts', () => {
    create();

    listDrafts.mockReturnValue(of([otherDraft]));
    lifecycle.set(2);

    expect(component.drafts()).toEqual([]);

    sync();

    expect(component.drafts()).toEqual([otherDraft]);
    expect(listDrafts).toHaveBeenCalledTimes(2);
  });

  it('rejects a pending response after logout', () => {
    const pending = new Subject<FreshSquadDraftSummary[]>();
    listDrafts.mockReturnValue(pending);

    create();
    status.set('ANONYMOUS');
    lifecycle.set(null);

    pending.next([draft]);
    sync();

    expect(component.drafts()).toEqual([]);
  });

  it('rejects a pending response from the previous account', () => {
    const pending = new Subject<FreshSquadDraftSummary[]>();
    listDrafts.mockReturnValue(pending);

    create();

    listDrafts.mockReturnValue(of([otherDraft]));
    lifecycle.set(2);

    pending.next([draft]);
    sync();

    expect(component.drafts()).toEqual([otherDraft]);
  });

  it('hides drafts when the current session is restricted', () => {
    create();
    restricted.set(true);
    expect(component.drafts()).toEqual([]);
    sync();
    expect(component.available()).toBe(false);
  });

  it('reloads after the restriction is lifted', () => {
    create();

    restricted.set(true);
    sync();

    listDrafts.mockReturnValue(of([otherDraft]));
    restricted.set(false);
    sync();

    expect(component.drafts()).toEqual([otherDraft]);
  });

  it('shows a loading state while awaiting a response', () => {
    listDrafts.mockReturnValue(new Subject());
    create();
    expect(component.loading()).toBe(true);
  });

  it('handles an empty draft list', () => {
    listDrafts.mockReturnValue(of([]));
    create();

    expect(component.drafts()).toEqual([]);
    expect(component.loading()).toBe(false);
    expect(component.error()).toBe('');
  });

  it('handles a failed request without exposing drafts', () => {
    listDrafts.mockReturnValue(
      throwError(() => new Error('Forbidden')),
    );

    create();

    expect(component.drafts()).toEqual([]);
    expect(component.loading()).toBe(false);
    expect(component.error()).not.toBe('');
  });

  it('handles a response that completes without data', () => {
    listDrafts.mockReturnValue(EMPTY);
    create();
    expect(component.loading()).toBe(false);
    expect(component.error()).not.toBe('');
  });

  it('refreshes the current host draft list', () => {
    create();

    listDrafts.mockReturnValue(of([otherDraft]));
    component.refresh();
    sync();

    expect(component.drafts()).toEqual([otherDraft]);
    expect(listDrafts).toHaveBeenCalledTimes(2);
  });

  it('does not refresh while logged out', () => {
    create();

    status.set('ANONYMOUS');
    lifecycle.set(null);
    sync();

    component.refresh();
    sync();

    expect(listDrafts).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['CONFIGURATION', 'Continue setup'],
    ['INITIALIZED', 'Continue queue setup'],
    ['FINALIZED', 'View draft'],
  ] as const)('renders the correct resume action for %s', (stage, label) => {
    listDrafts.mockReturnValue(of([{ ...draft, stage }]));

    create();

    const link = fixture.nativeElement.querySelector('a');

    expect(link.textContent.trim()).toBe(label);
    expect(link.getAttribute('href'))
      .toBe('/auctions/' + draft.id + '/fresh-squad');
  });

  it('unsubscribes from pending requests on destruction', () => {
    const pending = new Subject<FreshSquadDraftSummary[]>();
    listDrafts.mockReturnValue(pending);

    create();

    expect(pending.observed).toBe(true);

    fixture.destroy();

    expect(pending.observed).toBe(false);
  });
});
