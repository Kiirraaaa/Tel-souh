/**
 * Decides what the native map WebView does when its page asks to go somewhere.
 *
 * The page is an HTML string that must stay put: the only navigation allowed is its own
 * loading. Links (the map attribution) open in the phone's browser instead. Kept as a pure
 * function so the rules can be tested without a device.
 */

export type NavigationRequest = {
  url: string;
  /** iOS only: false for a navigation inside a sub-frame. */
  isTopFrame?: boolean;
  /** iOS only: 'click' for a tapped link, 'other' for the page's own loading. */
  navigationType?: string;
};

export type NavigationContext = {
  /** The address the page was given (see BASE_URL in PlacesMap.tsx). */
  baseUrl: string;
  /** True until the first request after the WebView was created has been answered. */
  firstLoadPending: boolean;
  platform: string;
};

export type NavigationDecision = 'allow' | 'external' | 'block';

/**
 * An address in the form browsers report it: scheme and host in lower case, default port and
 * trailing slashes removed. Paths keep their case.
 */
export function canonicalAddress(url: string): string {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i.exec(url.trim());
  if (!match) return url.trim();
  const scheme = match[1].toLowerCase();
  let host = match[2].toLowerCase();
  if (scheme === 'https') host = host.replace(/:443$/, '');
  if (scheme === 'http') host = host.replace(/:80$/, '');
  return `${scheme}://${host}${match[3]}`.replace(/\/+$/, '');
}

export function decideNavigation(
  request: NavigationRequest,
  context: NavigationContext,
): NavigationDecision {
  const { url } = request;

  // iOS asks about the page's own first load too, and reports the address the way WebKit
  // spells it. Whatever that spelling is, the page must be let in — otherwise the map stays
  // blank. A tapped link is never a first load.
  if (
    context.platform === 'ios' &&
    context.firstLoadPending &&
    request.navigationType !== 'click'
  ) {
    return 'allow';
  }
  const isWebAddress = /^https?:\/\//i.test(url);

  // A tapped link (the map attribution) always leaves for the browser. This comes before the
  // frame check: a link that opens "in a new window" has no frame to land in, and iOS may
  // then describe it as not being the top frame.
  if (request.navigationType === 'click') return isWebAddress ? 'external' : 'block';

  if (url.startsWith('about:') || canonicalAddress(url) === canonicalAddress(context.baseUrl)) {
    return 'allow';
  }
  if (request.isTopFrame === false) return 'block';
  return isWebAddress ? 'external' : 'block';
}
