// Handler for GET /places : vet clinics and pet hotels from OpenStreetMap data.
// Clinics and hotels are not partners of the app , so they are searched on the map , not stored.
// Search : Geoapify Places API (free key , GEOAPIFY_API_KEY) , else / when it fails the public
// Overpass servers (free but often busy , a few mirrors are tried).
// Each answer is kept for a day (the same area asked again is instant).

const { badRequest, serverError, optionalNumber } = require('../utils/request');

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

async function search(type, lat, lng, radius) {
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

// GET /places?type=vet|hotel&lat=3.139&lng=101.68&radius=5000
// -> { elements: [Overpass elements with tags] } , the app works out distance , open now , ...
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
    // ~1 km grid , so nearby phones share the cache
    const elements = await search(type, Number(lat.toFixed(2)), Number(lng.toFixed(2)), radius);
    return res.status(200).json({ code: 200, msg: 'OK', data: { elements } });
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError' || /HTTP|fetch|abort/i.test(err.message))) {
      return res.status(502).json({ code: 502, msg: 'Map search is busy. Please try again', data: null });
    }
    return serverError(res, 'listPlaces', err);
  }
}

module.exports = { listPlaces };
