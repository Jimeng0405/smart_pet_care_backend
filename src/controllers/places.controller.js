// Handler for GET /places : vet clinics and pet hotels near a point.
// Clinics and hotels are not partners of the app (booked by phone).
// 1. TomTom Search API (TOMTOM_API_KEY , see services/tomtom.js) : the results are saved in the
//    places table , so the list grows as people search. An admin can only verify / hide a row ,
//    never add or type over one : every place shown comes from an API.
// 2. The answer comes from the places table (TomTom places only).
// 3. Only when the table has nothing there and TomTom failed : the old OpenStreetMap search ,
//    Geoapify (GEOAPIFY_API_KEY) else the public Overpass servers (not saved , OSM data is thin).
// Each search of an area is done once a day (the same area asked again is instant).

const pool = require('../config/db');
const { badRequest, serverError, optionalNumber } = require('../utils/request');
const { searchTomTom } = require('../services/tomtom');

const GEOAPIFY_URL = 'https://api.geoapify.com/v2/places';
// geoapify allows up to 500 , the app shows the nearest anyway
const GEOAPIFY_LIMIT = 200;

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const TYPES = ['vet', 'hotel'];
const RADII = [2000, 5000, 10000, 20000];
const CACHE_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 500;
// one mirror at most this long , all of them together at most TOTAL_MS (the app waits 60s)
const TIMEOUT_MS = 25000;
const TOTAL_MS = 45000;
// a failed search isn't tried again for a minute (the mirrors are busy , don't add to it)
const FAIL_CACHE_MS = 60000;

// pet hotels are rarely tagged amenity=animal_boarding , many are pet shops / groomers
// that also board , so keep the ones whose name says so (not plain "boarding" : boarding schools)
const HOTEL_NAME =
  /pet ?(hotel|hostel|resort|boarding|stay|lodge)|kennel|cattery|(dog|cat) ?(hotel|boarding|hostel|daycare)|boarding|hotel/i;

// key -> { at , elements } or { at , failed: true } , and the searches running right now (asked twice at once = one search)
const cache = new Map();
const running = new Map();

function overpassQuery(type, lat, lng, radius) {
  const around = `(around:${radius},${lat},${lng})`;
  const filters =
    type === 'vet'
      ? `nwr["amenity"="veterinary"]${around};`
      : `nwr["amenity"="animal_boarding"]${around};nwr["shop"~"^(pet|pet_grooming)$"]${around};`;
  return `[out:json][timeout:25];(${filters});out center tags 200;`;
}

async function fetchOverpass(query) {
  let lastError;
  const deadline = Date.now() + TOTAL_MS;
  for (const endpoint of ENDPOINTS) {
    const timeLeft = deadline - Date.now();
    if (timeLeft < 3000) break;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'SmartPetCare/1.0 (FYP student project)',
        },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, timeLeft)),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      return json.elements || [];
    } catch (err) {
      lastError = err;
      console.error(`Overpass ${endpoint} failed:`, err.message);
    }
  }
  throw lastError;
}

// Geoapify answer (GeoJSON) -> the same shape as an Overpass element ,
// so the app reads both the same way : { type , id , lat , lon , tags }
function fromGeoapify(feature) {
  const p = feature.properties || {};
  const raw = (p.datasource && p.datasource.raw) || {};
  const osmType = { n: 'node', w: 'way', r: 'relation' }[raw.osm_type];
  const tags = { ...raw, name: p.name || raw.name };
  if (!tags.phone && p.contact && p.contact.phone) tags.phone = p.contact.phone;
  if (!tags.opening_hours && p.opening_hours) tags.opening_hours = p.opening_hours;
  if (!tags.website && p.website) tags.website = p.website;
  // the full address , OSM often has only the street
  if (p.formatted) {
    const prefix = `${tags.name}, `;
    tags['addr:full'] = p.formatted.startsWith(prefix) ? p.formatted.slice(prefix.length) : p.formatted;
  }
  for (const key of ['osm_id', 'osm_type']) delete tags[key];
  return {
    type: osmType || 'geoapify',
    id: raw.osm_id || p.place_id,
    lat: p.lat,
    lon: p.lon,
    tags,
  };
}

// vet : veterinary clinics
// hotel : pet services (boarding , daycare , groomers , most of them also board in Malaysia)
//         + pet shops whose name says they board
async function fetchGeoapify(type, lat, lng, radius) {
  const key = process.env.GEOAPIFY_API_KEY;
  if (!key) throw new Error('no GEOAPIFY_API_KEY');

  const get = async (categories) => {
    const url = new URL(GEOAPIFY_URL);
    url.search = new URLSearchParams({
      categories,
      filter: `circle:${lng},${lat},${radius}`,
      bias: `proximity:${lng},${lat}`,
      limit: String(GEOAPIFY_LIMIT),
      apiKey: key,
    });
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Geoapify HTTP ${response.status}`);
    const json = await response.json();
    return json.features || [];
  };

  if (type === 'vet') return (await get('pet.veterinary')).map(fromGeoapify);

  // one request per category : asking for "pet.service,pet.shop" together only returns the shops
  const [services, shops] = await Promise.all([get('pet.service'), get('pet.shop')]);
  const features = [...services, ...shops.filter((f) => HOTEL_NAME.test(f.properties.name || ''))];
  return features.map(fromGeoapify);
}

function keepHotels(elements) {
  return elements.filter((e) => {
    const tags = e.tags || {};
    return tags.amenity === 'animal_boarding' || HOTEL_NAME.test(tags.name || '');
  });
}

async function searchOsm(type, lat, lng, radius) {
  const key = `${type}:${lat}:${lng}:${radius}`;
  const hit = cache.get(key);
  if (hit && hit.failed && Date.now() - hit.at < FAIL_CACHE_MS) throw new Error('HTTP busy (cached)');
  if (hit && !hit.failed && Date.now() - hit.at < CACHE_MS) return hit.elements;
  if (running.has(key)) return running.get(key);

  const job = (async () => {
    let elements;
    try {
      elements = await fetchGeoapify(type, lat, lng, radius);
    } catch (err) {
      console.error('Geoapify failed , trying Overpass:', err.message);
      try {
        elements = await fetchOverpass(overpassQuery(type, lat, lng, radius));
        if (type === 'hotel') elements = keepHotels(elements);
      } catch (overpassErr) {
        cache.set(key, { at: Date.now(), failed: true });
        throw overpassErr;
      }
    }
    // only what the app reads
    elements = elements
      .filter((e) => e.tags && e.tags.name)
      .map((e) => ({ type: e.type, id: e.id, lat: e.lat, lon: e.lon, center: e.center, tags: e.tags }));
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), elements });
    return elements;
  })();
  running.set(key, job);
  try {
    return await job;
  } finally {
    running.delete(key);
  }
}

// ---------------------------------------------------------------- TomTom + places table

// area key -> when TomTom was last asked (ok) / failed , and the TomTom searches running now
const tomtomDone = new Map();
const tomtomRunning = new Map();

async function saveTomTom(type, rows) {
  if (rows.length === 0) return;
  // one statement for all rows : arrays unnested side by side
  const cols = { sourceId: [], name: [], lat: [], lng: [], phone: [], address: [], website: [], openingHours: [] };
  for (const row of rows) for (const key of Object.keys(cols)) cols[key].push(row[key]);
  await pool.query(
    `INSERT INTO places (source, source_id, type, name, lat, lng, phone, address, website, opening_hours, fetched_at)
     SELECT 'tomtom', u.source_id, $1, u.name, u.lat, u.lng, u.phone, u.address, u.website, u.opening_hours, NOW()
     FROM UNNEST($2::text[], $3::text[], $4::float8[], $5::float8[], $6::text[], $7::text[], $8::text[], $9::text[])
          AS u(source_id, name, lat, lng, phone, address, website, opening_hours)
     ON CONFLICT (source, source_id) DO UPDATE SET
       name = EXCLUDED.name, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
       -- TomTom sometimes leaves a field out , keep what we had
       phone = COALESCE(EXCLUDED.phone, places.phone),
       address = COALESCE(EXCLUDED.address, places.address),
       website = COALESCE(EXCLUDED.website, places.website),
       opening_hours = COALESCE(EXCLUDED.opening_hours, places.opening_hours),
       fetched_at = NOW(), updated_at = NOW()`,
    [type, cols.sourceId, cols.name, cols.lat, cols.lng, cols.phone, cols.address, cols.website, cols.openingHours],
  );
}

// ask TomTom about the area once a day , true = TomTom answered (now or earlier)
async function refreshFromTomTom(type, lat, lng, radius) {
  const key = `${type}:${lat}:${lng}:${radius}`;
  const done = tomtomDone.get(key);
  if (done && done.ok && Date.now() - done.at < CACHE_MS) return true;
  if (done && !done.ok && Date.now() - done.at < FAIL_CACHE_MS) return false;
  if (tomtomRunning.has(key)) return tomtomRunning.get(key);

  const job = (async () => {
    try {
      const rows = await searchTomTom(type, lat, lng, radius);
      await saveTomTom(type, rows);
      if (tomtomDone.size >= CACHE_MAX) tomtomDone.delete(tomtomDone.keys().next().value);
      tomtomDone.set(key, { at: Date.now(), ok: true });
      return true;
    } catch (err) {
      console.error('TomTom failed:', err.message);
      tomtomDone.set(key, { at: Date.now(), ok: false });
      return false;
    }
  })();
  tomtomRunning.set(key, job);
  try {
    return await job;
  } finally {
    tomtomRunning.delete(key);
  }
}

// saved places inside the circle , nearest first
async function savedPlaces(type, lat, lng, radius) {
  // a box first (uses the index) , then the real distance
  const dLat = radius / 111320;
  const dLng = radius / (111320 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT id, source, name, lat, lng, phone, address, website, opening_hours, verified,
              6371000 * 2 * ASIN(SQRT(
                POWER(SIN(RADIANS(lat - $2) / 2), 2) +
                COS(RADIANS($2)) * COS(RADIANS(lat)) * POWER(SIN(RADIANS(lng - $3) / 2), 2)
              )) AS meters
       FROM places
       WHERE type = $1 AND source = 'tomtom' AND hidden = FALSE
         AND lat BETWEEN $2 - $5 AND $2 + $5 AND lng BETWEEN $3 - $6 AND $3 + $6
     ) p
     WHERE meters <= $4
     ORDER BY meters
     LIMIT 300`,
    [type, lat, lng, radius, dLat, dLng],
  );
  return rows;
}

// a places row -> the same shape as an Overpass element (the app reads both the same way)
function toElement(row) {
  const tags = { name: row.name };
  if (row.phone) tags.phone = row.phone;
  if (row.address) tags['addr:full'] = row.address;
  if (row.website) tags.website = row.website;
  if (row.opening_hours) tags.opening_hours = row.opening_hours;
  if (row.verified) tags.verified = 'yes';
  tags.source = row.source;
  return { type: 'place', id: Number(row.id), lat: row.lat, lon: row.lng, tags };
}

// lat / lng : the user's exact point (the saved places circle)
// the outside searches use a ~1 km grid , so nearby phones share them
async function search(type, lat, lng, radius) {
  const gridLat = Number(lat.toFixed(2));
  const gridLng = Number(lng.toFixed(2));
  const tomtomOk = await refreshFromTomTom(type, gridLat, gridLng, radius);
  const rows = await savedPlaces(type, lat, lng, radius);
  if (rows.length > 0 || tomtomOk) return rows.map(toElement);
  // nothing saved here and TomTom is down / has no key : the free map
  return searchOsm(type, gridLat, gridLng, radius);
}

// GET /places?type=vet|hotel&lat=3.139&lng=101.68&radius=5000
// -> { elements: [Overpass-like elements with tags] } , the app works out distance , open now , ...
async function listPlaces(req, res) {
  const { type } = req.query;
  const lat = optionalNumber(req.query.lat);
  const lng = optionalNumber(req.query.lng);
  const radius = Number(req.query.radius ?? 5000);
  if (!TYPES.includes(type)) return badRequest(res, 'Invalid type');
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return badRequest(res, 'lat and lng are required');
  }
  if (!RADII.includes(radius)) return badRequest(res, `radius must be one of ${RADII.join(', ')}`);

  try {
    const elements = await search(type, lat, lng, radius);
    return res.status(200).json({ code: 200, msg: 'OK', data: { elements } });
  } catch (err) {
    if (err && err.code === undefined && (err.name === 'TimeoutError' || err.name === 'AbortError' || /HTTP|fetch|abort/i.test(err.message))) {
      return res.status(502).json({ code: 502, msg: 'Map search is busy. Please try again', data: null });
    }
    return serverError(res, 'listPlaces', err);
  }
}

module.exports = { listPlaces };
