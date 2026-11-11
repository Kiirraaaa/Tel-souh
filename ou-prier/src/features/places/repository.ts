import type { Bounds, NewPlaceInput, Place, ReportReason } from './types';

/**
 * A store of user-contributed places. There are two implementations with identical behaviour:
 *
 * - `DevicePlaceRepository` keeps everything on this phone (works with zero configuration);
 * - `SupabasePlaceRepository` shares places between all users of the app.
 *
 * Rules every implementation follows:
 * - Methods reject ONLY with a `PlaceError`.
 * - Returned places have ids prefixed for their source (`c:` or `d:`) and correct
 *   `mine` / `confirmedByMe` / `reportedByMe` flags for the current user.
 * - Places hidden by moderation are never returned, except to their author through `listMine`.
 * - Inputs are normalized and validated (`normalizePlaceInput` / `validatePlaceInput`) before
 *   being stored; invalid input rejects with code `invalid`.
 */
export interface PlaceRepository {
  readonly kind: 'device' | 'community';

  /** Places inside the box, at most `limit` (default 500), in no particular order. */
  listInBounds(
    bounds: Bounds,
    options?: { signal?: AbortSignal; limit?: number },
  ): Promise<Place[]>;

  /** Resolves with null when the place does not exist or is hidden. */
  getById(id: string): Promise<Place | null>;

  /** Places created by the current user, newest first. */
  listMine(): Promise<Place[]>;

  create(input: NewPlaceInput): Promise<Place>;

  /** Only the author may update; otherwise rejects with `forbidden`. */
  update(id: string, input: NewPlaceInput): Promise<Place>;

  /** Only the author may remove; otherwise rejects with `forbidden`. */
  remove(id: string): Promise<void>;

  /**
   * Sets or clears the current user's "I prayed here" mark. Idempotent.
   * Resolves with the place carrying the updated `confirmations`, `lastConfirmedAt`
   * and `confirmedByMe`.
   */
  setConfirmed(id: string, confirmed: boolean): Promise<Place>;

  /**
   * Flags a place for review. One report per user and place: reporting again updates the
   * reason. When enough different people report a place it stops being listed.
   */
  report(id: string, reason: ReportReason, comment?: string | null): Promise<void>;

  /**
   * Erases what the current user contributed: their confirmations and reports are deleted and
   * their authorship of places is removed (shared places stay for the community but are no
   * longer linked to them; device places are deleted). Resolves even if there was nothing.
   */
  deleteMyData(): Promise<void>;
}
