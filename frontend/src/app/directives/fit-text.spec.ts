import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FitText } from './fit-text';

@Component({
  imports: [FitText],
  template: `<h3 appFitText style="font-weight: 850">{{ name }}</h3>`,
})
class TestHost {
  name = 'Virat Kohli';
}

describe('FitText', () => {
  let frame: FrameRequestCallback;
  let requestFrame: ReturnType<typeof vi.fn>;
  let cancelFrame: ReturnType<typeof vi.fn>;
  let width: number;
  let requiredWidth: number;
  let resize: () => void;
  let disconnect: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    requestFrame = vi.fn((callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });

    cancelFrame = vi.fn();

    vi.stubGlobal('requestAnimationFrame', requestFrame);
    vi.stubGlobal('cancelAnimationFrame', cancelFrame);

    width = 300;
    requiredWidth = 200;
    disconnect = vi.fn();

    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setup() {
    const fixture = TestBed.createComponent(TestHost);

    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(() => width);

    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        const size = parseFloat(this.style.fontSize) || 34;
        return Math.ceil(requiredWidth * size / 34);
      });

    vi.spyOn(window, 'getComputedStyle')
      .mockReturnValue({ fontSize: '34px' } as CSSStyleDeclaration);

    fixture.detectChanges();

    const heading = fixture.nativeElement.querySelector('h3') as HTMLElement;

    return { fixture, heading };
  }

  it('preserves normal font size for short names', () => {
    const { heading } = setup();
    expect(heading.style.fontSize).toBe('');
    expect(heading.style.whiteSpace).toBe('nowrap');
  });

  it('reduces font size for longer names', () => {
    requiredWidth = 450;
    const { heading } = setup();

    expect(parseFloat(heading.style.fontSize)).toBeLessThan(34);
    expect(heading.style.whiteSpace).toBe('nowrap');
  });

  it('never reduces font size below 18px', () => {
    requiredWidth = 1000;
    const { heading } = setup();

    expect(heading.style.fontSize).toBe('18px');
  });

  it('allows wrapping when the minimum size cannot fit', () => {
    requiredWidth = 1000;
    const { heading } = setup();

    expect(heading.style.whiteSpace).toBe('normal');
  });

  it('restores normal size when more space is available', () => {
    requiredWidth = 450;
    const { heading } = setup();

    width = 600;
    resize();

    expect(heading.style.fontSize).not.toBe('');

    frame(0);

    expect(heading.style.fontSize).toBe('');
  });

  it('schedules only one pending resize adjustment', () => {
    setup();
    requestFrame.mockClear();

    width = 400;
    resize();

    width = 500;
    resize();

    expect(requestFrame).toHaveBeenCalledTimes(1);

    frame(0);

    width = 600;
    resize();

    expect(requestFrame).toHaveBeenCalledTimes(2);
  });

  it('cancels pending adjustments on destruction', () => {
    const { fixture } = setup();

    width = 600;
    resize();

    fixture.destroy();

    expect(cancelFrame).toHaveBeenCalledWith(1);
  });

  it('disconnects the resize observer on destruction', () => {
    const { fixture } = setup();

    fixture.destroy();

    expect(disconnect).toHaveBeenCalled();
  });
});
