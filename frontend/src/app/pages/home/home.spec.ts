import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { Home } from './home';
import { AuctionService } from '../../services/auction';
import { FreshSquadApiService } from '../../services/fresh-squad-api';


describe('Home auction name validation', () => {
  function setup() {
    const service = {
      getAuctions: vi.fn().mockReturnValue(of([])),
      createAuction: vi.fn().mockReturnValue(
        of({ id: 'test-auction' })
      ),
    };

    TestBed.configureTestingModule({
      imports: [Home],
      providers: [
        provideRouter([]),
        { provide: AuctionService, useValue: service },
        {
          provide: FreshSquadApiService,
          useValue: {
            createDraft: vi.fn(),
          },
        },
      ],
    });

    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate')
      .mockResolvedValue(true);

    const fixture = TestBed.createComponent(Home);
    fixture.componentInstance.mode = 'CUSTOM';
    fixture.detectChanges();

    return {
      fixture,
      component: fixture.componentInstance,
      service,
      navigate,
    };
  }

  it.each(['', '   ', 'MI', 'A'.repeat(41)])(
    'rejects invalid name: %s',
    (name) => {
      const { component, service } = setup();
      component.name = name;
      component.createAuction();

      expect(service.createAuction).not.toHaveBeenCalled();
      expect(component.error()).toContain('3–40 characters');
    }
  );

  it.each(['IPL', 'A'.repeat(40)])(
    'accepts valid name: %s',
    (name) => {
      const { component, service, navigate } = setup();
      component.name = name;
      component.createAuction();

      expect(service.createAuction).not.toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith(
        ['/auctions', 'custom-retention', 'new'],
        { queryParams: { name, visibility: 'PRIVATE' } },
      );
    }
  );

  it('trims spaces before submission', () => {
    const { component, service, navigate } = setup();
    component.name = '  IPL 2026  ';
    component.createAuction();

    expect(service.createAuction).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      ['/auctions', 'custom-retention', 'new'],
      { queryParams: { name: 'IPL 2026', visibility: 'PRIVATE' } },
    );
  });

  it('disables submission for an empty name', () => {
    const { fixture } = setup();

    expect(fixture.nativeElement
      .querySelector('button[type="submit"]').disabled)
      .toBe(true);
  });

  it('disables submission for a short name', async () => {
    const { fixture } = setup();
    await fixture.whenStable();

    const input = fixture.nativeElement.querySelector('#auctionName');
    input.value = 'MI';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement
      .querySelector('button[type="submit"]').disabled)
      .toBe(true);
  });

  it('enables submission for a valid name', async () => {
    const { fixture } = setup();
    await fixture.whenStable();

    const input = fixture.nativeElement.querySelector('#auctionName');
    input.value = 'IPL 2026';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement
      .querySelector('button[type="submit"]').disabled)
      .toBe(false);
  });

  it('displays the empty character counter', () => {
    const { fixture } = setup();

    expect(fixture.nativeElement
      .querySelector('.name-hint').textContent)
      .toContain('0/40');
  });

  it('displays the maximum character counter', async () => {
    const { fixture } = setup();
    await fixture.whenStable();

    const input = fixture.nativeElement.querySelector('#auctionName');
    input.value = 'A'.repeat(40);
    input.dispatchEvent(new Event('input', { bubbles: true }));

    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement
      .querySelector('.name-hint').textContent)
      .toContain('40/40');
  });

  it.each([
    'IPL 🏏',
    '🏏'.repeat(20),
    'महाराष्ट्र प्रीमियर लीग',
  ])('accepts Unicode name: %s', (name) => {
    const { component, service, navigate } = setup();
    component.name = name;
    component.createAuction();

    expect(service.createAuction).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      ['/auctions', 'custom-retention', 'new'],
      { queryParams: { name, visibility: 'PRIVATE' } },
    );
  });

  it.each([
    '🏏',
    '🏏'.repeat(21),
  ])('rejects invalid Unicode name: %s', (name) => {
    const { component, service } = setup();
    component.name = name;
    component.createAuction();

    expect(service.createAuction).not.toHaveBeenCalled();
  });
});
