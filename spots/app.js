/* Spot Finder — photo location scout. No build step; Leaflet + SunCalc from CDN. */
(() => {
'use strict';

// ---------- config ----------
const CATS = {
  view:   { label: 'Viewpoints',   color: '#e03170' },
  arch:   { label: 'Architecture', color: '#1c6fd6' },
  art:    { label: 'Murals & art', color: '#9b3ec9' },
  nature: { label: 'Nature',       color: '#2b9348' },
  hist:   { label: 'Historic',     color: '#a0602d' },
  photo:  { label: 'Photos',       color: '#14171c' },
};
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const LS_SAVED = 'spotfinder.saved.v1', LS_VIEW = 'spotfinder.view.v1', LS_FILTER = 'spotfinder.filter.v1', LS_LAYER = 'spotfinder.layer.v1';
const MIN_SCAN_ZOOM = 13;

// ---------- small helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const stripHtml = (h) => { const d = document.createElement('div'); d.innerHTML = String(h || ''); return (d.textContent || '').trim(); };
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const R = 6371000, rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;
function dist(a, b, c, d) {
  const x = Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function bearing(a, b, c, d) {
  const y = Math.sin(rad(d - b)) * Math.cos(rad(c));
  const x = Math.cos(rad(a)) * Math.sin(rad(c)) - Math.sin(rad(a)) * Math.cos(rad(c)) * Math.cos(rad(d - b));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
function dest(lat, lon, brg, m) {
  const dr = m / R, t = rad(brg), p1 = rad(lat), l1 = rad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(dr) + Math.cos(p1) * Math.sin(dr) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(dr) * Math.cos(p1), Math.cos(dr) - Math.sin(p1) * Math.sin(p2));
  return [deg(p2), ((deg(l2) + 540) % 360) - 180];
}
function wedge(lat, lon, heading, fov, m) {
  const pts = [[lat, lon]];
  for (let a = heading - fov / 2; a <= heading + fov / 2 + 0.01; a += fov / 8) pts.push(dest(lat, lon, a, m));
  return pts;
}
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const card = (b) => COMPASS[Math.round(((b % 360) + 360) % 360 / 22.5) % 16];
const fmtDist = (m) => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
const fmtTime = (d) => (d instanceof Date && !isNaN(d)) ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—';
const localDateStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const sunCompass = (azRad) => (deg(azRad) + 180 + 360) % 360; // SunCalc azimuth is from south, clockwise
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }

// ---------- state ----------
const spots = new Map();   // id -> spot
const photos = new Map();  // id -> photo
let saved = ls.get(LS_SAVED, []);
let filter = ls.get(LS_FILTER, { view: 1, arch: 1, art: 1, nature: 1, hist: 1, photo: 1 });
let me = null;             // {lat, lon, acc}
let selected = null;       // {kind, id}
let sunDate = new Date();

// ---------- map ----------
const view0 = ls.get(LS_VIEW, { lat: 40.758, lon: -73.9855, z: 15 });
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([view0.lat, view0.lon], view0.z);
const layers = {
  street: L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
    maxZoom: 20, subdomains: 'abcd', attribution: '&copy; OpenStreetMap contributors &copy; CARTO' }),
  sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' }),
};
let layerName = ls.get(LS_LAYER, 'street');
layers[layerName].addTo(map);
$('#layerBtn').classList.toggle('on', layerName === 'sat');
$('#layerBtn').onclick = () => {
  map.removeLayer(layers[layerName]);
  layerName = layerName === 'street' ? 'sat' : 'street';
  layers[layerName].addTo(map); ls.set(LS_LAYER, layerName);
  $('#layerBtn').classList.toggle('on', layerName === 'sat');
  toast(layerName === 'sat' ? 'Satellite view' : 'Street map');
};

const gCones = L.layerGroup().addTo(map);   // photo view cones
const gSpots = L.layerGroup().addTo(map);
const gPhotos = L.layerGroup().addTo(map);
const gSaved = L.layerGroup().addTo(map);
const gSel = L.layerGroup().addTo(map);     // selection overlays: sun lines, suggested angles, highlighted cone
let meMarker = null, meCircle = null;

map.on('moveend', () => {
  const c = map.getCenter(); ls.set(LS_VIEW, { lat: +c.lat.toFixed(5), lon: +c.lng.toFixed(5), z: map.getZoom() });
  updateScanLabel();
});
map.on('click', () => { closeSheet(); $('#results').style.display = 'none'; });

function updateScanLabel() {
  $('#scanLabel').textContent = map.getZoom() < MIN_SCAN_ZOOM ? 'Zoom in to scan' : 'Scan this area';
}
updateScanLabel();

// ---------- data: OpenStreetMap spots via Overpass ----------
function classify(t) {
  if (t.tourism === 'viewpoint' || t.natural === 'peak' || t.natural === 'volcano' || t['tower:type'] === 'observation') return 'view';
  if (t.tourism === 'artwork') return 'art';
  if (t.natural || t.waterway === 'waterfall' || t.leisure === 'park' || t.leisure === 'nature_reserve' || t.leisure === 'garden') return 'nature';
  if (t.historic) return 'hist';
  return 'arch';
}
function spotName(t, cat) {
  if (t.name) return t.name;
  if (t['name:en']) return t['name:en'];
  if (cat === 'view') return 'Viewpoint';
  if (cat === 'art') return t.artwork_type ? t.artwork_type[0].toUpperCase() + t.artwork_type.slice(1) : 'Artwork';
  if (t.waterway === 'waterfall') return 'Waterfall';
  return null;
}
async function fetchOverpass(b) {
  const bb = `${b.getSouth().toFixed(5)},${b.getWest().toFixed(5)},${b.getNorth().toFixed(5)},${b.getEast().toFixed(5)}`;
  const q = `[out:json][timeout:25];(
nwr["tourism"~"^(viewpoint|attraction|artwork)$"](${bb});
nwr["historic"~"^(monument|castle|ruins|fort|archaeological_site|city_gate|tower|church|ship)$"]["name"](${bb});
nwr["historic"="memorial"]["wikidata"](${bb});
nwr["man_made"~"^(lighthouse|pier|bridge)$"]["name"](${bb});
nwr["man_made"="tower"]["tower:type"="observation"](${bb});
nwr["natural"~"^(peak|arch|beach|cliff|bay|rock|volcano|cape|spring|stone|gorge|valley|glacier)$"]["name"](${bb});
nwr["waterway"="waterfall"](${bb});
nwr["building"]["wikidata"](${bb});
nwr["bridge"]["wikidata"](${bb});
nwr["leisure"~"^(park|garden|nature_reserve)$"]["wikidata"](${bb});
nwr["amenity"="place_of_worship"]["wikidata"](${bb});
);out center tags 400;`;
  let lastErr;
  for (const url of OVERPASS) {
    try {
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (!r.ok) throw new Error('Overpass ' + r.status);
      const j = await r.json();
      return j.elements || [];
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
function ingestSpots(els) {
  let n = 0;
  for (const e of els) {
    const t = e.tags || {};
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (lat == null || lon == null) continue;
    if (t.tourism === 'attraction' && !t.name) continue;
    const cat = classify(t);
    const name = spotName(t, cat);
    if (!name) continue;
    const id = `${e.type[0]}${e.id}`;
    if (spots.has(id)) continue;
    spots.set(id, { id, lat, lon, cat, name, tags: t });
    n++;
  }
  return n;
}

// ---------- data: Wikimedia Commons geotagged photos ----------
function parseExifNum(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const s = String(v);
  if (s.includes('/')) { const [a, b] = s.split('/').map(Number); return b ? a / b : null; }
  const n = parseFloat(s); return isNaN(n) ? null : n;
}
function findMeta(meta, name) {
  if (!Array.isArray(meta)) return null;
  for (const m of meta) {
    if (m.name === name) return m.value;
    if (Array.isArray(m.value)) { const v = findMeta(m.value, name); if (v != null) return v; }
  }
  return null;
}
async function fetchCommons(lat, lon, radius) {
  const p = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', origin: '*',
    generator: 'geosearch', ggsnamespace: '6', ggscoord: `${lat}|${lon}`, ggsradius: String(Math.round(radius)), ggslimit: '80',
    prop: 'imageinfo|coordinates', iiprop: 'url|extmetadata|metadata|size', iiurlwidth: '640',
    iiextmetadatafilter: 'ObjectName|Artist|LicenseShortName|DateTimeOriginal|ImageDescription',
    coprimary: 'all', colimit: 'max', coprop: 'type',
  });
  const r = await fetch(`${COMMONS}?${p}`);
  if (!r.ok) throw new Error('Commons ' + r.status);
  const j = await r.json();
  return j.query?.pages || [];
}
function ingestPhotos(pages) {
  let n = 0;
  for (const pg of pages) {
    const ii = pg.imageinfo?.[0]; if (!ii || !ii.thumburl) continue;
    if (/\.(svg|pdf|tiff?|webm|ogv|ogg|mp3|wav|djvu)$/i.test(pg.title)) continue;
    const coords = pg.coordinates || [];
    const cam = coords.find((c) => c.primary !== undefined && c.primary !== false) || coords[0];
    if (!cam) continue;
    const obj = coords.find((c) => c !== cam);
    let heading = parseExifNum(findMeta(ii.metadata, 'GPSImgDirection'));
    let headingSrc = heading != null ? 'compass (EXIF)' : null;
    if (heading == null && obj && dist(cam.lat, cam.lon, obj.lat, obj.lon) > 15) {
      heading = bearing(cam.lat, cam.lon, obj.lat, obj.lon); headingSrc = 'camera → subject';
    }
    const em = ii.extmetadata || {};
    const id = 'c' + pg.pageid;
    if (photos.has(id)) continue;
    const fNum = parseExifNum(findMeta(ii.metadata, 'FNumber'));
    const exp = parseExifNum(findMeta(ii.metadata, 'ExposureTime'));
    const focal = parseExifNum(findMeta(ii.metadata, 'FocalLength'));
    const iso = findMeta(ii.metadata, 'ISOSpeedRatings');
    const model = findMeta(ii.metadata, 'Model');
    photos.set(id, {
      id, lat: cam.lat, lon: cam.lon, heading: heading != null ? ((heading % 360) + 360) % 360 : null, headingSrc,
      obj: obj ? { lat: obj.lat, lon: obj.lon } : null,
      title: stripHtml(em.ObjectName?.value) || pg.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' '),
      artist: stripHtml(em.Artist?.value), license: stripHtml(em.LicenseShortName?.value),
      date: stripHtml(em.DateTimeOriginal?.value).slice(0, 10),
      thumb: ii.thumburl, page: ii.descriptionurl,
      exif: { f: fNum, exp, focal, iso: Array.isArray(iso) ? iso[0] : iso, model: model ? String(model) : null },
    });
    n++;
  }
  return n;
}

// ---------- scanning ----------
let scanning = false;
async function scan(silent) {
  if (scanning) return;
  if (map.getZoom() < MIN_SCAN_ZOOM) { if (!silent) toast('Zoom in a bit more to scan'); return; }
  scanning = true; $('#scan').classList.add('busy'); $('#scan').disabled = true; $('#scanLabel').textContent = 'Scanning…';
  const b = map.getBounds(), c = map.getCenter();
  const radius = Math.min(10000, Math.max(300, dist(c.lat, c.lng, b.getNorth(), b.getEast())));
  const [os, cs] = await Promise.allSettled([fetchOverpass(b), fetchCommons(c.lat, c.lng, radius)]);
  let ns = 0, np = 0; const errs = [];
  if (os.status === 'fulfilled') ns = ingestSpots(os.value); else errs.push('spots');
  if (cs.status === 'fulfilled') np = ingestPhotos(cs.value); else errs.push('photos');
  render();
  scanning = false; $('#scan').classList.remove('busy'); $('#scan').disabled = false; updateScanLabel();
  if (errs.length) toast(`Couldn't load ${errs.join(' & ')} — servers busy, try again`);
  else if (!silent || ns + np) toast(ns + np ? `Found ${ns} spots · ${np} photos` : 'Nothing new here — try another area');
}
$('#scan').onclick = () => scan(false);

// ---------- rendering ----------
const pinIcon = (cat, star) => L.divIcon({ className: '', html: `<div class="pin${star ? ' star' : ''}" style="--c:${CATS[cat]?.color || '#555'}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11] });
const camIcon = (sel) => L.divIcon({ className: '', html: `<div class="cam${sel ? ' sel' : ''}"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] });
const isSaved = (id) => saved.some((s) => s.id === id);

function render() {
  gSpots.clearLayers(); gPhotos.clearLayers(); gCones.clearLayers(); gSaved.clearLayers();
  for (const s of spots.values()) {
    if (!filter[s.cat] || isSaved(s.id)) continue;
    L.marker([s.lat, s.lon], { icon: pinIcon(s.cat), keyboard: true, title: s.name }).on('click', (e) => { L.DomEvent.stop(e); openSpot(s.id); }).addTo(gSpots);
  }
  if (filter.photo) {
    for (const p of photos.values()) {
      if (p.heading != null) L.polygon(wedge(p.lat, p.lon, p.heading, 50, 70), { stroke: false, fillColor: '#14171c', fillOpacity: 0.16, interactive: false }).addTo(gCones);
      if (isSaved(p.id)) continue;
      L.marker([p.lat, p.lon], { icon: camIcon(selected?.id === p.id), title: p.title }).on('click', (e) => { L.DomEvent.stop(e); openPhoto(p.id); }).addTo(gPhotos);
    }
  }
  for (const s of saved) {
    const icon = s.kind === 'photo' ? L.divIcon({ className: '', html: '<div class="pin star" style="--c:#14171c"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }) : pinIcon(s.cat, true);
    L.marker([s.lat, s.lon], { icon, title: s.name, zIndexOffset: 500 }).on('click', (e) => { L.DomEvent.stop(e); openSaved(s); }).addTo(gSaved);
  }
  const cnt = $('#savedCount'); cnt.hidden = !saved.length; cnt.textContent = saved.length;
}

function renderChips() {
  $('#chips').innerHTML = Object.entries(CATS).map(([k, c]) =>
    `<button class="chip${filter[k] ? '' : ' off'}" data-k="${k}" style="--c:${c.color}" aria-pressed="${!!filter[k]}"><i></i>${c.label}</button>`).join('');
}
$('#chips').onclick = (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  const k = b.dataset.k; filter[k] = filter[k] ? 0 : 1; ls.set(LS_FILTER, filter); renderChips(); render();
};

// ---------- sheet ----------
function openSheet(titleHtml, bodyHtml) {
  $('#sheetTitle').innerHTML = titleHtml; $('#sheetBody').innerHTML = bodyHtml; $('#sheetBody').scrollTop = 0;
  $('#sheet').classList.add('open');
  if (selected) wireNote(selected.id);
}
function closeSheet() {
  $('#sheet').classList.remove('open'); gSel.clearLayers();
  if (selected?.kind === 'photo') { selected = null; render(); } else selected = null;
}
$('#closeSheet').onclick = closeSheet;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

const ICON = {
  nav: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M3 11 21 3l-8 18-2-8Z"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z"/></svg>',
  ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></svg>',
};
const fromMe = (lat, lon) => me ? `${fmtDist(dist(me.lat, me.lon, lat, lon))} away · ${card(bearing(me.lat, me.lon, lat, lon))}` : '';
const dirLink = (lat, lon) => `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lon.toFixed(6)}`;

function nearbyPhotos(lat, lon, max = 400) {
  return [...photos.values()].map((p) => {
    const tgt = p.obj || p; // prefer the photo's subject location
    return { p, d: Math.min(dist(lat, lon, tgt.lat, tgt.lon), dist(lat, lon, p.lat, p.lon)) };
  }).filter((x) => x.d <= max).sort((a, b) => a.d - b.d).slice(0, 14).map((x) => x.p);
}
function photoStrip(list) {
  if (!list.length) return '<div class="empty">No geotagged photos found right here yet. Scan a wider area, or this may be an undiscovered spot.</div>';
  return `<div class="strip">${list.map((p) => `<button data-photo="${esc(p.id)}"><img loading="lazy" src="${esc(p.thumb)}" alt="${esc(p.title)}"><small>${p.heading != null ? 'Facing ' + card(p.heading) : 'Angle unknown'}</small></button>`).join('')}</div>`;
}
$('#sheetBody').addEventListener('click', (e) => {
  const ph = e.target.closest('[data-photo]'); if (ph) return openPhoto(ph.dataset.photo, true);
  const sv = e.target.closest('[data-save]'); if (sv) return toggleSave(sv.dataset.save, sv);
  const row = e.target.closest('[data-open]'); if (row) { const s = saved.find((x) => x.id === row.dataset.open); if (s) openSaved(s, true); }
});

// keep a point visible beside the open sheet
function focusOn(lat, lon, minZoom) {
  const z = Math.max(map.getZoom(), minZoom);
  const wide = innerWidth >= 820;
  const off = wide ? L.point(-210, 0) : L.point(0, Math.round(innerHeight * 0.58 / 2));
  const pt = map.project([lat, lon], z).add(off);
  map.flyTo(map.unproject(pt, z), z, { duration: 0.6 });
}

function catTag(cat) { const c = CATS[cat]; return `<span class="tag" style="--c:${c.color}"><i></i>${c.label}</span>`; }

function openSpot(id, fly) {
  const s = spots.get(id) || saved.find((x) => x.id === id); if (!s) return;
  selected = { kind: 'spot', id }; render();
  focusOn(s.lat, s.lon, fly ? 16 : 15);
  const t = s.tags || {};
  const extra = [];
  if (t.artwork_type) extra.push(['Type', t.artwork_type]);
  if (t.artist_name) extra.push(['Artist', t.artist_name]);
  if (t.architect) extra.push(['Architect', t.architect]);
  if (t.start_date) extra.push(['Built', t.start_date]);
  if (t.height) extra.push(['Height', t.height + (/[a-z]/i.test(t.height) ? '' : ' m')]);
  if (t.ele) extra.push(['Elevation', t.ele + ' m']);
  if (t.direction) extra.push(['View faces', isNaN(+t.direction) ? t.direction : `${card(+t.direction)} (${t.direction}°)`]);
  if (t.opening_hours) extra.push(['Hours', t.opening_hours]);
  if (t.fee) extra.push(['Fee', t.fee]);
  if (t.access && t.access !== 'yes') extra.push(['Access', t.access]);
  const wiki = t.wikipedia ? `https://${t.wikipedia.split(':')[0]}.wikipedia.org/wiki/${encodeURIComponent(t.wikipedia.split(':').slice(1).join(':'))}` : null;
  const near = nearbyPhotos(s.lat, s.lon);
  openSheet(
    `<h2>${esc(s.name)}</h2><div class="meta">${catTag(s.cat)}${me ? `<span>${esc(fromMe(s.lat, s.lon))}</span>` : ''}</div>`,
    `<div class="actions">
      <a class="btn primary" href="${dirLink(s.lat, s.lon)}" target="_blank" rel="noopener">${ICON.nav}Directions</a>
      <button class="btn${isSaved(s.id) ? ' saved' : ''}" data-save="${esc(s.id)}">${ICON.star}${isSaved(s.id) ? 'Saved' : 'Save'}</button>
      ${wiki ? `<a class="btn" href="${esc(wiki)}" target="_blank" rel="noopener">${ICON.ext}Wiki</a>` : ''}
    </div>
    ${extra.length ? `<dl class="facts">${extra.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
    <h3>Real photos near this spot · tap for the exact angle</h3>${photoStrip(near)}
    <h3>Light &amp; angles</h3>${sunPanel()}
    ${savedNote(s.id)}`);
  wireSun(s);
}

function openPhoto(id, fromSpot) {
  const p = photos.get(id) || saved.find((x) => x.id === id); if (!p) return;
  const prevSpot = fromSpot && selected?.kind === 'spot' ? selected.id : null;
  selected = { kind: 'photo', id, back: prevSpot }; render(); gSel.clearLayers();
  if (p.heading != null) {
    L.polygon(wedge(p.lat, p.lon, p.heading, 50, 160), { color: '#f2a516', weight: 2, fillColor: '#f2a516', fillOpacity: 0.28, interactive: false }).addTo(gSel);
  }
  if (p.obj) L.polyline([[p.lat, p.lon], [p.obj.lat, p.obj.lon]], { color: '#f2a516', weight: 2, dashArray: '4 6', interactive: false }).addTo(gSel);
  L.marker([p.lat, p.lon], { icon: camIcon(true), interactive: false, zIndexOffset: 1000 }).addTo(gSel);
  focusOn(p.lat, p.lon, 17);
  const e = p.exif || {};
  const settings = [e.focal ? `${Math.round(e.focal)}mm` : null, e.f ? `f/${+e.f.toFixed(1)}` : null,
    e.exp ? (e.exp < 1 ? `1/${Math.round(1 / e.exp)}s` : `${e.exp}s`) : null, e.iso ? `ISO ${e.iso}` : null].filter(Boolean).join(' · ');
  const facts = [
    ['Stand here', `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`],
    ['Facing', p.heading != null ? `${card(p.heading)} (${Math.round(p.heading)}°) · from ${p.headingSrc}` : 'Not recorded'],
    settings && ['Settings', settings], e.model && ['Camera', e.model],
    p.date && ['Taken', p.date], p.artist && ['Photo by', p.artist], p.license && ['License', p.license],
  ].filter(Boolean);
  openSheet(
    `<h2>${esc(p.title)}</h2><div class="meta">${catTag('photo')}${me ? `<span>${esc(fromMe(p.lat, p.lon))}</span>` : ''}</div>`,
    `<img class="hero" src="${esc(p.thumb)}" alt="${esc(p.title)}">
    <div class="actions" style="margin-top:12px">
      <a class="btn primary" href="${dirLink(p.lat, p.lon)}" target="_blank" rel="noopener">${ICON.nav}Go stand here</a>
      <button class="btn${isSaved(p.id) ? ' saved' : ''}" data-save="${esc(p.id)}">${ICON.star}${isSaved(p.id) ? 'Saved' : 'Save'}</button>
      ${p.page ? `<a class="btn" href="${esc(p.page)}" target="_blank" rel="noopener">${ICON.ext}Source</a>` : ''}
      ${prevSpot ? `<button class="btn" id="backSpot">← Back to spot</button>` : ''}
    </div>
    <dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <h3>Light at this angle</h3>${sunPanel()}
    ${savedNote(p.id)}`);
  const back = $('#backSpot'); if (back) back.onclick = () => openSpot(prevSpot);
  wireSun(p);
}

function openSaved(s, fly) {
  if (s.kind === 'photo') { if (!photos.has(s.id)) photos.set(s.id, s); openPhoto(s.id); }
  else { if (!spots.has(s.id)) spots.set(s.id, s); openSpot(s.id, fly); }
}

// ---------- sun & suggested angles ----------
function sunPanel() {
  return `<div class="sunbox">
    <div class="sunrow"><input type="date" id="sunDay" value="${localDateStr(sunDate)}" aria-label="Date"><span class="sunnow" id="sunNow"></span></div>
    <input type="range" id="sunT" min="0" max="1439" step="5" aria-label="Time of day">
    <div class="times" id="sunTimes"></div>
  </div>
  <h3>Suggested angles</h3><div class="angles" id="angles"></div>
  <p class="note">Gold line = sun direction at the chosen time. Dashed = sunrise and sunset. Gold cones on the map = where to stand.</p>`;
}
function arrowSvg(standBrg, faceBrg) {
  // tiny compass: dot = you, arrow = where you point
  const r = 15, x = 20 + r * Math.sin(rad(standBrg)), y = 20 - r * Math.cos(rad(standBrg));
  const fx = x + 13 * Math.sin(rad(faceBrg)), fy = y - 13 * Math.cos(rad(faceBrg));
  return `<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" fill="#fff" stroke="#d9dde2"/><text x="20" y="8" font-size="6" text-anchor="middle" fill="#4a525e">N</text>
  <circle cx="20" cy="20" r="3.5" fill="#14171c"/><line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${fx.toFixed(1)}" y2="${fy.toFixed(1)}" stroke="#f2a516" stroke-width="2.5" stroke-linecap="round"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="#f2a516"/></svg>`;
}
function wireSun(target) {
  const day = $('#sunDay'), slider = $('#sunT');
  const dayAt = () => { const [y, m, d] = day.value.split('-').map(Number); return new Date(y, m - 1, d, 12, 0, 0); };
  const now = new Date();
  slider.value = String(localDateStr(now) === day.value ? now.getHours() * 60 + now.getMinutes() : 17 * 60);
  const draw = () => {
    if (!day.value) return;
    sunDate = dayAt();
    const tm = SunCalc.getTimes(sunDate, target.lat, target.lon);
    const mins = +slider.value; const at = new Date(sunDate); at.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    const pos = SunCalc.getPosition(at, target.lat, target.lon);
    const az = sunCompass(pos.azimuth), alt = deg(pos.altitude);
    $('#sunNow').textContent = `${fmtTime(at)} · sun ${alt > -0.8 ? `${Math.round(alt)}° up, ${card(az)}` : 'below horizon'}`;
    $('#sunTimes').innerHTML = [
      ['Blue hour', tm.dawn, tm.sunrise], ['Sunrise', tm.sunrise], ['Golden ends', tm.goldenHourEnd],
      ['Golden starts', tm.goldenHour], ['Sunset', tm.sunset], ['Blue hour', tm.sunset, tm.dusk],
    ].map(([k, a, b]) => `<div>${k}<b>${fmtTime(a)}${b ? '–' + fmtTime(b) : ''}</b></div>`).join('');
    // overlays
    if (selected?.kind === 'spot') gSel.clearLayers();
    else gSel.eachLayer((l) => { if (l.options.sunLayer) gSel.removeLayer(l); });
    const len = Math.max(150, 40000 / 2 ** (map.getZoom() - 10));
    const add = (l) => { l.options.sunLayer = true; l.addTo(gSel); };
    const valid = (d) => d instanceof Date && !isNaN(d);
    if (valid(tm.sunrise)) add(L.polyline([[target.lat, target.lon], dest(target.lat, target.lon, sunCompass(SunCalc.getPosition(tm.sunrise, target.lat, target.lon).azimuth), len)], { color: '#f2a516', weight: 2, dashArray: '6 6', interactive: false }));
    if (valid(tm.sunset)) add(L.polyline([[target.lat, target.lon], dest(target.lat, target.lon, sunCompass(SunCalc.getPosition(tm.sunset, target.lat, target.lon).azimuth), len)], { color: '#e8590c', weight: 2, dashArray: '6 6', interactive: false }));
    if (alt > -0.8) add(L.polyline([[target.lat, target.lon], dest(target.lat, target.lon, az, len * 1.15)], { color: '#f2a516', weight: 5, opacity: 0.9, interactive: false }));
    // suggested angles
    const mid = (a, b) => valid(a) && valid(b) ? new Date((a.getTime() + b.getTime()) / 2) : null;
    const am = mid(tm.sunrise, tm.goldenHourEnd), pm = mid(tm.goldenHour, tm.sunset);
    const azAt = (d) => sunCompass(SunCalc.getPosition(d, target.lat, target.lon).azimuth);
    const ideas = [];
    const isPhoto = selected?.kind === 'photo' && target.heading != null;
    if (isPhoto) {
      // For an existing photo angle: when is the light behind / in front of the camera?
      const h = target.heading;
      const best = (want) => { // find golden-ish time when sun azimuth is closest to `want`
        let bestT = null, bestD = 999;
        for (let m = 0; m < 1440; m += 10) {
          const d = new Date(sunDate); d.setHours(Math.floor(m / 60), m % 60, 0, 0);
          const p = SunCalc.getPosition(d, target.lat, target.lon); const a = deg(p.altitude);
          if (a < -1 || a > 25) continue;
          const dd = Math.abs(((sunCompass(p.azimuth) - want + 540) % 360) - 180);
          if (dd < bestD) { bestD = dd; bestT = d; }
        }
        return bestD < 60 ? bestT : null;
      };
      const front = best((h + 180) % 360), back = best(h);
      ideas.push({ t: 'Front-lit (sun behind you)', s: front ? `Best around ${fmtTime(front)}` : 'Sun never gets low behind this angle on this date', stand: (h + 180) % 360, face: h });
      ideas.push({ t: 'Backlit / silhouette (sun in frame)', s: back ? `Best around ${fmtTime(back)}` : 'Sun never sets in this direction on this date', stand: (h + 180) % 360, face: h });
    } else {
      if (am) { const a = azAt(am); ideas.push({ t: 'Morning front-lit', s: `Stand ${card(a)} of it, face ${card(a + 180)} · ~${fmtTime(am)}`, stand: a, face: (a + 180) % 360, cone: true }); }
      if (pm) { const a = azAt(pm); ideas.push({ t: 'Evening front-lit', s: `Stand ${card(a)} of it, face ${card(a + 180)} · ~${fmtTime(pm)}`, stand: a, face: (a + 180) % 360, cone: true }); }
      if (valid(tm.sunset)) { const a = azAt(tm.sunset); ideas.push({ t: 'Sunset silhouette', s: `Stand ${card(a + 180)} of it, face ${card(a)} · ${fmtTime(tm.sunset)}`, stand: (a + 180) % 360, face: a, cone: true }); }
      const near = nearbyPhotos(target.lat, target.lon).filter((p) => p.heading != null);
      if (near.length) ideas.push({ t: `${near.length} proven angle${near.length > 1 ? 's' : ''} from real photos`, s: 'Shown as grey cones on the map · tap a camera dot', stand: bearing(target.lat, target.lon, near[0].lat, near[0].lon), face: near[0].heading });
    }
    $('#angles').innerHTML = ideas.length ? ideas.map((i) => `<div class="angle">${arrowSvg(i.stand, i.face)}<span><b>${esc(i.t)}</b>${esc(i.s)}</span></div>`).join('')
      : '<div class="empty">The sun doesn\'t rise or set here on this date.</div>';
    for (const i of ideas) if (i.cone) {
      const [sl, so] = dest(target.lat, target.lon, i.stand, Math.min(120, len / 3));
      add(L.polygon(wedge(sl, so, i.face, 40, Math.min(120, len / 3) * 0.9), { color: '#f2a516', weight: 1.5, fillColor: '#f2a516', fillOpacity: 0.22, interactive: false }));
    }
  };
  day.onchange = draw; slider.oninput = draw; draw();
}

// ---------- saving ----------
function savedNote(id) {
  const s = saved.find((x) => x.id === id); if (!s) return '';
  return `<h3>Your notes</h3><textarea id="note" placeholder="Best time, parking, access, lens…">${esc(s.note || '')}</textarea>`;
}
function wireNote(id) {
  const n = $('#note'); if (!n) return;
  n.oninput = () => { const s = saved.find((x) => x.id === id); if (s) { s.note = n.value; ls.set(LS_SAVED, saved); } };
}

function toggleSave(id, btn) {
  const i = saved.findIndex((x) => x.id === id);
  if (i >= 0) { saved.splice(i, 1); toast('Removed from saved'); }
  else {
    const s = spots.get(id), p = photos.get(id);
    if (s) saved.push({ ...s, kind: 'spot', savedAt: Date.now(), note: '' });
    else if (p) saved.push({ ...p, kind: 'photo', name: p.title, cat: 'photo', savedAt: Date.now(), note: '' });
    toast('Saved ★');
  }
  ls.set(LS_SAVED, saved); render();
  if (selected) (selected.kind === 'photo' ? openPhoto : openSpot)(selected.id);
}

$('#savedBtn').onclick = () => {
  selected = null; gSel.clearLayers();
  const rows = [...saved].sort((a, b) => me ? dist(me.lat, me.lon, a.lat, a.lon) - dist(me.lat, me.lon, b.lat, b.lon) : b.savedAt - a.savedAt);
  openSheet(`<h2>Saved spots</h2><div class="meta"><span>${saved.length} saved · stored on this phone</span></div>`,
    `${rows.length ? `<div class="list">${rows.map((s) => `<button class="row" data-open="${esc(s.id)}">
      ${s.kind === 'photo' ? `<img src="${esc(s.thumb)}" alt="">` : `<i class="dot" style="--c:${CATS[s.cat]?.color}"></i>`}
      <span>${esc(s.name)}<small>${esc(CATS[s.cat]?.label || '')}${me ? ' · ' + fmtDist(dist(me.lat, me.lon, s.lat, s.lon)) : ''}${s.note ? ' · ' + esc(s.note.slice(0, 40)) : ''}</small></span></button>`).join('')}</div>`
      : '<div class="empty">Nothing saved yet. Tap any spot or photo, then ★ Save.</div>'}
    <h3>Backup</h3>
    <div class="actions"><button class="btn" id="exp">Export backup</button><label class="btn" for="imp">Import backup</label><input id="imp" type="file" accept="application/json,.json" hidden></div>
    <p class="note">Saved spots live in this browser only. Export now and then so you don't lose them.</p>`);
  $('#exp').onclick = () => {
    const blob = new Blob([JSON.stringify({ app: 'spotfinder', v: 1, saved }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `spotfinder-backup-${localDateStr(new Date())}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('#imp').onchange = async (e) => {
    try {
      const j = JSON.parse(await e.target.files[0].text());
      const list = Array.isArray(j) ? j : j.saved;
      let n = 0; for (const s of list || []) if (s && s.id && typeof s.lat === 'number' && typeof s.lon === 'number' && !isSaved(s.id)) { saved.push(s); n++; }
      ls.set(LS_SAVED, saved); render(); toast(`Imported ${n} spots`); $('#savedBtn').onclick();
    } catch { toast('That file is not a Spot Finder backup'); }
  };
};

// ---------- search ----------
let searchT;
$('#q').addEventListener('input', () => {
  clearTimeout(searchT);
  const v = $('#q').value.trim();
  if (v.length < 3) { $('#results').style.display = 'none'; return; }
  searchT = setTimeout(() => runSearch(v), 450);
});
$('#q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(searchT); runSearch($('#q').value.trim(), true); } });
async function runSearch(v, jump) {
  if (!v) return;
  try {
    const p = new URLSearchParams({ format: 'jsonv2', q: v, limit: '6', addressdetails: '0' });
    const r = await fetch(`${NOMINATIM}?${p}`, { headers: { 'Accept-Language': navigator.language || 'en' } });
    const list = await r.json();
    if (!list.length) { $('#results').innerHTML = '<button disabled>No places found</button>'; $('#results').style.display = 'block'; return; }
    if (jump) return goPlace(list[0]);
    $('#results').innerHTML = list.map((x, i) => `<button data-i="${i}">${esc(x.name || x.display_name.split(',')[0])}<small>${esc(x.display_name)}</small></button>`).join('');
    $('#results').style.display = 'block';
    $('#results').onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) goPlace(list[+b.dataset.i]); };
  } catch { toast('Search is unavailable right now'); }
}
function goPlace(x) {
  $('#results').style.display = 'none'; $('#q').blur(); $('#q').value = x.name || x.display_name.split(',')[0];
  closeSheet();
  const bb = x.boundingbox?.map(Number);
  if (bb && Math.abs(bb[1] - bb[0]) < 0.08) map.flyToBounds([[bb[0], bb[2]], [bb[1], bb[3]]], { maxZoom: 16, duration: 0.8 });
  else map.flyTo([+x.lat, +x.lon], 15, { duration: 0.8 });
  map.once('moveend', () => scan(true));
}

// ---------- location ----------
let firstFix = true, watching = false;
function startLocate() {
  if (!navigator.geolocation) { toast('Location not available on this device'); return; }
  if (me && !firstFix) { map.flyTo([me.lat, me.lon], Math.max(map.getZoom(), 15), { duration: 0.6 }); }
  if (watching) return;
  watching = true;
  navigator.geolocation.watchPosition((pos) => {
    me = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy };
    if (!meMarker) {
      meMarker = L.marker([me.lat, me.lon], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false, zIndexOffset: 2000 }).addTo(map);
      meCircle = L.circle([me.lat, me.lon], { radius: me.acc, stroke: false, fillColor: '#1a73e8', fillOpacity: 0.08, interactive: false }).addTo(map);
    } else { meMarker.setLatLng([me.lat, me.lon]); meCircle.setLatLng([me.lat, me.lon]).setRadius(me.acc); }
    if (firstFix) { firstFix = false; map.setView([me.lat, me.lon], 16); map.once('moveend', () => scan(true)); setTimeout(() => scan(true), 400); }
  }, (err) => {
    watching = false;
    toast(err.code === 1 ? 'Location is blocked — allow it for this site in your browser settings' : 'Couldn\'t get your location');
    if (firstFix && !spots.size) scan(true);
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
}
$('#locate').onclick = startLocate;

// sun lines at map center (quick planning without a spot)
$('#sunBtn').onclick = () => {
  const c = map.getCenter();
  const id = `pt${c.lat.toFixed(5)},${c.lng.toFixed(5)}`;
  spots.set(id, { id, lat: c.lat, lon: c.lng, cat: 'view', name: 'Dropped pin', tags: {} });
  openSpot(id);
};
map.on('contextmenu', (e) => { // long-press on phone
  const id = `pt${e.latlng.lat.toFixed(5)},${e.latlng.lng.toFixed(5)}`;
  spots.set(id, { id, lat: e.latlng.lat, lon: e.latlng.lng, cat: 'view', name: 'Dropped pin', tags: {} });
  openSpot(id);
});

// ---------- boot ----------
renderChips(); render();
if (navigator.permissions?.query) {
  navigator.permissions.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') startLocate(); else scan(true); }).catch(() => scan(true));
} else scan(true);
})();
