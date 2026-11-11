import { boundsContain, isValidLatLng, roundCoord } from '@/lib/geo';
import { readJson, removeKey, writeJson } from '@/lib/storage';

import type { PlaceRepository } from './repository';
import {
  PlaceError,
  isAmenity,
  isPlaceCategory,
  normalizePlaceInput,
  validatePlaceInput,
  type Bounds,
  type NewPlaceInput,
  type Place,
  type ReportReason,
} from './types';

/**
 * Keeps contributed places on this device only. It is what the app uses when no shared
 * database is configured, so the app is fully usable — as a personal notebook of places —
 * with zero setup. Every place here belongs to the user.
 */

const STORAGE_NAME = 'places.device.v1';
const MAX_PLACES = 2000;

/** Minimal persistence the repository needs; injectable so tests run in memory. */
export type DevicePlaceStore = {
  load: () => Promise<unknown>;
  save: (places: Place[]) => Promise<boolean>;
  clear: () => Promise<void>;
};

const defaultStore: DevicePlaceStore = {
  load: () => readJson<unknown>(STORAGE_NAME, []),
  save: (places) => writeJson(STORAGE_NAME, places),
  clear: () => removeKey(STORAGE_NAME),
};

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

const isoOrNull = (value: unknown): string | null =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;

/** Stored data may be damaged or from an older version: rebuild each place, drop what is unusable. */
function revive(raw: unknown): Place | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.startsWith('d:')) return null;
  if (!isValidLatLng({ lat: r.lat, lng: r.lng })) return null;
  const name = text(r.name, 200);
  if (!name) return null;
  const confirmedByMe = r.confirmedByMe === true;
  return {
    id: r.id,
    source: 'device',
    name,
    category: isPlaceCategory(r.category) ? r.category : 'other',
    lat: r.lat as number,
    lng: r.lng as number,
    address: text(r.address, 400),
    notes: text(r.notes, 2000),
    hours: text(r.hours, 400),
    amenities: Array.isArray(r.amenities) ? r.amenities.filter(isAmenity) : [],
    ownerConsent: r.ownerConsent === true,
    confirmations: confirmedByMe ? 1 : 0,
    lastConfirmedAt: confirmedByMe ? isoOrNull(r.lastConfirmedAt) : null,
    createdAt: isoOrNull(r.createdAt),
    updatedAt: isoOrNull(r.updatedAt),
    mine: true,
    confirmedByMe,
    reportedByMe: false,
    hidden: false,
    website: null,
    osmUrl: null,
  };
}

function newId(): string {
  // Local identifiers only need to be unique on this device.
  const random = Math.random().toString(36).slice(2, 12).padEnd(10, '0');
  return `d:${Date.now().toString(36)}-${random}`;
}

export class DevicePlaceRepository implements PlaceRepository {
  readonly kind = 'device' as const;

  private cache: Place[] | null = null;
  /** Serialises writes so two quick actions cannot overwrite each other. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: DevicePlaceStore = defaultStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async all(): Promise<Place[]> {
    if (!this.cache) {
      const raw = await this.store.load();
      this.cache = (Array.isArray(raw) ? raw : [])
        .map(revive)
        .filter((place): place is Place => place !== null);
    }
    return this.cache;
  }

  private mutate<T>(change: (places: Place[]) => { next: Place[]; result: T }): Promise<T> {
    const run = async () => {
      const { next, result } = change(await this.all());
      if (!(await this.store.save(next))) {
        throw new PlaceError('unavailable', 'The place could not be saved on this device.');
      }
      this.cache = next;
      return result;
    };
    const task = this.queue.then(run, run);
    this.queue = task.catch(() => undefined);
    return task;
  }

  private static checked(input: NewPlaceInput): NewPlaceInput {
    const normalized = normalizePlaceInput(input);
    const errors = validatePlaceInput(normalized);
    const fields = Object.keys(errors);
    if (fields.length > 0) throw new PlaceError('invalid', `Invalid fields: ${fields.join(', ')}`);
    return { ...normalized, lat: roundCoord(normalized.lat), lng: roundCoord(normalized.lng) };
  }

  async listInBounds(
    bounds: Bounds,
    options?: { signal?: AbortSignal; limit?: number },
  ): Promise<Place[]> {
    const places = await this.all();
    return places
      .filter((place) => boundsContain(bounds, place))
      .slice(0, options?.limit ?? 500)
      .map((place) => ({ ...place }));
  }

  async getById(id: string): Promise<Place | null> {
    const found = (await this.all()).find((place) => place.id === id);
    return found ? { ...found } : null;
  }

  async listMine(): Promise<Place[]> {
    const places = await this.all();
    return [...places]
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
      .map((place) => ({ ...place }));
  }

  async create(input: NewPlaceInput): Promise<Place> {
    const clean = DevicePlaceRepository.checked(input);
    return this.mutate((places) => {
      if (places.length >= MAX_PLACES) {
        throw new PlaceError('rate_limited', 'Too many places are stored on this device.');
      }
      const timestamp = this.now().toISOString();
      const place: Place = {
        id: newId(),
        source: 'device',
        name: clean.name,
        category: clean.category,
        lat: clean.lat,
        lng: clean.lng,
        address: clean.address ?? null,
        notes: clean.notes ?? null,
        hours: clean.hours ?? null,
        amenities: clean.amenities,
        ownerConsent: clean.ownerConsent,
        confirmations: 0,
        lastConfirmedAt: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        mine: true,
        confirmedByMe: false,
        reportedByMe: false,
        hidden: false,
        website: null,
        osmUrl: null,
      };
      return { next: [...places, place], result: { ...place } };
    });
  }

  async update(id: string, input: NewPlaceInput): Promise<Place> {
    const clean = DevicePlaceRepository.checked(input);
    return this.mutate((places) => {
      const existing = places.find((place) => place.id === id);
      if (!existing) throw new PlaceError('not_found');
      const updated: Place = {
        ...existing,
        name: clean.name,
        category: clean.category,
        lat: clean.lat,
        lng: clean.lng,
        address: clean.address ?? null,
        notes: clean.notes ?? null,
        hours: clean.hours ?? null,
        amenities: clean.amenities,
        ownerConsent: clean.ownerConsent,
        updatedAt: this.now().toISOString(),
      };
      return {
        next: places.map((place) => (place.id === id ? updated : place)),
        result: { ...updated },
      };
    });
  }

  async remove(id: string): Promise<void> {
    await this.mutate((places) => {
      if (!places.some((place) => place.id === id)) throw new PlaceError('not_found');
      return { next: places.filter((place) => place.id !== id), result: undefined };
    });
  }

  async setConfirmed(id: string, confirmed: boolean): Promise<Place> {
    return this.mutate((places) => {
      const existing = places.find((place) => place.id === id);
      if (!existing) throw new PlaceError('not_found');
      const updated: Place = {
        ...existing,
        confirmedByMe: confirmed,
        confirmations: confirmed ? 1 : 0,
        lastConfirmedAt: confirmed ? this.now().toISOString() : null,
      };
      return {
        next: places.map((place) => (place.id === id ? updated : place)),
        result: { ...updated },
      };
    });
  }

  /**
   * There is nobody to report to in device-only mode. The method only checks that the place
   * exists; the screen offers "hide" or "delete" instead.
   */
  async report(id: string, _reason: ReportReason, _comment?: string | null): Promise<void> {
    if (!(await this.getById(id))) throw new PlaceError('not_found');
  }

  async deleteMyData(): Promise<void> {
    const run = async () => {
      await this.store.clear();
      this.cache = [];
    };
    const task = this.queue.then(run, run);
    this.queue = task.catch(() => undefined);
    return task;
  }
}
