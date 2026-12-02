const CACHE = "tarjama-v54";
// Textes du Coran et des hadiths : gardés à part, pour de bon. Une fois téléchargés, ils sont
// servis depuis le téléphone, sans rien demander au réseau : ni une connexion lente ni une mise
// à jour de l'app ne les font recharger. À renommer seulement si ces fichiers sont régénérés.
const DATA = "tarjama-textes-1";
const isData = url => /\/(quran|hadith)\//.test(url.pathname);
const SHELL = ["./", "index.html", "hx-worker.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== DATA).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Réseau d'abord, en demandant toujours au serveur si le fichier a changé :
// sans cela le navigateur peut resservir une copie vieille de 10 minutes.
// Le cache ne sert que hors connexion.
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (isData(url)) {
    e.respondWith(caches.open(DATA).then(c => c.match(url.href).then(hit => hit || fetch(url.href).then(r => {
      if (r.ok) c.put(url.href, r.clone());
      return r;
    }))));
    return;
  }
  e.respondWith(
    fetch(url.href, { cache: "no-cache" }).then(r => {
      if (r.ok && !url.search) {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(m => m || caches.match("index.html")))
  );
});
