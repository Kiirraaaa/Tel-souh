import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpApiClient, SpApiError, TokenBucket } from '../src/spapi/client.js';
import { parseRestrictions, parseItemOffers, parseFeesEstimate, parseCatalogItem, getFeesEstimate, getRestrictions, parseIdentifierSearch, searchCatalogByIdentifiers } from '../src/spapi/operations.js';

const CA = 'A2EUQ1WTGCTBG2';
const AMZ_CA = 'A3DWYIK6Y9EEQB';

function fakeFetch(handlers) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    for (const [match, h] of handlers) {
      if (u.includes(match)) {
        const { status = 200, body } = typeof h === 'function' ? h(u, init, calls) : h;
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
      }
    }
    return new Response('{}', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

const TOKEN = ['api.amazon.com/auth/o2/token', { body: { access_token: 'Atza|abc', expires_in: 3600 } }];
const creds = { clientId: 'id', clientSecret: 'secret', refreshToken: 'Atzr|r' };

test('jeton LWA : obtenu une fois puis réutilisé, en-tête x-amz-access-token envoyé', async () => {
  const f = fakeFetch([TOKEN, ['/listings/2021-08-01/restrictions', { body: { restrictions: [] } }]]);
  const c = new SpApiClient({ creds, host: 'sellingpartnerapi-na.amazon.com', fetch: f });
  await getRestrictions(c, { asin: 'B08N5WRWNW', sellerId: 'S1', marketplaceId: CA });
  await getRestrictions(c, { asin: 'B08N5WRWNW', sellerId: 'S1', marketplaceId: CA });
  assert.equal(f.calls.filter((x) => x.url.includes('/auth/o2/token')).length, 1);
  const tokenCall = f.calls[0];
  assert.match(tokenCall.init.body, /grant_type=refresh_token/);
  const apiCall = f.calls[1];
  assert.equal(apiCall.init.headers['x-amz-access-token'], 'Atza|abc');
  const u = new URL(apiCall.url);
  assert.equal(u.host, 'sellingpartnerapi-na.amazon.com');
  assert.equal(u.searchParams.get('marketplaceIds'), CA);
  assert.equal(u.searchParams.get('sellerId'), 'S1');
  assert.equal(u.searchParams.get('conditionType'), 'new_new');
});

test('LWA refusé → message clair', async () => {
  const f = fakeFetch([['auth/o2/token', { status: 400, body: { error: 'invalid_grant', error_description: 'bad refresh token' } }]]);
  const c = new SpApiClient({ creds, host: 'h', fetch: f });
  await assert.rejects(c.accessToken(), (e) => e instanceof SpApiError && /bad refresh token/.test(e.message));
});

test('429 : nouvelle tentative puis succès', async () => {
  let n = 0;
  const f = fakeFetch([TOKEN, ['/feesEstimate', () => (++n === 1 ? { status: 429, body: { errors: [{ code: 'QuotaExceeded', message: 'quota' }] } } : { body: feesOk })]]);
  const c = new SpApiClient({ creds, host: 'h', fetch: f });
  // Accélère le test : pas d'attente réelle.
  const orig = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => orig(fn, 0);
  try {
    const r = await getFeesEstimate(c, { asin: 'B08N5WRWNW', marketplaceId: CA, currency: 'CAD', price: 29.99 });
    assert.equal(r.total, 9.99);
    assert.equal(n, 2);
  } finally {
    globalThis.setTimeout = orig;
  }
});

test('403 → erreur explicite sur le rôle', async () => {
  const f = fakeFetch([TOKEN, ['/offers', { status: 403, body: { errors: [{ code: 'Unauthorized', message: 'Access to requested resource is denied.' }] } }]]);
  const c = new SpApiClient({ creds, host: 'h', fetch: f });
  await assert.rejects(
    c.request({ operation: 'getItemOffers', method: 'GET', path: '/products/pricing/v0/items/X/offers', limit: { rate: 100, burst: 100 } }),
    (e) => e.status === 403 && /rôle manquant/.test(e.message),
  );
});

test('requête de frais : corps conforme', async () => {
  const f = fakeFetch([TOKEN, ['/feesEstimate', { body: feesOk }]]);
  const c = new SpApiClient({ creds, host: 'h', fetch: f });
  await getFeesEstimate(c, { asin: 'B08N5WRWNW', marketplaceId: CA, currency: 'CAD', price: 29.99 });
  const call = f.calls.find((x) => x.url.includes('feesEstimate'));
  assert.equal(call.init.method, 'POST');
  assert.match(call.url, /\/products\/fees\/v0\/items\/B08N5WRWNW\/feesEstimate$/);
  const body = JSON.parse(call.init.body);
  assert.equal(body.FeesEstimateRequest.MarketplaceId, CA);
  assert.equal(body.FeesEstimateRequest.IsAmazonFulfilled, true);
  assert.deepEqual(body.FeesEstimateRequest.PriceToEstimateFees.ListingPrice, { CurrencyCode: 'CAD', Amount: 29.99 });
  assert.ok(body.FeesEstimateRequest.Identifier);
});

test('limiteur : respecte la rafale puis le débit', async () => {
  let t = 0;
  const b = new TokenBucket(2, 2, () => t);
  await b.take();
  await b.take();
  assert.ok(b.tokens < 1);
  t += 500; // +0,5 s → +1 jeton
  await b.take();
});

const feesOk = {
  payload: {
    FeesEstimateResult: {
      Status: 'Success',
      FeesEstimate: {
        TotalFeesEstimate: { CurrencyCode: 'CAD', Amount: 9.99 },
        FeeDetailList: [
          { FeeType: 'ReferralFee', FeeAmount: { Amount: 4.5 }, FinalFee: { Amount: 4.5 } },
          { FeeType: 'FBAFees', FeeAmount: { Amount: 5.49 }, FinalFee: { Amount: 5.49 } },
        ],
      },
    },
  },
};

test('parse : frais', () => {
  const r = parseFeesEstimate(feesOk);
  assert.equal(r.total, 9.99);
  assert.deepEqual(r.details.map((d) => d.type), ['ReferralFee', 'FBAFees']);
  const err = parseFeesEstimate({ payload: { FeesEstimateResult: { Status: 'ClientError', Error: { Message: 'Item not found' } } } });
  assert.equal(err.total, null);
  assert.equal(err.error, 'Item not found');
});

test('parse : restrictions', () => {
  assert.equal(parseRestrictions({ restrictions: [] }).status, 'allowed');
  const r = parseRestrictions({
    restrictions: [{ marketplaceId: CA, conditionType: 'new_new', reasons: [{ reasonCode: 'APPROVAL_REQUIRED', message: 'Vous devez obtenir une approbation', links: [{ resource: 'https://sellercentral.amazon.ca/hz/approvalrequest?asin=X', verb: 'GET', title: 'Request Approval', type: 'text/html' }] }] }],
  });
  assert.equal(r.status, 'approval_required');
  assert.match(r.link, /approvalrequest/);
  assert.equal(parseRestrictions({ restrictions: [{ reasons: [{ reasonCode: 'NOT_ELIGIBLE', message: 'non' }] }] }).status, 'not_eligible');
  assert.equal(parseRestrictions({ restrictions: [{ reasons: [{ reasonCode: 'ASIN_NOT_FOUND' }] }] }).status, 'asin_not_found');
});

test('parse : offres (Buy Box, FBA, Amazon présent)', () => {
  const r = parseItemOffers(
    {
      payload: {
        Summary: {
          TotalOfferCount: 6,
          NumberOfOffers: [
            { condition: 'new', fulfillmentChannel: 'Amazon', OfferCount: 4 },
            { condition: 'new', fulfillmentChannel: 'Merchant', OfferCount: 2 },
            { condition: 'used', fulfillmentChannel: 'Amazon', OfferCount: 5 },
          ],
          BuyBoxPrices: [{ condition: 'New', LandedPrice: { Amount: 24.99 }, ListingPrice: { Amount: 24.99 }, Shipping: { Amount: 0 } }],
          LowestPrices: [{ condition: 'new', fulfillmentChannel: 'Amazon', LandedPrice: { Amount: 23.5 } }],
        },
        Offers: [
          { SellerId: AMZ_CA, IsBuyBoxWinner: true, IsFulfilledByAmazon: true },
          { SellerId: 'X', IsBuyBoxWinner: false, IsFulfilledByAmazon: true },
        ],
      },
    },
    AMZ_CA,
  );
  assert.equal(r.buyBoxPrice, 24.99);
  assert.equal(r.lowestFbaPrice, 23.5);
  assert.equal(r.fbaOfferCount, 4);
  assert.equal(r.fbmOfferCount, 2);
  assert.equal(r.amazonOnListing, true);
  assert.equal(r.buyBoxWinnerIsFba, true);
});

test('parse : offres sans Buy Box (prix calculé depuis ListingPrice + Shipping)', () => {
  const r = parseItemOffers({ payload: { Summary: { BuyBoxPrices: [{ condition: 'new', ListingPrice: { Amount: 10 }, Shipping: { Amount: 2.5 } }] }, Offers: [] } }, AMZ_CA);
  assert.equal(r.buyBoxPrice, 12.5);
  assert.equal(r.fbaOfferCount, null);
  assert.equal(r.amazonOnListing, false);
});

test('parse : catalogue', () => {
  const r = parseCatalogItem(
    {
      asin: 'B08N5WRWNW',
      summaries: [{ marketplaceId: CA, itemName: 'Jouet', brand: 'Marque' }],
      salesRanks: [{ marketplaceId: CA, classificationRanks: [{ title: 'Figurines', rank: 120 }], displayGroupRanks: [{ title: 'Jouets et jeux', rank: 3400 }] }],
      images: [{ marketplaceId: CA, images: [{ variant: 'PT01', link: 'b.jpg' }, { variant: 'MAIN', link: 'a.jpg' }] }],
      dimensions: [{ marketplaceId: CA, package: { weight: { value: 0.8, unit: 'pounds' } } }],
    },
    CA,
  );
  assert.deepEqual(r, { title: 'Jouet', brand: 'Marque', image: 'a.jpg', salesRank: { rank: 3400, category: 'Jouets et jeux' }, packageWeight: { value: 0.8, unit: 'pounds' } });
});

test('parse : recherche par code-barres', () => {
  const map = parseIdentifierSearch(
    {
      numberOfResults: 1,
      items: [
        {
          asin: 'B0TEST0001',
          identifiers: [{ marketplaceId: CA, identifiers: [{ identifierType: 'UPC', identifier: '062911234567' }, { identifierType: 'EAN', identifier: '0062911234567' }] }],
          summaries: [{ marketplaceId: CA, itemName: 'Savon' }],
        },
      ],
    },
    CA,
  );
  assert.deepEqual(map.get('62911234567'), [{ asin: 'B0TEST0001', title: 'Savon' }]);
});

test('recherche par code-barres : suit la pagination et garde tous les ASIN candidats', async () => {
  const item = (asin, code, title) => ({ asin, identifiers: [{ marketplaceId: CA, identifiers: [{ identifierType: 'UPC', identifier: code }] }], summaries: [{ marketplaceId: CA, itemName: title }] });
  let calls = 0;
  const f = fakeFetch([
    TOKEN,
    ['/catalog/2022-04-01/items?', (u) => {
      calls++;
      const token = new URL(u).searchParams.get('pageToken');
      return token
        ? { body: { items: [item('B0PACK0006', '062911234567', 'Savon, paquet de 6'), item('B0THIRD001', '062900000003', 'Autre')] } }
        : { body: { items: [item('B0UNIT0001', '062911234567', 'Savon')], pagination: { nextToken: 'p2' } } };
    }],
  ]);
  const c = new SpApiClient({ creds, host: 'h', fetch: f });
  const map = await searchCatalogByIdentifiers(c, { codes: ['062911234567', '062900000003'], type: 'UPC', marketplaceId: CA });
  assert.equal(calls, 2);
  assert.deepEqual(map.get('62911234567').map((x) => x.asin), ['B0UNIT0001', 'B0PACK0006']);
  assert.deepEqual(map.get('62900000003').map((x) => x.asin), ['B0THIRD001']);
  const page2 = f.calls.filter((x) => x.url.includes('/catalog/')).at(-1);
  assert.equal(new URL(page2.url).searchParams.get('pageToken'), 'p2');
  assert.equal(new URL(page2.url).searchParams.get('identifiers'), '062911234567,062900000003');
});

test('offres : Amazon absent des 20 offres renvoyées mais plus d\'offres existent → inconnu', () => {
  const offers = Array.from({ length: 20 }, (_, i) => ({ SellerId: 'S' + i, IsFulfilledByAmazon: true }));
  const r = parseItemOffers({ payload: { Summary: { NumberOfOffers: [{ condition: 'new', fulfillmentChannel: 'Amazon', OfferCount: 25 }] }, Offers: offers } }, AMZ_CA);
  assert.equal(r.amazonOnListing, null);
  const small = parseItemOffers({ payload: { Summary: { NumberOfOffers: [{ condition: 'new', fulfillmentChannel: 'Amazon', OfferCount: 2 }] }, Offers: offers.slice(0, 2) } }, AMZ_CA);
  assert.equal(small.amazonOnListing, false);
});
