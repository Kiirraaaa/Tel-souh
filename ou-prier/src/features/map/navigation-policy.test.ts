import { canonicalAddress, decideNavigation, type NavigationContext } from './navigation-policy';

const BASE = 'https://ouprier.example/';

const context = (overrides: Partial<NavigationContext> = {}): NavigationContext => ({
  baseUrl: BASE,
  firstLoadPending: false,
  platform: 'ios',
  ...overrides,
});

describe('canonicalAddress', () => {
  it('spells an address the way browsers report it', () => {
    expect(canonicalAddress('HTTPS://OuPrier.Example:443/')).toBe('https://ouprier.example');
    expect(canonicalAddress('http://Localhost:80//')).toBe('http://localhost');
    expect(canonicalAddress(' https://ouprier.example ')).toBe('https://ouprier.example');
  });

  it('keeps what makes two addresses different', () => {
    expect(canonicalAddress('https://ouprier.example:8443/')).toBe('https://ouprier.example:8443');
    expect(canonicalAddress('https://ouprier.example/App/Page')).toBe(
      'https://ouprier.example/App/Page',
    );
    expect(canonicalAddress('http://ouprier.example:443')).toBe('http://ouprier.example:443');
    expect(canonicalAddress('about:blank')).toBe('about:blank');
  });
});

describe('decideNavigation', () => {
  describe('the page itself', () => {
    it('is let in on iPhone however WebKit spells its address', () => {
      for (const url of [BASE, 'https://ouprier.example', 'https://xn--oprier-3ya.example/', '']) {
        expect(
          decideNavigation(
            { url, navigationType: 'other', isTopFrame: true },
            context({ firstLoadPending: true }),
          ),
        ).toBe('allow');
      }
    });

    it('is recognised by its address afterwards, whatever the spelling', () => {
      for (const url of [BASE, 'https://ouprier.example', 'HTTPS://OUPRIER.EXAMPLE:443/']) {
        expect(
          decideNavigation({ url, navigationType: 'other', isTopFrame: true }, context()),
        ).toBe('allow');
      }
      expect(decideNavigation({ url: 'about:blank' }, context())).toBe('allow');
      expect(decideNavigation({ url: 'about:srcdoc' }, context())).toBe('allow');
    });

    it('is recognised on Android too, where the first load is not announced', () => {
      expect(decideNavigation({ url: BASE }, context({ platform: 'android' }))).toBe('allow');
    });
  });

  describe('a tapped link', () => {
    const link = 'https://www.openstreetmap.org/copyright';

    it('opens in the browser instead of replacing the map', () => {
      expect(
        decideNavigation({ url: link, navigationType: 'click', isTopFrame: true }, context()),
      ).toBe('external');
      expect(decideNavigation({ url: link }, context({ platform: 'android' }))).toBe('external');
    });

    it('opens in the browser even when the system reports it as a new window', () => {
      // A link with target="_blank" has no frame to land in; iOS may then describe it as
      // "not the top frame".
      expect(
        decideNavigation({ url: link, navigationType: 'click', isTopFrame: false }, context()),
      ).toBe('external');
    });

    it('is never mistaken for the first load', () => {
      expect(
        decideNavigation(
          { url: link, navigationType: 'click', isTopFrame: true },
          context({ firstLoadPending: true }),
        ),
      ).toBe('external');
    });

    it('is refused when it is not a web address', () => {
      for (const url of [
        'javascript:alert(1)',
        'file:///etc/passwd',
        'intent://scan/#Intent;scheme=zxing;end',
        'tel:+15145550100',
        'data:text/html,<script>alert(1)</script>',
      ]) {
        expect(
          decideNavigation({ url, navigationType: 'click', isTopFrame: true }, context()),
        ).toBe('block');
        expect(decideNavigation({ url }, context({ platform: 'android' }))).toBe('block');
      }
    });
  });

  it('never lets the map be replaced by another page', () => {
    // Only on iPhone is the very first request trusted blindly; Android never announces it.
    expect(
      decideNavigation(
        { url: 'https://evil.example/' },
        context({ platform: 'android', firstLoadPending: true }),
      ),
    ).toBe('external');
    // A page-initiated move elsewhere goes to the browser, not into the map.
    expect(
      decideNavigation(
        { url: 'https://evil.example/', navigationType: 'other', isTopFrame: true },
        context(),
      ),
    ).toBe('external');
    // A look-alike host is not the page.
    expect(
      decideNavigation(
        { url: 'https://ouprier.example.evil.example/', navigationType: 'other', isTopFrame: true },
        context(),
      ),
    ).toBe('external');
  });

  it('refuses content that tries to load inside a frame of the map', () => {
    expect(
      decideNavigation(
        { url: 'https://ads.example/frame', navigationType: 'other', isTopFrame: false },
        context(),
      ),
    ).toBe('block');
  });
});
