// Handlers for the /sitters routes (owners browsing sitters)
// and /sitter (the signed in user's own sitter profile and requests).
// Only sitters with an active subscription are listed (see services/sitterSubscription.js).

const pool = require('../config/db');
const {
  badRequest,
  notFound,
  serverError,
  parseId,
  optionalText,
  optionalNumber,
  distanceKm,
} = require('../utils/request');
const {
  SITTER_ACTIVE,
  SubscriptionError,
  createCheckoutUrl,
  syncUser,
  setCancelAtPeriodEnd,
} = require('../services/sitterSubscription');

const SERVICES = ['home_visit', 'feeding', 'walking', 'overnight', 'sitter_place'];
const UNITS = ['visit', 'hour', 'night'];
const REVIEW_LIMIT = 20;

// profile + user + rating + services , one row per sitter
const SITTER_SELECT = `
  SELECT sp.id, sp.user_id, u.name, u.avatar, sp.bio, sp.experience_years, sp.animal_types,
         sp.service_area, sp.lat, sp.lng, ${SITTER_ACTIVE} AS active,
         sp.subscription_status, sp.subscription_period_end, sp.subscription_cancel_at_period_end,
         COALESCE(r.rating, 0) AS rating, COALESCE(r.review_count, 0) AS review_count,
         COALESCE(s.services, '[]') AS services, s.min_price
    FROM sitter_profiles sp
    JOIN users u ON u.id = sp.user_id
    LEFT JOIN LATERAL (
      SELECT AVG(rating)::float AS rating, COUNT(*)::int AS review_count
        FROM reviews WHERE sitter_id = sp.id
    ) r ON TRUE
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('service', service, 'price', price, 'unit', unit)
                      ORDER BY price) AS services,
             MIN(price) AS min_price
        FROM sitter_services WHERE sitter_id = sp.id
    ) s ON TRUE`;

// convert a sitter row into the object sent back to the client
function toSitter(row, origin = null) {
  const hasPoint = row.lat !== null && row.lng !== null;
  return {
    id: Number(row.id),
    name: row.name,
    avatar: row.avatar,
    bio: row.bio,
    experience_years: row.experience_years,
    animal_types: row.animal_types || [],
    service_area: row.service_area,
    lat: row.lat,
    lng: row.lng,
    active: row.active,
    rating: Math.round(Number(row.rating) * 10) / 10,
    review_count: row.review_count,
    min_price: row.min_price === null ? null : Number(row.min_price),
    services: (row.services || []).map((s) => ({ ...s, price: Number(s.price) })),
    distance_km:
      origin && hasPoint
        ? Math.round(distanceKm(origin.lat, origin.lng, row.lat, row.lng) * 10) / 10
        : null,
  };
}

// GET /sitters?lat=3.1&lng=101.6&q=subang&service=walking&animal=dog&max_price=50&min_rating=4
// -> subscribed sitters (not yourself) , nearest first when lat / lng are sent , else best rated
async function listSitters(req, res) {
  // hidden = removed from the list by an admin
  const where = [SITTER_ACTIVE, 'NOT sp.hidden', 'sp.user_id <> $1'];
  const params = [req.userId];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };

  const { q, service, animal } = req.query;
  const maxPrice = optionalNumber(req.query.max_price);
  const minRating = optionalNumber(req.query.min_rating);
  const lat = optionalNumber(req.query.lat);
  const lng = optionalNumber(req.query.lng);

  if (service && !SERVICES.includes(service)) return badRequest(res, 'Invalid service');
  if ([maxPrice, minRating, lat, lng].some(Number.isNaN)) return badRequest(res, 'Invalid number');

  if (q && String(q).trim()) {
    add('(sp.service_area ILIKE ? OR u.name ILIKE ?)', `%${String(q).trim()}%`);
  }
  if (animal) {
    add('LOWER(?) = ANY(SELECT LOWER(a) FROM unnest(sp.animal_types) a)', String(animal));
  }
  if (service) {
    // the price filter is for that service
    params.push(service);
    let sql = `EXISTS (SELECT 1 FROM sitter_services ss WHERE ss.sitter_id = sp.id AND ss.service = $${params.length}`;
    if (maxPrice !== null) {
      params.push(maxPrice);
      sql += ` AND ss.price <= $${params.length}`;
    }
    where.push(`${sql})`);
  } else if (maxPrice !== null) {
    add('EXISTS (SELECT 1 FROM sitter_services ss WHERE ss.sitter_id = sp.id AND ss.price <= ?)', maxPrice);
  }

  try {
    const { rows } = await pool.query(`${SITTER_SELECT} WHERE ${where.join(' AND ')}`, params);
    const origin = lat !== null && lng !== null ? { lat, lng } : null;
    let sitters = rows.map((row) => toSitter(row, origin));
    if (minRating !== null) sitters = sitters.filter((s) => s.rating >= minRating);

    sitters.sort((a, b) => {
      if (origin && a.distance_km !== null && b.distance_km !== null) return a.distance_km - b.distance_km;
      return b.rating - a.rating || b.review_count - a.review_count;
    });

    return res.status(200).json({ code: 200, msg: 'OK', data: sitters });
  } catch (err) {
    return serverError(res, 'listSitters', err);
  }
}

async function loadReviews(sitterId) {
  const { rows } = await pool.query(
    `SELECT r.id, r.rating, r.comment, r.created_at, u.name AS user_name, u.avatar AS user_avatar
       FROM reviews r JOIN users u ON u.id = r.user_id
      WHERE r.sitter_id = $1
      ORDER BY r.created_at DESC
      LIMIT ${REVIEW_LIMIT}`,
    [sitterId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    rating: r.rating,
    comment: r.comment,
    user_name: r.user_name,
    user_avatar: r.user_avatar,
    created_at: new Date(r.created_at).toISOString(),
  }));
}

// GET /sitters/:id?lat&lng -> profile , services , latest reviews
async function getSitter(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');
  const lat = optionalNumber(req.query.lat);
  const lng = optionalNumber(req.query.lng);

  try {
    // your own profile is visible without a subscription
    const { rows } = await pool.query(
      `${SITTER_SELECT} WHERE sp.id = $1 AND ((${SITTER_ACTIVE} AND NOT sp.hidden) OR sp.user_id = $2)`,
      [id, req.userId],
    );
    if (rows.length === 0) return notFound(res, 'Sitter not found');

    const origin = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    const sitter = toSitter(rows[0], origin);
    sitter.reviews = await loadReviews(id);
    sitter.is_me = String(rows[0].user_id) === String(req.userId);

    return res.status(200).json({ code: 200, msg: 'OK', data: sitter });
  } catch (err) {
    return serverError(res, 'getSitter', err);
  }
}

// the signed in user's sitter profile row , or null
async function loadMyProfile(userId) {
  const { rows } = await pool.query(`${SITTER_SELECT} WHERE sp.user_id = $1`, [userId]);
  return rows[0] || null;
}

// my profile as the app sees it : the public fields + my subscription
async function myProfileResponse(userId) {
  const row = await loadMyProfile(userId);
  if (!row) return null;
  const sitter = toSitter(row);
  sitter.subscription = row.subscription_status
    ? {
        status: row.subscription_status,
        period_end: row.subscription_period_end ? new Date(row.subscription_period_end).toISOString() : null,
        cancel_at_period_end: row.subscription_cancel_at_period_end,
      }
    : null;
  return sitter;
}

// GET /sitter/me -> my sitter profile (subscribed or not) , null when I have none
async function getMyProfile(req, res) {
  try {
    return res.status(200).json({ code: 200, msg: 'OK', data: await myProfileResponse(req.userId) });
  } catch (err) {
    return serverError(res, 'getMyProfile', err);
  }
}

// PUT /sitter/me { bio , experience_years , animal_types , service_area , lat , lng ,
//                  services: [{ service , price , unit }] }
// -> creates or updates my profile , it is listed once the subscription is paid
async function saveMyProfile(req, res) {
  const body = req.body || {};
  const values = {};
  for (const [field, max] of Object.entries({ bio: 1000, service_area: 150 })) {
    const parsed = optionalText(body, field, max);
    if (parsed.error) return badRequest(res, parsed.error);
    values[field] = parsed.value;
  }

  const experience = Number(body.experience_years ?? 0);
  if (!Number.isInteger(experience) || experience < 0 || experience > 60) {
    return badRequest(res, 'experience_years must be 0 - 60');
  }

  const animals = Array.isArray(body.animal_types)
    ? [...new Set(body.animal_types.map((a) => String(a).trim().toLowerCase()).filter(Boolean))]
    : [];
  if (animals.length === 0) return badRequest(res, 'Choose at least one animal type');

  const lat = optionalNumber(body.lat);
  const lng = optionalNumber(body.lng);
  if (Number.isNaN(lat) || Number.isNaN(lng)) return badRequest(res, 'Invalid location');

  const services = Array.isArray(body.services) ? body.services : [];
  if (services.length === 0) return badRequest(res, 'Add at least one service');
  for (const s of services) {
    if (!SERVICES.includes(s.service)) return badRequest(res, 'Invalid service');
    if (!UNITS.includes(s.unit || 'visit')) return badRequest(res, 'Invalid unit');
    const price = Number(s.price);
    if (!Number.isFinite(price) || price < 0 || price > 100000) return badRequest(res, 'Invalid price');
  }
  if (new Set(services.map((s) => s.service)).size !== services.length) {
    return badRequest(res, 'Each service can only be added once');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO sitter_profiles (user_id, bio, experience_years, animal_types, service_area, lat, lng)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id) DO UPDATE
          SET bio = EXCLUDED.bio, experience_years = EXCLUDED.experience_years,
              animal_types = EXCLUDED.animal_types, service_area = EXCLUDED.service_area,
              lat = EXCLUDED.lat, lng = EXCLUDED.lng, updated_at = NOW()
       RETURNING id`,
      [req.userId, values.bio, experience, animals, values.service_area, lat, lng],
    );
    const sitterId = rows[0].id;

    await client.query('DELETE FROM sitter_services WHERE sitter_id = $1', [sitterId]);
    for (const s of services) {
      await client.query(
        'INSERT INTO sitter_services (sitter_id, service, price, unit) VALUES ($1, $2, $3, $4)',
        [sitterId, s.service, Number(s.price), s.unit || 'visit'],
      );
    }
    await client.query('COMMIT');

    const sitter = await myProfileResponse(req.userId);
    return res.status(200).json({ code: 200, msg: 'Sitter profile saved', data: sitter });
  } catch (err) {
    await client.query('ROLLBACK');
    return serverError(res, 'saveMyProfile', err);
  } finally {
    client.release();
  }
}

// a subscription call failed : what the user is told
function subscriptionFailed(res, name, err) {
  if (err instanceof SubscriptionError) return badRequest(res, err.message);
  if (err.code === 'stripe_not_configured') {
    console.error(`${name}: set STRIPE_SECRET_KEY in .env`);
    return res.status(503).json({ code: 503, msg: 'Payments are not set up on the server yet', data: null });
  }
  return serverError(res, name, err);
}

// POST /sitter/subscription/checkout -> { url } of the Stripe payment page
async function startCheckout(req, res) {
  try {
    const url = await createCheckoutUrl(req.userId);
    return res.status(200).json({ code: 200, msg: 'OK', data: { url } });
  } catch (err) {
    return subscriptionFailed(res, 'startCheckout', err);
  }
}

// POST /sitter/subscription/sync -> my profile with the latest state from Stripe
async function syncSubscription(req, res) {
  try {
    await syncUser(req.userId);
    return res.status(200).json({ code: 200, msg: 'OK', data: await myProfileResponse(req.userId) });
  } catch (err) {
    return subscriptionFailed(res, 'syncSubscription', err);
  }
}

// POST /sitter/subscription/cancel : stays active until the paid period ends
async function cancelSubscription(req, res) {
  try {
    await setCancelAtPeriodEnd(req.userId, true);
    return res.status(200).json({
      code: 200,
      msg: 'Subscription cancelled',
      data: await myProfileResponse(req.userId),
    });
  } catch (err) {
    return subscriptionFailed(res, 'cancelSubscription', err);
  }
}

// POST /sitter/subscription/resume : changed their mind before the period ended
async function resumeSubscription(req, res) {
  try {
    await setCancelAtPeriodEnd(req.userId, false);
    return res.status(200).json({
      code: 200,
      msg: 'Subscription will keep renewing',
      data: await myProfileResponse(req.userId),
    });
  } catch (err) {
    return subscriptionFailed(res, 'resumeSubscription', err);
  }
}

module.exports = {
  SERVICES,
  listSitters,
  getSitter,
  getMyProfile,
  saveMyProfile,
  startCheckout,
  syncSubscription,
  cancelSubscription,
  resumeSubscription,
};
