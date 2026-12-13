import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  GoogleButtonRendererService,
} from './google-button-renderer.service';

import type {
  GoogleIdentityApi,
} from './google-sdk-loader.service';

describe('GoogleButtonRendererService', () => {
  let service: GoogleButtonRendererService;
  let parent: HTMLElement;
  let api: GoogleIdentityApi;
  let renderButton: ReturnType<
    typeof vi.fn<GoogleIdentityApi['renderButton']>
  >;

  beforeEach(() => {
    service = new GoogleButtonRendererService();

    parent = document.createElement('div');
    document.body.appendChild(parent);

    renderButton = vi.fn<GoogleIdentityApi['renderButton']>();

    api = {
      initialize: vi.fn(),
      renderButton,
      cancel: vi.fn(),
    };
  });

  afterEach(() => {
    parent.remove();
    vi.restoreAllMocks();
  });

  it('renders the approved light theme', () => {
    expect(
      service.render(api, parent, 'light', 320),
    ).toBe(true);

    expect(renderButton).toHaveBeenCalledExactlyOnceWith(
      parent,
      {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'rectangular',
        width: 320,
      },
    );
  });

  it('renders the approved dark theme', () => {
    expect(
      service.render(api, parent, 'dark', 320),
    ).toBe(true);

    expect(renderButton).toHaveBeenCalledExactlyOnceWith(
      parent,
      {
        type: 'standard',
        theme: 'filled_black',
        size: 'large',
        text: 'continue_with',
        shape: 'rectangular',
        width: 320,
      },
    );
  });

  it.each([
    [240, 240],
    [280, 280],
    [320, 320],
    [360, 360],
    [400, 400],
    [401, 400],
    [800, 400],
    [320.9, 320],
  ])(
    'normalizes width %s to %s',
    (input, expected) => {
      expect(
        service.render(api, parent, 'light', input),
      ).toBe(true);

      expect(renderButton).toHaveBeenCalledWith(
        parent,
        expect.objectContaining({
          width: expected,
        }),
      );
    },
  );

  it.each([
    0,
    -1,
    -100,
    NaN,
    Infinity,
    -Infinity,
    0.5,
  ])('rejects invalid width %s', (width) => {
    expect(
      service.render(api, parent, 'light', width),
    ).toBe(false);

    expect(renderButton).not.toHaveBeenCalled();
  });

  it('rejects an unsupported theme', () => {
    expect(
      service.render(
        api,
        parent,
        'unsupported' as 'light',
        320,
      ),
    ).toBe(false);

    expect(renderButton).not.toHaveBeenCalled();
  });

  it('rejects a disconnected container', () => {
    parent.remove();

    expect(
      service.render(api, parent, 'light', 320),
    ).toBe(false);

    expect(renderButton).not.toHaveBeenCalled();
  });

  it('removes previous button content before rendering', () => {
    parent.appendChild(document.createElement('button'));

    renderButton.mockImplementation(() => {
      expect(parent.childElementCount).toBe(0);
    });

    expect(
      service.render(api, parent, 'light', 320),
    ).toBe(true);
  });

  it('replaces the previous button during theme changes', () => {
    renderButton.mockImplementation(() => {
      parent.appendChild(document.createElement('button'));
    });

    service.render(api, parent, 'light', 320);
    service.render(api, parent, 'dark', 320);

    expect(parent.childElementCount).toBe(1);
    expect(renderButton).toHaveBeenCalledTimes(2);

    expect(renderButton).toHaveBeenLastCalledWith(
      parent,
      expect.objectContaining({
        theme: 'filled_black',
      }),
    );
  });

  it('handles SDK rendering failures', () => {
    renderButton.mockImplementation(() => {
      throw new Error('Rendering failed');
    });

    expect(
      service.render(api, parent, 'light', 320),
    ).toBe(false);

    expect(parent.childElementCount).toBe(0);
  });

  it('removes partially rendered content after failure', () => {
    renderButton.mockImplementation(() => {
      parent.appendChild(document.createElement('iframe'));
      throw new Error('Partial rendering failure');
    });

    expect(
      service.render(api, parent, 'dark', 320),
    ).toBe(false);

    expect(parent.childElementCount).toBe(0);
  });

  it('clears rendered button content', () => {
    parent.appendChild(document.createElement('button'));
    parent.appendChild(document.createElement('iframe'));

    service.clear(parent);

    expect(parent.childElementCount).toBe(0);
  });

  it('supports repeated cleanup safely', () => {
    service.clear(parent);
    service.clear(parent);

    expect(parent.childElementCount).toBe(0);
  });

  it('does not initialize or cancel authentication', () => {
    service.render(api, parent, 'light', 320);
    service.clear(parent);

    expect(api.initialize).not.toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it('does not modify unrelated containers', () => {
    const unrelated = document.createElement('div');
    unrelated.textContent = 'Preserve this content';

    document.body.appendChild(unrelated);

    try {
      service.render(api, parent, 'light', 320);
      service.clear(parent);

      expect(unrelated.textContent).toBe(
        'Preserve this content',
      );
    } finally {
      unrelated.remove();
    }
  });
});
