import Constants from 'expo-constants';

/**
 * Deployment settings read from the environment at build time.
 *
 * Expo only inlines `process.env.EXPO_PUBLIC_*` when it is written exactly like this
 * (static property access), which is why each variable is spelled out.
 * See `.env.example` for what each one does.
 */

const trimmed = (value: string | undefined): string => (value ?? '').trim();

export const APP_VERSION: string = Constants.expoConfig?.version ?? '1.0.0';

/**
 * Splits the site address given by the builder into the two forms the app needs, spelled the
 * way browsers spell them (lower-case host, no default port, no trailing slash):
 * - `origin`: scheme and host, what the map page presents to tile servers;
 * - `url`: the origin plus any path, the base of links shared from the app.
 * Anything that is not a plain https address is refused (both come back empty): an accented
 * domain name must be given in its ASCII ("xn--…") form.
 */
export function parseSiteAddress(value: string | undefined): { origin: string; url: string } {
  // Host, then an optional path, then an optional query or fragment (both dropped) — and
  // nothing else: an address with a space or any other stray text in it is refused whole.
  const match = /^https:\/\/([^/?#\s]+)(\/[^?#\s]*)?(?:[?#]\S*)?$/i.exec((value ?? '').trim());
  if (!match) return { origin: '', url: '' };
  const host = match[1].toLowerCase().replace(/:443$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/.test(host)) return { origin: '', url: '' };
  const origin = `https://${host}`;
  return { origin, url: `${origin}${match[2] ?? ''}`.replace(/\/+$/, '') };
}

const SITE = parseSiteAddress(process.env.EXPO_PUBLIC_APP_ORIGIN);
if (__DEV__ && trimmed(process.env.EXPO_PUBLIC_APP_ORIGIN) && !SITE.origin) {
  console.warn('EXPO_PUBLIC_APP_ORIGIN is ignored: it must be a plain https address.');
}

/**
 * Public https origin of the app's own website (for example the web version deployed with
 * EAS Hosting). Map tile servers and the OpenStreetMap services ask every app to identify
 * itself; this address is what the app presents. Empty until the builder sets it.
 */
export const APP_ORIGIN: string = SITE.origin;

/** The website's address including any sub-path, used to build links to share. */
export const APP_URL: string = SITE.url;

/** Where users, hosts and the services we call can reach the person responsible for the app. */
export const CONTACT_EMAIL: string = trimmed(process.env.EXPO_PUBLIC_CONTACT_EMAIL);

/**
 * Identification sent to the free community services (Overpass, Photon) from the native apps,
 * as their usage policies require. Browsers set their own User-Agent and send the page origin.
 */
export const USER_AGENT: string = [
  `OuPrier/${APP_VERSION}`,
  APP_ORIGIN || CONTACT_EMAIL
    ? `(${[APP_ORIGIN && `+${APP_ORIGIN}`, CONTACT_EMAIL].filter(Boolean).join('; ')})`
    : '',
]
  .filter(Boolean)
  .join(' ');
