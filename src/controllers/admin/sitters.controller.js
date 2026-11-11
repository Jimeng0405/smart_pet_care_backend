// Admin website : sitters (A5) -> subscription , profile text , hide from the list , delete reviews.

const pool = require('../../config/db');
const { SITTER_ACTIVE } = require('../../services/sitterSubscription');
const {
  ok,
  badRequest,
  notFound,
  serverError,
  parseId,
  paging,
  likeParam,
  where,
  text,
  updateRow,
} = require('./common');

const SITTER_FIELDS = `sp.id, sp.user_id, u.name, u.email, u.phone, u.avatar, sp.bio, sp.experience_years, sp.animal_types,
  sp.service_area, sp.lat, sp.lng, sp.hidden, sp.subscription_status, sp.subscription_period_end,
  sp.subscription_cancel_at_period_end, ${SITTER_ACTIVE} AS listed, sp.created_at, sp.updated_at,
  (SELECT ROUND(AVG(r.rating)::numeric, 1)::float FROM reviews r WHERE r.sitter_id = sp.id) AS rating,
  (SELECT COUNT(*)::int FROM reviews r WHERE r.sitter_id = sp.id) AS review_count`;

const FROM = 'FROM sitter_profiles sp JOIN users u ON u.id = sp.user_id';

// GET /admin/sitters?q=&subscription=active|past_due|canceled|none&hidden=true|false&page=&page_size=
async function listSitters(req, res) {
  const { q, subscription, hidden } = req.query;
  const w = where();
  if (q) {
    const like = likeParam(q);
    w.add('(u.name ILIKE ? OR u.email ILIKE ? OR sp.service_area ILIKE ?)', like, like, like);
  }
  if (subscription === 'none') w.add('sp.subscription_status IS NULL');
  else if (subscription) w.add('sp.subscription_status = ?', String(subscription));
  if (hidden === 'true' || hidden === 'false') w.add('sp.hidden = ?', hidden === 'true');
  const { page, pageSize, limit, offset } = paging(req.query);
  try {
    const count = await pool.query(`SELECT COUNT(*)::int AS total ${FROM} ${w.sql()}`, w.params);
    const l = w.push(limit);
    const o = w.push(offset);
    const { rows } = await pool.query(
      `SELECT ${SITTER_FIELDS} ${FROM} ${w.sql()} ORDER BY sp.created_at DESC LIMIT ${l} OFFSET ${o}`,
      w.params,
    );
    return ok(res, { items: rows, total: count.rows[0].total, page, page_size: pageSize });
  } catch (err) {
    return serverError(res, 'admin listSitters', err);
  }
}

async function loadSitter(id) {
  const { rows } = await pool.query(`SELECT ${SITTER_FIELDS} ${FROM} WHERE sp.id = $1`, [id]);
  return rows[0] || null;
}

// GET /admin/sitters/:id -> profile , services , reviews , bookings
async function getSitter(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Sitter not found');
  try {
    const sitter = await loadSitter(id);
    if (!sitter) return notFound(res, 'Sitter not found');
    const [services, reviews, bookings] = await Promise.all([
      pool.query('SELECT id, service, price, unit FROM sitter_services WHERE sitter_id = $1 ORDER BY price', [id]),
      pool.query(
        `SELECT r.id, r.rating, r.comment, r.created_at, r.booking_id, u.id AS user_id, u.name AS user_name
           FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.sitter_id = $1 ORDER BY r.created_at DESC`,
        [id],
      ),
      pool.query(
        `SELECT b.id, b.status, b.service, b.start_at, b.end_at, b.price, b.created_at, u.id AS owner_id, u.name AS owner_name
           FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.sitter_id = $1 ORDER BY b.start_at DESC LIMIT 200`,
        [id],
      ),
    ]);
    return ok(res, { sitter, services: services.rows, reviews: reviews.rows, bookings: bookings.rows });
  } catch (err) {
    return serverError(res, 'admin getSitter', err);
  }
}

// PATCH /admin/sitters/:id { bio? , service_area? , hidden? }
async function updateSitter(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Sitter not found');
  const body = req.body || {};
  const changes = {};
  const bio = text(body, 'bio', { max: 1000, label: 'Bio' });
  if (bio.error) return badRequest(res, bio.error);
  if (!bio.skip) changes.bio = bio.value;
  const area = text(body, 'service_area', { max: 150, label: 'Service area' });
  if (area.error) return badRequest(res, area.error);
  if (!area.skip) changes.service_area = area.value;
  if (body.hidden !== undefined) {
    if (typeof body.hidden !== 'boolean') return badRequest(res, 'hidden must be true or false');
    changes.hidden = body.hidden;
  }
  if (Object.keys(changes).length === 0) return badRequest(res, 'Nothing to change');
  try {
    const row = await updateRow(pool, 'sitter_profiles', id, changes, 'id');
    if (!row) return notFound(res, 'Sitter not found');
    return ok(res, await loadSitter(id), 'Sitter updated');
  } catch (err) {
    return serverError(res, 'admin updateSitter', err);
  }
}

// DELETE /admin/reviews/:id -> an abusive sitter review
async function deleteReview(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Review not found');
  try {
    const { rowCount } = await pool.query('DELETE FROM reviews WHERE id = $1', [id]);
    if (!rowCount) return notFound(res, 'Review not found');
    return ok(res, null, 'Review deleted');
  } catch (err) {
    return serverError(res, 'admin deleteReview', err);
  }
}

module.exports = { listSitters, getSitter, updateSitter, deleteReview };
