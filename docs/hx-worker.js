/* Rangement du Coran et des recueils de hadiths, dans un fil séparé de celui de l'app : l'écran
   et la prise de son ne peuvent pas en être ralentis. Les deux index contiennent des mots déjà
   normalisés. Pour chacun, renvoie des tableaux compacts : W (mot par mot, sous forme de numéros),
   S (unité de chaque mot : sourate ou hadith), start/pos (table des suites de trois mots, rangées
   par empreinte). */
function build(lists, unitOf, say, from, to) {
  let total = 0; for (const l of lists) total += l.length;
  const dict = new Map(), words = [], W = new Uint32Array(total), S = new Uint32Array(total);
  let p = 0;
  for (let u = 0; u < lists.length; u++) {
    const su = unitOf(u);
    for (const w of lists[u]) { let id = dict.get(w); if (id === undefined) { id = words.length; dict.set(w, id); words.push(w); } W[p] = id; S[p] = su; p++; }
    if (u % 1500 === 1499) say(from + (to - from) * 0.6 * u / lists.length);
  }
  const BITS = total > 300000 ? 21 : 18, B = 1 << BITS, start = new Uint32Array(B + 1);
  const hk = (a, b, c) => ((Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) >>> 0) & (B - 1);
  for (let i = 0; i + 2 < total; i++) if (S[i] === S[i + 2]) start[hk(W[i], W[i + 1], W[i + 2]) + 1]++;
  for (let b = 0; b < B; b++) start[b + 1] += start[b];
  say(from + (to - from) * 0.8);
  const pos = new Uint32Array(start[B]), fill = start.slice(0, B);
  for (let i = 0; i + 2 < total; i++) if (S[i] === S[i + 2]) pos[fill[hk(W[i], W[i + 1], W[i + 2])]++] = i;
  return { words, bits: BITS, W, S, start, pos };
}
const split = s => s ? s.split(" ") : [];
self.onmessage = async function (ev) {
  const say = (txt, pct) => self.postMessage({ progress: [txt, pct] });
  try {
    say("Chargement du Coran", 4);
    let r = await fetch(ev.data.quran); if (!r.ok) throw new Error("HTTP " + r.status);
    const q = (await r.json()).s;
    const lists = [], sura = [], ayah = [];
    for (let s = 0; s < q.length; s++) for (let a = 0; a < q[s].length; a++) { lists.push(split(q[s][a])); sura.push(s + 1); ayah.push(a + 1); }
    const x = build(lists, u => sura[u], p => say("Préparation du Coran", p), 10, 45);
    const A = new Uint16Array(x.W.length), cnt = new Uint16Array(lists.length); let p = 0;
    for (let u = 0; u < lists.length; u++) { cnt[u] = lists[u].length; for (let k = 0; k < lists[u].length; k++) A[p++] = ayah[u]; }
    self.postMessage({ quran: { words: x.words, bits: x.bits, W: x.W.buffer, S: x.S.buffer, start: x.start.buffer, pos: x.pos.buffer, A: A.buffer,
      cnt: cnt.buffer, sizes: q.map(s => s.length) } }, [x.W.buffer, x.S.buffer, x.start.buffer, x.pos.buffer, A.buffer, cnt.buffer]);
  } catch (e) { self.postMessage({ quranError: String(e && e.message || e) }); }
  try {
    say("Chargement des hadiths", 50);
    const r = await fetch(ev.data.hadith); if (!r.ok) throw new Error("HTTP " + r.status);
    const d = await r.json();
    const lists = []; for (const c of d.c) for (const s of c.w) lists.push(split(s));
    const x = build(lists, u => u, p => say("Préparation des hadiths", p), 60, 99);
    const cols = d.c.map(c => ({ id: c.id, name: c.name, n: c.n, by: c.by || null }));
    self.postMessage({ hadith: { words: x.words, bits: x.bits, chunk: d.chunk, cols, W: x.W.buffer, S: x.S.buffer, start: x.start.buffer, pos: x.pos.buffer } },
      [x.W.buffer, x.S.buffer, x.start.buffer, x.pos.buffer]);
  } catch (e) { self.postMessage({ hadithError: String(e && e.message || e) }); }
};
