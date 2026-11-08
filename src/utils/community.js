// Shared by the Lost & Found and Stray Adoption controllers.

const { isAcceptedCommunityPhotoUrl, isCommunityPhotoPath, photoFileExists } = require('./uploads');

const SPECIES = ['dog', 'cat', 'rabbit', 'hamster', 'other'];
const MAX_PHOTOS = 5;
const DEFAULT_PAGE_SIZE = 20;
// the map asks for many pins at once
const MAX_PAGE_SIZE = 200;
// distance filter , km
const MAX_DISTANCE_KM = 500;
// shown when a user has no name yet (exp : phone sign in)
const FALLBACK_NAME = 'Pet Care User';

// SQL for the km between a row's lat / lng columns and the point in params $latIdx / $lngIdx (haversine)
function distanceSql(latCol, lngCol, latIdx, lngIdx) {
  return `(6371 * 2 * ASIN(SQRT(LEAST(1,
      POWER(SIN(RADIANS(${latCol} - $${latIdx}) / 2), 2)
      + COS(RADIANS($${latIdx})) * COS(RADIANS(${latCol}))
      * POWER(SIN(RADIANS(${lngCol} - $${lngIdx}) / 2), 2)))))`;
}

// ?lat=&lng=&within_km= from the query , { error } or { lat , lng , withinKm } (each may be null)
function parseNearQuery(query) {
  const has = (v) => v !== undefined && v !== '';
  const lat = has(query.lat) ? Number(query.lat) : null;
  const lng = has(query.lng) ? Number(query.lng) : null;
  const withinKm = has(query.within_km) ? Number(query.within_km) : null;
  if ((lat === null) !== (lng === null)) return { error: 'Send both lat and lng' };
  if (lat !== null && !validLatLng(lat, lng)) return { error: 'Invalid location' };
  if (withinKm !== null) {
    if (!(withinKm > 0 && withinKm <= MAX_DISTANCE_KM)) return { error: 'Invalid distance' };
    if (lat === null) return { error: 'Your location is needed for the distance filter' };
  }
  return { lat, lng, withinKm };
}

function parsePaging(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(query.limit, 10) || DEFAULT_PAGE_SIZE));
  return { page, limit };
}

function validLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

// optional text : empty -> null , returns { error } or { value }
function text(body, field, label, max, { required = false, min = 1 } = {}) {
  const raw = body?.[field];
  const value = typeof raw === 'string' ? raw.trim() : raw === undefined || raw === null ? '' : String(raw).trim();
  if (!value) return required ? { error: `Please enter the ${label}` } : { value: null };
  if (value.length < min) return { error: `The ${label} is too short` };
  if (value.length > max) return { error: `The ${label} is too long (max ${max} characters)` };
  return { value };
}

// 1 to 5 of our own uploaded paths (or seeded full urls) , no duplicates
function checkPhotos(photos) {
  if (!Array.isArray(photos) || photos.length === 0) return 'Please add at least 1 photo';
  if (photos.length > MAX_PHOTOS) return `You can add up to ${MAX_PHOTOS} photos`;
  if (new Set(photos).size !== photos.length) return 'The same photo was added twice';
  for (const url of photos) {
    if (!isAcceptedCommunityPhotoUrl(url)) return 'Invalid photo';
    if (isCommunityPhotoPath(url) && !photoFileExists(url)) return 'A photo was not uploaded. Please add it again';
  }
  return null;
}

async function insertImages(client, table, fkColumn, ownerId, photos) {
  for (let i = 0; i < photos.length; i++) {
    await client.query(`INSERT INTO ${table} (${fkColumn}, url, sort_order) VALUES ($1, $2, $3)`, [
      ownerId,
      photos[i],
      i,
    ]);
  }
}

// km with 1 decimal , null when not asked for
function roundKm(value) {
  return value === null || value === undefined ? null : Math.round(Number(value) * 10) / 10;
}

module.exports = {
  SPECIES,
  MAX_PHOTOS,
  FALLBACK_NAME,
  distanceSql,
  parseNearQuery,
  parsePaging,
  validLatLng,
  text,
  checkPhotos,
  insertImages,
  roundKm,
};
