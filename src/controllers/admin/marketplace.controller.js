// Admin website : marketplace (A9) -> listings , seller ratings , categories.

const pool = require('../../config/db');
const { deleteUploadedPhotos } = require('../../utils/uploads');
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

const LISTING_FIELDS = `l.id, l.user_id, l.title, l.description, l.price, l.original_price, l.category, l.condition,
  l.location, l.status, l.sold_to_user_id, l.sold_at, l.hidden, l.created_at, l.updated_at,
  u.name AS seller_name, u.email AS seller_email, c.name AS category_name`;
const LISTING_FROM = `FROM listings l JOIN users u ON u.id = l.user_id
  LEFT JOIN listing_categories c ON c.slug = l.category`;

// GET /admin/listings?q=&category=&status=&hidden=&min_price=&max_price=&seller_id=&page=&page_size=
async function listListings(req, res) {
  const { q, category, status, hidden } = req.query;
  const w = where();
  if (q) w.add('(l.title ILIKE ? OR l.description ILIKE ? OR u.name ILIKE ?)', likeParam(q), likeParam(q), likeParam(q));
  if (category) w.add('l.category = ?', String(category));
  if (status) {
    if (!['active', 'sold'].includes(status)) return badRequest(res, 'Invalid status');
    w.add('l.status = ?', status);
  }
  if (hidden === 'true' || hidden === 'false') w.add('l.hidden = ?', hidden === 'true');
  for (const [param, op] of [['min_price', '>='], ['max_price', '<=']]) {
    if (req.query[param] === undefined || req.query[param] === '') continue;
    const value = Number(req.query[param]);
    if (!(value >= 0)) return badRequest(res, 'Invalid price');
    w.add(`l.price ${op} ?`, value);
  }
  const sellerId = req.query.seller_id ? parseId(req.query.seller_id) : null;
  if (sellerId) w.add('l.user_id = ?', sellerId);
  const { page, pageSize, limit, offset } = paging(req.query);
  try {
    const count = await pool.query(`SELECT COUNT(*)::int AS total ${LISTING_FROM} ${w.sql()}`, w.params);
    const l = w.push(limit);
    const o = w.push(offset);
    const { rows } = await pool.query(
      `SELECT ${LISTING_FIELDS},
              (SELECT i.url FROM listing_images i WHERE i.listing_id = l.id ORDER BY i.sort_order, i.id LIMIT 1) AS cover_url
         ${LISTING_FROM} ${w.sql()} ORDER BY l.created_at DESC LIMIT ${l} OFFSET ${o}`,
      w.params,
    );
    return ok(res, { items: rows, total: count.rows[0].total, page, page_size: pageSize });
  } catch (err) {
    return serverError(res, 'admin listListings', err);
  }
}

async function loadListing(id) {
  const { rows } = await pool.query(
    `SELECT ${LISTING_FIELDS},
            (SELECT COALESCE(json_agg(json_build_object('id', i.id, 'url', i.url) ORDER BY i.sort_order, i.id), '[]')
               FROM listing_images i WHERE i.listing_id = l.id) AS photos,
            (SELECT ROUND(AVG(r.stars)::numeric, 1)::float FROM seller_ratings r WHERE r.seller_id = l.user_id) AS seller_rating,
            (SELECT COUNT(*)::int FROM seller_ratings r WHERE r.seller_id = l.user_id) AS seller_rating_count
       ${LISTING_FROM} WHERE l.id = $1`,
    [id],
  );
  return rows[0] || null;
}

// GET /admin/listings/:id
async function getListing(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Listing not found');
  try {
    const listing = await loadListing(id);
    if (!listing) return notFound(res, 'Listing not found');
    return ok(res, listing);
  } catch (err) {
    return serverError(res, 'admin getListing', err);
  }
}

// PATCH /admin/listings/:id { title? , description? , price? , category? , condition? , location? , status? , hidden? }
async function updateListing(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Listing not found');
  const body = req.body || {};
  const changes = {};
  for (const [field, rule] of Object.entries({
    title: { min: 1, max: 80 },
    description: { max: 2000 },
    location: { min: 1, max: 120 },
  })) {
    const value = text(body, field, { ...rule, label: field });
    if (value.error) return badRequest(res, value.error);
    if (!value.skip) changes[field] = value.value;
  }
  if (body.price !== undefined) {
    const price = Number(body.price);
    if (!(price >= 0) || price > 99999999) return badRequest(res, 'Invalid price');
    changes.price = price;
  }
  if (body.condition !== undefined) {
    if (!['new', 'used'].includes(body.condition)) return badRequest(res, 'Invalid condition');
    changes.condition = body.condition;
  }
  if (body.status !== undefined) {
    if (!['active', 'sold'].includes(body.status)) return badRequest(res, 'Invalid status');
    changes.status = body.status;
  }
  if (body.hidden !== undefined) {
    if (typeof body.hidden !== 'boolean') return badRequest(res, 'hidden must be true or false');
    changes.hidden = body.hidden;
  }
  try {
    if (body.category !== undefined) {
      const { rowCount } = await pool.query('SELECT 1 FROM listing_categories WHERE slug = $1', [body.category]);
      if (!rowCount) return badRequest(res, 'Invalid category');
      changes.category = body.category;
    }
    if (Object.keys(changes).length === 0) return badRequest(res, 'Nothing to change');
    const row = await updateRow(pool, 'listings', id, changes, 'id');
    if (!row) return notFound(res, 'Listing not found');
    return ok(res, await loadListing(id), 'Listing updated');
  } catch (err) {
    return serverError(res, 'admin updateListing', err);
  }
}

// DELETE /admin/listings/:id -> rows cascade , the rating stays (listing_id -> NULL) , photo files removed
async function deleteListing(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Listing not found');
  try {
    const { rows: photos } = await pool.query('SELECT url FROM listing_images WHERE listing_id = $1', [id]);
    const { rowCount } = await pool.query('DELETE FROM listings WHERE id = $1', [id]);
    if (!rowCount) return notFound(res, 'Listing not found');
    deleteUploadedPhotos(photos.map((p) => p.url));
    return ok(res, null, 'Listing deleted');
  } catch (err) {
    return serverError(res, 'admin deleteListing', err);
  }
}

// DELETE /admin/listings/:id/photos/:photoId
async function deleteListingPhoto(req, res) {
  const id = parseId(req.params.id);
  const photoId = parseId(req.params.photoId);
  if (!id || !photoId) return notFound(res, 'Photo not found');
  try {
    const { rows } = await pool.query('DELETE FROM listing_images WHERE id = $1 AND listing_id = $2 RETURNING url', [
      photoId,
      id,
    ]);
    if (!rows[0]) return notFound(res, 'Photo not found');
    deleteUploadedPhotos([rows[0].url]);
    return ok(res, null, 'Photo deleted');
  } catch (err) {
    return serverError(res, 'admin deleteListingPhoto', err);
  }
}

// GET /admin/sellers?q=&page=&page_size= -> users who listed something , with counts and rating
async function listSellers(req, res) {
  const w = where();
  w.add('EXISTS (SELECT 1 FROM listings l WHERE l.user_id = u.id)');
  if (req.query.q) w.add('(u.name ILIKE ? OR u.email ILIKE ?)', likeParam(req.query.q), likeParam(req.query.q));
  const { page, pageSize, limit, offset } = paging(req.query);
  try {
    const count = await pool.query(`SELECT COUNT(*)::int AS total FROM users u ${w.sql()}`, w.params);
    const l = w.push(limit);
    const o = w.push(offset);
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.email, u.suspended,
              (SELECT COUNT(*)::int FROM listings l WHERE l.user_id = u.id AND l.status = 'active') AS active_listings,
              (SELECT COUNT(*)::int FROM listings l WHERE l.user_id = u.id AND l.status = 'sold') AS sold_listings,
              (SELECT ROUND(AVG(r.stars)::numeric, 1)::float FROM seller_ratings r WHERE r.seller_id = u.id) AS rating,
              (SELECT COUNT(*)::int FROM seller_ratings r WHERE r.seller_id = u.id) AS rating_count
         FROM users u ${w.sql()} ORDER BY u.name NULLS LAST LIMIT ${l} OFFSET ${o}`,
      w.params,
    );
    return ok(res, { items: rows, total: count.rows[0].total, page, page_size: pageSize });
  } catch (err) {
    return serverError(res, 'admin listSellers', err);
  }
}

// GET /admin/seller-ratings?seller_id=&page=&page_size=
async function listRatings(req, res) {
  const w = where();
  const sellerId = req.query.seller_id ? parseId(req.query.seller_id) : null;
  if (sellerId) w.add('r.seller_id = ?', sellerId);
  const { page, pageSize, limit, offset } = paging(req.query);
  const from = `FROM seller_ratings r JOIN users s ON s.id = r.seller_id
    LEFT JOIN users b ON b.id = r.buyer_id LEFT JOIN listings l ON l.id = r.listing_id`;
  try {
    const count = await pool.query(`SELECT COUNT(*)::int AS total ${from} ${w.sql()}`, w.params);
    const lp = w.push(limit);
    const op = w.push(offset);
    const { rows } = await pool.query(
      `SELECT r.id, r.stars, r.comment, r.created_at, r.listing_id, l.title AS listing_title,
              s.id AS seller_id, s.name AS seller_name, b.id AS buyer_id, b.name AS buyer_name
         ${from} ${w.sql()} ORDER BY r.created_at DESC LIMIT ${lp} OFFSET ${op}`,
      w.params,
    );
    return ok(res, { items: rows, total: count.rows[0].total, page, page_size: pageSize });
  } catch (err) {
    return serverError(res, 'admin listRatings', err);
  }
}

// DELETE /admin/seller-ratings/:id
async function deleteRating(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Rating not found');
  try {
    const { rowCount } = await pool.query('DELETE FROM seller_ratings WHERE id = $1', [id]);
    if (!rowCount) return notFound(res, 'Rating not found');
    return ok(res, null, 'Rating deleted');
  } catch (err) {
    return serverError(res, 'admin deleteRating', err);
  }
}

// ---- categories : add , rename , reorder (no delete : listings point at the slug) ----

async function allCategories() {
  const { rows } = await pool.query(
    `SELECT c.slug, c.name, c.sort_order, (SELECT COUNT(*)::int FROM listings l WHERE l.category = c.slug) AS listing_count
       FROM listing_categories c ORDER BY c.sort_order, c.slug`,
  );
  return rows;
}

// GET /admin/categories
async function listCategories(req, res) {
  try {
    return ok(res, await allCategories());
  } catch (err) {
    return serverError(res, 'admin listCategories', err);
  }
}

// POST /admin/categories { slug , name } -> added at the end
async function createCategory(req, res) {
  const slug = typeof req.body?.slug === 'string' ? req.body.slug.trim().toLowerCase() : '';
  if (!/^[a-z0-9_]{2,30}$/.test(slug)) return badRequest(res, 'Slug must be 2 - 30 of a-z , 0-9 , _');
  const name = text(req.body || {}, 'name', { min: 1, max: 50, required: true, label: 'Name' });
  if (name.error || name.skip) return badRequest(res, name.error || 'Name is required');
  try {
    await pool.query(
      `INSERT INTO listing_categories (slug, name, sort_order)
       VALUES ($1, $2, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM listing_categories))`,
      [slug, name.value],
    );
    return ok(res, await allCategories(), 'Category added');
  } catch (err) {
    if (err.code === '23505') return badRequest(res, 'This slug already exists');
    return serverError(res, 'admin createCategory', err);
  }
}

// PATCH /admin/categories/:slug { name }
async function renameCategory(req, res) {
  const name = text(req.body || {}, 'name', { min: 1, max: 50, required: true, label: 'Name' });
  if (name.error || name.skip) return badRequest(res, name.error || 'Name is required');
  try {
    const { rowCount } = await pool.query('UPDATE listing_categories SET name = $2 WHERE slug = $1', [
      req.params.slug,
      name.value,
    ]);
    if (!rowCount) return notFound(res, 'Category not found');
    return ok(res, await allCategories(), 'Category renamed');
  } catch (err) {
    return serverError(res, 'admin renameCategory', err);
  }
}

// PUT /admin/categories/order { slugs: [...] } -> every slug , in the new order
async function reorderCategories(req, res) {
  const slugs = req.body?.slugs;
  if (!Array.isArray(slugs) || slugs.some((s) => typeof s !== 'string')) return badRequest(res, 'slugs must be a list');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT slug FROM listing_categories');
    const known = new Set(rows.map((r) => r.slug));
    if (slugs.length !== known.size || new Set(slugs).size !== slugs.length || slugs.some((s) => !known.has(s))) {
      await client.query('ROLLBACK');
      return badRequest(res, 'Send every category exactly once');
    }
    for (const [i, slug] of slugs.entries()) {
      await client.query('UPDATE listing_categories SET sort_order = $2 WHERE slug = $1', [slug, i + 1]);
    }
    await client.query('COMMIT');
    return ok(res, await allCategories(), 'Order saved');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return serverError(res, 'admin reorderCategories', err);
  } finally {
    client.release();
  }
}

module.exports = {
  listListings,
  getListing,
  updateListing,
  deleteListing,
  deleteListingPhoto,
  listSellers,
  listRatings,
  deleteRating,
  listCategories,
  createCategory,
  renameCategory,
  reorderCategories,
};
