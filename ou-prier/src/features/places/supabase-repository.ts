import { isValidLatLng } from '@/lib/geo';
import { SupabaseError, getSupabase, type AuthMode } from '@/lib/supabase';

import type { PlaceRepository } from './repository';
import {
  PLACE_LIMITS,
  PlaceError,
  REPORT_REASONS,
  isAmenity,
  isPlaceCategory,
  isPlaceError,
  normalizePlaceInput,
  validatePlaceInput,
  type Bounds,
  type NewPlaceInput,
  type Place,
  type ReportReason,
} from './types';

/**
 * Contributed places shared between all users, stored in Supabase.
 *
 * Every operation is one call to a database function defined in
 * `supabase/migrations/…_init.sql`; the security rules live there, not here. This class
 * validates input before sending it, treats what comes back as untrusted, and turns every
 * failure into a `PlaceError`.
 */

/** The part of the Supabase client this repository uses; tests pass a fake. */
export type PlacesBackend = {
  rpc: <T>(
    name: string,
    args: Record<string, unknown>,
    options?: { auth?: AuthMode; signal?: AbortSignal },
  ) => Promise<T>;
  hasSession: () => Promise<boolean>;
  forgetSession: () => Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `c:<uuid>` → `<uuid>`; anything else cannot exist in the shared database. */
function uuidOf(id: string): string {
  const uuid = id.startsWith('c:') ? id.slice(2) : '';
  if (!UUID.test(uuid)) throw new PlaceError('not_found');
  return uuid;
}

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

const isoOrNull = (value: unknown): string | null =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;

/** Builds a Place from a row sent by the server, or null when the row is unusable. */
export function placeFromRow(row: unknown): Place | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== 'string' || !UUID.test(r.id)) return null;
  if (!isValidLatLng({ lat: r.lat, lng: r.lng })) return null;
  const name = text(r.name, PLACE_LIMITS.nameMax);
  if (!name) return null;
  const confirmations =
    typeof r.confirmations === 'number' && Number.isFinite(r.confirmations)
      ? Math.max(0, Math.floor(r.confirmations))
      : 0;

  return {
    id: `c:${r.id.toLowerCase()}`,
    source: 'community',
    name,
    category: isPlaceCategory(r.category) ? r.category : 'other',
    lat: r.lat as number,
    lng: r.lng as number,
    address: text(r.address, PLACE_LIMITS.addressMax),
    notes: text(r.notes, PLACE_LIMITS.notesMax),
    hours: text(r.hours, PLACE_LIMITS.hoursMax),
    amenities: Array.isArray(r.amenities) ? r.amenities.filter(isAmenity) : [],
    ownerConsent: r.owner_consent === true,
    confirmations,
    lastConfirmedAt: isoOrNull(r.last_confirmed_at),
    createdAt: isoOrNull(r.created_at),
    updatedAt: isoOrNull(r.updated_at),
    mine: r.mine === true,
    confirmedByMe: r.confirmed_by_me === true,
    reportedByMe: r.reported_by_me === true,
    hidden: r.hidden === true,
    website: null,
    osmUrl: null,
  };
}

const INVALID_CODES = new Set(['23502', '23514', '22001', '22003', '22023', '22P02']);

/**
 * Answers of the sign-in service meaning "this project does not accept anonymous accounts":
 * the person can do nothing about it, contributing is simply not available (see the first
 * steps of supabase/README.md).
 */
const SIGN_IN_REFUSED = new Set([
  'anonymous_provider_disabled',
  'signup_disabled',
  'captcha_failed',
]);

/** Translates whatever went wrong into the error vocabulary the screens understand. */
export function toPlaceError(error: unknown): PlaceError {
  if (isPlaceError(error)) return error;
  if (error instanceof SupabaseError) {
    const options = { cause: error };
    switch (error.code) {
      case 'OP401':
      case 'OP403':
      case '42501':
        return new PlaceError('forbidden', error.message, options);
      case 'OP404':
        return new PlaceError('not_found', error.message, options);
      case 'OP409':
        return new PlaceError('duplicate', error.message, options);
      case 'OP410':
        return new PlaceError('withdrawn', error.message, options);
      case 'OP429':
        return new PlaceError('rate_limited', error.message, options);
      default:
        break;
    }
    if (error.code && INVALID_CODES.has(error.code))
      return new PlaceError('invalid', error.message, options);
    if (error.code && SIGN_IN_REFUSED.has(error.code))
      return new PlaceError('unavailable', error.message, options);
    if (error.status === 429) return new PlaceError('rate_limited', error.message, options);
    if (error.status === 401 || error.status === 403)
      return new PlaceError('forbidden', error.message, options);
    // 404 here means the database functions are missing: the migration was not applied.
    if (error.status === 404 || error.status >= 500)
      return new PlaceError('unavailable', error.message, options);
    return new PlaceError('unknown', error.message, options);
  }
  // fetch rejects with a TypeError when offline and an AbortError on timeout or cancellation.
  return new PlaceError('network', undefined, { cause: error });
}

function checked(input: NewPlaceInput): NewPlaceInput {
  const normalized = normalizePlaceInput(input);
  const fields = Object.keys(validatePlaceInput(normalized));
  if (fields.length > 0) throw new PlaceError('invalid', `Invalid fields: ${fields.join(', ')}`);
  return normalized;
}

const placeArgs = (input: NewPlaceInput) => ({
  p_name: input.name,
  p_category: input.category,
  p_lat: input.lat,
  p_lng: input.lng,
  p_address: input.address ?? null,
  p_notes: input.notes ?? null,
  p_hours: input.hours ?? null,
  p_amenities: input.amenities,
  p_owner_consent: input.ownerConsent,
});

export class SupabasePlaceRepository implements PlaceRepository {
  readonly kind = 'community' as const;

  constructor(private readonly backend: PlacesBackend) {}

  private async call<T>(
    name: string,
    args: Record<string, unknown>,
    options: { auth: AuthMode; signal?: AbortSignal },
  ): Promise<T> {
    try {
      return await this.backend.rpc<T>(name, args, options);
    } catch (error) {
      throw toPlaceError(error);
    }
  }

  private static one(row: unknown): Place {
    const place = placeFromRow(row);
    if (!place) throw new PlaceError('unknown', 'The server returned an unusable place.');
    return place;
  }

  private static many(rows: unknown): Place[] {
    return (Array.isArray(rows) ? rows : [])
      .map(placeFromRow)
      .filter((place): place is Place => place !== null);
  }

  async listInBounds(
    bounds: Bounds,
    options?: { signal?: AbortSignal; limit?: number },
  ): Promise<Place[]> {
    const rows = await this.call<unknown>(
      'places_in_bounds',
      {
        p_south: bounds.south,
        p_west: bounds.west,
        p_north: bounds.north,
        p_east: bounds.east,
        p_limit: options?.limit ?? 500,
      },
      { auth: 'existing', signal: options?.signal },
    );
    return SupabasePlaceRepository.many(rows);
  }

  async getById(id: string): Promise<Place | null> {
    let uuid: string;
    try {
      uuid = uuidOf(id);
    } catch {
      return null;
    }
    return placeFromRow(
      await this.call<unknown>('place_by_id', { p_id: uuid }, { auth: 'existing' }),
    );
  }

  async listMine(): Promise<Place[]> {
    // Someone who never contributed has no account, hence no places: do not create one to ask.
    if (!(await this.backend.hasSession())) return [];
    return SupabasePlaceRepository.many(
      await this.call<unknown>('my_places', {}, { auth: 'existing' }),
    );
  }

  async create(input: NewPlaceInput): Promise<Place> {
    const row = await this.call<unknown>('create_place', placeArgs(checked(input)), {
      auth: 'required',
    });
    return SupabasePlaceRepository.one(row);
  }

  async update(id: string, input: NewPlaceInput): Promise<Place> {
    const row = await this.call<unknown>(
      'update_place',
      { p_id: uuidOf(id), ...placeArgs(checked(input)) },
      { auth: 'required' },
    );
    return SupabasePlaceRepository.one(row);
  }

  async remove(id: string): Promise<void> {
    await this.call<unknown>('delete_place', { p_id: uuidOf(id) }, { auth: 'required' });
  }

  async setConfirmed(id: string, confirmed: boolean): Promise<Place> {
    const row = await this.call<unknown>(
      'set_confirmation',
      { p_place_id: uuidOf(id), p_confirmed: confirmed },
      { auth: 'required' },
    );
    return SupabasePlaceRepository.one(row);
  }

  async report(id: string, reason: ReportReason, comment?: string | null): Promise<void> {
    if (!(REPORT_REASONS as readonly string[]).includes(reason)) throw new PlaceError('invalid');
    const note = (comment ?? '').trim().slice(0, PLACE_LIMITS.reportCommentMax) || null;
    await this.call<unknown>(
      'report_place',
      { p_place_id: uuidOf(id), p_reason: reason, p_comment: note },
      { auth: 'required' },
    );
  }

  async deleteMyData(): Promise<void> {
    if (!(await this.backend.hasSession())) return;
    try {
      await this.call<unknown>('delete_my_data', {}, { auth: 'existing' });
    } catch (error) {
      // The server no longer knows this session (the account was already removed, or its
      // session revoked): the client has dropped it, and there is nothing left that this
      // device could ask to erase. Any other failure is reported, and nothing is forgotten.
      const sessionIsGone = !(await this.backend.hasSession());
      if (!(isPlaceError(error) && error.code === 'forbidden' && sessionIsGone)) throw error;
      return;
    }
    // The anonymous account no longer exists on the server: drop its keys from this device.
    await this.backend.forgetSession();
  }
}

/** The shared repository, or null when the app is not configured for one. */
export function createSupabasePlaceRepository(): PlaceRepository | null {
  const client = getSupabase();
  return client ? new SupabasePlaceRepository(client) : null;
}
