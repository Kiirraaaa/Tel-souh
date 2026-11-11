import { compassAccess } from './compass-access';

describe('compassAccess', () => {
  it('follows the location permission on phones', () => {
    for (const platform of ['ios', 'android']) {
      expect(compassAccess(platform, 'granted')).toBe('allowed');
      expect(compassAccess(platform, 'prompt')).toBe('blocked');
      expect(compassAccess(platform, 'denied')).toBe('blocked');
      expect(compassAccess(platform, 'unavailable')).toBe('blocked');
    }
  });

  it('says nothing while the permission is being read or asked', () => {
    expect(compassAccess('ios', 'checking')).toBe('pending');
    expect(compassAccess('android', 'requesting')).toBe('pending');
  });

  it('does not depend on the position in a browser', () => {
    for (const status of [
      'checking',
      'prompt',
      'requesting',
      'granted',
      'denied',
      'unavailable',
    ] as const) {
      expect(compassAccess('web', status)).toBe('allowed');
    }
  });
});
