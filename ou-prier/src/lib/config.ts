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
 * Public https address of the app's own website (for example the web version deployed with
 * EAS Hosting). Map tile servers and the OpenStreetMap services ask every app to identify
 * itself; this address is what the app presents. Empty until the builder sets it.
 */
export const APP_ORIGIN: string = trimmed(process.env.EXPO_PUBLIC_APP_ORIGIN).replace(/\/+$/, '');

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
