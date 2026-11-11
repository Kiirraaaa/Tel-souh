import { SupabaseError, SupabaseLite, type SessionStore } from './supabase';

type Call = { url: string; headers: Record<string, string>; body: unknown };
type Reply = { status?: number; body?: unknown } | Error;

function harness(initialSession: unknown = null) {
  const calls: Call[] = [];
  const replies: Record<string, Reply[]> = {};
  /** Called when a request reaches the "server", before it answers. */
  const hooks: { onRequest: ((path: string) => void) | null } = { onRequest: null };
  let now = Date.parse('2026-11-11T12:00:00Z');
  const stored: { value: unknown } = { value: initialSession };
  const store: SessionStore = {
    load: async () => stored.value,
    save: async (session) => {
      stored.value = JSON.parse(JSON.stringify(session));
    },
    clear: async () => {
      stored.value = null;
    },
  };
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = url.replace('https://project.supabase.co', '');
    calls.push({
      url: path,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    });
    hooks.onRequest?.(path);
    const queue = replies[path] ?? [];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === undefined) throw new Error(`unexpected request to ${path}`);
    if (reply instanceof Error) throw reply;
    const status = reply.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (reply.body === undefined ? '' : JSON.stringify(reply.body)),
    };
  }) as unknown as typeof fetch;
  const client = () =>
    new SupabaseLite({
      url: 'https://project.supabase.co/',
      key: 'sb_publishable_test_key_0123456789',
      fetchImpl,
      store,
      now: () => now,
    });
  return {
    calls,
    stored,
    hooks,
    client,
    reply: (path: string, ...list: Reply[]) => (replies[path] = list),
    advance: (ms: number) => (now += ms),
    nowSeconds: () => now / 1000,
  };
}

const session = (id: string, expiresIn = 3600) => ({
  access_token: `access-${id}`,
  refresh_token: `refresh-${id}`,
  expires_in: expiresIn,
  user: { id: `user-${id}`, is_anonymous: true },
});

const RPC = '/rest/v1/rpc/places_in_bounds';
const SIGNUP = '/auth/v1/signup';
const REFRESH = '/auth/v1/token?grant_type=refresh_token';

describe('SupabaseLite', () => {
  it('reads as a visitor without ever creating an account', async () => {
    const h = harness();
    h.reply(RPC, { body: [{ id: 1 }] });
    await expect(h.client().rpc(RPC.slice(13), { p_south: 1 })).resolves.toEqual([{ id: 1 }]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].headers.apikey).toBe('sb_publishable_test_key_0123456789');
    expect(h.calls[0].headers.Authorization).toBe('Bearer sb_publishable_test_key_0123456789');
    expect(h.calls[0].body).toEqual({ p_south: 1 });
    expect(h.stored.value).toBeNull();
  });

  it('signs in anonymously, without any personal data, only when a write needs it', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') });
    h.reply('/rest/v1/rpc/create_place', { body: { id: 'x' } });
    const client = h.client();
    await client.rpc('create_place', { p_name: 'Lieu' }, { auth: 'required' });
    expect(h.calls.map((call) => call.url)).toEqual([SIGNUP, '/rest/v1/rpc/create_place']);
    expect(h.calls[0].body).toEqual({ data: {}, gotrue_meta_security: {} });
    expect(h.calls[1].headers.Authorization).toBe('Bearer access-1');
    expect(await client.hasSession()).toBe(true);
    expect(await client.ensureSignedIn()).toBe('user-1');
  });

  it('keeps the session across restarts and uses it for reads', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') });
    h.reply(RPC, { body: [] });
    await h.client().ensureSignedIn();
    const restarted = h.client();
    await restarted.rpc('places_in_bounds', {});
    expect(h.calls.map((call) => call.url)).toEqual([SIGNUP, RPC]);
    expect(h.calls[1].headers.Authorization).toBe('Bearer access-1');
  });

  it('refreshes an expiring session before using it, once for simultaneous callers', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') });
    h.reply(REFRESH, { body: session('2') });
    h.reply(RPC, { body: [] });
    const client = h.client();
    await client.ensureSignedIn();
    h.advance(3590_000);
    await Promise.all([
      client.rpc('places_in_bounds', {}),
      client.rpc('places_in_bounds', {}),
      client.ensureSignedIn(),
    ]);
    expect(h.calls.filter((call) => call.url === REFRESH)).toHaveLength(1);
    expect(h.calls.find((call) => call.url === REFRESH)!.body).toEqual({
      refresh_token: 'refresh-1',
    });
    expect(
      h.calls
        .filter((call) => call.url === RPC)
        .every((call) => call.headers.Authorization === 'Bearer access-2'),
    ).toBe(true);
  });

  it('starts over with a new anonymous session when the old one is refused (writes only)', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') }, { body: session('3') });
    h.reply(REFRESH, {
      status: 400,
      body: { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' },
    });
    h.reply(RPC, { body: [] });
    const client = h.client();
    await client.ensureSignedIn();
    h.advance(4000_000);

    await client.rpc('places_in_bounds', {});
    expect(h.calls.at(-1)!.headers.Authorization).toBe('Bearer sb_publishable_test_key_0123456789');
    expect(h.stored.value).toBeNull();

    expect(await client.ensureSignedIn()).toBe('user-3');
  });

  it('keeps the anonymous identity when the renewal is refused for any passing reason', async () => {
    // A busy server, a time-out, a blocked request, an error page, a revoked project key:
    // none of these says the session is dead, and an anonymous account cannot be recovered.
    for (const refusal of [
      { status: 429, body: { code: 429, error_code: 'over_request_rate_limit', msg: 'Too many' } },
      { status: 408, body: {} },
      { status: 403, body: undefined },
      { status: 401, body: { message: 'Invalid API key' } },
      { status: 400, body: { error_code: 'validation_failed', msg: 'Bad request' } },
      { status: 503, body: {} },
    ]) {
      const h = harness();
      h.reply(SIGNUP, { body: session('1') });
      h.reply(REFRESH, refusal);
      h.reply(RPC, { body: [] });
      const client = h.client();
      await client.ensureSignedIn();
      h.advance(4000_000);

      // A map read goes through as a visitor…
      await expect(client.rpc('places_in_bounds', {})).resolves.toEqual([]);
      // …a contribution fails for now…
      await expect(client.rpc('places_in_bounds', {}, { auth: 'required' })).rejects.toBeInstanceOf(
        SupabaseError,
      );
      // …and the account is still there for when the server answers normally again.
      expect(await client.hasSession()).toBe(true);
      expect(h.stored.value).toMatchObject({ userId: 'user-1', refreshToken: 'refresh-1' });
      expect(h.calls.filter((call) => call.url === SIGNUP)).toHaveLength(1);

      h.reply(REFRESH, { body: session('2') });
      await expect(client.ensureSignedIn()).resolves.toBe('user-2');
    }
  });

  it('recognises every way the sign-in service says a session no longer exists', async () => {
    for (const body of [
      {
        code: 400,
        error_code: 'refresh_token_not_found',
        msg: 'Invalid Refresh Token: Refresh Token Not Found',
      },
      {
        code: 400,
        error_code: 'refresh_token_already_used',
        msg: 'Invalid Refresh Token: Already Used',
      },
      {
        code: 400,
        error_code: 'session_not_found',
        msg: 'Invalid Refresh Token: No Valid Session Found',
      },
      { code: 400, error_code: 'user_banned', msg: 'Invalid Refresh Token: User Banned' },
      // Older versions of the service.
      { error: 'invalid_grant', error_description: 'Invalid Refresh Token' },
      { msg: 'Invalid Refresh Token' },
    ]) {
      const h = harness();
      h.reply(SIGNUP, { body: session('1') }, { body: session('9') });
      h.reply(REFRESH, { status: 400, body });
      const client = h.client();
      await client.ensureSignedIn();
      h.advance(4000_000);
      await expect(client.ensureSignedIn()).resolves.toBe('user-9');
    }
  });

  it('uses the session another tab renewed instead of renewing again with an old token', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') });
    h.reply(RPC, { body: [] });
    const first = h.client();
    await first.ensureSignedIn();
    // A second tab reads the same storage, then renews the session an hour later.
    const second = h.client();
    await second.hasSession();
    h.advance(4000_000);
    h.reply(REFRESH, { body: session('2') });
    await second.ensureSignedIn();
    expect(h.calls.filter((call) => call.url === REFRESH)).toHaveLength(1);

    // The first tab still holds the old token in memory: it must pick up the new session
    // from storage rather than present a token the server has already replaced.
    h.reply(REFRESH, {
      status: 400,
      body: {
        error_code: 'refresh_token_already_used',
        msg: 'Invalid Refresh Token: Already Used',
      },
    });
    await first.rpc('places_in_bounds', {}, { auth: 'required' });
    expect(h.calls.at(-1)!.headers.Authorization).toBe('Bearer access-2');
    expect(h.calls.filter((call) => call.url === REFRESH)).toHaveLength(1);
    expect(h.calls.filter((call) => call.url === SIGNUP)).toHaveLength(1);
  });

  it('does not wipe a session another tab renewed while its own renewal was being refused', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') });
    h.reply(RPC, { body: [] });
    const client = h.client();
    await client.ensureSignedIn();
    h.advance(4000_000);
    // While this tab's renewal is on its way, another tab saves a newer session.
    const newer = {
      accessToken: 'access-7',
      refreshToken: 'refresh-7',
      expiresAt: h.nowSeconds() + 3600,
      userId: 'user-1',
    };
    h.reply(REFRESH, {
      status: 400,
      body: {
        error_code: 'refresh_token_already_used',
        msg: 'Invalid Refresh Token: Already Used',
      },
    });
    h.hooks.onRequest = (path) => {
      if (path === REFRESH) h.stored.value = newer;
    };
    await client.rpc('places_in_bounds', {}, { auth: 'required' });
    expect(h.calls.filter((call) => call.url === REFRESH)).toHaveLength(1);
    expect(h.calls.at(-1)!.headers.Authorization).toBe('Bearer access-7');
    expect(h.stored.value).toEqual(newer);
    expect(h.calls.filter((call) => call.url === SIGNUP)).toHaveLength(1);
  });

  it('a reader with a stale session and no network reads as a visitor; a writer gets the error', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') });
    h.reply(REFRESH, new TypeError('Network request failed'));
    h.reply(RPC, { body: [] });
    const client = h.client();
    await client.ensureSignedIn();
    h.advance(4000_000);
    await expect(client.rpc('places_in_bounds', {})).resolves.toEqual([]);
    await expect(client.rpc('places_in_bounds', {}, { auth: 'required' })).rejects.toBeInstanceOf(
      TypeError,
    );
    // The session is kept: the network will come back.
    expect(await client.hasSession()).toBe(true);
  });

  it('renews once and retries when the server rejects the token', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') });
    h.reply(REFRESH, { body: session('2') });
    h.reply(
      RPC,
      { status: 401, body: { code: 'PGRST301', message: 'JWT expired' } },
      { body: [{ ok: true }] },
    );
    const client = h.client();
    await client.ensureSignedIn();
    await expect(client.rpc('places_in_bounds', {})).resolves.toEqual([{ ok: true }]);
    expect(h.calls.map((call) => call.url)).toEqual([SIGNUP, RPC, REFRESH, RPC]);
  });

  it('reports server errors with their status and code', async () => {
    const h = harness();
    h.reply(RPC, { status: 400, body: { code: 'OP429', message: 'daily limit reached' } });
    const error = await h
      .client()
      .rpc('places_in_bounds', {})
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SupabaseError);
    expect(error).toMatchObject({ status: 400, code: 'OP429', message: 'daily limit reached' });

    h.reply(RPC, { status: 502 });
    await expect(h.client().rpc('places_in_bounds', {})).rejects.toMatchObject({
      status: 502,
      code: null,
    });
  });

  it('accepts an empty answer (functions returning nothing)', async () => {
    const h = harness();
    h.reply(RPC, { status: 204 });
    await expect(h.client().rpc('places_in_bounds', {})).resolves.toBeNull();
  });

  it('ignores a damaged stored session', async () => {
    const h = harness({ accessToken: 5, refreshToken: null });
    h.reply(RPC, { body: [] });
    const client = h.client();
    expect(await client.hasSession()).toBe(false);
    await client.rpc('places_in_bounds', {});
    expect(h.calls[0].headers.Authorization).toBe('Bearer sb_publishable_test_key_0123456789');
  });

  it('forgets the session on request', async () => {
    const h = harness();
    h.reply(SIGNUP, { body: session('1') });
    const client = h.client();
    await client.ensureSignedIn();
    await client.forgetSession();
    expect(h.stored.value).toBeNull();
    expect(await client.hasSession()).toBe(false);
  });

  it('gives up on a hanging request and honours cancellation', async () => {
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const client = new SupabaseLite({
      url: 'https://project.supabase.co',
      key: 'k'.repeat(30),
      fetchImpl: hang,
      timeoutMs: 20,
      store: { load: async () => null, save: async () => true, clear: async () => undefined },
    });
    await expect(client.rpc('places_in_bounds', {})).rejects.toThrow('aborted');
    const controller = new AbortController();
    controller.abort();
    await expect(client.rpc('places_in_bounds', {}, { signal: controller.signal })).rejects.toThrow(
      'aborted',
    );
  });

  it('uses the platform fetch the way browsers require (never as a method of the client)', async () => {
    const original = globalThis.fetch;
    const receivers: unknown[] = [];
    // Browsers throw "Illegal invocation" when fetch runs with a `this` other than the window.
    globalThis.fetch = function (this: unknown) {
      receivers.push(this);
      if (this !== undefined && this !== globalThis) {
        return Promise.reject(new TypeError('Illegal invocation'));
      }
      return Promise.resolve({ ok: true, status: 200, text: async () => '[]' });
    } as unknown as typeof fetch;
    try {
      const client = new SupabaseLite({
        url: 'https://project.supabase.co',
        key: 'k'.repeat(30),
        store: { load: async () => null, save: async () => true, clear: async () => undefined },
      });
      await expect(client.rpc('places_in_bounds', {})).resolves.toEqual([]);
      expect(receivers).toHaveLength(1);
    } finally {
      globalThis.fetch = original;
    }
  });
});
