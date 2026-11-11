// Handlers for the /listings routes (Marketplace).
//
// - browse / search / filter active listings , each card = cover photo , title , price , location
// - create / edit / delete my listings , up to 8 photos (uploaded first , see uploads.routes.js)
// - lowering the price keeps the old one in original_price (shown crossed out)
// - mark as sold (optionally to one of the chat buyers) -> that buyer may rate the seller once
// - wishlist (favourites)
// Listings never expire. Buyer <-> seller chat is in Firestore , not here.

const pool = require('../config/db');
const {
  isAcceptedPhotoUrl,
  isListingPhotoPath,
  photoFileExists,
  deleteListingPhotos,
  publicBaseUrl,
} = require('../utils/uploads');

const MAX_PHOTOS = 8;
const MAX_PRICE = 1000000;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;
const CONDITIONS = ['new', 'used'];
const SORTS = {
  newest: 'l.created_at DESC, l.id DESC',
  price_asc: 'l.price ASC, l.id DESC',
  price_desc: 'l.price DESC, l.id DESC',
};
// shown when a user has no name yet (exp : phone sign in)
const FALLBACK_NAME = 'Pet Care User';

function serverError(res, where, err) {
  console.error(`${where} failed:`, err);
  return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
}

function bad(res, msg) {
  return res.status(400).json({ code: 400, msg, data: null });
}

function notFound(res) {
  return res.status(404).json({ code: 404, msg: 'Listing not found', data: null });
}

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// NUMERIC comes back from pg as a string
function money(value) {
  return value === null || value === undefined ? null : Number(value);
}

// the columns every card needs , $1 = the signed in user (for is_favourite)
const CARD_COLUMNS = `
  l.id, l.user_id, l.title, l.price, l.original_price, l.location, l.status,
  l.condition, l.category, l.created_at,
  (SELECT i.url FROM listing_images i
    WHERE i.listing_id = l.id ORDER BY i.sort_order, i.id LIMIT 1) AS cover_url,
  EXISTS (SELECT 1 FROM favourites f
           WHERE f.listing_id = l.id AND f.user_id = $1) AS is_favourite`;

function toCard(row, userId) {
  return {
    id: Number(row.id),
    title: row.title,
    price: money(row.price),
    original_price: money(row.original_price),
    location: row.location,
    status: row.status,
    condition: row.condition,
    category: row.category,
    cover_url: row.cover_url,
    is_favourite: row.is_favourite,
    is_mine: String(row.user_id) === String(userId),
    created_at: row.created_at,
  };
}

// GET /listings/categories
async function listCategories(req, res) {
  try {
    const { rows } = await pool.query(
      'SELECT slug, name FROM listing_categories ORDER BY sort_order, slug',
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: rows });
  } catch (err) {
    return serverError(res, 'listCategories', err);
  }
}

// GET /listings?q=&category=&min_price=&max_price=&condition=&sort=newest&page=1&limit=20
// active listings only , { items , has_more }
async function browseListings(req, res) {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const { category, condition } = req.query;
  const minPrice = req.query.min_price === undefined || req.query.min_price === '' ? null : Number(req.query.min_price);
  const maxPrice = req.query.max_price === undefined || req.query.max_price === '' ? null : Number(req.query.max_price);
  const sort = SORTS[req.query.sort] ? req.query.sort : 'newest';
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(req.query.limit, 10) || DEFAULT_PAGE_SIZE));

  if ((minPrice !== null && !(minPrice >= 0)) || (maxPrice !== null && !(maxPrice >= 0))) {
    return bad(res, 'Invalid price range');
  }
  if (condition && !CONDITIONS.includes(condition)) return bad(res, 'Invalid condition');

  const params = [req.userId];
  // hidden = removed from browse by an admin
  const where = ["l.status = 'active'", 'NOT l.hidden'];
  if (q) {
    // escape LIKE wildcards typed by the user
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`(l.title ILIKE $${params.length} OR l.description ILIKE $${params.length})`);
  }
  if (category) {
    params.push(category);
    where.push(`l.category = $${params.length}`);
  }
  if (condition) {
    params.push(condition);
    where.push(`l.condition = $${params.length}`);
  }
  if (minPrice !== null) {
    params.push(minPrice);
    where.push(`l.price >= $${params.length}`);
  }
  if (maxPrice !== null) {
    params.push(maxPrice);
    where.push(`l.price <= $${params.length}`);
  }
  // one extra row tells us whether there is another page
  params.push(limit + 1, (page - 1) * limit);

  try {
    const { rows } = await pool.query(
      `SELECT ${CARD_COLUMNS}
         FROM listings l
        WHERE ${where.join(' AND ')}
        ORDER BY ${SORTS[sort]}
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const hasMore = rows.length > limit;
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: { items: rows.slice(0, limit).map((r) => toCard(r, req.userId)), has_more: hasMore },
    });
  } catch (err) {
    return serverError(res, 'browseListings', err);
  }
}

// GET /listings/mine -> all my listings (active + sold) , newest first
async function myListings(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT ${CARD_COLUMNS}
         FROM listings l
        WHERE l.user_id = $1
        ORDER BY l.created_at DESC, l.id DESC`,
      [req.userId],
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map((r) => toCard(r, req.userId)) });
  } catch (err) {
    return serverError(res, 'myListings', err);
  }
}

// GET /listings/favourites -> my wishlist , last saved first (sold ones stay , marked sold)
async function myFavourites(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT ${CARD_COLUMNS}
         FROM favourites fav
         JOIN listings l ON l.id = fav.listing_id
        WHERE fav.user_id = $1 AND NOT l.hidden
        ORDER BY fav.created_at DESC`,
      [req.userId],
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map((r) => toCard(r, req.userId)) });
  } catch (err) {
    return serverError(res, 'myFavourites', err);
  }
}

// one listing with everything the detail page needs , null when it does not exist
async function loadDetail(listingId, userId) {
  const { rows } = await pool.query(
    `SELECT l.*,
            seller.firebase_uid AS seller_uid, seller.name AS seller_name, seller.avatar AS seller_avatar,
            seller.created_at AS seller_since,
            buyer.firebase_uid AS sold_to_uid,
            EXISTS (SELECT 1 FROM favourites f WHERE f.listing_id = l.id AND f.user_id = $2) AS is_favourite,
            (SELECT ROUND(AVG(r.stars)::numeric, 1) FROM seller_ratings r WHERE r.seller_id = l.user_id) AS rating_avg,
            (SELECT COUNT(*) FROM seller_ratings r WHERE r.seller_id = l.user_id) AS rating_count,
            (SELECT json_build_object('stars', r.stars, 'comment', r.comment)
               FROM seller_ratings r WHERE r.listing_id = l.id) AS rating,
            (SELECT COALESCE(json_agg(i.url ORDER BY i.sort_order, i.id), '[]'::json)
               FROM listing_images i WHERE i.listing_id = l.id) AS photos,
            c.name AS category_name
       FROM listings l
       JOIN users seller ON seller.id = l.user_id
       LEFT JOIN users buyer ON buyer.id = l.sold_to_user_id
       LEFT JOIN listing_categories c ON c.slug = l.category
      WHERE l.id = $1`,
    [listingId, userId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description,
    price: money(row.price),
    original_price: money(row.original_price),
    category: row.category,
    category_name: row.category_name,
    condition: row.condition,
    location: row.location,
    status: row.status,
    photos: row.photos,
    is_favourite: row.is_favourite,
    is_mine: String(row.user_id) === String(userId),
    sold_to_uid: row.sold_to_uid,
    sold_at: row.sold_at,
    // the rating left for this sale , null = not rated (yet)
    rating: row.rating,
    seller: {
      uid: row.seller_uid,
      name: row.seller_name || FALLBACK_NAME,
      avatar: row.seller_avatar,
      rating_avg: row.rating_avg === null ? null : Number(row.rating_avg),
      rating_count: Number(row.rating_count),
      since: row.seller_since,
    },
    share_url: `${publicBaseUrl()}/l/${row.id}`,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// GET /listings/:id
async function getListing(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res);
  try {
    // hidden on the admin website : only the owner still sees it
    const { rowCount: hidden } = await pool.query(
      'SELECT 1 FROM listings WHERE id = $1 AND hidden AND user_id <> $2',
      [id, req.userId],
    );
    if (hidden) return notFound(res);
    const detail = await loadDetail(id, req.userId);
    if (!detail) return notFound(res);
    return res.status(200).json({ code: 200, msg: 'OK', data: detail });
  } catch (err) {
    return serverError(res, 'getListing', err);
  }
}

// checks the body of POST / PUT , returns { error } or { value }
async function validateListing(body) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const location = typeof body.location === 'string' ? body.location.trim() : '';
  const price = Number(body.price);
  const { category, condition } = body;
  const photos = Array.isArray(body.photos) ? body.photos : [];

  if (title.length < 3) return { error: 'Title must be at least 3 characters' };
  if (title.length > 80) return { error: 'Title is too long (max 80 characters)' };
  if (description.length > 2000) return { error: 'Description is too long (max 2000 characters)' };
  if (body.price === undefined || body.price === null || body.price === '' || !Number.isFinite(price)) {
    return { error: 'Please enter a price' };
  }
  if (price < 0 || price > MAX_PRICE) return { error: `Price must be between RM0 and RM${MAX_PRICE}` };
  if (!CONDITIONS.includes(condition)) return { error: 'Please choose the condition' };
  if (location.length < 2) return { error: 'Please enter a meet-up area' };
  if (location.length > 120) return { error: 'Meet-up area is too long (max 120 characters)' };
  if (photos.length === 0) return { error: 'Please add at least 1 photo' };
  if (photos.length > MAX_PHOTOS) return { error: `You can add up to ${MAX_PHOTOS} photos` };
  if (new Set(photos).size !== photos.length) return { error: 'The same photo was added twice' };
  for (const url of photos) {
    if (!isAcceptedPhotoUrl(url)) return { error: 'Invalid photo' };
    if (isListingPhotoPath(url) && !photoFileExists(url)) {
      return { error: 'A photo was not uploaded. Please add it again' };
    }
  }

  const { rowCount } = await pool.query('SELECT 1 FROM listing_categories WHERE slug = $1', [category]);
  if (rowCount === 0) return { error: 'Please choose a category' };

  return {
    value: {
      title,
      description: description || null,
      // keep 2 decimals , exp : 12.345 -> 12.35
      price: Math.round(price * 100) / 100,
      category,
      condition,
      location,
      photos,
    },
  };
}

async function insertPhotos(client, listingId, photos) {
  for (let i = 0; i < photos.length; i++) {
    await client.query('INSERT INTO listing_images (listing_id, url, sort_order) VALUES ($1, $2, $3)', [
      listingId,
      photos[i],
      i,
    ]);
  }
}

// POST /listings { title , description , price , category , condition , location , photos: [paths] }
async function createListing(req, res) {
  let client;
  try {
    const { error, value } = await validateListing(req.body || {});
    if (error) return bad(res, error);

    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO listings (user_id, title, description, price, category, condition, location)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [req.userId, value.title, value.description, value.price, value.category, value.condition, value.location],
    );
    const id = Number(rows[0].id);
    await insertPhotos(client, id, value.photos);
    await client.query('COMMIT');
    client.release();
    client = null;

    const detail = await loadDetail(id, req.userId);
    return res.status(201).json({ code: 201, msg: 'Listing created', data: detail });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    return serverError(res, 'createListing', err);
  }
}

// PUT /listings/:id , same body as POST , photos = the full new list in order
// price drop : original_price keeps the highest earlier price , going back up to it clears it
async function updateListing(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res);
  let client;
  try {
    const { error, value } = await validateListing(req.body || {});
    if (error) return bad(res, error);

    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT user_id, status, price, original_price FROM listings WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (rows.length === 0 || String(rows[0].user_id) !== String(req.userId)) {
      await client.query('ROLLBACK');
      client.release();
      client = null;
      return notFound(res);
    }
    if (rows[0].status === 'sold') {
      await client.query('ROLLBACK');
      client.release();
      client = null;
      return bad(res, 'A sold listing can no longer be edited');
    }

    const oldPrice = money(rows[0].price);
    let originalPrice = money(rows[0].original_price);
    if (value.price < oldPrice) {
      originalPrice = Math.max(originalPrice ?? 0, oldPrice);
    }
    if (originalPrice !== null && value.price >= originalPrice) originalPrice = null;

    await client.query(
      `UPDATE listings
          SET title = $2, description = $3, price = $4, original_price = $5,
              category = $6, condition = $7, location = $8, updated_at = NOW()
        WHERE id = $1`,
      [id, value.title, value.description, value.price, originalPrice, value.category, value.condition, value.location],
    );

    const { rows: oldPhotos } = await client.query('SELECT url FROM listing_images WHERE listing_id = $1', [id]);
    await client.query('DELETE FROM listing_images WHERE listing_id = $1', [id]);
    await insertPhotos(client, id, value.photos);
    await client.query('COMMIT');
    client.release();
    client = null;

    // photo files the seller removed
    deleteListingPhotos(oldPhotos.map((p) => p.url).filter((url) => !value.photos.includes(url)));

    const detail = await loadDetail(id, req.userId);
    return res.status(200).json({ code: 200, msg: 'Listing updated', data: detail });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    return serverError(res, 'updateListing', err);
  }
}

// DELETE /listings/:id -> hard delete , photos too (a rating already given stays)
async function deleteListing(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res);
  try {
    const { rows: photos } = await pool.query(
      `SELECT i.url FROM listing_images i JOIN listings l ON l.id = i.listing_id
        WHERE l.id = $1 AND l.user_id = $2`,
      [id, req.userId],
    );
    const { rowCount } = await pool.query('DELETE FROM listings WHERE id = $1 AND user_id = $2', [id, req.userId]);
    if (rowCount === 0) return notFound(res);
    deleteListingPhotos(photos.map((p) => p.url));
    return res.status(200).json({ code: 200, msg: 'Listing deleted', data: null });
  } catch (err) {
    return serverError(res, 'deleteListing', err);
  }
}

// POST /listings/:id/sold { buyer_uid? } -> buyer_uid = the chat buyer it went to , none = outside the app
async function markSold(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res);
  const buyerUid = req.body?.buyer_uid || null;
  try {
    let buyerId = null;
    if (buyerUid) {
      const { rows } = await pool.query('SELECT id FROM users WHERE firebase_uid = $1', [buyerUid]);
      if (rows.length === 0) return bad(res, 'Buyer not found');
      buyerId = rows[0].id;
      if (String(buyerId) === String(req.userId)) return bad(res, 'You cannot sell to yourself');
    }

    const { rows } = await pool.query('SELECT user_id, status FROM listings WHERE id = $1', [id]);
    if (rows.length === 0 || String(rows[0].user_id) !== String(req.userId)) return notFound(res);
    if (rows[0].status === 'sold') return bad(res, 'This listing is already marked as sold');

    await pool.query(
      `UPDATE listings SET status = 'sold', sold_to_user_id = $2, sold_at = NOW(), updated_at = NOW()
        WHERE id = $1`,
      [id, buyerId],
    );
    const detail = await loadDetail(id, req.userId);
    return res.status(200).json({ code: 200, msg: 'Marked as sold', data: detail });
  } catch (err) {
    return serverError(res, 'markSold', err);
  }
}

// POST /listings/:id/favourite -> add to wishlist (adding twice is fine)
async function addFavourite(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res);
  try {
    const { rows } = await pool.query('SELECT user_id FROM listings WHERE id = $1', [id]);
    if (rows.length === 0) return notFound(res);
    if (String(rows[0].user_id) === String(req.userId)) return bad(res, 'This is your own listing');
    await pool.query(
      'INSERT INTO favourites (user_id, listing_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [req.userId, id],
    );
    return res.status(200).json({ code: 200, msg: 'Saved to wishlist', data: { is_favourite: true } });
  } catch (err) {
    return serverError(res, 'addFavourite', err);
  }
}

// DELETE /listings/:id/favourite
async function removeFavourite(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res);
  try {
    await pool.query('DELETE FROM favourites WHERE user_id = $1 AND listing_id = $2', [req.userId, id]);
    return res.status(200).json({ code: 200, msg: 'Removed from wishlist', data: { is_favourite: false } });
  } catch (err) {
    return serverError(res, 'removeFavourite', err);
  }
}

// POST /listings/:id/rating { stars: 1-5 , comment? } -> only the buyer the seller picked , once
async function rateSeller(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res);
  const stars = Number(req.body?.stars);
  const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return bad(res, 'Please pick 1 to 5 stars');
  if (comment.length > 500) return bad(res, 'Comment is too long (max 500 characters)');

  try {
    const { rows } = await pool.query('SELECT user_id, status, sold_to_user_id FROM listings WHERE id = $1', [id]);
    if (rows.length === 0) return notFound(res);
    const listing = rows[0];
    if (listing.status !== 'sold' || String(listing.sold_to_user_id) !== String(req.userId)) {
      return res.status(403).json({ code: 403, msg: 'Only the buyer of this item can rate the seller', data: null });
    }

    const { rowCount } = await pool.query(
      `INSERT INTO seller_ratings (listing_id, seller_id, buyer_id, stars, comment)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (listing_id) DO NOTHING`,
      [id, listing.user_id, req.userId, stars, comment || null],
    );
    if (rowCount === 0) {
      return res.status(409).json({ code: 409, msg: 'You have already rated this seller', data: null });
    }
    const detail = await loadDetail(id, req.userId);
    return res.status(200).json({ code: 200, msg: 'Thanks for rating!', data: detail });
  } catch (err) {
    return serverError(res, 'rateSeller', err);
  }
}

module.exports = {
  listCategories,
  browseListings,
  myListings,
  myFavourites,
  getListing,
  createListing,
  updateListing,
  deleteListing,
  markSold,
  addFavourite,
  removeFavourite,
  rateSeller,
  loadDetail,
};
