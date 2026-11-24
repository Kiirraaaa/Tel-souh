import { celebratesConfirmation, placeMetaLine, reachTone, titleCovered } from './place-logic';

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

describe('titleCovered', () => {
  it('is false until the name has been measured', () => {
    expect(titleCovered(500, 0, 0)).toBe(false);
  });

  it('turns true once the bottom of the name passes under the top of the view', () => {
    expect(titleCovered(0, 0, 80)).toBe(false);
    expect(titleCovered(79, 0, 80)).toBe(false);
    expect(titleCovered(80, 0, 80)).toBe(true);
    expect(titleCovered(400, 0, 80)).toBe(true);
  });

  it('counts the bar drawn over the content (offset at rest is minus its height)', () => {
    // iOS 26: a 96 pt glass bar over the scroll view; at rest the offset is -96.
    expect(titleCovered(-96, 96, 80)).toBe(false);
    expect(titleCovered(-17, 96, 80)).toBe(false);
    expect(titleCovered(-16, 96, 80)).toBe(true);
  });

  it('ignores a pull past the top and values that are not numbers', () => {
    expect(titleCovered(-200, 0, 80)).toBe(false);
    expect(titleCovered(Number.NaN, 0, 80)).toBe(false);
    expect(titleCovered(100, Number.NaN, 80)).toBe(false);
    expect(titleCovered(100, -50, 80)).toBe(true);
  });
});
