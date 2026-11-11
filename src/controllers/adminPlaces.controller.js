// Admin handlers for the places table (vet clinics / pet hotels , see places.controller.js).
// For the coming admin website : list , verify one , hide / unhide one.
// No adding or editing : every place comes from TomTom , never typed in by hand.

const pool = require('../config/db');
const { badRequest, notFound, serverError, parseId } = require('../utils/request');

const TYPES = ['vet', 'hotel'];
const FIELDS =
  'id, source, source_id, type, name, lat, lng, phone, address, website, opening_hours, verified, hidden, fetched_at, created_at, updated_at';
const PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 1000;

// what an admin may change : only flags , never the data (it always comes from TomTom)
function readFlags(body) {
  const out = {};
  for (const field of ['verified', 'hidden']) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'boolean') return { error: `${field} must be true or false` };
    out[field] = body[field];
  }
  return { value: out };
}

// GET /admin/places?type=vet&q=name&hidden=true&page=1
async function listPlaces(req, res) {
  const where = [];
  const params = [];
  if (req.query.type) {
    if (!TYPES.includes(req.query.type)) return badRequest(res, 'Invalid type');
    params.push(req.query.type);
    where.push(`type = $${params.length}`);
  }
  if (req.query.q) {
    params.push(`%${String(req.query.q).trim()}%`);
    where.push(`(name ILIKE $${params.length} OR address ILIKE $${params.length})`);
  }
  if (req.query.hidden !== undefined) {
    params.push(req.query.hidden === 'true');
    where.push(`hidden = $${params.length}`);
  }
  if (req.query.verified !== undefined) {
    params.push(req.query.verified === 'true');
    where.push(`verified = $${params.length}`);
  }
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  // ?page_size= : the website's map and CSV export ask for big pages
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.parseInt(req.query.page_size, 10) || PAGE_SIZE));
  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  try {
    const { rows } = await pool.query(
      `SELECT ${FIELDS} FROM places ${sqlWhere} ORDER BY name LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    );
    const count = await pool.query(`SELECT COUNT(*)::int AS total FROM places ${sqlWhere}`, params);
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: { places: rows, items: rows, total: count.rows[0].total, page, page_size: pageSize },
    });
  } catch (err) {
    return serverError(res, 'admin listPlaces', err);
  }
}

// PATCH /admin/places/:id { verified? , hidden? }
async function updatePlace(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');
  const body = readFlags(req.body || {});
  if (body.error) return badRequest(res, body.error);
  const entries = Object.entries(body.value);
  if (entries.length === 0) return badRequest(res, 'Nothing to change');

  // field names come from readFlags (a fixed list) , never from the request
  const sets = entries.map(([field], i) => `${field} = $${i + 2}`);
  try {
    const { rows } = await pool.query(
      `UPDATE places SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING ${FIELDS}`,
      [id, ...entries.map(([, value]) => value)],
    );
    if (!rows[0]) return notFound(res, 'Place not found');
    return res.status(200).json({ code: 200, msg: 'Place updated', data: rows[0] });
  } catch (err) {
    return serverError(res, 'admin updatePlace', err);
  }
}

module.exports = { listPlaces, updatePlace };
