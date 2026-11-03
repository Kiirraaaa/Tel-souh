// Configuration : lit le fichier .env (sans dépendance externe).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export const MARKETPLACES = {
  CA: { id: 'A2EUQ1WTGCTBG2', currency: 'CAD', host: 'sellingpartnerapi-na.amazon.com', domain: 'amazon.ca', amazonSellerId: 'A3DWYIK6Y9EEQB' },
  US: { id: 'ATVPDKIKX0DER', currency: 'USD', host: 'sellingpartnerapi-na.amazon.com', domain: 'amazon.com', amazonSellerId: 'ATVPDKIKX0DER' },
};

export function loadConfig(env = process.env) {
  let fileEnv = {};
  try {
    fileEnv = parseEnv(readFileSync(join(ROOT, '.env'), 'utf8'));
  } catch {
    // pas de .env : mode démo
  }
  const get = (k, d = '') => env[k] ?? fileEnv[k] ?? d;
  const marketplaceKey = get('MARKETPLACE', 'CA').toUpperCase();
  const marketplace = MARKETPLACES[marketplaceKey];
  if (!marketplace) throw new Error(`MARKETPLACE inconnu : ${marketplaceKey} (valeurs possibles : ${Object.keys(MARKETPLACES).join(', ')})`);

  const creds = {
    clientId: get('LWA_CLIENT_ID'),
    clientSecret: get('LWA_CLIENT_SECRET'),
    refreshToken: get('LWA_REFRESH_TOKEN'),
    sellerId: get('SELLER_ID'),
  };
  const hasCreds = Boolean(creds.clientId && creds.clientSecret && creds.refreshToken);
  const forcedDemo = get('DEMO', '').toLowerCase() === 'true';

  return {
    port: Number(get('PORT', '8790')),
    host: get('HOST', '127.0.0.1'),
    marketplaceKey,
    marketplace,
    creds,
    demo: forcedDemo || !hasCreds,
    dataDir: get('DATA_DIR', join(ROOT, 'data')),
  };
}
