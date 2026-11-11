import { SupabaseError, type AuthMode } from '@/lib/supabase';

import {
  SupabasePlaceRepository,
  placeFromRow,
  toPlaceError,
  type PlacesBackend,
} from './supabase-repository';
import { PlaceError, type NewPlaceInput } from './types';

const ID = '3f2c1a8e-7b4d-4c6a-9e1f-0a2b3c4d5e6f';

const row = (overrides: Record<string, unknown> = {}) => ({
  id: ID,
  name: 'Librairie du Savoir',
  category: 'shop',
  lat: 45.5,
  lng: -73.57,
  address: '12 rue Exemple',
  notes: 'Demander à la caisse.',
  hours: null,
  amenities: ['ask_staff', 'wudu'],
  owner_consent: true,
  confirmations: 3,
  last_confirmed_at: '2026-11-10T12:00:00+00:00',
  created_at: '2026-11-01T12:00:00+00:00',
  updated_at: '2026-11-02T12:00:00+00:00',
  hidden: false,
  mine: false,
  confirmed_by_me: true,
  reported_by_me: false,
  ...overrides,
});

const input = (overrides: Partial<NewPlaceInput> = {}): NewPlaceInput => ({
  name: '  Librairie   du Savoir ',
  category: 'shop',
  lat: 45.5,
  lng: -73.57,
  address: ' 12 rue Exemple ',
  notes: 'Demander à la caisse.',
  hours: '',
  amenities: ['wudu', 'ask_staff'],
  ownerConsent: true,
  ...overrides,
});

function fakeBackend(answers: Record<string, unknown> = {}, hasSession = true) {
  const calls: {
    name: string;
    args: Record<string, unknown>;
    auth?: AuthMode;
    signal?: AbortSignal;
  }[] = [];
  let forgotten = 0;
  let signedIn = hasSession;
  const backend: PlacesBackend = {
    rpc: async <T>(
      name: string,
      args: Record<string, unknown>,
      options?: { auth?: AuthMode; signal?: AbortSignal },
    ) => {
      calls.push({ name, args, auth: options?.auth, signal: options?.signal });
      const answer = answers[name];
      if (answer instanceof Error) throw answer;
      return answer as T;
    },
    hasSession: async () => signedIn,
    forgetSession: async () => {
      forgotten += 1;
      signedIn = false;
    },
  };
  return {
    backend,
    calls,
    forgotten: () => forgotten,
    /** What the real client does when the server refuses a session for good. */
    dropSession: () => {
      signedIn = false;
    },
  };
}

const BOX = { south: 45, north: 46, west: -74, east: -73 };

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(PlaceError);
  await expect(promise).rejects.toMatchObject({ code });
}

describe('placeFromRow', () => {
  it('maps a server row to a Place with a prefixed id', () => {
    expect(placeFromRow(row())).toEqual({
      id: `c:${ID}`,
      source: 'community',
      name: 'Librairie du Savoir',
      category: 'shop',
      lat: 45.5,
      lng: -73.57,
      address: '12 rue Exemple',
      notes: 'Demander à la caisse.',
      hours: null,
      amenities: ['ask_staff', 'wudu'],
      ownerConsent: true,
      confirmations: 3,
      lastConfirmedAt: '2026-11-10T12:00:00+00:00',
      createdAt: '2026-11-01T12:00:00+00:00',
      updatedAt: '2026-11-02T12:00:00+00:00',
      mine: false,
      confirmedByMe: true,
      reportedByMe: false,
      hidden: false,
      website: null,
      osmUrl: null,
    });
  });

  it('knows when the server says the place was taken off the map', () => {
    expect(placeFromRow(row({ hidden: true, mine: true }))?.hidden).toBe(true);
    // Only a real "true" counts.
    for (const value of [false, null, undefined, 'true', 1]) {
      expect(placeFromRow(row({ hidden: value }))?.hidden).toBe(false);
    }
  });

  it('repairs what it can and drops what it cannot trust', () => {
    const odd = placeFromRow(
      row({
        category: 'spaceship',
        amenities: ['wudu', 'jacuzzi', 7],
        confirmations: -4,
        owner_consent: 'yes',
        mine: 1,
        last_confirmed_at: 'never',
      }),
    )!;
    expect(odd).toMatchObject({
      category: 'other',
      amenities: ['wudu'],
      confirmations: 0,
      ownerConsent: false,
      mine: false,
      lastConfirmedAt: null,
    });
    expect(placeFromRow(row({ id: 'not-a-uuid' }))).toBeNull();
    expect(placeFromRow(row({ id: `${ID}'; drop table places;--` }))).toBeNull();
    expect(placeFromRow(row({ lat: 'x' }))).toBeNull();
    expect(placeFromRow(row({ lat: 95 }))).toBeNull();
    expect(placeFromRow(row({ name: '   ' }))).toBeNull();
    expect(placeFromRow(null)).toBeNull();
    expect(placeFromRow('text')).toBeNull();
  });

  it('never carries an author identifier, even if the server sent one', () => {
    const place = placeFromRow(row({ created_by: 'someone', author: 'someone' }))!;
    expect(JSON.stringify(place)).not.toContain('someone');
  });
});

describe('toPlaceError', () => {
  const from = (status: number, code: string | null) =>
    toPlaceError(new SupabaseError(status, code, 'message')).code;

  it('maps the database error codes', () => {
    expect(from(400, 'OP401')).toBe('forbidden');
    expect(from(400, 'OP403')).toBe('forbidden');
    expect(from(403, '42501')).toBe('forbidden');
    expect(from(400, 'OP404')).toBe('not_found');
    expect(from(400, 'OP409')).toBe('duplicate');
    expect(from(400, 'OP410')).toBe('withdrawn');
    expect(from(400, 'OP429')).toBe('rate_limited');
    expect(from(400, '23514')).toBe('invalid');
    expect(from(400, '23502')).toBe('invalid');
    expect(from(400, '22P02')).toBe('invalid');
  });

  it('says "unavailable" when the project refuses anonymous accounts', () => {
    expect(from(422, 'anonymous_provider_disabled')).toBe('unavailable');
    expect(from(422, 'signup_disabled')).toBe('unavailable');
    expect(from(400, 'captcha_failed')).toBe('unavailable');
  });

  it('falls back on the HTTP status', () => {
    expect(from(429, null)).toBe('rate_limited');
    expect(from(401, 'PGRST301')).toBe('forbidden');
    expect(from(404, 'PGRST202')).toBe('unavailable');
    expect(from(503, null)).toBe('unavailable');
    expect(from(400, 'PGRST100')).toBe('unknown');
  });

  it('treats anything else as a network problem and keeps existing PlaceErrors', () => {
    expect(toPlaceError(new TypeError('Network request failed')).code).toBe('network');
    expect(toPlaceError(new Error('aborted')).code).toBe('network');
    const original = new PlaceError('invalid');
    expect(toPlaceError(original)).toBe(original);
  });
});

describe('SupabasePlaceRepository', () => {
  it('lists places in a box as a reader, skipping unusable rows', async () => {
    const { backend, calls } = fakeBackend({
      places_in_bounds: [row(), { junk: true }, row({ id: 'bad' })],
    });
    const controller = new AbortController();
    const places = await new SupabasePlaceRepository(backend).listInBounds(BOX, {
      signal: controller.signal,
      limit: 50,
    });
    expect(places.map((place) => place.id)).toEqual([`c:${ID}`]);
    expect(calls[0]).toMatchObject({
      name: 'places_in_bounds',
      args: { p_south: 45, p_west: -74, p_north: 46, p_east: -73, p_limit: 50 },
      auth: 'existing',
    });
    expect(calls[0].signal).toBe(controller.signal);
  });

  it('tolerates a non-list answer', async () => {
    const { backend } = fakeBackend({ places_in_bounds: null });
    expect(await new SupabasePlaceRepository(backend).listInBounds(BOX)).toEqual([]);
  });

  it('gets one place, and returns null for unknown or foreign ids without calling the server', async () => {
    const { backend, calls } = fakeBackend({ place_by_id: row() });
    const repo = new SupabasePlaceRepository(backend);
    expect((await repo.getById(`c:${ID}`))!.name).toBe('Librairie du Savoir');
    expect(calls[0]).toMatchObject({ name: 'place_by_id', args: { p_id: ID }, auth: 'existing' });
    expect(await repo.getById('osm:node/1')).toBeNull();
    expect(await repo.getById('c:not-a-uuid')).toBeNull();
    expect(calls).toHaveLength(1);

    const missing = fakeBackend({ place_by_id: null });
    expect(await new SupabasePlaceRepository(missing.backend).getById(`c:${ID}`)).toBeNull();
  });

  it('never signs in to read: listing my places without a session is simply empty', async () => {
    const { backend, calls } = fakeBackend({ my_places: [row({ mine: true })] }, false);
    expect(await new SupabasePlaceRepository(backend).listMine()).toEqual([]);
    expect(calls).toHaveLength(0);

    const signedIn = fakeBackend({ my_places: [row({ mine: true })] }, true);
    expect(await new SupabasePlaceRepository(signedIn.backend).listMine()).toHaveLength(1);
    expect(signedIn.calls[0].auth).toBe('existing');
  });

  it('creates a place with cleaned input, signing in first', async () => {
    const { backend, calls } = fakeBackend({ create_place: row({ mine: true }) });
    const place = await new SupabasePlaceRepository(backend).create(input());
    expect(place.mine).toBe(true);
    expect(calls[0]).toEqual({
      name: 'create_place',
      auth: 'required',
      signal: undefined,
      args: {
        p_name: 'Librairie du Savoir',
        p_category: 'shop',
        p_lat: 45.5,
        p_lng: -73.57,
        p_address: '12 rue Exemple',
        p_notes: 'Demander à la caisse.',
        p_hours: null,
        p_amenities: ['ask_staff', 'wudu'],
        p_owner_consent: true,
      },
    });
  });

  it('rejects invalid input before any network call', async () => {
    const { backend, calls } = fakeBackend();
    const repo = new SupabasePlaceRepository(backend);
    await expectCode(repo.create(input({ name: ' ' })), 'invalid');
    await expectCode(repo.update(`c:${ID}`, input({ lat: 120 })), 'invalid');
    // @ts-expect-error — an unknown reason must be refused at runtime too.
    await expectCode(repo.report(`c:${ID}`, 'because'), 'invalid');
    expect(calls).toHaveLength(0);
  });

  it('updates, deletes, confirms and reports with the right function and id', async () => {
    const { backend, calls } = fakeBackend({
      update_place: row(),
      set_confirmation: row({ confirmations: 4 }),
    });
    const repo = new SupabasePlaceRepository(backend);
    await repo.update(`c:${ID}`, input());
    await repo.remove(`c:${ID}`);
    expect((await repo.setConfirmed(`c:${ID}`, true)).confirmations).toBe(4);
    await repo.report(`c:${ID}`, 'closed', `  ${'x'.repeat(400)} `);
    expect(calls.map((call) => [call.name, call.auth])).toEqual([
      ['update_place', 'required'],
      ['delete_place', 'required'],
      ['set_confirmation', 'required'],
      ['report_place', 'required'],
    ]);
    expect(calls[0].args.p_id).toBe(ID);
    expect(calls[2].args).toEqual({ p_place_id: ID, p_confirmed: true });
    expect(calls[3].args).toMatchObject({ p_place_id: ID, p_reason: 'closed' });
    expect((calls[3].args.p_comment as string).length).toBe(300);
  });

  it('refuses ids that are not from the shared database', async () => {
    const { backend, calls } = fakeBackend();
    const repo = new SupabasePlaceRepository(backend);
    await expectCode(repo.remove('d:local-1'), 'not_found');
    await expectCode(repo.setConfirmed('osm:node/1', true), 'not_found');
    await expectCode(repo.report('c:nope', 'spam'), 'not_found');
    expect(calls).toHaveLength(0);
  });

  it('turns server and network failures into PlaceErrors', async () => {
    const limited = fakeBackend({ create_place: new SupabaseError(400, 'OP429', 'limit') });
    await expectCode(new SupabasePlaceRepository(limited.backend).create(input()), 'rate_limited');
    const offline = fakeBackend({ places_in_bounds: new TypeError('Network request failed') });
    await expectCode(new SupabasePlaceRepository(offline.backend).listInBounds(BOX), 'network');
    const garbage = fakeBackend({ create_place: { not: 'a place' } });
    await expectCode(new SupabasePlaceRepository(garbage.backend).create(input()), 'unknown');
  });

  it('erases my data and forgets the session, or does nothing without one', async () => {
    const signedIn = fakeBackend({ delete_my_data: null }, true);
    await new SupabasePlaceRepository(signedIn.backend).deleteMyData();
    expect(signedIn.calls.map((call) => call.name)).toEqual(['delete_my_data']);
    expect(signedIn.forgotten()).toBe(1);

    const visitor = fakeBackend({}, false);
    await new SupabasePlaceRepository(visitor.backend).deleteMyData();
    expect(visitor.calls).toHaveLength(0);
    expect(visitor.forgotten()).toBe(0);

    // If the server call fails, the session is kept so the user can try again.
    const failing = fakeBackend({ delete_my_data: new SupabaseError(503, null, 'down') }, true);
    await expectCode(new SupabasePlaceRepository(failing.backend).deleteMyData(), 'unavailable');
    expect(failing.forgotten()).toBe(0);

    // Refused while the session is still held (a busy sign-in service, for instance): the
    // person is told, and can try again — nothing is reported as erased.
    const refused = fakeBackend({ delete_my_data: new SupabaseError(401, '42501', 'no') }, true);
    await expectCode(new SupabasePlaceRepository(refused.backend).deleteMyData(), 'forbidden');
    expect(refused.forgotten()).toBe(0);
  });

  it('has nothing left to erase online once the server no longer knows the session', async () => {
    // The client dropped a session the server refused for good, then the call went out as a
    // visitor and was refused: there is no account this device could still act for.
    const gone = fakeBackend({ delete_my_data: new SupabaseError(401, '42501', 'no') }, true);
    const backend: PlacesBackend = {
      ...gone.backend,
      rpc: async <T>(
        name: string,
        args: Record<string, unknown>,
        options?: { auth?: AuthMode; signal?: AbortSignal },
      ): Promise<T> => {
        gone.dropSession();
        return gone.backend.rpc<T>(name, args, options);
      },
    };
    await expect(new SupabasePlaceRepository(backend).deleteMyData()).resolves.toBeUndefined();
  });
});
