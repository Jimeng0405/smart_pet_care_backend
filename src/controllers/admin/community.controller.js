// Admin website : community moderation (A8)
//   lost & found posts and adoption animals : view , edit , hide , delete (+ single photos)
//   adoption applications : read only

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

const SPECIES = ['dog', 'cat', 'rabbit', 'hamster', 'other'];

// one config per kind , so both share the same handlers
const KINDS = {
  posts: {
    table: 'lost_found_posts',
    alias: 'p',
    images: 'post_images',
    fk: 'post_id',
    statuses: ['active', 'reunited'],
    search: ['p.pet_name', 'p.breed', 'p.colour', 'p.last_seen_place'],
    fields: `p.id, p.user_id, p.type, p.pet_name, p.species, p.breed, p.colour, p.special_features,
      p.last_seen_lat AS lat, p.last_seen_lng AS lng, p.last_seen_place, p.last_seen_at, p.status, p.reunited_at,
      p.hidden, p.created_at, p.updated_at`,
    // field -> { max , min }
    texts: {
      pet_name: { max: 60 },
      breed: { max: 80 },
      colour: { max: 80, min: 1 },
      special_features: { max: 1000 },
      last_seen_place: { max: 150 },
    },
    notFound: 'Post not found',
  },
  adoptions: {
    table: 'adoption_animals',
    alias: 'a',
    images: 'adoption_images',
    fk: 'animal_id',
    statuses: ['available', 'adopted'],
    search: ['a.name', 'a.breed', 'a.area'],
    fields: `a.id, a.user_id, a.name, a.species, a.breed, a.gender, a.age_months, a.vaccinated, a.neutered,
      a.health_notes, a.temperament, a.care_needs, a.lat, a.lng, a.area, a.status, a.adopted_by, a.adopted_at,
      a.hidden, a.created_at, a.updated_at,
      (SELECT COUNT(*)::int FROM adoption_applications ap WHERE ap.animal_id = a.id) AS application_count`,
    texts: {
      name: { max: 60, min: 1 },
      breed: { max: 80 },
      health_notes: { max: 1000 },
      care_needs: { max: 1000 },
      area: { max: 150, min: 1 },
    },
    notFound: 'Animal not found',
  },
};

function list(kind) {
  const k = KINDS[kind];
  return async (req, res) => {
    const { q, species, status, hidden } = req.query;
    const w = where();
    if (q) w.add(`(${[...k.search, 'u.name'].map((c) => `${c} ILIKE ?`).join(' OR ')})`, ...Array(k.search.length + 1).fill(likeParam(q)));
    if (species) {
      if (!SPECIES.includes(species)) return badRequest(res, 'Invalid species');
      w.add(`${k.alias}.species = ?`, species);
    }
    if (status) {
      if (!k.statuses.includes(status)) return badRequest(res, 'Invalid status');
      w.add(`${k.alias}.status = ?`, status);
    }
    if (hidden === 'true' || hidden === 'false') w.add(`${k.alias}.hidden = ?`, hidden === 'true');
    const { page, pageSize, limit, offset } = paging(req.query);
    const from = `FROM ${k.table} ${k.alias} JOIN users u ON u.id = ${k.alias}.user_id`;
    try {
      const count = await pool.query(`SELECT COUNT(*)::int AS total ${from} ${w.sql()}`, w.params);
      const l = w.push(limit);
      const o = w.push(offset);
      const { rows } = await pool.query(
        `SELECT ${k.fields}, u.name AS owner_name, u.email AS owner_email,
                (SELECT i.url FROM ${k.images} i WHERE i.${k.fk} = ${k.alias}.id ORDER BY i.sort_order, i.id LIMIT 1) AS cover_url
           ${from} ${w.sql()} ORDER BY ${k.alias}.created_at DESC LIMIT ${l} OFFSET ${o}`,
        w.params,
      );
      return ok(res, { items: rows, total: count.rows[0].total, page, page_size: pageSize });
    } catch (err) {
      return serverError(res, `admin list ${kind}`, err);
    }
  };
}

async function loadOne(k, id) {
  const { rows } = await pool.query(
    `SELECT ${k.fields}, u.name AS owner_name, u.email AS owner_email,
            (SELECT COALESCE(json_agg(json_build_object('id', i.id, 'url', i.url) ORDER BY i.sort_order, i.id), '[]')
               FROM ${k.images} i WHERE i.${k.fk} = ${k.alias}.id) AS photos
       FROM ${k.table} ${k.alias} JOIN users u ON u.id = ${k.alias}.user_id WHERE ${k.alias}.id = $1`,
    [id],
  );
  return rows[0] || null;
}

function get(kind) {
  const k = KINDS[kind];
  return async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return notFound(res, k.notFound);
    try {
      const row = await loadOne(k, id);
      if (!row) return notFound(res, k.notFound);
      if (kind === 'adoptions') {
        const { rows } = await pool.query(
          `SELECT ap.id, ap.status, ap.created_at, ap.updated_at, u.id AS user_id, u.name AS user_name, u.email AS user_email
             FROM adoption_applications ap JOIN users u ON u.id = ap.user_id
            WHERE ap.animal_id = $1 ORDER BY ap.created_at DESC`,
          [id],
        );
        row.applications = rows;
      }
      return ok(res, row);
    } catch (err) {
      return serverError(res, `admin get ${kind}`, err);
    }
  };
}

// PATCH : the text fields of the kind , species , status , hidden (+ a few adoption fields)
function update(kind) {
  const k = KINDS[kind];
  return async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return notFound(res, k.notFound);
    const body = req.body || {};
    const changes = {};
    for (const [field, rule] of Object.entries(k.texts)) {
      const value = text(body, field, { ...rule, label: field });
      if (value.error) return badRequest(res, value.error);
      if (!value.skip) changes[field] = value.value;
    }
    if (body.species !== undefined) {
      if (!SPECIES.includes(body.species)) return badRequest(res, 'Invalid species');
      changes.species = body.species;
    }
    if (body.status !== undefined) {
      if (!k.statuses.includes(body.status)) return badRequest(res, 'Invalid status');
      changes.status = body.status;
    }
    const flags = kind === 'adoptions' ? ['hidden', 'vaccinated', 'neutered'] : ['hidden'];
    for (const flag of flags) {
      if (body[flag] === undefined) continue;
      if (typeof body[flag] !== 'boolean') return badRequest(res, `${flag} must be true or false`);
      changes[flag] = body[flag];
    }
    if (kind === 'adoptions') {
      if (body.gender !== undefined) {
        if (!['male', 'female', 'unknown'].includes(body.gender)) return badRequest(res, 'Invalid gender');
        changes.gender = body.gender;
      }
      if (body.age_months !== undefined) {
        const age = Number(body.age_months);
        if (!Number.isInteger(age) || age < 0 || age > 360) return badRequest(res, 'Age must be 0 - 360 months');
        changes.age_months = age;
      }
    }
    if (Object.keys(changes).length === 0) return badRequest(res, 'Nothing to change');
    try {
      const row = await updateRow(pool, k.table, id, changes, 'id');
      if (!row) return notFound(res, k.notFound);
      return ok(res, await loadOne(k, id), 'Saved');
    } catch (err) {
      return serverError(res, `admin update ${kind}`, err);
    }
  };
}

// DELETE -> the row (photos rows cascade) and the photo files
function remove(kind) {
  const k = KINDS[kind];
  return async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return notFound(res, k.notFound);
    try {
      const { rows: photos } = await pool.query(`SELECT url FROM ${k.images} WHERE ${k.fk} = $1`, [id]);
      const { rowCount } = await pool.query(`DELETE FROM ${k.table} WHERE id = $1`, [id]);
      if (!rowCount) return notFound(res, k.notFound);
      deleteUploadedPhotos(photos.map((p) => p.url));
      return ok(res, null, 'Deleted');
    } catch (err) {
      return serverError(res, `admin delete ${kind}`, err);
    }
  };
}

// DELETE .../:id/photos/:photoId -> one photo
function removePhoto(kind) {
  const k = KINDS[kind];
  return async (req, res) => {
    const id = parseId(req.params.id);
    const photoId = parseId(req.params.photoId);
    if (!id || !photoId) return notFound(res, 'Photo not found');
    try {
      const { rows } = await pool.query(`DELETE FROM ${k.images} WHERE id = $1 AND ${k.fk} = $2 RETURNING url`, [
        photoId,
        id,
      ]);
      if (!rows[0]) return notFound(res, 'Photo not found');
      deleteUploadedPhotos([rows[0].url]);
      return ok(res, null, 'Photo deleted');
    } catch (err) {
      return serverError(res, `admin delete ${kind} photo`, err);
    }
  };
}

// GET /admin/adoption-applications?status=&q=&page=&page_size= (read only)
async function listApplications(req, res) {
  const { status, q } = req.query;
  const w = where();
  if (status) {
    if (!['pending', 'approved', 'declined'].includes(status)) return badRequest(res, 'Invalid status');
    w.add('ap.status = ?', status);
  }
  if (q) w.add('(a.name ILIKE ? OR u.name ILIKE ? OR u.email ILIKE ?)', likeParam(q), likeParam(q), likeParam(q));
  const { page, pageSize, limit, offset } = paging(req.query);
  const from = `FROM adoption_applications ap
    JOIN adoption_animals a ON a.id = ap.animal_id
    JOIN users u ON u.id = ap.user_id
    JOIN users poster ON poster.id = a.user_id`;
  try {
    const count = await pool.query(`SELECT COUNT(*)::int AS total ${from} ${w.sql()}`, w.params);
    const l = w.push(limit);
    const o = w.push(offset);
    const { rows } = await pool.query(
      `SELECT ap.id, ap.status, ap.created_at, ap.updated_at, a.id AS animal_id, a.name AS animal_name,
              u.id AS user_id, u.name AS user_name, u.email AS user_email, poster.id AS poster_id, poster.name AS poster_name
         ${from} ${w.sql()} ORDER BY ap.created_at DESC LIMIT ${l} OFFSET ${o}`,
      w.params,
    );
    return ok(res, { items: rows, total: count.rows[0].total, page, page_size: pageSize });
  } catch (err) {
    return serverError(res, 'admin listApplications', err);
  }
}

module.exports = {
  listPosts: list('posts'),
  getPost: get('posts'),
  updatePost: update('posts'),
  deletePost: remove('posts'),
  deletePostPhoto: removePhoto('posts'),
  listAdoptions: list('adoptions'),
  getAdoption: get('adoptions'),
  updateAdoption: update('adoptions'),
  deleteAdoption: remove('adoptions'),
  deleteAdoptionPhoto: removePhoto('adoptions'),
  listApplications,
};
