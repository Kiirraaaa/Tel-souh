// Client minimal pour l'API Selling Partner d'Amazon (SP-API).
// - Jeton d'accès LWA obtenu avec le refresh token, mis en cache ~55 min.
// - Une file d'attente par opération pour respecter les limites de débit.
// - Nouvelle tentative automatique sur 429 (trop de requêtes) et erreurs 5xx.

const TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

export class SpApiError extends Error {
  constructor(message, { status, code, details, operation } = {}) {
    super(message);
    this.name = 'SpApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.operation = operation;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Limiteur « seau à jetons » : `rate` requêtes par seconde, rafale `burst`. */
export class TokenBucket {
  constructor(rate, burst, now = () => Date.now()) {
    this.rate = rate;
    this.burst = Math.max(1, burst);
    this.tokens = this.burst;
    this.now = now;
    this.last = now();
    this.chain = Promise.resolve();
  }

  take() {
    const run = async () => {
      for (;;) {
        const t = this.now();
        this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.rate);
        this.last = t;
        if (this.tokens >= 1) {
          this.tokens -= 1;
          return;
        }
        await sleep(Math.ceil(((1 - this.tokens) / this.rate) * 1000));
      }
    };
    this.chain = this.chain.then(run, run);
    return this.chain;
  }
}

export class SpApiClient {
  /**
   * @param {object} opts
   * @param {{clientId:string, clientSecret:string, refreshToken:string}} opts.creds
   * @param {string} opts.host  ex. sellingpartnerapi-na.amazon.com
   * @param {typeof fetch} [opts.fetch]
   * @param {number} [opts.maxRetries=4]
   */
  constructor({ creds, host, fetch: fetchImpl = globalThis.fetch, maxRetries = 4, userAgent = 'amazon-radar/0.1 (Language=JavaScript)' }) {
    this.creds = creds;
    this.host = host;
    this.fetch = fetchImpl;
    this.maxRetries = maxRetries;
    this.userAgent = userAgent;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.tokenPromise = null;
    this.buckets = new Map();
  }

  async accessToken() {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;
    if (!this.tokenPromise) {
      this.tokenPromise = (async () => {
        const res = await this.fetch(TOKEN_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: this.creds.refreshToken,
            client_id: this.creds.clientId,
            client_secret: this.creds.clientSecret,
          }).toString(),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.access_token) {
          throw new SpApiError(`Connexion à Amazon refusée (LWA) : ${body.error_description || body.error || res.status}. Vérifie LWA_CLIENT_ID, LWA_CLIENT_SECRET et LWA_REFRESH_TOKEN.`, { status: res.status, code: body.error });
        }
        this.token = body.access_token;
        // Marge de 5 minutes avant l'expiration réelle (3600 s en général).
        this.tokenExpiresAt = Date.now() + Math.max(60, (body.expires_in ?? 3600) - 300) * 1000;
        return this.token;
      })().finally(() => {
        this.tokenPromise = null;
      });
    }
    return this.tokenPromise;
  }

  bucket(operation, rate, burst) {
    if (!this.buckets.has(operation)) this.buckets.set(operation, new TokenBucket(rate, burst));
    return this.buckets.get(operation);
  }

  /**
   * @param {object} req
   * @param {string} req.operation  nom de l'opération (pour la limite de débit et les messages)
   * @param {'GET'|'POST'|'PUT'|'PATCH'|'DELETE'} req.method
   * @param {string} req.path
   * @param {Record<string, string|number|boolean|string[]|undefined>} [req.query]
   * @param {object} [req.body]
   * @param {{rate:number, burst:number}} req.limit
   */
  async request({ operation, method, path, query, body, limit }) {
    const url = new URL(`https://${this.host}${path}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null) continue;
      url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    const bucket = this.bucket(operation, limit.rate, limit.burst);

    let authRetried = false;
    for (let attempt = 0; ; attempt++) {
      await bucket.take();
      const token = await this.accessToken();
      let res;
      try {
        res = await this.fetch(url, {
          method,
          headers: {
            'x-amz-access-token': token,
            'user-agent': this.userAgent,
            accept: 'application/json',
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        if (attempt < this.maxRetries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        throw new SpApiError(`Réseau indisponible (${operation}) : ${err.message}`, { operation });
      }

      if (res.status === 429 || res.status >= 500) {
        if (attempt < this.maxRetries) {
          // Attente exponentielle, au moins le temps de regagner un jeton.
          await sleep(Math.max(1000 / limit.rate, 1000 * 2 ** attempt));
          continue;
        }
      }
      if ((res.status === 401 || res.status === 403) && !authRetried) {
        // Jeton peut-être expiré : on en redemande un et on réessaie une seule fois.
        // Si l'erreur revient, c'est un rôle manquant : on arrête là.
        authRetried = true;
        this.token = null;
        await res.text().catch(() => {});
        continue;
      }

      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      if (!res.ok) {
        const e = json?.errors?.[0];
        const hint =
          res.status === 403
            ? ' (rôle manquant dans ton app développeur, ou app non autorisée sur ce compte)'
            : res.status === 429
              ? ' (limite de débit dépassée : réessaie dans une minute)'
              : '';
        throw new SpApiError(`${operation} : ${e?.message || res.statusText || 'erreur'}${hint}`, {
          status: res.status,
          code: e?.code,
          details: e?.details ?? text.slice(0, 500),
          operation,
        });
      }
      return json;
    }
  }
}
