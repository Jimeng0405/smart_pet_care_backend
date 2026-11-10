// TomTom Search API (free key , no card : developer.tomtom.com , TOMTOM_API_KEY , 2,500 requests a day).
// Commercial POI data , far more phone numbers / opening hours in Malaysia than OpenStreetMap.
// Returns plain place rows : { sourceId , name , lat , lng , phone , address , website , openingHours }

const BASE = 'https://api.tomtom.com/search/2';
const TIMEOUT_MS = 20000;
// TomTom's maximum per request
const LIMIT = 100;
const CATEGORY_CACHE_MS = 7 * 24 * 60 * 60 * 1000;

// pet hotels : pet shops / groomers that also board are kept only when the name says so
const HOTEL_NAME =
  /pet ?(hotel|hostel|resort|boarding|stay|lodge)|kennel|cattery|(dog|cat) ?(hotel|boarding|hostel|daycare)|boarding|hotel/i;
// TomTom categories that are boarding themselves (keep every result)
const BOARDING_CATEGORY = /kennel|boarding|cattery|animal (services|care)|pet (services|care)/i;

const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function apiKey() {
  const key = process.env.TOMTOM_API_KEY;
  if (!key) throw new Error('no TOMTOM_API_KEY');
  return key;
}

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`TomTom HTTP ${response.status}`);
  return response.json();
}

// TomTom asks not to hard-code category ids (they change) , so look them up by name once a week
let categories = null;
async function categoryIds() {
  if (categories && Date.now() - categories.at < CATEGORY_CACHE_MS) return categories;
  const url = new URL(`${BASE}/poiCategories.json`);
  url.search = new URLSearchParams({ key: apiKey(), language: 'en-GB' });
  const json = await getJson(url);
  const list = json.poiCategories || [];
  const names = (c) => [c.name, ...(c.synonyms || [])].join(' ');
  const vet = list.filter((c) => /veterinar/i.test(names(c))).map((c) => c.id);
  const hotel = list
    // whole words : "pet" is also in carpet / petrol
    .filter((c) => !/veterinar/i.test(names(c)) && /\b(kennels?|pets?|animals?|cattery)\b/i.test(names(c)))
    .filter((c) => !/zoo|farm|wildlife|shelter/i.test(c.name))
    .map((c) => c.id);
  categories = { at: Date.now(), vet, hotel };
  console.log('TomTom categories:', { vet, hotel });
  return categories;
}

// "nextSevenDays" time ranges -> OpenStreetMap opening_hours (what the app reads)
// exp : Mo-Fr 09:00-18:00; Sa 09:00-13:00; Su off   ,   24/7
function toOpeningHours(openingHours) {
  const ranges = openingHours && (openingHours.timeRanges || openingHours.timeRange);
  if (!Array.isArray(ranges) || ranges.length === 0) return null;

  // minutes since the first day's midnight , dates are the place's local time
  const first = ranges[0].startTime && ranges[0].startTime.date;
  if (!first) return null;
  const base = Date.parse(`${first}T00:00:00Z`);
  const at = (t) => (Date.parse(`${t.date}T00:00:00Z`) - base) / 60000 + t.hour * 60 + t.minute;
  const firstWeekday = new Date(base).getUTCDay();

  // split every range at midnight -> per weekday "HH:MM-HH:MM"
  const byDay = new Map();
  for (const range of ranges) {
    if (!range.startTime || !range.endTime) return null;
    let start = at(range.startTime);
    const end = at(range.endTime);
    while (start < end) {
      const dayIndex = Math.floor(start / 1440);
      const stop = Math.min(end, (dayIndex + 1) * 1440);
      // only one week (nextSevenDays can run into day 8 past midnight)
      if (dayIndex < 7) {
        const weekday = (firstWeekday + dayIndex) % 7;
        if (!byDay.has(weekday)) byDay.set(weekday, []);
        byDay.get(weekday).push([start - dayIndex * 1440, stop - dayIndex * 1440]);
      }
      start = stop;
    }
  }

  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  // Monday first , like OSM
  const order = [1, 2, 3, 4, 5, 6, 0];
  const text = order.map((d) => {
    const list = (byDay.get(d) || []).sort((a, b) => a[0] - b[0]);
    // join 18:00-24:00 + 00:00-02:00 style pieces that touch
    const merged = [];
    for (const [s, e] of list) {
      const last = merged[merged.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    return merged.length ? merged.map(([s, e]) => `${hhmm(s)}-${hhmm(e)}`).join(',') : 'off';
  });
  if (text.every((t) => t === '00:00-24:00')) return '24/7';

  // group days in a row with the same hours : Mo-Fr 09:00-18:00
  const parts = [];
  for (let i = 0; i < 7; ) {
    let j = i;
    while (j + 1 < 7 && text[j + 1] === text[i]) j++;
    const days = i === j ? DAYS[order[i]] : `${DAYS[order[i]]}-${DAYS[order[j]]}`;
    parts.push(`${days} ${text[i]}`);
    i = j + 1;
  }
  return parts.join('; ');
}

function toRow(result) {
  const poi = result.poi || {};
  const position = result.position || {};
  if (!poi.name || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)) return null;
  let website = poi.url || null;
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
  return {
    sourceId: String(result.id),
    name: poi.name.slice(0, 200),
    lat: position.lat,
    lng: position.lon,
    phone: poi.phone ? poi.phone.split(/[;,]/)[0].trim().slice(0, 50) : null,
    address: (result.address && result.address.freeformAddress) || null,
    website,
    openingHours: toOpeningHours(poi.openingHours),
    categories: poi.categories || [],
  };
}

async function nearby(categorySet, lat, lng, radius) {
  const url = new URL(`${BASE}/nearbySearch/.json`);
  url.search = new URLSearchParams({
    key: apiKey(),
    lat: String(lat),
    lon: String(lng),
    radius: String(radius),
    limit: String(LIMIT),
    categorySet: categorySet.join(','),
    openingHours: 'nextSevenDays',
    language: 'en-GB',
  });
  const json = await getJson(url);
  return (json.results || []).map(toRow).filter(Boolean);
}

// text search , when the category list had nothing that fits
async function byText(query, lat, lng, radius) {
  const url = new URL(`${BASE}/categorySearch/${encodeURIComponent(query)}.json`);
  url.search = new URLSearchParams({
    key: apiKey(),
    lat: String(lat),
    lon: String(lng),
    radius: String(radius),
    limit: String(LIMIT),
    openingHours: 'nextSevenDays',
    language: 'en-GB',
  });
  const json = await getJson(url);
  return (json.results || []).map(toRow).filter(Boolean);
}

// type : vet , hotel
async function searchTomTom(type, lat, lng, radius) {
  const ids = await categoryIds();
  let rows;
  if (ids[type].length) rows = await nearby(ids[type], lat, lng, radius);
  else rows = await byText(type === 'vet' ? 'veterinarian' : 'pet services', lat, lng, radius);

  if (type === 'hotel') {
    rows = rows.filter((r) => r.categories.some((c) => BOARDING_CATEGORY.test(c)) || HOTEL_NAME.test(r.name));
  }
  // one place listed twice (same id) only once
  const seen = new Set();
  return rows.filter((r) => !seen.has(r.sourceId) && seen.add(r.sourceId));
}

module.exports = { searchTomTom, toOpeningHours };
