/**
 * The JavaScript that runs INSIDE the map page (WebView on native, iframe on web).
 *
 * It is plain ES5 kept in a string: it is not bundled or transpiled, so it must not use
 * newer syntax, backticks or dollar-brace sequences. It reads its start-up configuration from
 * `window.__OU_PRIER_CONFIG__` and talks to the app only through the message bridge described
 * in `types.ts` (MapCommand in, MapEvent out). The pins' artwork is spliced in from
 * `PIN_ART` (below) when this module is loaded (as JSON string literals).
 *
 * Security: place names are user-generated. They only ever reach the DOM through Leaflet's
 * `title`/`alt` marker options (set as attributes), never through innerHTML.
 */
export const MAP_CHANNEL = 'ou-prier-map';

/**
 * The pins' artwork, shared by both engines: spliced into the page below (as JSON string
 * literals) and drawn as PNG files for Apple's map by `scripts/build-map-pins.mjs`, which
 * reads this constant. Coordinates are those of the Leaflet icon's 44 × 48 box; the tip of the
 * pin is at (22, 46). The selected pin is scaled around `transformOrigin` (see `map-html.ts`).
 */
export const PIN_ART = {
  width: 44,
  height: 48,
  tip: [22, 46],
  teardrop: 'M22 46C22 46 8.5 30 8.5 18a13.5 13.5 0 1 1 27 0C35.5 30 22 46 22 46z',
  outline: '#fff',
  outlineWidth: 2,
  glyphs: {
    // crescent
    mosque: '<path fill="#fff" d="M25.2 22.6a7.2 7.2 0 1 1-4.7-12.7 5.7 5.7 0 1 0 4.7 12.7z"/>',
    // arch (mihrab)
    prayer_room:
      '<path fill="#fff" d="M16.5 25.5v-7.2c0-3.5 2.4-6.2 5.5-7.6 3.1 1.4 5.5 4.1 5.5 7.6v7.2h-3.2v-6.9c0-1.6-.9-2.9-2.3-3.8-1.4.9-2.3 2.2-2.3 3.8v6.9z"/>',
    // dot
    community: '<circle fill="#fff" cx="22" cy="18" r="4.6"/>',
    // star
    mine: '<path fill="#fff" d="M22 10.2l2.3 4.9 5.3.7-3.9 3.7 1 5.3-4.7-2.6-4.7 2.6 1-5.3-3.9-3.7 5.3-.7z"/>',
  },
  ring: { cx: 22, cy: 18, r: 16.5, width: 2.5 },
  selectedScale: 1.22,
  transformOrigin: '50% 96%',
  shadow: 'drop-shadow(0 1px 2px rgba(0, 0, 0, 0.35))',
} as const;

const js = (value: unknown) => JSON.stringify(value);
const RING = PIN_ART.ring;
const RING_OPEN = `<circle cx="${RING.cx}" cy="${RING.cy}" r="${RING.r}" fill="none" stroke="`;
const RING_CLOSE = `" stroke-width="${RING.width}"/>`;
const PIN_OPEN =
  `<svg viewBox="0 0 ${PIN_ART.width} ${PIN_ART.height}" width="${PIN_ART.width}" height="${PIN_ART.height}" aria-hidden="true" focusable="false">` +
  `<path d="${PIN_ART.teardrop}" fill="`;
const PIN_CLOSE = `" stroke="${PIN_ART.outline}" stroke-width="${PIN_ART.outlineWidth}"/>`;

export const PAGE_SCRIPT = String.raw`
(function () {
  'use strict';
  var CHANNEL = 'ou-prier-map';
  var config = window.__OU_PRIER_CONFIG__ || {};
  var KINDS = { mosque: 1, prayer_room: 1, community: 1, mine: 1 };
  var MAX_MARKERS = 3000;

  /* ---------- bridge ---------- */

  function post(event) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(event));
      } else if (window.parent && window.parent !== window) {
        // In the browser the page shares its parent's origin, so the message stays on this site.
        var target = window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
        window.parent.postMessage({ channel: CHANNEL, event: event }, target);
      }
    } catch (e) { /* the app is gone: nothing to tell */ }
  }

  function num(value) { return typeof value === 'number' && isFinite(value); }
  function validLatLng(p) {
    return p && num(p.lat) && num(p.lng) && p.lat >= -90 && p.lat <= 90 && p.lng >= -180 && p.lng <= 180;
  }
  function safeColor(value, fallback) {
    return typeof value === 'string' && /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9\s.,%]+\))$/.test(value) ? value : fallback;
  }

  /* ---------- map ---------- */

  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var finePointer = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  var appleTouch = /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var tiles = config.tiles || {};
  var maxZoom = num(tiles.maxZoom) ? tiles.maxZoom : 19;
  var start = validLatLng(config.initialCenter) ? config.initialCenter : { lat: 0, lng: 0 };

  var map = L.map('map', {
    center: [start.lat, start.lng],
    zoom: num(config.initialZoom) ? config.initialZoom : 14,
    minZoom: 3,
    maxZoom: maxZoom,
    zoomControl: false,
    worldCopyJump: true,
    zoomSnap: 0.5,
    // Leaflet only simulates the long press where it recognises Safari. An iPhone WebView
    // does not call itself Safari, yet needs the simulation just the same.
    tapHold: appleTouch || (L.Browser.touchNative && L.Browser.safari && L.Browser.mobile),
    fadeAnimation: !reduceMotion,
    zoomAnimation: !reduceMotion,
    markerZoomAnimation: !reduceMotion
  });
  // Bottom right, above the attribution: the app's side panel (wide screens) covers the
  // left edge, and its floating buttons sit at the top.
  if (finePointer && config.interactive !== false) L.control.zoom({ position: 'bottomright' }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');

  // Attribution links must leave the map page; the app opens them in the browser.
  map.attributionControl.getContainer().addEventListener('click', function (e) {
    var node = e.target;
    while (node && node.tagName !== 'A') node = node.parentNode;
    if (node && node.setAttribute) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  }, true);

  var tileErrors = 0;
  var tileErrorReported = false;
  var tileOptions = {
    attribution: typeof tiles.attribution === 'string' ? tiles.attribution : '',
    maxZoom: maxZoom,
    // Tile servers ask to know which site or app is calling; never strip the referrer.
    referrerPolicy: 'strict-origin-when-cross-origin'
  };
  if (typeof tiles.subdomains === 'string' && tiles.subdomains) tileOptions.subdomains = tiles.subdomains;
  var tileLayer = L.tileLayer(String(tiles.urlTemplate || ''), tileOptions);
  tileLayer.on('tileload', function () { tileErrors = 0; tileErrorReported = false; });
  tileLayer.on('tileerror', function () {
    tileErrors += 1;
    if (tileErrors >= 6 && !tileErrorReported) {
      tileErrorReported = true;
      post({ type: 'error', message: 'tiles' });
    }
  });
  tileLayer.addTo(map);

  /* ---------- theme ---------- */

  var colors = {};
  function applyTheme(scheme, next) {
    next = next || {};
    colors = {
      mosque: safeColor(next.mosque, '#0E6B5C'),
      prayer_room: safeColor(next.prayerRoom, '#1D6FA5'),
      community: safeColor(next.community, '#B45309'),
      mine: safeColor(next.mine, '#7C3AED'),
      user: safeColor(next.user, '#2563EB'),
      selection: safeColor(next.selection, '#14231F'),
      background: safeColor(next.background, '#F6F5F0')
    };
    var root = document.documentElement;
    root.style.setProperty('--c-user', colors.user);
    root.style.setProperty('--c-selection', colors.selection);
    root.style.setProperty('--c-background', colors.background);
    root.style.setProperty('--c-cluster', colors.mosque);
    document.body.className = scheme === 'dark' ? 'dark' : 'light';
    iconCache = {};
    for (var id in entries) {
      if (Object.prototype.hasOwnProperty.call(entries, id)) {
        entries[id].marker.setIcon(iconFor(entries[id].data.kind, id === selectedId));
      }
    }
    // Cluster bubbles are only built once the group is on the map.
    if (map.hasLayer(clusters)) clusters.refreshClusters();
  }

  /* ---------- markers ---------- */

  // crescent (mosque), arch / mihrab (prayer_room), dot (community), star (mine): PIN_ART
  var GLYPHS = ${js(PIN_ART.glyphs)};
  var iconCache = {};
  function iconFor(kind, selected) {
    var key = kind + (selected ? ':s' : '');
    if (!iconCache[key]) {
      var ring = selected ? ${js(RING_OPEN)} + colors.selection + ${js(RING_CLOSE)} : '';
      iconCache[key] = L.divIcon({
        className: 'pm' + (selected ? ' pm-selected' : ''),
        html: ${js(PIN_OPEN)} + colors[kind] + ${js(PIN_CLOSE)} + GLYPHS[kind] + ring + '</svg>',
        iconSize: ${js([PIN_ART.width, PIN_ART.height])},
        iconAnchor: ${js(PIN_ART.tip)}
      });
    }
    return iconCache[key];
  }

  var clusters = L.markerClusterGroup({
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: true,
    disableClusteringAtZoom: 16,
    maxClusterRadius: 48,
    chunkedLoading: true,
    animate: !reduceMotion,
    iconCreateFunction: function (cluster) {
      var count = cluster.getChildCount();
      return L.divIcon({
        className: 'pc',
        html: '<div><span>' + (count > 999 ? '999+' : String(count)) + '</span></div>',
        iconSize: [44, 44]
      });
    }
  });
  var selectedLayer = L.layerGroup();
  var entries = {};      // id -> { marker, data }
  var selectedId = null;
  var pickMode = false;

  function makeMarker(data) {
    var options = { icon: iconFor(data.kind, false), keyboard: true, riseOnHover: true };
    if (data.label) { options.title = data.label; options.alt = data.label; }
    var marker = L.marker([data.lat, data.lng], options);
    marker.on('click', function () { post({ type: 'markerPress', id: data.id }); });
    return marker;
  }

  function sanitizeMarker(raw) {
    if (!raw || typeof raw.id !== 'string' || !raw.id || !validLatLng(raw) || !KINDS[raw.kind]) return null;
    return {
      id: raw.id,
      lat: raw.lat,
      lng: raw.lng,
      kind: raw.kind,
      label: typeof raw.label === 'string' ? raw.label.slice(0, 120) : ''
    };
  }

  function setMarkers(list) {
    if (!Array.isArray(list)) return;
    var next = {};
    var count = 0;
    for (var i = 0; i < list.length && count < MAX_MARKERS; i++) {
      var data = sanitizeMarker(list[i]);
      if (data && !next[data.id]) { next[data.id] = data; count += 1; }
    }

    var toRemove = [];
    var id;
    for (id in entries) {
      if (!Object.prototype.hasOwnProperty.call(entries, id)) continue;
      var old = entries[id].data;
      var now = next[id];
      if (!now || now.lat !== old.lat || now.lng !== old.lng || now.kind !== old.kind || now.label !== old.label) {
        if (id === selectedId) selectedLayer.removeLayer(entries[id].marker);
        else toRemove.push(entries[id].marker);
        delete entries[id];
      }
    }
    if (toRemove.length) clusters.removeLayers(toRemove);

    var toAdd = [];
    for (id in next) {
      if (!Object.prototype.hasOwnProperty.call(next, id) || entries[id]) continue;
      var marker = makeMarker(next[id]);
      entries[id] = { marker: marker, data: next[id] };
      if (id === selectedId) {
        marker.setIcon(iconFor(next[id].kind, true));
        marker.setZIndexOffset(1000);
        selectedLayer.addLayer(marker);
      } else {
        toAdd.push(marker);
      }
    }
    if (toAdd.length) clusters.addLayers(toAdd);
  }

  /** The selected marker lives outside the clusters so it is always visible. */
  function setSelected(id) {
    id = typeof id === 'string' && id ? id : null;
    if (id === selectedId) return;
    var previous = selectedId && entries[selectedId];
    if (previous) {
      selectedLayer.removeLayer(previous.marker);
      previous.marker.setIcon(iconFor(previous.data.kind, false));
      previous.marker.setZIndexOffset(0);
      clusters.addLayer(previous.marker);
    }
    selectedId = id;
    var current = id && entries[id];
    if (current) {
      clusters.removeLayer(current.marker);
      current.marker.setIcon(iconFor(current.data.kind, true));
      current.marker.setZIndexOffset(1000);
      selectedLayer.addLayer(current.marker);
    }
  }

  /* ---------- user location ---------- */

  var userDot = null;
  var userCircle = null;
  function setUserLocation(location) {
    if (!validLatLng(location)) {
      if (userDot) { map.removeLayer(userDot); userDot = null; }
      if (userCircle) { map.removeLayer(userCircle); userCircle = null; }
      return;
    }
    var latlng = [location.lat, location.lng];
    if (!userDot) {
      userDot = L.marker(latlng, {
        icon: L.divIcon({ className: 'pu', html: '<div class="pu-pulse"></div><div class="pu-dot"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
        interactive: false,
        keyboard: false,
        zIndexOffset: -500
      }).addTo(map);
    } else {
      userDot.setLatLng(latlng);
    }
    var accuracy = num(location.accuracy) && location.accuracy > 0 && location.accuracy < 2000 ? location.accuracy : 0;
    if (accuracy) {
      if (!userCircle) {
        userCircle = L.circle(latlng, { radius: accuracy, color: colors.user, weight: 1, opacity: 0.4, fillOpacity: 0.1, interactive: false }).addTo(map);
      } else {
        userCircle.setLatLng(latlng);
        userCircle.setRadius(accuracy);
      }
    } else if (userCircle) {
      map.removeLayer(userCircle);
      userCircle = null;
    }
  }

  /* ---------- modes ---------- */

  // The centre pin lifts a little, with a soft shadow left under its tip, while the map moves
  // under it, and settles back with a short spring-like overshoot when the map stops. Nothing
  // moves when the page prefers reduced motion.
  var pickPin = document.getElementById('pick');
  if (pickPin) {
    var pickCss = document.createElement('style');
    pickCss.textContent =
      '#pick svg { display: block; position: relative; transition: transform 420ms cubic-bezier(0.34, 1.4, 0.5, 1); }' +
      '#pick .pick-shadow { position: absolute; left: 50%; bottom: 0; width: 14px; height: 5px; margin-left: -7px; border-radius: 50%; background: rgba(0, 0, 0, 0.3); opacity: 0; transform: scale(0.5); transition: opacity 200ms ease-out, transform 420ms cubic-bezier(0.34, 1.4, 0.5, 1); }' +
      '#pick.lifted svg { transform: translateY(-10px); transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1); }' +
      '#pick.lifted .pick-shadow { opacity: 1; transform: scale(1); transition: opacity 120ms ease-out, transform 160ms cubic-bezier(0.23, 1, 0.32, 1); }';
    document.head.appendChild(pickCss);
    var pickShadow = document.createElement('div');
    pickShadow.className = 'pick-shadow';
    pickPin.insertBefore(pickShadow, pickPin.firstChild);
  }
  function liftPin(up) {
    if (!pickPin) return;
    if (up && pickMode && !reduceMotion) pickPin.classList.add('lifted');
    else pickPin.classList.remove('lifted');
  }
  map.on('movestart', function () { liftPin(true); });
  map.on('moveend', function () { liftPin(false); });

  function setPickMode(enabled) {
    pickMode = !!enabled;
    if (!pickMode) liftPin(false);
    document.getElementById('pick').style.display = pickMode ? 'block' : 'none';
    if (pickMode) {
      map.removeLayer(clusters);
      map.removeLayer(selectedLayer);
    } else {
      map.addLayer(clusters);
      map.addLayer(selectedLayer);
    }
  }

  var HANDLERS = ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom', 'boxZoom', 'keyboard', 'tapHold'];
  function setInteractive(enabled) {
    for (var i = 0; i < HANDLERS.length; i++) {
      var handler = map[HANDLERS[i]];
      // Only what the map was created with comes back (the long-press simulation is off
      // wherever the system reports long presses itself).
      if (handler) { if (enabled && map.options[HANDLERS[i]] !== false) handler.enable(); else handler.disable(); }
    }
    document.body.style.pointerEvents = enabled ? '' : 'none';
  }

  /* ---------- the part covered by the app's sheet ---------- */

  // Points of the map hidden under the app's bottom sheet. The controls (attribution, zoom)
  // stay just above it, and the targets of flyTo / fitBounds land in the part left visible.
  // The region reported to the app is still the whole map: places are loaded for all of it.
  var bottomInset = 0;
  function usableInset() {
    var height = map.getSize().y;
    return Math.max(0, Math.min(bottomInset, height - 80));
  }
  function setBottomInset(px) {
    if (!num(px) || px < 0) return;
    bottomInset = Math.round(Math.min(px, 10000));
    var corners = document.querySelectorAll('.leaflet-bottom');
    for (var i = 0; i < corners.length; i++) corners[i].style.bottom = usableInset() + 'px';
  }
  /** The map centre that shows latlng in the middle of the visible part, at zoom. */
  function centreShowing(latlng, zoom) {
    var inset = usableInset();
    if (!inset) return latlng;
    return map.unproject(map.project(latlng, zoom).add([0, inset / 2]), zoom);
  }
  map.on('resize', function () { setBottomInset(bottomInset); });

  /* ---------- events to the app ---------- */

  function wrapLng(lng) { return ((((lng + 180) % 360) + 360) % 360) - 180; }
  function region() {
    var b = map.getBounds();
    var c = map.getCenter();
    var whole = b.getEast() - b.getWest() >= 360;
    return {
      center: { lat: Math.max(-90, Math.min(90, c.lat)), lng: wrapLng(c.lng) },
      zoom: map.getZoom(),
      bounds: {
        south: Math.max(-90, b.getSouth()),
        north: Math.min(90, b.getNorth()),
        west: whole ? -180 : wrapLng(b.getWest()),
        east: whole ? 180 : wrapLng(b.getEast())
      },
      coveredBottom: usableInset()
    };
  }
  var regionTimer = null;
  function reportRegion() {
    if (regionTimer) clearTimeout(regionTimer);
    regionTimer = setTimeout(function () { regionTimer = null; post({ type: 'regionChange', region: region() }); }, 120);
  }
  map.on('moveend zoomend resize', reportRegion);
  map.on('click', function (e) {
    post({ type: 'mapPress', position: { lat: e.latlng.lat, lng: wrapLng(e.latlng.lng) } });
  });
  // One long press must count once, even where the system and Leaflet both notice it — and
  // however late the system says so (some only do when the finger lifts).
  var fingerDown = false;
  var lastFingerUp = 0;
  var pressReported = false;
  var lastLongPress = 0;
  function fingerUp(e) { fingerDown = !!(e.touches && e.touches.length); lastFingerUp = Date.now(); }
  document.addEventListener('touchstart', function () { fingerDown = true; pressReported = false; }, true);
  document.addEventListener('touchend', fingerUp, true);
  document.addEventListener('touchcancel', fingerUp, true);
  map.on('contextmenu', function (e) {
    if (e.originalEvent && e.originalEvent.preventDefault) e.originalEvent.preventDefault();
    var now = Date.now();
    var byFinger = fingerDown || now - lastFingerUp < 700;
    if (byFinger ? pressReported : now - lastLongPress < 800) return;
    if (byFinger) pressReported = true;
    lastLongPress = now;
    post({ type: 'longPress', position: { lat: e.latlng.lat, lng: wrapLng(e.latlng.lng) } });
  });

  /* ---------- commands from the app ---------- */

  function handle(command) {
    if (!command || typeof command.type !== 'string') return;
    switch (command.type) {
      case 'setMarkers': setMarkers(command.markers); break;
      case 'setSelected': setSelected(command.id); break;
      case 'setUserLocation': setUserLocation(command.location); break;
      case 'setPickMode': setPickMode(command.enabled); break;
      case 'setInteractive': setInteractive(command.enabled !== false); break;
      case 'setTheme': applyTheme(command.colorScheme, command.colors); break;
      case 'setBottomInset': setBottomInset(command.px); break;
      case 'flyTo':
        if (validLatLng(command.center)) {
          var zoom = num(command.zoom) ? Math.max(3, Math.min(maxZoom, command.zoom)) : map.getZoom();
          var target = centreShowing(L.latLng(command.center.lat, command.center.lng), zoom);
          if (reduceMotion) map.setView(target, zoom, { animate: false });
          else map.flyTo(target, zoom, { duration: 0.6 });
        }
        break;
      case 'setView':
        if (validLatLng(command.center) && num(command.zoom)) {
          map.setView([command.center.lat, command.center.lng], Math.max(3, Math.min(maxZoom, command.zoom)), { animate: false });
        }
        break;
      case 'fitBounds':
        var b = command.bounds;
        if (b && num(b.south) && num(b.north) && num(b.west) && num(b.east)) {
          var pad = num(command.paddingPx) ? Math.max(0, Math.min(200, command.paddingPx)) : 40;
          map.fitBounds([[b.south, b.west], [b.north, b.east]], {
            paddingTopLeft: [pad, pad],
            paddingBottomRight: [pad, pad + usableInset()],
            maxZoom: 17,
            animate: !reduceMotion
          });
        }
        break;
      default: break;
    }
  }

  window.__ouPrierMap = {
    receive: function (command) {
      try { handle(command); } catch (e) { post({ type: 'error', message: String((e && e.message) || e) }); }
    }
  };
  if (!window.ReactNativeWebView) {
    window.addEventListener('message', function (e) {
      if (e.source !== window.parent) return;
      var data = e.data;
      if (!data || data.channel !== CHANNEL || !data.command) return;
      window.__ouPrierMap.receive(data.command);
    });
  }

  /* ---------- start ---------- */

  applyTheme(config.colorScheme, config.colors);
  setPickMode(!!config.pickMode);
  setInteractive(config.interactive !== false);
  map.whenReady(function () {
    post({ type: 'ready' });
    post({ type: 'regionChange', region: region() });
  });
})();
`;
