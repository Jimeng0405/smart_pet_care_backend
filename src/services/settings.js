// App settings changed on the admin website (app_settings table) and read by the backend.
// Read through a short cache so every request does not hit the database.
// A key missing from the table uses DEFAULTS , so a fresh database behaves like before.

const pool = require('../config/db');

// the sections the admin can switch off (see middleware/appGate.js for the routes of each)
// bookings = pet sitters + vet clinics / pet hotels + the bookings already made (one switch)
const FEATURES = ['marketplace', 'bookings', 'lost_found', 'adoption', 'petbot', 'expenses'];

const DEFAULTS = {
  ai: {
    enabled: true,
    daily_limit: 30,
    suggested_count: 5,
    fallback_message: 'Sorry, PetBot is turned off for now. Suggested questions still work.',
  },
  features: Object.fromEntries(FEATURES.map((f) => [f, { enabled: true, message: '' }])),
  maintenance: {
    enabled: false,
    message: 'Smart Pet Care is under maintenance. Please try again later.',
  },
};

const CACHE_MS = 5000;
let cache = null;
let cachedAt = 0;

// defaults , with what is saved on top (one level deep for features)
function merge(saved) {
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  if (saved.ai) Object.assign(out.ai, saved.ai);
  if (saved.maintenance) Object.assign(out.maintenance, saved.maintenance);
  if (saved.features) {
    for (const f of FEATURES) {
      if (saved.features[f]) Object.assign(out.features[f], saved.features[f]);
    }
  }
  return out;
}

async function getSettings() {
  if (cache && Date.now() - cachedAt < CACHE_MS) return cache;
  try {
    const { rows } = await pool.query('SELECT key, value FROM app_settings');
    cache = merge(Object.fromEntries(rows.map((r) => [r.key, r.value])));
  } catch (err) {
    // table not created yet (db:init not run) : behave like before
    if (err.code !== '42P01') console.error('getSettings failed:', err.message);
    cache = merge({});
  }
  cachedAt = Date.now();
  return cache;
}

// save one top level key , the value is already checked by the caller
async function saveSetting(key, value, adminId) {
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [key, JSON.stringify(value), adminId],
  );
  cache = null;
}

module.exports = { FEATURES, DEFAULTS, getSettings, saveSetting };
