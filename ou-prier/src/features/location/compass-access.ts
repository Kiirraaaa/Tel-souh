import type { LocationStatus } from './LocationProvider';

/**
 * Whether the compass may be read, from the platform and the location permission.
 *
 * - On iOS and Android the heading comes from the location service: the system refuses it to
 *   an app that may not use the position — even when the person chose their city by hand.
 * - Browsers have their own compass permission, which has nothing to do with the position.
 *
 * `pending` is the short moment when the permission is being read or asked: neither read the
 * compass nor tell the person anything yet.
 */
export type CompassAccess = 'allowed' | 'pending' | 'blocked';

export function compassAccess(platform: string, status: LocationStatus): CompassAccess {
  if (platform === 'web' || status === 'granted') return 'allowed';
  return status === 'checking' || status === 'requesting' ? 'pending' : 'blocked';
}
