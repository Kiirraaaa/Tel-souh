// Interface d'Amazon Radar (aucune dépendance). Tout le texte venant des données
// est inséré avec textContent : jamais d'innerHTML avec des données.

const $ = (s, el = document) => el.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
};

let STATUS = { currency: 'CAD', domain: 'amazon.ca' };
const money = (n) => (n == null ? '—' : n.toLocaleString('fr-CA', { style: 'currency', currency: STATUS.currency }));
const pct = (n) => (n == null ? '—' : `${Math.round(n * 100)} %`);

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Erreur ${res.status}`), { data });
  return data;
}

// ---------- Onglets ----------
const tabs = document.querySelectorAll('[role=tab]');
function showTab(name) {
  tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  document.querySelectorAll('.tab').forEach((s) => (s.hidden = s.id !== `tab-${name}`));
  try { localStorage.setItem('tab', name); } catch {}
  if (name === 'purchases') loadPurchases();
  if (name === 'settings') loadSettings();
}
tabs.forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

// ---------- Statut ----------
async function loadStatus() {
  STATUS = await api('/api/status');
  const m = $('#mode');
  m.textContent = STATUS.mode === 'live' ? `Réel · ${STATUS.domain}` : 'Démo · données inventées';
  m.classList.toggle('live', STATUS.mode === 'live');
  if (STATUS.mode === 'live' && !STATUS.sellerIdSet) m.textContent += ' · SELLER_ID manquant';
}

// ---------- Plan ----------
async function loadChecklist() {
  const stages = await api('/api/checklist');
  const box = $('#checklist');
  box.replaceChildren();
  let total = 0;
  let done = 0;
  for (const st of stages) {
    const doneHere = st.steps.filter((s) => s.done).length;
    total += st.steps.length;
    done += doneHere;
    const section = el('section', { class: 'stage' },
      el('h2', {}, st.title, el('small', { text: `${doneHere}/${st.steps.length} · ${st.when}` })),
      el('p', { class: 'goal', text: st.goal }),
      st.steps.map((s) => {
        const row = el('label', { class: `step${s.done ? ' done' : ''}` });
        const cb = el('input', { type: 'checkbox' });
        cb.checked = s.done;
        cb.addEventListener('change', async () => {
          cb.disabled = true;
          try {
            await api(`/api/checklist/${encodeURIComponent(s.id)}`, { method: 'PUT', body: { done: cb.checked } });
            await loadChecklist();
          } catch (e) {
            alert(e.message);
            cb.checked = !cb.checked;
          } finally {
            cb.disabled = false;
          }
        });
        const body = el('div', {}, el('div', { class: 't', text: s.title }), el('div', { class: 'd', text: s.detail }));
        if (s.link) body.append(el('a', { href: s.link.url, target: '_blank', rel: 'noopener', text: s.link.label }));
        row.append(cb, body);
        return row;
      }),
    );
    box.append(section);
  }
  const ratio = total ? done / total : 0;
  $('#progress .bar').style.width = `${ratio * 100}%`;
  $('#progress span').textContent = `${done} étapes sur ${total} (${Math.round(ratio * 100)} %)`;
}

// ---------- Analyser ----------
let lastResults = [];
let csvText = null;
$('#file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  csvText = await f.text();
  $('#fileName').textContent = `${f.name} · ${Math.round(f.size / 1024)} Ko`;
});

$('#run').addEventListener('click', async () => {
  const text = $('#paste').value.trim();
  if (!text && !csvText) return alert('Colle une liste ou choisis un fichier.');
  const btn = $('#run');
  btn.disabled = true;
  $('#runStatus').textContent = 'Analyse en cours… (Amazon limite le nombre de requêtes : compte environ 2 secondes par produit)';
  $('#skipped').replaceChildren();
  try {
    const data = await api('/api/analyze', { method: 'POST', body: csvText && !text ? { csv: csvText } : { text } });
    lastResults = data.results;
    renderResults();
    const n = data.results.length;
    const buy = data.results.filter((r) => r.verdict === 'ACHETER').length;
    $('#runStatus').textContent = `${n} produit${n > 1 ? 's' : ''} analysé${n > 1 ? 's' : ''} · ${buy} à acheter`;
    if (data.skipped?.length) {
      $('#skipped').append(el('p', { class: 'warn', text: `${data.skipped.length} ligne(s) ignorée(s) : ` + data.skipped.slice(0, 8).map((s) => (s.line ? `ligne ${s.line} (${s.reason})` : s.reason)).join(' ; ') + (data.skipped.length > 8 ? ' ; …' : '') }));
    }
  } catch (e) {
    $('#runStatus').textContent = '';
    $('#skipped').append(el('p', { class: 'error', text: e.message }));
  } finally {
    btn.disabled = false;
  }
});

$('#clear').addEventListener('click', async () => {
  if (!confirm("Effacer l'historique des analyses ?")) return;
  await api('/api/analyses', { method: 'DELETE' });
  lastResults = [];
  renderResults();
});
$('#onlyBuy').addEventListener('change', renderResults);

const VCLASS = { ACHETER: 'v-buy', 'À VÉRIFIER': 'v-check', PASSER: 'v-skip' };

function renderResults() {
  const box = $('#results');
  box.replaceChildren();
  const only = $('#onlyBuy').checked;
  for (const r of lastResults) {
    if (only && r.verdict !== 'ACHETER') continue;
    const card = $('#cardTpl').content.firstElementChild.cloneNode(true);
    if (r.image) card.querySelector('img').src = r.image;
    const a = card.querySelector('.card-title a');
    a.textContent = r.title || r.asin;
    a.href = `https://www.${STATUS.domain}/dp/${encodeURIComponent(r.asin)}`;
    card.querySelector('.sub').textContent = [r.asin, r.brand, r.salesRank ? `Rang ${r.salesRank.rank.toLocaleString('fr-CA')} · ${r.salesRank.category ?? ''}` : null].filter(Boolean).join(' · ');
    const v = card.querySelector('.verdict');
    v.textContent = r.verdict;
    v.classList.add(VCLASS[r.verdict]);

    const nums = card.querySelector('.nums');
    const add = (label, value) => nums.append(el('div', {}, el('dt', { text: label }), el('dd', { text: value })));
    add(`Prix de vente${r.salePriceSource ? ` (${r.salePriceSource})` : ''}`, money(r.salePrice));
    add('Frais Amazon', money(r.fees?.total));
    add("Ton prix d'achat", money(r.cost));
    add('Profit / unité', money(r.profit?.profit));
    add('ROI', pct(r.profit?.roi));
    add("Prix d'achat max", money(r.maxBuyCost));
    add('Vendeurs FBA', r.offers?.fbaOfferCount ?? '—');
    add('Amazon vend ?', r.offers ? (r.offers.amazonOnListing === null ? 'Inconnu' : r.offers.amazonOnListing ? 'Oui' : 'Non') : '—');
    if (r.estSales != null) add('Ventes / mois (SAS)', r.estSales);
    if (r.fairShare != null) add('Ta part / mois', String(r.fairShare).replace('.', ','));
    const lostTax = r.profit ? (r.profit.purchaseTax || 0) + (r.profit.serviceTax || 0) + (r.profit.feeTax || 0) : 0;
    if (lostTax > 0) add('Taxes non récupérées', money(lostTax));

    const ul = card.querySelector('.reasons');
    for (const reason of r.reasons) ul.append(el('li', { class: reason.level, text: reason.text }));
    if (r.restrictions?.link) ul.append(el('li', {}, el('a', { href: r.restrictions.link, target: '_blank', rel: 'noopener', text: "Demander l'approbation dans Seller Central" })));
    for (const err of r.errors || []) ul.append(el('li', { class: 'bloquant', text: `Erreur : ${err}` }));

    card.querySelector('.add').addEventListener('click', () => {
      showTab('purchases');
      const f = $('#purchaseForm');
      // Toujours écraser : un champ vide ne doit pas garder la valeur du produit précédent.
      f.asin.value = r.asin;
      f.title.value = r.title || '';
      f.unitCost.value = r.cost ?? '';
      f.expectedSalePrice.value = r.salePrice ?? '';
      f.expectedProfit.value = r.profit?.profit ?? '';
      f.quantity.focus();
    });
    box.append(card);
  }
}

// ---------- Achats ----------
let PURCHASES = { purchases: [], statuses: [], proofs: [] };
async function loadPurchases() {
  PURCHASES = await api('/api/purchases');
  const sel = $('#purchaseForm select[name=proof]');
  if (!sel.options.length) for (const p of PURCHASES.proofs) sel.append(el('option', { value: p, text: `Preuve : ${p}` }));
  const s = PURCHASES.summary;
  $('#summary').replaceChildren(
    stat(money(s.invested), s.taxIncluded ? 'investis (TPS/TVQ incluses)' : 'investis'),
    stat(s.units, 'unités achetées'),
    stat(money(s.expectedProfit), 'profit prévu'),
    stat(s.withoutInvoice, 'unités sans facture', s.withoutInvoice > 0),
  );
  const t = $('#purchaseTable');
  t.replaceChildren(
    el('thead', {}, el('tr', {}, ['Date', 'ASIN', 'Produit', 'Fournisseur', 'Qté', 'Coût/u', 'Total', 'Profit prévu/u', 'Preuve', 'Statut', ''].map((h) => el('th', { text: h })))),
    el('tbody', {}, PURCHASES.purchases.map(row)),
  );
}
const stat = (value, label, warn) => el('div', { class: 'stat' }, el('b', { class: warn ? 'warn' : '', text: String(value) }), el('span', { text: label }));

function row(p) {
  const status = el('select', {}, PURCHASES.statuses.map((s) => el('option', { value: s, text: s })));
  status.value = p.status;
  status.addEventListener('change', () => api(`/api/purchases/${p.id}`, { method: 'PATCH', body: { status: status.value } }).then(loadPurchases).catch((e) => alert(e.message)));
  const proof = el('select', {}, PURCHASES.proofs.map((s) => el('option', { value: s, text: s })));
  proof.value = p.proof;
  proof.addEventListener('change', () => api(`/api/purchases/${p.id}`, { method: 'PATCH', body: { proof: proof.value } }).then(loadPurchases).catch((e) => alert(e.message)));
  const del = el('button', { class: 'ghost', text: 'Supprimer' });
  del.addEventListener('click', async () => {
    if (!confirm('Supprimer cet achat ?')) return;
    await api(`/api/purchases/${p.id}`, { method: 'DELETE' });
    loadPurchases();
  });
  return el('tr', {},
    el('td', { text: p.date }),
    el('td', {}, el('a', { href: `https://www.${STATUS.domain}/dp/${encodeURIComponent(p.asin)}`, target: '_blank', rel: 'noopener', text: p.asin })),
    el('td', { text: p.title || '' }),
    el('td', { text: p.supplier || '' }),
    el('td', { class: 'num', text: p.quantity }),
    el('td', { class: 'num', text: money(p.unitCost) }),
    el('td', { class: 'num', text: money(p.unitCost * p.quantity) }),
    el('td', { class: 'num', text: money(p.expectedProfit) }),
    el('td', {}, proof),
    el('td', {}, status),
    el('td', {}, del),
  );
}

$('#purchaseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const n = (v) => (v === '' ? null : Number(v));
  try {
    await api('/api/purchases', {
      method: 'POST',
      body: {
        asin: f.asin.value,
        title: f.title.value || null,
        supplier: f.supplier.value || null,
        quantity: Number(f.quantity.value),
        unitCost: Number(f.unitCost.value),
        expectedSalePrice: n(f.expectedSalePrice.value),
        expectedProfit: n(f.expectedProfit.value),
        proof: f.proof.value,
        date: f.date.value || undefined,
      },
    });
    f.reset();
    loadPurchases();
  } catch (err) {
    alert(err.message);
  }
});

// ---------- Stock ----------
$('#loadInv').addEventListener('click', async () => {
  const t = $('#invTable');
  t.replaceChildren(el('tbody', {}, el('tr', {}, el('td', { text: 'Chargement…' }))));
  try {
    const data = await api('/api/inventory');
    if (data.demo) return t.replaceChildren(el('tbody', {}, el('tr', {}, el('td', { text: 'Mode démo : branche tes accès SP-API pour voir ton vrai stock.' }))));
    t.replaceChildren(
      el('thead', {}, el('tr', {}, ['ASIN', 'SKU', 'Produit', 'Disponible', 'En route', 'Total', 'Achetées (journal)', 'Coût moyen'].map((h) => el('th', { text: h })))),
      el('tbody', {}, data.items.map((i) => el('tr', {},
        el('td', { text: i.asin }), el('td', { text: i.sku }), el('td', { text: i.title || '' }),
        el('td', { class: 'num', text: i.fulfillable }), el('td', { class: 'num', text: i.inbound }), el('td', { class: 'num', text: i.total }),
        el('td', { class: 'num', text: i.purchasedUnits }), el('td', { class: 'num', text: money(i.avgUnitCost) }),
      ))),
    );
  } catch (e) {
    t.replaceChildren(el('tbody', {}, el('tr', {}, el('td', { class: 'error', text: e.message }))));
  }
});

// ---------- Réglages ----------
async function loadSettings() {
  const s = await api('/api/settings');
  const f = $('#settingsForm');
  f.minRoi.value = Math.round(s.criteria.minRoi * 100);
  f.minProfit.value = s.criteria.minProfit;
  f.maxFbaOffers.value = s.criteria.maxFbaOffers;
  f.maxSalesRank.value = s.criteria.maxSalesRank;
  f.avoidAmazonOnListing.checked = s.criteria.avoidAmazonOnListing;
  f.prepCost.value = s.costs.prepCost;
  f.inboundCost.value = s.costs.inboundCost;
  f.storageCost.value = s.costs.storageCost;
  f.otherCost.value = s.costs.otherCost;
  f.taxRegistered.checked = s.costs.taxRegistered;
  f.purchaseTaxable.checked = s.costs.purchaseTaxable;
  f.feeTaxCharged.checked = s.costs.feeTaxCharged;
  f.taxRate.value = Math.round(s.costs.taxRate * 100000) / 1000;
}
$('#settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: {
        criteria: {
          minRoi: Number(f.minRoi.value) / 100,
          minProfit: Number(f.minProfit.value),
          maxFbaOffers: Number(f.maxFbaOffers.value),
          maxSalesRank: Number(f.maxSalesRank.value),
          avoidAmazonOnListing: f.avoidAmazonOnListing.checked,
        },
        costs: {
          prepCost: Number(f.prepCost.value),
          inboundCost: Number(f.inboundCost.value),
          storageCost: Number(f.storageCost.value),
          otherCost: Number(f.otherCost.value),
          taxRegistered: f.taxRegistered.checked,
          purchaseTaxable: f.purchaseTaxable.checked,
          feeTaxCharged: f.feeTaxCharged.checked,
          taxRate: Number(f.taxRate.value) / 100,
        },
      },
    });
    $('#settingsStatus').textContent = 'Enregistré.';
    setTimeout(() => ($('#settingsStatus').textContent = ''), 2000);
  } catch (err) {
    $('#settingsStatus').textContent = err.message;
  }
});
$('#checkConn').addEventListener('click', async () => {
  $('#connOut').textContent = 'Test…';
  try {
    $('#connOut').textContent = JSON.stringify(await api('/api/check'), null, 2);
  } catch (e) {
    $('#connOut').textContent = e.message;
  }
});

// ---------- Démarrage ----------
(async () => {
  try {
    await loadStatus();
    await loadChecklist();
    const saved = await api('/api/analyses');
    lastResults = saved.slice(0, 50);
    renderResults();
    let tab = 'plan';
    try { tab = localStorage.getItem('tab') || 'plan'; } catch {}
    showTab(tab);
  } catch (e) {
    document.body.prepend(el('p', { class: 'error', text: `Le serveur ne répond pas : ${e.message}` }));
  }
})();
