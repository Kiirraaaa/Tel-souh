/**
 * A stand-in for a Supabase project, for tests only.
 *
 * It answers the two HTTP services the app talks to — database functions ("rpc", normally
 * served by PostgREST) and anonymous sign-in (normally served by Supabase Auth) — from a REAL
 * PostgreSQL database on which this project's migration has been applied. Every security rule
 * therefore runs for real; only the thin HTTP layer in front of it is imitated here, following
 * the documented behaviour of those two services:
 *
 * - the caller's role is "anon" with the project key, "authenticated" with a session token;
 * - function arguments are matched by name and converted by PostgreSQL itself;
 * - a database error becomes a JSON body {code, message, details, hint} with the HTTP status
 *   PostgREST documents for that error code.
 *
 * It is NOT Supabase: token signatures, rate limiting, CAPTCHA and network behaviour are not
 * reproduced. A test against a real project remains necessary before going live.
 */
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dbScript = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'tests', 'db.sh');

const CORS = { 'access-control-allow-origin': '*' };
const quote = (name) => `"${name.replace(/"/g, '""')}"`;

/** HTTP status PostgREST gives to a PostgreSQL error code. */
export function statusForSqlState(code, anonymous) {
  if (code === '42501') return anonymous ? 401 : 403;
  if (code === '23503' || code === '23505') return 409;
  if (code === '42883' || code === '42P01') return 404;
  if (code === '25006') return 405;
  if (code === 'P0001') return 400;
  if (code === '53400') return 500;
  if (/^(08|53)/.test(code)) return 503;
  if (/^(0L|0P|28)/.test(code)) return 403;
  if (/^(09|25|2D|38|39|3B|40|54|55|57|58|F0|HV|P0|XX)/.test(code)) return 500;
  if (code === '42P17') return 500;
  return 400;
}

export async function startSupabaseEmulator({ url, key }) {
  const started = execFileSync(dbScript, ['start'], { encoding: 'utf8' });
  const work = /^WORK=(.+)$/m.exec(started)?.[1];
  const port = /^PORT=(\d+)$/m.exec(started)?.[1];
  if (!work || !port) throw new Error(`Could not start the test database:\n${started}`);

  /** Runs a psql script; `variables` become psql variables (use :'name' in the script). */
  const psql = (script, variables = {}) =>
    new Promise((resolve, reject) => {
      const args = ['psql', work, port, '-At', '-v', 'ON_ERROR_STOP=0'];
      for (const [name, value] of Object.entries(variables)) args.push('-v', `${name}=${value}`);
      args.push('-f', '-');
      const child = execFile(
        dbScript,
        args,
        { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
        (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr })),
      );
      child.stdin.end(script);
    });

  /** Runs a query as the database owner (test set-up and inspection) and returns its rows. */
  const sql = async (query, variables = {}) => {
    const { stdout, stderr } = await psql(
      `\\set ON_ERROR_STOP on\nwith t as (${query}) select coalesce(json_agg(t), '[]'::json) from t;\n`,
      variables,
    );
    try {
      return JSON.parse(stdout);
    } catch {
      throw new Error(`SQL failed: ${stderr || stdout}`);
    }
  };
  /** Runs statements as the database owner, without a result. */
  const exec = async (statements, variables = {}) => {
    const { stderr } = await psql(`\\set ON_ERROR_STOP on\n${statements}\n`, variables);
    if (/ERROR:/.test(stderr)) throw new Error(`SQL failed: ${stderr}`);
  };

  /* ---------- what PostgREST knows about the functions it exposes ---------- */

  const functions = new Map();
  for (const fn of await sql(`
    select p.proname as name, p.pronargdefaults as defaults, p.proretset as retset,
           format_type(p.prorettype, null) as rettype,
           coalesce((select json_agg(json_build_object('name', a.name, 'type', format_type(a.type, null))
                                     order by a.ord)
                     from unnest(p.proargnames, p.proargtypes::oid[]) with ordinality as a(name, type, ord)),
                    '[]'::json) as args
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
  `)) {
    functions.set(fn.name, fn);
  }

  /* ---------- sessions (what Supabase Auth would keep) ---------- */

  /** access token → { userId, valid }. */
  const accessTokens = new Map();
  /** refresh token → userId. */
  const refreshTokens = new Map();
  let clockOffsetMs = 0;
  const now = () => Date.now() + clockOffsetMs;

  const issueSession = (userId) => {
    const accessToken = `test-access.${randomBytes(18).toString('base64url')}`;
    const refreshToken = randomBytes(9).toString('base64url');
    accessTokens.set(accessToken, { userId, valid: true });
    refreshTokens.set(refreshToken, userId);
    return {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(now() / 1000) + 3600,
      refresh_token: refreshToken,
      user: {
        id: userId,
        aud: 'authenticated',
        role: 'authenticated',
        email: '',
        phone: '',
        is_anonymous: true,
        app_metadata: {},
        user_metadata: {},
        created_at: new Date(now()).toISOString(),
      },
    };
  };

  /* ---------- request log, for the tests' assertions ---------- */

  const log = [];
  const state = { down: false, anonymousSignIns: true };

  const reply = (route, entry, status, body) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    log.push({ ...entry, status, response: text });
    return route.fulfill({
      status,
      headers: { ...CORS, ...(text ? { 'content-type': 'application/json; charset=utf-8' } : {}) },
      body: text,
    });
  };

  /* ---------- the database functions ---------- */

  async function callFunction(route, name, args, caller) {
    const entry = {
      service: 'rest',
      fn: name,
      args,
      role: caller.role,
      userId: caller.userId ?? null,
    };
    const fn = functions.get(name);
    const given = Object.keys(args);
    const known = fn ? fn.args.map((arg) => arg.name) : [];
    const required = fn ? known.slice(0, known.length - fn.defaults) : [];
    if (
      !fn ||
      given.some((argument) => !known.includes(argument)) ||
      required.some((argument) => !given.includes(argument))
    ) {
      return reply(route, entry, 404, {
        code: 'PGRST202',
        details: `Searched for the function public.${name} with parameters ${given.join(', ') || '(none)'}, but no matches were found in the schema cache.`,
        hint: null,
        message: `Could not find the function public.${name}(${given.join(', ')}) in the schema cache`,
      });
    }

    const used = fn.args.filter((arg) => given.includes(arg.name));
    const call = `public.${quote(name)}(${used
      .map((arg) => `${quote(arg.name)} := _.${quote(arg.name)}`)
      .join(', ')})`;
    const record = used.length
      ? `json_to_record(:'args'::json) as _(${used
          .map((arg) => `${quote(arg.name)} ${arg.type}`)
          .join(', ')})`
      : null;
    const select = fn.retset
      ? `select coalesce(json_agg(r.v), '[]'::json)::text from ${record ? `${record}, lateral ` : ''}${call} as r(v);`
      : fn.rettype === 'void'
        ? `select ${call}${record ? ` from ${record}` : ''};`
        : `select coalesce(to_json(${call})::text, 'null')${record ? ` from ${record}` : ''};`;

    const claims =
      caller.role === 'authenticated'
        ? { sub: caller.userId, role: 'authenticated', aud: 'authenticated', is_anonymous: true }
        : { role: 'anon' };
    const { stdout, stderr } = await psql(
      [
        'begin;',
        `select set_config('request.jwt.claims', :'claims', true) as claims_set \\gset`,
        `set local role ${quote(caller.role)};`,
        '\\echo @@result',
        select,
        '\\echo @@state :SQLSTATE',
        '\\echo @@message :LAST_ERROR_MESSAGE',
        'commit;',
      ].join('\n'),
      { claims: JSON.stringify(claims), args: JSON.stringify(args) },
    );
    const sqlState = /^@@state (\S+)$/m.exec(stdout)?.[1];
    if (!sqlState) throw new Error(`Unexpected psql output:\n${stdout}\n${stderr}`);
    if (sqlState !== '00000') {
      const message = /^@@message (.*)$/m.exec(stdout)?.[1] ?? '';
      return reply(route, entry, statusForSqlState(sqlState, caller.role === 'anon'), {
        code: sqlState,
        details: null,
        hint: null,
        message,
      });
    }
    if (fn.rettype === 'void' && !fn.retset) return reply(route, entry, 204);
    const text = stdout.slice(
      stdout.indexOf('@@result\n') + '@@result\n'.length,
      stdout.indexOf('@@state '),
    );
    return reply(route, entry, 200, JSON.parse(text));
  }

  /* ---------- the HTTP front ---------- */

  async function handle(route) {
    const request = route.request();
    const address = new URL(request.url());
    const headers = request.headers();
    let body = {};
    try {
      body = JSON.parse(request.postData() ?? '{}') ?? {};
    } catch {
      body = {};
    }

    if (state.down) {
      return reply(route, { service: 'down', path: address.pathname }, 503, {
        code: 'PGRST001',
        message: 'Database client error. Retrying the connection.',
      });
    }
    if (request.method() !== 'POST') {
      return reply(route, { service: 'other', path: address.pathname }, 405, {
        message: 'Only POST is used by the app.',
      });
    }
    if (headers.apikey !== key) {
      return reply(route, { service: 'other', path: address.pathname }, 401, {
        message: 'Invalid API key',
        hint: 'Double check your Supabase `anon` or `service_role` API key.',
      });
    }

    /* Anonymous sign-in: an account without e-mail or password. */
    if (address.pathname === '/auth/v1/signup') {
      const entry = { service: 'auth', action: 'signup', body };
      if (!state.anonymousSignIns) {
        return reply(route, entry, 422, {
          code: 422,
          error_code: 'anonymous_provider_disabled',
          msg: 'Anonymous sign-ins are disabled',
        });
      }
      if (body.email || body.phone || body.password) {
        return reply(route, entry, 400, {
          code: 400,
          error_code: 'validation_failed',
          msg: 'Only anonymous sign-ins exist in this test double',
        });
      }
      const [user] = await sql('insert into auth.users (is_anonymous) values (true) returning id');
      return reply(route, { ...entry, userId: user.id }, 200, issueSession(user.id));
    }

    /* Session renewal: one refresh token is exchanged for a new pair. */
    if (address.pathname === '/auth/v1/token') {
      const entry = { service: 'auth', action: 'refresh' };
      const userId = refreshTokens.get(body.refresh_token);
      const exists =
        userId &&
        address.searchParams.get('grant_type') === 'refresh_token' &&
        (await sql(`select 1 as found from auth.users where id = :'id'::uuid`, { id: userId }))
          .length > 0;
      if (!exists) {
        return reply(route, entry, 400, {
          code: 400,
          error_code: 'refresh_token_not_found',
          msg: 'Invalid Refresh Token: Refresh Token Not Found',
        });
      }
      refreshTokens.delete(body.refresh_token);
      return reply(route, { ...entry, userId }, 200, issueSession(userId));
    }

    /* Database functions. */
    const rpc = /^\/rest\/v1\/rpc\/([A-Za-z0-9_]+)$/.exec(address.pathname);
    if (rpc) {
      const bearer = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1];
      let caller;
      if (!bearer || bearer === key) {
        caller = { role: 'anon' };
      } else {
        const session = accessTokens.get(bearer);
        if (!session || !session.valid) {
          return reply(
            route,
            { service: 'rest', fn: rpc[1], args: body, role: 'rejected', userId: null },
            401,
            {
              code: 'PGRST301',
              details: null,
              hint: null,
              message: session ? 'JWT expired' : 'JWSError JWSInvalidSignature',
            },
          );
        }
        caller = { role: 'authenticated', userId: session.userId };
      }
      return callFunction(route, rpc[1], body, caller);
    }

    return reply(route, { service: 'other', path: address.pathname }, 404, {
      message: 'Not found',
    });
  }

  return {
    url,
    key,
    log,
    sql,
    exec,
    /** Makes a browser context talk to this stand-in instead of the internet. */
    attach: (context) =>
      context.route(`${url}/**`, (route) =>
        handle(route).catch((error) => {
          log.push({ service: 'crash', error: String(error) });
          return route.abort();
        }),
      ),
    /** While true, every request is answered "service unavailable". */
    setDown: (down) => {
      state.down = down;
    },
    /** Turns anonymous sign-ins off or on, like the switch in the Supabase dashboard. */
    setAnonymousSignIns: (allowed) => {
      state.anonymousSignIns = allowed;
    },
    /** Makes every access token handed out so far be refused, as when it has expired. */
    expireAccessTokens: () => {
      for (const session of accessTokens.values()) session.valid = false;
    },
    /** Shifts the stand-in's clock (the browser's clock may be moved by a test). */
    setClockOffset: (ms) => {
      clockOffsetMs = ms;
    },
    signUps: () => log.filter((entry) => entry.action === 'signup' && entry.status === 200),
    calls: (fn) => log.filter((entry) => entry.service === 'rest' && (!fn || entry.fn === fn)),
    stop: () => execFileSync(dbScript, ['stop', work]),
  };
}
