import { Linking } from 'react-native';

import { openDirections, shareContent, visitFor } from './place-actions';
import type { Place } from './types';

const PLACE = {
  id: 'c:11111111-1111-4111-8111-111111111111',
  source: 'community',
  hidden: false,
  lat: 45.50191,
  lng: -73.56744,
} as Place;

describe('visitFor', () => {
  it('remembers which place, under which name, and when', () => {
    expect(visitFor(PLACE, 'Café Médina', new Date('2026-11-11T17:30:00Z'))).toEqual({
      placeId: PLACE.id,
      placeName: 'Café Médina',
      at: '2026-11-11T17:30:00.000Z',
    });
  });
});

describe('openDirections', () => {
  it('saves the visit, then opens walking directions to the place', () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const update = jest.fn();
    openDirections(PLACE, 'Café Médina', update);
    expect(update).toHaveBeenCalledTimes(1);
    const patch = update.mock.calls[0][0];
    expect(patch.pendingVisit).toMatchObject({ placeId: PLACE.id, placeName: 'Café Médina' });
    expect(Number.isNaN(Date.parse(patch.pendingVisit.at))).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toContain('45.501910');
    expect(open.mock.calls[0][0]).toContain('-73.567440');
    open.mockRestore();
  });
});

describe('shareContent', () => {
  it('is the line, then the link on its own line', () => {
    const { message, link } = shareContent(
      PLACE,
      'Café Médina — un lieu où prier',
      'https://x.example',
    );
    expect(link).toBe('https://x.example/place/c%3A11111111-1111-4111-8111-111111111111');
    expect(message).toBe(`Café Médina — un lieu où prier\n${link}`);
  });
});
