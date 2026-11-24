import { celebratesConfirmation, placeMetaLine, reachTone } from './place-logic';

describe('placeMetaLine', () => {
  it('joins kind, distance and walking time', () => {
    expect(
      placeMetaLine({ named: true, kind: 'Mosquée', distance: '350 m', walk: '5 min à pied' }),
    ).toBe('Mosquée · 350 m · 5 min à pied');
  });

  it('leaves out the kind of an unnamed place (its title is the kind)', () => {
    expect(
      placeMetaLine({ named: false, kind: 'Mosquée', distance: '350 m', walk: '5 min à pied' }),
    ).toBe('350 m · 5 min à pied');
  });

  it('shows the kind alone when the distance is unknown', () => {
    expect(placeMetaLine({ named: true, kind: 'Commerce', distance: null, walk: null })).toBe(
      'Commerce',
    );
    expect(placeMetaLine({ named: false, kind: 'Commerce', distance: null, walk: null })).toBe('');
  });
});

describe('reachTone', () => {
  it('is green while the place can be reached in time, a warning when too far', () => {
    expect(reachTone('comfortable')).toBe('success');
    expect(reachTone('tight')).toBe('success');
    expect(reachTone('too_far')).toBe('warning');
  });
});

describe('celebratesConfirmation', () => {
  it('celebrates only the step from not confirmed to confirmed', () => {
    expect(celebratesConfirmation(false, true)).toBe(true);
    expect(celebratesConfirmation(true, true)).toBe(false);
    expect(celebratesConfirmation(true, false)).toBe(false);
    expect(celebratesConfirmation(false, false)).toBe(false);
  });
});
