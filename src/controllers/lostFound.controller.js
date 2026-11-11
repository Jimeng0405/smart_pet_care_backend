// Handlers for the /lost-found routes (Community > Lost & Found).
//
// - an owner posts a pet they LOST : up to 5 photos , species / breed / colour / special features ,
//   the last-seen pin on the map + date and time
// - everyone browses active posts as a list or on a map , filtered by distance , species , last seen
// - "I've seen this pet" opens a Firestore chat with the owner (the app does that , not here)
// - the owner marks the post Reunited , or the server deletes an active post after 60 days
//   (services/communityCleanup.js)

const pool = require('../config/db');
const { deleteUploadedPhotos } = require('../utils/uploads');
const { badRequest, notFound, serverError, parseId, parseTime } = require('../utils/request');
const {
  SPECIES,
  FALLBACK_NAME,
  distanceSql,
  parseNearQuery,
  parsePaging,
  validLatLng,
  text,
  checkPhotos,
  insertImages,
  roundKm,
} = require('../utils/community');

// an active post is removed this many days after it was made
const EXPIRY_DAYS = 60;
// ?last_seen_days= choices
const LAST_SEEN_DAYS = [1, 3, 7, 30];

const NOT_FOUND = 'Post not found';

// the columns every card needs
const CARD_COLUMNS = `
  p.id, p.user_id, p.pet_name, p.species, p.breed, p.colour,
  p.last_seen_lat, p.last_seen_lng, p.last_seen_place, p.last_seen_at,
  p.status, p.reunited_at, p.created_at,
  (SELECT i.url FROM post_images i WHERE i.post_id = p.id ORDER BY i.sort_order, i.id LIMIT 1) AS cover_url`;

function expiresAt(row) {
  if (row.status !== 'active') return null;
  return new Date(new Date(row.created_at).getTime() + EXPIRY_DAYS * 24 * 3600 * 1000);
}

function toCard(row, userId) {
  return {
    id: Number(row.id),
    type: 'lost',
    pet_name: row.pet_name,
    species: row.species,
    breed: row.breed,
    colour: row.colour,
    last_seen_lat: row.last_seen_lat,
    last_seen_lng: row.last_seen_lng,
    last_seen_place: row.last_seen_place,
    last_seen_at: row.last_seen_at,
    status: row.status,
    reunited_at: row.reunited_at,
    cover_url: row.cover_url,
    distance_km: roundKm(row.distance_km),
    is_mine: String(row.user_id) === String(userId),
    created_at: row.created_at,
    expires_at: expiresAt(row),
  };
}

// GET /lost-found?species=&last_seen_days=&lat=&lng=&within_km=&sort=newest|nearest&page=&limit=
// active posts only , { items , has_more }
async function browsePosts(req, res) {
  const { species } = req.query;
  const near = parseNearQuery(req.query);
  if (near.error) return badRequest(res, near.error);
  if (species && !SPECIES.includes(species)) return badRequest(res, 'Invalid species');
  const days = req.query.last_seen_days ? Number(req.query.last_seen_days) : null;
  if (days !== null && !LAST_SEEN_DAYS.includes(days)) return badRequest(res, 'Invalid date filter');
  const { page, limit } = parsePaging(req.query);

  const params = [];
  const where = ["p.status = 'active'", 'NOT p.hidden', `p.created_at > NOW() - INTERVAL '${EXPIRY_DAYS} days'`];
  let distanceColumn = 'NULL::float AS distance_km';
  let order = 'p.last_seen_at DESC, p.id DESC';

  if (near.lat !== null) {
    params.push(near.lat, near.lng);
    const distance = distanceSql('p.last_seen_lat', 'p.last_seen_lng', params.length - 1, params.length);
    distanceColumn = `${distance} AS distance_km`;
    if (near.withinKm !== null) {
      params.push(near.withinKm);
      where.push(`${distance} <= $${params.length}`);
    }
    if (req.query.sort === 'nearest') order = 'distance_km ASC, p.id DESC';
  }
  if (species) {
    params.push(species);
    where.push(`p.species = $${params.length}`);
  }
  if (days !== null) {
    params.push(days);
    where.push(`p.last_seen_at >= NOW() - make_interval(days => $${params.length})`);
  }
  // one extra row tells us whether there is another page
  params.push(limit + 1, (page - 1) * limit);

  try {
    const { rows } = await pool.query(
      `SELECT ${CARD_COLUMNS}, ${distanceColumn}
         FROM lost_found_posts p
        WHERE ${where.join(' AND ')}
        ORDER BY ${order}
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: { items: rows.slice(0, limit).map((r) => toCard(r, req.userId)), has_more: rows.length > limit },
    });
  } catch (err) {
    return serverError(res, 'browsePosts', err);
  }
}

// GET /lost-found/mine -> my posts (active + reunited) , newest first
async function myPosts(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT ${CARD_COLUMNS}, NULL::float AS distance_km
         FROM lost_found_posts p
        WHERE p.user_id = $1
        ORDER BY p.created_at DESC, p.id DESC`,
      [req.userId],
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map((r) => toCard(r, req.userId)) });
  } catch (err) {
    return serverError(res, 'myPosts', err);
  }
}

// one post with everything the detail page needs , null when it does not exist
async function loadDetail(postId, userId) {
  const { rows } = await pool.query(
    `SELECT p.*,
            owner.firebase_uid AS owner_uid, owner.name AS owner_name, owner.avatar AS owner_avatar,
            (SELECT COALESCE(json_agg(i.url ORDER BY i.sort_order, i.id), '[]'::json)
               FROM post_images i WHERE i.post_id = p.id) AS photos
       FROM lost_found_posts p
       JOIN users owner ON owner.id = p.user_id
      WHERE p.id = $1`,
    [postId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    ...toCard({ ...row, cover_url: row.photos[0] || null, distance_km: null }, userId),
    special_features: row.special_features,
    photos: row.photos,
    owner: { uid: row.owner_uid, name: row.owner_name || FALLBACK_NAME, avatar: row.owner_avatar },
    updated_at: row.updated_at,
  };
}

// GET /lost-found/:id
async function getPost(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  try {
    // hidden on the admin website : only the owner still sees it
    const { rowCount: hidden } = await pool.query(
      'SELECT 1 FROM lost_found_posts WHERE id = $1 AND hidden AND user_id <> $2',
      [id, req.userId],
    );
    if (hidden) return notFound(res, NOT_FOUND);
    const detail = await loadDetail(id, req.userId);
    if (!detail) return notFound(res, NOT_FOUND);
    return res.status(200).json({ code: 200, msg: 'OK', data: detail });
  } catch (err) {
    return serverError(res, 'getPost', err);
  }
}

// checks the body of POST / PUT , returns { error } or { value }
function validatePost(body) {
  const species = body.species;
  if (!SPECIES.includes(species)) return { error: 'Please choose the species' };
  const petName = text(body, 'pet_name', 'pet name', 60, { required: true });
  if (petName.error) return petName;
  const breed = text(body, 'breed', 'breed', 80);
  if (breed.error) return breed;
  const colour = text(body, 'colour', 'colour', 80, { required: true, min: 2 });
  if (colour.error) return colour;
  const features = text(body, 'special_features', 'special features', 500);
  if (features.error) return features;
  const place = text(body, 'last_seen_place', 'landmark', 150);
  if (place.error) return place;

  const lat = Number(body.last_seen_lat);
  const lng = Number(body.last_seen_lng);
  if (body.last_seen_lat == null || body.last_seen_lng == null || !validLatLng(lat, lng)) {
    return { error: 'Please drop a pin where your pet was last seen' };
  }
  const seenAt = parseTime(body.last_seen_at);
  if (!seenAt) return { error: 'Please choose when your pet was last seen' };
  // a few minutes of clock difference between the phone and the server is fine
  if (seenAt.getTime() > Date.now() + 10 * 60 * 1000) return { error: 'The last seen time is in the future' };
  if (seenAt.getTime() < Date.now() - 365 * 24 * 3600 * 1000) return { error: 'The last seen date is too long ago' };

  const photoError = checkPhotos(body.photos);
  if (photoError) return { error: photoError };

  return {
    value: {
      species,
      pet_name: petName.value,
      breed: breed.value,
      colour: colour.value,
      special_features: features.value,
      last_seen_lat: lat,
      last_seen_lng: lng,
      last_seen_place: place.value,
      last_seen_at: seenAt,
      photos: body.photos,
    },
  };
}

// POST /lost-found { species , pet_name , breed? , colour , special_features? ,
//                    last_seen_lat , last_seen_lng , last_seen_place? , last_seen_at , photos: [paths] }
async function createPost(req, res) {
  const { error, value: v } = validatePost(req.body || {});
  if (error) return badRequest(res, error);
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO lost_found_posts
         (user_id, pet_name, species, breed, colour, special_features,
          last_seen_lat, last_seen_lng, last_seen_place, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        req.userId, v.pet_name, v.species, v.breed, v.colour, v.special_features,
        v.last_seen_lat, v.last_seen_lng, v.last_seen_place, v.last_seen_at,
      ],
    );
    const id = Number(rows[0].id);
    await insertImages(client, 'post_images', 'post_id', id, v.photos);
    await client.query('COMMIT');
    client.release();
    client = null;
    return res.status(201).json({ code: 201, msg: 'Post created', data: await loadDetail(id, req.userId) });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    return serverError(res, 'createPost', err);
  }
}

// PUT /lost-found/:id , same body as POST , photos = the full new list in order
async function updatePost(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  const { error, value: v } = validatePost(req.body || {});
  if (error) return badRequest(res, error);
  let client;
  try {
    const { rows: current } = await pool.query('SELECT user_id, status FROM lost_found_posts WHERE id = $1', [id]);
    if (current.length === 0 || String(current[0].user_id) !== String(req.userId)) return notFound(res, NOT_FOUND);
    if (current[0].status === 'reunited') return badRequest(res, 'A reunited post can no longer be edited');
    client = await pool.connect();
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      `UPDATE lost_found_posts
          SET pet_name = $3, species = $4, breed = $5, colour = $6, special_features = $7,
              last_seen_lat = $8, last_seen_lng = $9, last_seen_place = $10, last_seen_at = $11,
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2`,
      [
        id, req.userId, v.pet_name, v.species, v.breed, v.colour, v.special_features,
        v.last_seen_lat, v.last_seen_lng, v.last_seen_place, v.last_seen_at,
      ],
    );
    if (rowCount === 0) {
      await client.query('ROLLBACK');
      client.release();
      client = null;
      return notFound(res, NOT_FOUND);
    }
    const { rows: oldPhotos } = await client.query('SELECT url FROM post_images WHERE post_id = $1', [id]);
    await client.query('DELETE FROM post_images WHERE post_id = $1', [id]);
    await insertImages(client, 'post_images', 'post_id', id, v.photos);
    await client.query('COMMIT');
    client.release();
    client = null;

    // photo files the owner removed
    deleteUploadedPhotos(oldPhotos.map((p) => p.url).filter((url) => !v.photos.includes(url)));
    return res.status(200).json({ code: 200, msg: 'Post updated', data: await loadDetail(id, req.userId) });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    return serverError(res, 'updatePost', err);
  }
}

// DELETE /lost-found/:id -> hard delete , photos too
async function deletePost(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  try {
    const { rows: photos } = await pool.query(
      `SELECT i.url FROM post_images i JOIN lost_found_posts p ON p.id = i.post_id
        WHERE p.id = $1 AND p.user_id = $2`,
      [id, req.userId],
    );
    const { rowCount } = await pool.query('DELETE FROM lost_found_posts WHERE id = $1 AND user_id = $2', [
      id,
      req.userId,
    ]);
    if (rowCount === 0) return notFound(res, NOT_FOUND);
    deleteUploadedPhotos(photos.map((p) => p.url));
    return res.status(200).json({ code: 200, msg: 'Post deleted', data: null });
  } catch (err) {
    return serverError(res, 'deletePost', err);
  }
}

// POST /lost-found/:id/reunited -> the pet is home , the post leaves the feed and never expires
async function markReunited(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  try {
    const { rows } = await pool.query('SELECT user_id, status FROM lost_found_posts WHERE id = $1', [id]);
    if (rows.length === 0 || String(rows[0].user_id) !== String(req.userId)) return notFound(res, NOT_FOUND);
    if (rows[0].status === 'reunited') return badRequest(res, 'This post is already marked as reunited');
    await pool.query(
      `UPDATE lost_found_posts SET status = 'reunited', reunited_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [id],
    );
    return res.status(200).json({ code: 200, msg: 'Marked as reunited', data: await loadDetail(id, req.userId) });
  } catch (err) {
    return serverError(res, 'markReunited', err);
  }
}

module.exports = {
  EXPIRY_DAYS,
  browsePosts,
  myPosts,
  getPost,
  createPost,
  updatePost,
  deletePost,
  markReunited,
};
