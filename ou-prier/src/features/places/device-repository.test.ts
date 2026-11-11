import { DevicePlaceRepository, type DevicePlaceStore } from './device-repository';
import { PlaceError, type NewPlaceInput, type Place } from './types';

function memoryStore(
  initial: unknown = [],
): DevicePlaceStore & { data: unknown; failSaves: boolean } {
  const store = {
    data: initial,
    failSaves: false,
    load: async () => store.data,
    save: async (places: Place[]) => {
      if (store.failSaves) return false;
      store.data = JSON.parse(JSON.stringify(places));
      return true;
    },
    clear: async () => {
      store.data = [];
    },
  };
  return store;
}

const input = (overrides: Partial<NewPlaceInput> = {}): NewPlaceInput => ({
  name: '  Librairie   du Savoir ',
  category: 'shop',
  lat: 45.501912345,
  lng: -73.567412345,
  address: ' 12 rue Exemple ',
  notes: 'Demander à la caisse.\nArrière-boutique.',
  hours: '',
  amenities: ['wudu', 'ask_staff', 'wudu'],
  ownerConsent: true,
  ...overrides,
});

const AROUND = { south: 45.4, north: 45.6, west: -73.7, east: -73.4 };

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(PlaceError);
  await expect(promise).rejects.toMatchObject({ code });
}

describe('DevicePlaceRepository', () => {
  it('creates a normalized place owned by the user', async () => {
    const now = new Date('2026-11-11T12:00:00Z');
    const repo = new DevicePlaceRepository(memoryStore(), () => now);
    const place = await repo.create(input());

    expect(place.id).toMatch(/^d:/);
    expect(place).toMatchObject({
      source: 'device',
      name: 'Librairie du Savoir',
      address: '12 rue Exemple',
      notes: 'Demander à la caisse.\nArrière-boutique.',
      hours: null,
      amenities: ['ask_staff', 'wudu'],
      ownerConsent: true,
      mine: true,
      confirmations: 0,
      confirmedByMe: false,
      createdAt: now.toISOString(),
    });
    // Coordinates are rounded to about one metre.
    expect(place.lat).toBe(45.50191);
    expect(place.lng).toBe(-73.56741);
  });

  it('persists across instances', async () => {
    const store = memoryStore();
    const created = await new DevicePlaceRepository(store).create(input());
    const reopened = new DevicePlaceRepository(store);
    expect(await reopened.getById(created.id)).toEqual(created);
    expect(await reopened.listMine()).toHaveLength(1);
  });

  it('lists only places inside the box', async () => {
    const repo = new DevicePlaceRepository(memoryStore());
    await repo.create(input());
    await repo.create(input({ name: 'Ailleurs', lat: 48.85, lng: 2.35 }));
    const found = await repo.listInBounds(AROUND);
    expect(found.map((place) => place.name)).toEqual(['Librairie du Savoir']);
    expect(await repo.listInBounds(AROUND, { limit: 0 })).toEqual([]);
  });

  it('rejects invalid input with code "invalid" and stores nothing', async () => {
    const store = memoryStore();
    const repo = new DevicePlaceRepository(store);
    await expectCode(repo.create(input({ name: ' ' })), 'invalid');
    await expectCode(repo.create(input({ lat: 95 })), 'invalid');
    await expectCode(repo.create(input({ notes: 'x'.repeat(501) })), 'invalid');
    await expectCode(repo.create(input({ lat: 0, lng: 0 })), 'invalid');
    expect(store.data).toEqual([]);
  });

  it('updates and removes', async () => {
    const repo = new DevicePlaceRepository(memoryStore());
    const created = await repo.create(input());
    const updated = await repo.update(created.id, input({ name: 'Nouveau nom', amenities: [] }));
    expect(updated.name).toBe('Nouveau nom');
    expect(updated.amenities).toEqual([]);
    expect(updated.createdAt).toBe(created.createdAt);

    await repo.remove(created.id);
    expect(await repo.getById(created.id)).toBeNull();
    await expectCode(repo.remove(created.id), 'not_found');
    await expectCode(repo.update(created.id, input()), 'not_found');
  });

  it('toggles the "I prayed here" mark idempotently', async () => {
    const now = new Date('2026-11-11T12:00:00Z');
    const repo = new DevicePlaceRepository(memoryStore(), () => now);
    const created = await repo.create(input());

    const confirmed = await repo.setConfirmed(created.id, true);
    expect(confirmed).toMatchObject({
      confirmedByMe: true,
      confirmations: 1,
      lastConfirmedAt: now.toISOString(),
    });
    expect((await repo.setConfirmed(created.id, true)).confirmations).toBe(1);

    const cleared = await repo.setConfirmed(created.id, false);
    expect(cleared).toMatchObject({
      confirmedByMe: false,
      confirmations: 0,
      lastConfirmedAt: null,
    });
    await expectCode(repo.setConfirmed('d:missing', true), 'not_found');
  });

  it('keeps every write when actions are fired together', async () => {
    const repo = new DevicePlaceRepository(memoryStore());
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => repo.create(input({ name: `Lieu ${i}` }))),
    );
    expect(await repo.listMine()).toHaveLength(8);
    const ids = new Set((await repo.listMine()).map((place) => place.id));
    expect(ids.size).toBe(8);
  });

  it('reports a storage failure and leaves the previous state intact', async () => {
    const store = memoryStore();
    const repo = new DevicePlaceRepository(store);
    const first = await repo.create(input());
    store.failSaves = true;
    await expectCode(repo.create(input({ name: 'Deuxième' })), 'unavailable');
    expect(await repo.listMine()).toEqual([first]);
    // The queue is not stuck after a failure.
    store.failSaves = false;
    await expect(repo.create(input({ name: 'Troisième' }))).resolves.toBeTruthy();
  });

  it('survives damaged stored data', async () => {
    const good = await new DevicePlaceRepository(memoryStore()).create(input());
    const store = memoryStore([
      good,
      null,
      'garbage',
      { id: 'd:x', name: 'Sans coordonnées' },
      { id: 'c:wrong-prefix', name: 'Autre source', lat: 1, lng: 1 },
      {
        ...good,
        id: 'd:odd',
        category: 'spaceship',
        amenities: ['wudu', 'jacuzzi'],
        confirmedByMe: 'yes',
      },
    ]);
    const places = await new DevicePlaceRepository(store).listMine();
    expect(places.map((place) => place.id).sort()).toEqual(['d:odd', good.id].sort());
    const odd = places.find((place) => place.id === 'd:odd')!;
    expect(odd.category).toBe('other');
    expect(odd.amenities).toEqual(['wudu']);
    expect(odd.confirmedByMe).toBe(false);

    expect(await new DevicePlaceRepository(memoryStore('not an array')).listMine()).toEqual([]);
  });

  it('returns copies, so callers cannot corrupt the cache', async () => {
    const repo = new DevicePlaceRepository(memoryStore());
    const created = await repo.create(input());
    created.name = 'Modifié en mémoire';
    (await repo.listMine())[0].amenities.push('parking');
    expect((await repo.getById(created.id))!.name).toBe('Librairie du Savoir');
  });

  it('erases everything on request', async () => {
    const store = memoryStore();
    const repo = new DevicePlaceRepository(store);
    await repo.create(input());
    await repo.deleteMyData();
    expect(await repo.listMine()).toEqual([]);
    expect(store.data).toEqual([]);
  });

  it('accepts a report only for an existing place', async () => {
    const repo = new DevicePlaceRepository(memoryStore());
    const created = await repo.create(input());
    await expect(repo.report(created.id, 'closed')).resolves.toBeUndefined();
    await expectCode(repo.report('d:missing', 'closed'), 'not_found');
  });
});
