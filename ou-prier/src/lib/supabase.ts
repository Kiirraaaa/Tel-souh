import { readJson, removeKey, writeJson } from '@/lib/storage';

/**
 * A deliberately small client for the two things this app needs from Supabase: calling
 * database functions (PostgREST "rpc") and holding an ANONYMOUS session (no e-mail).
 *
 * Why not the official SDK: it brings realtime sockets, storage and several polyfill
 * requirements on React Native for features this app never uses. These two REST contracts
 * are stable, small, and easy to test with a fake `fetch`.
 *
 * Rules the rest of the app relies on:
 * - Reading never creates an account. A session is only created by `ensureSignedIn()`,
 *   which the repository calls before the first contribution.
 * - Failures are thrown as `SupabaseError` (HTTP answer) or as the original network error.
 */

export class SupabaseError extends Error {
  constructor(
    /** HTTP status of the answer. */
    readonly status: number,
    /** PostgreSQL / PostgREST / auth error code when the server sent one ("OP429", "23514"...). */
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'SupabaseError';
  }
}

type Session = {
  accessToken: string;
  refreshToken: string;
  /** Unix time in seconds. */
  expiresAt: number;
  userId: string;
};

/** Where the session is kept between launches; injectable so tests run in memory. */
export type SessionStore = {
  load: () => Promise<unknown>;
  save: (session: Session) => Promise<unknown>;
  clear: () => Promise<void>;
};

export type SupabaseOptions = {
  url: string;
  key: string;
  fetchImpl?: typeof fetch;
  store?: SessionStore;
  /** Milliseconds since the epoch; injectable for tests. */
  now?: () => number;
  timeoutMs?: number;
};

/**
 * - `none`: call as a visitor even if a session exists.
 * - `existing`: use the session when there is one, otherwise call as a visitor.
 * - `required`: sign in anonymously first if needed.
 */
export type AuthMode = 'none' | 'existing' | 'required';

const SESSION_NAME = 'supabase.session.v1';
const REFRESH_MARGIN_S = 90;
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * What the sign-in service answers when a session is gone for good. An anonymous account
 * cannot be recovered once its session is dropped (the person loses the right to edit their
 * places), so nothing else — a busy server (429), a time-out, a blocked request, an error
 * page — may be taken for it.
 */
const SESSION_GONE_CODES = new Set([
  'refresh_token_not_found',
  'refresh_token_already_used',
  'session_not_found',
  'session_expired',
  'user_not_found',
  'user_banned',
  'invalid_grant',
]);

function isSessionGone(error: unknown): boolean {
  if (!(error instanceof SupabaseError)) return false;
  if (![400, 401, 403].includes(error.status)) return false;
  return (
    (error.code !== null && SESSION_GONE_CODES.has(error.code)) ||
    /invalid refresh token/i.test(error.message)
  );
}

const defaultStore: SessionStore = {
  load: () => readJson<unknown>(SESSION_NAME, null),
  save: (session) => writeJson(SESSION_NAME, session),
  clear: () => removeKey(SESSION_NAME),
};

function parseSession(raw: unknown): Session | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { accessToken, refreshToken, expiresAt, userId } = raw as Record<string, unknown>;
  if (
    typeof accessToken !== 'string' ||
    typeof refreshToken !== 'string' ||
    typeof userId !== 'string' ||
    typeof expiresAt !== 'number' ||
    !accessToken ||
    !refreshToken ||
    !Number.isFinite(expiresAt)
  ) {
    return null;
  }
  return { accessToken, refreshToken, expiresAt, userId };
}

export class SupabaseLite {
  private readonly url: string;
  private readonly key: string;
  private readonly fetchImpl: typeof fetch;
  private readonly store: SessionStore;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  private session: Session | null = null;
  private loaded: Promise<void> | null = null;
  /** One sign-in or refresh at a time, shared by every caller waiting for it. */
  private pending: Promise<Session | null> | null = null;

  constructor(options: SupabaseOptions) {
    this.url = options.url.replace(/\/+$/, '');
    this.key = options.key;
    // Wrapped, never stored bare: browsers refuse to run their `fetch` as a method of
    // another object ("Illegal invocation"), which calling `this.fetchImpl(...)` would do.
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.store = options.store ?? defaultStore;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Calls a database function and resolves with its JSON result. */
  async rpc<T>(
    name: string,
    args: Record<string, unknown>,
    options: { auth?: AuthMode; signal?: AbortSignal } = {},
  ): Promise<T> {
    const mode = options.auth ?? 'existing';
    const token = await this.tokenFor(mode);
    try {
      return await this.post<T>(`/rest/v1/rpc/${name}`, args, token, options.signal);
    } catch (error) {
      // The server says the token is no longer good: renew it once and try again.
      if (token && error instanceof SupabaseError && error.status === 401) {
        const renewed = await this.renew(mode === 'required');
        if (renewed || mode !== 'required') {
          return this.post<T>(
            `/rest/v1/rpc/${name}`,
            args,
            renewed?.accessToken ?? null,
            options.signal,
          );
        }
      }
      throw error;
    }
  }

  /** The user id, signing in anonymously if there is no session yet. */
  async ensureSignedIn(): Promise<string> {
    await this.tokenFor('required');
    if (!this.session) throw new SupabaseError(401, null, 'Sign-in failed.');
    return this.session.userId;
  }

  /** True when a session is stored on this device (it may still need refreshing). */
  async hasSession(): Promise<boolean> {
    await this.load();
    return this.session !== null;
  }

  /** Forgets the session on this device. The account itself is deleted by the database. */
  async forgetSession(): Promise<void> {
    await this.load();
    this.session = null;
    await this.store.clear();
  }

  private load(): Promise<void> {
    this.loaded ??= this.store
      .load()
      .then((raw) => {
        this.session = parseSession(raw);
      })
      .catch(() => {
        this.session = null;
      });
    return this.loaded;
  }

  private async tokenFor(mode: AuthMode): Promise<string | null> {
    if (mode === 'none') return null;
    await this.load();
    const session = this.session;
    if (session && session.expiresAt - this.now() / 1000 > REFRESH_MARGIN_S) {
      return session.accessToken;
    }
    if (!session && mode === 'existing') return null;

    try {
      const next = await this.renew(mode === 'required');
      return next?.accessToken ?? null;
    } catch (error) {
      // A reader with a stale session and no network simply reads as a visitor.
      if (mode === 'existing') return null;
      throw error;
    }
  }

  /**
   * Refreshes the session, or — when `createIfNeeded` — starts a new anonymous one if there
   * is none or the old one was rejected. Resolves with null when there is no usable session.
   */
  private async renew(createIfNeeded: boolean): Promise<Session | null> {
    const start = (create: boolean) =>
      (this.pending ??= this.doRenew(create).finally(() => {
        this.pending = null;
      }));
    const result = await start(createIfNeeded);
    // A renewal already under way for a reader may end without a session; a writer needs one.
    return result ?? (createIfNeeded ? start(true) : null);
  }

  private async doRenew(createIfNeeded: boolean): Promise<Session | null> {
    await this.load();
    // Another tab or window of the app may have renewed the session since this one read it:
    // refreshing with the old token would be refused, and could get the session revoked.
    const stored = await this.readStore();
    if (stored && stored.refreshToken !== this.session?.refreshToken) {
      this.session = stored;
      if (stored.expiresAt - this.now() / 1000 > REFRESH_MARGIN_S) return stored;
    }

    if (this.session) {
      const tried = this.session.refreshToken;
      try {
        const body = await this.post<unknown>(
          '/auth/v1/token?grant_type=refresh_token',
          { refresh_token: tried },
          null,
        );
        return await this.adopt(body);
      } catch (error) {
        // Anything but a clear "this session no longer exists" keeps it for later.
        if (!isSessionGone(error)) throw error;
        // Refused for good — unless another tab renewed it meanwhile: theirs is the live one.
        const latest = await this.readStore();
        if (latest && latest.refreshToken !== tried) {
          this.session = latest;
          return latest;
        }
        await this.forgetSession();
      }
    }
    if (!createIfNeeded) return null;
    const body = await this.post<unknown>(
      '/auth/v1/signup',
      { data: {}, gotrue_meta_security: {} },
      null,
    );
    return this.adopt(body);
  }

  private async readStore(): Promise<Session | null> {
    try {
      return parseSession(await this.store.load());
    } catch {
      return null;
    }
  }

  private async adopt(body: unknown): Promise<Session> {
    const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const user = (typeof b.user === 'object' && b.user !== null ? b.user : {}) as Record<
      string,
      unknown
    >;
    const expiresAt =
      typeof b.expires_at === 'number'
        ? b.expires_at
        : this.now() / 1000 + (typeof b.expires_in === 'number' ? b.expires_in : 3600);
    const session = parseSession({
      accessToken: b.access_token,
      refreshToken: b.refresh_token,
      expiresAt,
      userId: user.id,
    });
    if (!session) throw new SupabaseError(502, null, 'Unexpected sign-in answer.');
    this.session = session;
    await this.store.save(session);
    return session;
  }

  private async post<T>(
    path: string,
    body: unknown,
    token: string | null,
    signal?: AbortSignal,
  ): Promise<T> {
    // Already cancelled: do not even start the request.
    if (signal?.aborted) throw new Error('aborted');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort);

    try {
      const response = await this.fetchImpl(`${this.url}${path}`, {
        method: 'POST',
        headers: {
          apikey: this.key,
          // Without a session the project key itself identifies the caller as a visitor.
          Authorization: `Bearer ${token ?? this.key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      let json: unknown = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      if (!response.ok) {
        const info = (typeof json === 'object' && json !== null ? json : {}) as Record<
          string,
          unknown
        >;
        const code =
          typeof info.code === 'string'
            ? info.code
            : typeof info.error_code === 'string'
              ? info.error_code
              : typeof info.error === 'string'
                ? info.error
                : null;
        const message =
          typeof info.message === 'string'
            ? info.message
            : typeof info.msg === 'string'
              ? info.msg
              : typeof info.error_description === 'string'
                ? info.error_description
                : `HTTP ${response.status}`;
        throw new SupabaseError(response.status, code, message);
      }
      return json as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** True when the app was built with the address and key of a Supabase project. */
export function isSupabaseConfigured(): boolean {
  return getSupabase() !== null;
}

let instance: SupabaseLite | null | undefined;

/**
 * The shared client, or null when the app is not configured for a shared database (it then
 * keeps places on the device only). Created on first use, never at import time.
 * Expo inlines `process.env.EXPO_PUBLIC_*` only when written with static property access.
 */
export function getSupabase(): SupabaseLite | null {
  if (instance === undefined) {
    const url = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? '';
    const key = process.env.EXPO_PUBLIC_SUPABASE_KEY?.trim() ?? '';
    instance =
      /^https:\/\/[^\s/]+/i.test(url) && key.length > 20 ? new SupabaseLite({ url, key }) : null;
  }
  return instance;
}
