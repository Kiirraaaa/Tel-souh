import { boundsContain, type Bounds } from '@/lib/geo';
import { readJson, removeKey, writeJson } from '@/lib/storage';

import { PlaceError, isPlaceError, type Place } from '../types';
import { buildOverpassQuery, fetchOverpass, type OverpassElement } from './overpass';
import { parseOverpassElements, type OsmRecord } from './parse';

/**
 * Mosques, prayer rooms and multi-faith rooms from OpenStreetMap, cached on the device.
 *
 * The world is cut into fixed cells of 0.1° (about 11 km × 8 km at Montréal's latitude).
 * A map view needs a few cells; each is fetched once and kept for a week, so moving the map
 * around a city costs no network at all. Fixed cells also mean the Overpass server only ever
 * sees coarse rectangles, never where the user actually is.
 */

export type OsmStatus =
  | 'fresh' // everything shown is recent
  | 'stale' // shown from an older copy (offline, or being refreshed in the background)
  | 'partial' // part of the view could not be loaded
  | 'too_large' // the view covers too many cells: zoom in
  | 'error'; // nothing could be loaded

export type OsmResult = { places: Place[]; status: OsmStatus; error?: PlaceError };

/** Persistence used by the cache; injectable so tests run in memory. */
export type OsmStore = {
  read: <T>(name: string, fallback: T) => Promise<T>;
  write: (name: string, value: unknown) => Promise<boolean>;
  remove: (name: string) => Promise<void>;
};

export type OsmPlaceSourceOptions = {
  store?: OsmStore;
  now?: () => number;
  /** Replaces the network call, for tests. Receives one box that never crosses the antimeridian. */
  fetchBox?: (bounds: Bounds, signal?: AbortSignal) => Promise<OverpassElement[]>;
};

export const CELL_DEG = 0.1;
/**
 * More cells than this means the user is looking at a whole region: ask them to zoom in.
 * Sized so that a city seen on a large desktop window still fits (about 110 km × 65 km at
 * Montréal's latitude); a view is fetched as ONE rectangle, whatever its number of cells.
 */
export const MAX_CELLS_PER_VIEW = 96;
/** Kept on the device: a few views' worth, least recently used first out. */
export const MAX_STORED_CELLS = 320;
const FRESH_MS = 7 * 86_400_000;
const USABLE_MS = 60 * 86_400_000;

const INDEX_NAME = 'osm.index.v1';
const cellName = (key: string) => `osm.cell.v1.${key}`;

const LAT_CELLS = Math.round(180 / CELL_DEG);
const LNG_CELLS = Math.round(360 / CELL_DEG);

type Cell = { lat: number; lng: number };
type StoredCell = { at: number; records: OsmRecord[] };
/** Cell key → when it was last used, to forget the least recently used ones first. */
type CellIndex = Record<string, number>;

const keyOf = (cell: Cell) => `${cell.lat}_${cell.lng}`;

const latIndex = (lat: number) =>
  Math.min(LAT_CELLS - 1, Math.max(0, Math.floor((lat + 90) / CELL_DEG + 1e-9)));
const lngIndex = (lng: number) =>
  Math.min(LNG_CELLS - 1, Math.max(0, Math.floor((lng + 180) / CELL_DEG + 1e-9)));
/**
 * The last cell a box reaching up to `value` enters, given its first cell. A box that ends
 * exactly on a cell line does not enter the next cell (views are snapped to a grid, so half of
 * their edges fall on such a line).
 */
const lastIndex = (offset: number, first: number, count: number) =>
  Math.max(first, Math.min(count - 1, Math.ceil(offset / CELL_DEG - 1e-9) - 1));

/** The rectangle covered by a cell. Rounded so that keys and boxes are stable. */
export function cellBounds(cell: Cell): Bounds {
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  return {
    south: round(cell.lat * CELL_DEG - 90),
    north: round((cell.lat + 1) * CELL_DEG - 90),
    west: round(cell.lng * CELL_DEG - 180),
    east: round((cell.lng + 1) * CELL_DEG - 180),
  };
}

/**
 * The cells a view touches, as one or two rectangles of cells (two when the view crosses
 * the antimeridian), or null when there are more than `max` of them.
 */
export function cellRectsForBounds(bounds: Bounds, max: number): Cell[][] | null {
  const south = latIndex(Math.min(bounds.south, bounds.north));
  const north = lastIndex(Math.max(bounds.south, bounds.north) + 90, south, LAT_CELLS);
  const west = lngIndex(bounds.west);
  const lngRanges: [number, number][] =
    bounds.west <= bounds.east
      ? [[west, lastIndex(bounds.east + 180, west, LNG_CELLS)]]
      : [
          [west, LNG_CELLS - 1],
          [0, lastIndex(bounds.east + 180, 0, LNG_CELLS)],
        ];

  const rows = north - south + 1;
  const columns = lngRanges.reduce((sum, [from, to]) => sum + (to - from + 1), 0);
  if (rows * columns > max) return null;

  return lngRanges.map(([from, to]) => {
    const cells: Cell[] = [];
    for (let lat = south; lat <= north; lat++) {
      for (let lng = from; lng <= to; lng++) cells.push({ lat, lng });
    }
    return cells;
  });
}

/** True when a view covers more cells than are loaded at once: the user should zoom in. */
export function isViewTooLarge(bounds: Bounds): boolean {
  return cellRectsForBounds(bounds, MAX_CELLS_PER_VIEW) === null;
}

const rectKey = (cells: Cell[]) => `${keyOf(cells[0])}-${keyOf(cells[cells.length - 1])}`;

function rectBounds(cells: Cell[]): Bounds {
  const first = cellBounds(cells[0]);
  const last = cellBounds(cells[cells.length - 1]);
  return { south: first.south, west: first.west, north: last.north, east: last.east };
}

function toPlace(record: OsmRecord, language: string): Place {
  const localized =
    language === 'fr' ? record.nameFr : language === 'en' ? record.nameEn : undefined;
  return {
    id: `osm:${record.ref}`,
    source: 'osm',
    name: localized || record.name,
    category: record.category,
    lat: record.lat,
    lng: record.lng,
    address: record.address ?? null,
    notes: null,
    hours: record.hours ?? null,
    amenities: record.amenities ?? [],
    ownerConsent: false,
    confirmations: 0,
    lastConfirmedAt: null,
    createdAt: null,
    updatedAt: null,
    mine: false,
    confirmedByMe: false,
    reportedByMe: false,
    hidden: false,
    website: record.website ?? null,
    osmUrl: `https://www.openstreetmap.org/${record.ref}`,
  };
}

const defaultStore: OsmStore = { read: readJson, write: writeJson, remove: removeKey };

function isStoredCell(value: unknown): value is StoredCell {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as StoredCell).at === 'number' &&
    Array.isArray((value as StoredCell).records)
  );
}

export class OsmPlaceSource {
  private readonly store: OsmStore;
  private readonly now: () => number;
  private readonly fetchBox: (bounds: Bounds, signal?: AbortSignal) => Promise<OverpassElement[]>;

  private readonly memory = new Map<string, StoredCell>();
  private index: CellIndex | null = null;
  /** Rectangle key → request in progress, so two callers never ask for the same data twice. */
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Requests run one after the other: a free public service gets at most one at a time. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Rectangles the most recent view needs; older queued requests are dropped unsent. */
  private wanted = new Set<string>();

  constructor(options: OsmPlaceSourceOptions = {}) {
    this.store = options.store ?? defaultStore;
    this.now = options.now ?? Date.now;
    this.fetchBox =
      options.fetchBox ??
      ((bounds, signal) => fetchOverpass(buildOverpassQuery(bounds), { signal }));
  }

  /** Resolves, never rejects: failures are reported through `status` and `error`. */
  async listInBounds(
    bounds: Bounds,
    options: { signal?: AbortSignal; language?: string } = {},
  ): Promise<OsmResult> {
    const language = options.language ?? 'fr';
    const rects = cellRectsForBounds(bounds, MAX_CELLS_PER_VIEW);
    if (!rects) {
      return { places: this.placesFromMemory(bounds, language), status: 'too_large' };
    }

    const cells = rects.flat();
    const loaded = await Promise.all(cells.map((cell) => this.loadCell(keyOf(cell))));
    const time = this.now();
    const age = (cell: StoredCell | null) => (cell ? time - cell.at : Number.POSITIVE_INFINITY);
    const allUsable = loaded.every((cell) => age(cell) < USABLE_MS);
    const allFresh = loaded.every((cell) => age(cell) < FRESH_MS);

    let status: OsmStatus = 'fresh';
    let error: PlaceError | undefined;

    if (!allFresh) {
      const outdated = rects.filter((rect) =>
        rect.some((cell) => age(this.memory.get(keyOf(cell)) ?? null) >= FRESH_MS),
      );
      this.wanted = new Set(outdated.map(rectKey));
      const refresh = Promise.all(outdated.map((rect) => this.refreshRect(rect)));
      if (allUsable) {
        // Show the older copy now; it is being replaced in the background for next time.
        status = 'stale';
        refresh.catch(() => undefined);
      } else {
        try {
          await refresh;
        } catch (cause) {
          error = isPlaceError(cause) ? cause : new PlaceError('unknown', undefined, { cause });
          const anyData = cells.some(
            (cell) => age(this.memory.get(keyOf(cell)) ?? null) < USABLE_MS,
          );
          status = anyData ? 'partial' : 'error';
        }
      }
    }

    void this.touch(cells.map(keyOf));
    const records = cells.flatMap((cell) => {
      const stored = this.memory.get(keyOf(cell));
      return stored && this.now() - stored.at < USABLE_MS ? stored.records : [];
    });
    const places = records
      .filter((record) => boundsContain(bounds, record))
      .map((record) => toPlace(record, language));
    return error ? { places, status, error } : { places, status };
  }

  /** A place from the cache (memory first, then the cells kept on the device), or null. */
  async getById(id: string, language = 'fr'): Promise<Place | null> {
    const ref = id.startsWith('osm:') ? id.slice(4) : null;
    if (!ref) return null;
    const search = () => {
      for (const cell of this.memory.values()) {
        const found = cell.records.find((record) => record.ref === ref);
        if (found) return toPlace(found, language);
      }
      return null;
    };
    const inMemory = search();
    if (inMemory) return inMemory;
    await Promise.all(Object.keys(await this.loadIndex()).map((key) => this.loadCell(key)));
    return search();
  }

  async clearCache(): Promise<void> {
    const index = await this.loadIndex();
    await Promise.all(Object.keys(index).map((key) => this.store.remove(cellName(key))));
    await this.store.remove(INDEX_NAME);
    this.memory.clear();
    this.index = {};
  }

  private placesFromMemory(bounds: Bounds, language: string): Place[] {
    const places: Place[] = [];
    for (const cell of this.memory.values()) {
      for (const record of cell.records) {
        if (boundsContain(bounds, record)) places.push(toPlace(record, language));
      }
    }
    return places;
  }

  private async loadCell(key: string): Promise<StoredCell | null> {
    const cached = this.memory.get(key);
    if (cached) return cached;
    const stored = await this.store.read<unknown>(cellName(key), null);
    if (!isStoredCell(stored)) return null;
    // Stored data is re-validated field by field the same way network data is.
    const cell: StoredCell = { at: stored.at, records: stored.records.filter(isUsableRecord) };
    this.memory.set(key, cell);
    return cell;
  }

  private refreshRect(cells: Cell[]): Promise<void> {
    const key = rectKey(cells);
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const run = async () => {
      // The user moved on while this request was waiting its turn: do not send it.
      if (!this.wanted.has(key)) throw new PlaceError('network', 'Superseded by a newer view.');
      const elements = await this.fetchBox(rectBounds(cells));
      const records = parseOverpassElements(elements);
      const at = this.now();
      await Promise.all(
        cells.map((cell) => {
          const box = cellBounds(cell);
          const stored: StoredCell = {
            at,
            records: records.filter((record) => inCell(box, record)),
          };
          this.memory.set(keyOf(cell), stored);
          return this.store.write(cellName(keyOf(cell)), stored);
        }),
      );
      await this.touch(cells.map(keyOf));
    };

    const task = this.queue.then(run, run).finally(() => this.inFlight.delete(key));
    this.queue = task.catch(() => undefined);
    this.inFlight.set(key, task);
    return task;
  }

  private async loadIndex(): Promise<CellIndex> {
    if (!this.index) {
      const stored = await this.store.read<unknown>(INDEX_NAME, {});
      this.index =
        typeof stored === 'object' && stored !== null && !Array.isArray(stored)
          ? Object.fromEntries(
              Object.entries(stored as Record<string, unknown>).filter(
                (entry): entry is [string, number] => typeof entry[1] === 'number',
              ),
            )
          : {};
    }
    return this.index;
  }

  /** Marks cells as just used and forgets the least recently used ones beyond the cap. */
  private async touch(keys: string[]): Promise<void> {
    const index = await this.loadIndex();
    const time = this.now();
    for (const key of keys) {
      if (this.memory.has(key)) index[key] = time;
    }
    const all = Object.entries(index).sort((a, b) => b[1] - a[1]);
    const evicted = all.slice(MAX_STORED_CELLS);
    for (const [key] of evicted) {
      delete index[key];
      this.memory.delete(key);
    }
    await Promise.all(evicted.map(([key]) => this.store.remove(cellName(key))));
    await this.store.write(INDEX_NAME, index);
  }
}

/** Half-open on the north and east edges so a point on a border belongs to exactly one cell. */
function inCell(box: Bounds, point: { lat: number; lng: number }): boolean {
  return (
    point.lat >= box.south && point.lat < box.north && point.lng >= box.west && point.lng < box.east
  );
}

function isUsableRecord(value: unknown): value is OsmRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<OsmRecord>;
  return (
    typeof record.ref === 'string' &&
    /^(node|way|relation)\/\d+$/.test(record.ref) &&
    typeof record.lat === 'number' &&
    typeof record.lng === 'number' &&
    Number.isFinite(record.lat) &&
    Number.isFinite(record.lng) &&
    typeof record.name === 'string' &&
    (record.category === 'mosque' ||
      record.category === 'prayer_room' ||
      record.category === 'multifaith')
  );
}
