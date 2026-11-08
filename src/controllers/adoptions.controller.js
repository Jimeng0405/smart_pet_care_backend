// Handlers for the /adoptions routes (Community > Stray Adoption).
//
// - anyone posts an animal that needs a home : photos , name , estimated age , gender ,
//   health (vaccinated / neutered) , temperament , care needs , location (map pin + area name)
// - everyone browses available animals , filtered by species , age , gender and distance
// - "Apply to adopt" records an application here (POST /adoptions/:id/apply) and the app opens a
//   Firestore chat with the poster , the rest of the talk happens in the chat
// - the poster picks the adopter among the applicants -> Adopted (others declined)

const pool = require('../config/db');
const { deleteUploadedPhotos } = require('../utils/uploads');
const { sendToUser } = require('../utils/push');
const { notifyUser } = require('../utils/notify');
const { badRequest, notFound, forbidden, serverError, parseId } = require('../utils/request');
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

const GENDERS = ['male', 'female', 'unknown'];
// ?age= groups , in months [from , to)
const AGE_GROUPS = {
  baby: [0, 12],
  young: [12, 36],
  adult: [36, 96],
  senior: [96, 10000],
};
const TEMPERAMENTS = [
  'friendly',
  'playful',
  'calm',
  'shy',
  'energetic',
  'independent',
  'affectionate',
  'good_with_kids',
  'good_with_dogs',
  'good_with_cats',
  'house_trained',
];
const MAX_AGE_MONTHS = 360;

const NOT_FOUND = 'Animal not found';

// the columns every card needs
const CARD_COLUMNS = `
  a.id, a.user_id, a.name, a.species, a.breed, a.gender, a.age_months,
  a.vaccinated, a.neutered, a.area, a.lat, a.lng, a.status, a.created_at,
  (SELECT i.url FROM adoption_images i WHERE i.animal_id = a.id ORDER BY i.sort_order, i.id LIMIT 1) AS cover_url,
  (SELECT COUNT(*) FROM adoption_applications ap WHERE ap.animal_id = a.id) AS application_count`;

function toCard(row, userId) {
  return {
    id: Number(row.id),
    name: row.name,
    species: row.species,
    breed: row.breed,
    gender: row.gender,
    age_months: Number(row.age_months),
    vaccinated: row.vaccinated,
    neutered: row.neutered,
    area: row.area,
    lat: row.lat,
    lng: row.lng,
    status: row.status,
    cover_url: row.cover_url,
    distance_km: roundKm(row.distance_km),
    is_mine: String(row.user_id) === String(userId),
    // only the poster needs it , but it is not secret
    application_count: Number(row.application_count || 0),
    created_at: row.created_at,
  };
}

// GET /adoptions?species=&gender=&age=baby|young|adult|senior&lat=&lng=&within_km=&sort=&page=&limit=
// available animals only , { items , has_more }
async function browseAnimals(req, res) {
  const { species, gender, age } = req.query;
  const near = parseNearQuery(req.query);
  if (near.error) return badRequest(res, near.error);
  if (species && !SPECIES.includes(species)) return badRequest(res, 'Invalid species');
  if (gender && !GENDERS.includes(gender)) return badRequest(res, 'Invalid gender');
  if (age && !AGE_GROUPS[age]) return badRequest(res, 'Invalid age');
  const { page, limit } = parsePaging(req.query);

  const params = [];
  const where = ["a.status = 'available'"];
  let distanceColumn = 'NULL::float AS distance_km';
  let order = 'a.created_at DESC, a.id DESC';

  if (near.lat !== null) {
    params.push(near.lat, near.lng);
    const distance = distanceSql('a.lat', 'a.lng', params.length - 1, params.length);
    distanceColumn = `${distance} AS distance_km`;
    if (near.withinKm !== null) {
      params.push(near.withinKm);
      where.push(`${distance} <= $${params.length}`);
    }
    if (req.query.sort === 'nearest') order = 'distance_km ASC, a.id DESC';
  }
  if (species) {
    params.push(species);
    where.push(`a.species = $${params.length}`);
  }
  if (gender) {
    params.push(gender);
    where.push(`a.gender = $${params.length}`);
  }
  if (age) {
    params.push(AGE_GROUPS[age][0], AGE_GROUPS[age][1]);
    where.push(`a.age_months >= $${params.length - 1} AND a.age_months < $${params.length}`);
  }
  params.push(limit + 1, (page - 1) * limit);

  try {
    const { rows } = await pool.query(
      `SELECT ${CARD_COLUMNS}, ${distanceColumn}
         FROM adoption_animals a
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
    return serverError(res, 'browseAnimals', err);
  }
}

// GET /adoptions/mine -> animals I posted (available + adopted) , newest first
async function myAnimals(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT ${CARD_COLUMNS}, NULL::float AS distance_km
         FROM adoption_animals a
        WHERE a.user_id = $1
        ORDER BY a.created_at DESC, a.id DESC`,
      [req.userId],
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map((r) => toCard(r, req.userId)) });
  } catch (err) {
    return serverError(res, 'myAnimals', err);
  }
}

// one animal with everything the detail page needs , null when it does not exist
async function loadDetail(animalId, userId) {
  const { rows } = await pool.query(
    `SELECT a.*,
            poster.firebase_uid AS poster_uid, poster.name AS poster_name, poster.avatar AS poster_avatar,
            adopter.firebase_uid AS adopted_by_uid,
            (SELECT COUNT(*) FROM adoption_applications ap WHERE ap.animal_id = a.id) AS application_count,
            (SELECT ap.status FROM adoption_applications ap WHERE ap.animal_id = a.id AND ap.user_id = $2)
              AS my_application,
            (SELECT COALESCE(json_agg(i.url ORDER BY i.sort_order, i.id), '[]'::json)
               FROM adoption_images i WHERE i.animal_id = a.id) AS photos
       FROM adoption_animals a
       JOIN users poster ON poster.id = a.user_id
       LEFT JOIN users adopter ON adopter.id = a.adopted_by
      WHERE a.id = $1`,
    [animalId, userId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    ...toCard({ ...row, cover_url: row.photos[0] || null, distance_km: null }, userId),
    health_notes: row.health_notes,
    temperament: row.temperament || [],
    care_needs: row.care_needs,
    photos: row.photos,
    // null = not applied , pending / approved / declined
    my_application: row.my_application,
    adopted_by_uid: row.adopted_by_uid,
    adopted_at: row.adopted_at,
    poster: { uid: row.poster_uid, name: row.poster_name || FALLBACK_NAME, avatar: row.poster_avatar },
    updated_at: row.updated_at,
  };
}

// GET /adoptions/:id
async function getAnimal(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  try {
    const detail = await loadDetail(id, req.userId);
    if (!detail) return notFound(res, NOT_FOUND);
    return res.status(200).json({ code: 200, msg: 'OK', data: detail });
  } catch (err) {
    return serverError(res, 'getAnimal', err);
  }
}

// checks the body of POST / PUT , returns { error } or { value }
function validateAnimal(body) {
  const name = text(body, 'name', 'name', 60, { required: true });
  if (name.error) return name;
  if (!SPECIES.includes(body.species)) return { error: 'Please choose the species' };
  const breed = text(body, 'breed', 'breed', 80);
  if (breed.error) return breed;
  const gender = body.gender || 'unknown';
  if (!GENDERS.includes(gender)) return { error: 'Please choose the gender' };
  const ageMonths = Number(body.age_months);
  if (body.age_months == null || !Number.isInteger(ageMonths) || ageMonths < 0 || ageMonths > MAX_AGE_MONTHS) {
    return { error: 'Please enter the estimated age' };
  }
  const health = text(body, 'health_notes', 'health info', 1000);
  if (health.error) return health;
  const care = text(body, 'care_needs', 'care needs', 1000);
  if (care.error) return care;
  const area = text(body, 'area', 'area', 150);
  if (area.error) return area;

  const temperament = Array.isArray(body.temperament) ? [...new Set(body.temperament)] : [];
  if (temperament.some((t) => !TEMPERAMENTS.includes(t))) return { error: 'Invalid temperament' };

  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (body.lat == null || body.lng == null || !validLatLng(lat, lng)) {
    return { error: 'Please drop a pin for the location' };
  }

  const photoError = checkPhotos(body.photos);
  if (photoError) return { error: photoError };

  return {
    value: {
      name: name.value,
      species: body.species,
      breed: breed.value,
      gender,
      age_months: ageMonths,
      vaccinated: body.vaccinated === true,
      neutered: body.neutered === true,
      health_notes: health.value,
      temperament,
      care_needs: care.value,
      lat,
      lng,
      // optional , but the column is NOT NULL -> no area = empty text
      area: area.value ?? '',
      photos: body.photos,
    },
  };
}

// POST /adoptions { name , species , breed? , gender , age_months , vaccinated , neutered ,
//                   health_notes? , temperament: [] , care_needs? , lat , lng , area? , photos: [paths] }
async function createAnimal(req, res) {
  const { error, value: v } = validateAnimal(req.body || {});
  if (error) return badRequest(res, error);
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO adoption_animals
         (user_id, name, species, breed, gender, age_months, vaccinated, neutered,
          health_notes, temperament, care_needs, lat, lng, area)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
      [
        req.userId, v.name, v.species, v.breed, v.gender, v.age_months, v.vaccinated, v.neutered,
        v.health_notes, v.temperament, v.care_needs, v.lat, v.lng, v.area,
      ],
    );
    const id = Number(rows[0].id);
    await insertImages(client, 'adoption_images', 'animal_id', id, v.photos);
    await client.query('COMMIT');
    client.release();
    client = null;
    return res.status(201).json({ code: 201, msg: 'Listing created', data: await loadDetail(id, req.userId) });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    return serverError(res, 'createAnimal', err);
  }
}

// PUT /adoptions/:id , same body as POST , photos = the full new list in order
async function updateAnimal(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  const { error, value: v } = validateAnimal(req.body || {});
  if (error) return badRequest(res, error);
  let client;
  try {
    const { rows: current } = await pool.query('SELECT user_id, status FROM adoption_animals WHERE id = $1', [id]);
    if (current.length === 0 || String(current[0].user_id) !== String(req.userId)) return notFound(res, NOT_FOUND);
    if (current[0].status === 'adopted') return badRequest(res, 'An adopted listing can no longer be edited');
    client = await pool.connect();
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      `UPDATE adoption_animals
          SET name = $3, species = $4, breed = $5, gender = $6, age_months = $7, vaccinated = $8,
              neutered = $9, health_notes = $10, temperament = $11, care_needs = $12,
              lat = $13, lng = $14, area = $15, updated_at = NOW()
        WHERE id = $1 AND user_id = $2`,
      [
        id, req.userId, v.name, v.species, v.breed, v.gender, v.age_months, v.vaccinated,
        v.neutered, v.health_notes, v.temperament, v.care_needs, v.lat, v.lng, v.area,
      ],
    );
    if (rowCount === 0) {
      await client.query('ROLLBACK');
      client.release();
      client = null;
      return notFound(res, NOT_FOUND);
    }
    const { rows: oldPhotos } = await client.query('SELECT url FROM adoption_images WHERE animal_id = $1', [id]);
    await client.query('DELETE FROM adoption_images WHERE animal_id = $1', [id]);
    await insertImages(client, 'adoption_images', 'animal_id', id, v.photos);
    await client.query('COMMIT');
    client.release();
    client = null;

    deleteUploadedPhotos(oldPhotos.map((p) => p.url).filter((url) => !v.photos.includes(url)));
    return res.status(200).json({ code: 200, msg: 'Listing updated', data: await loadDetail(id, req.userId) });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    return serverError(res, 'updateAnimal', err);
  }
}

// DELETE /adoptions/:id -> hard delete , photos and applications too
async function deleteAnimal(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  try {
    const { rows: photos } = await pool.query(
      `SELECT i.url FROM adoption_images i JOIN adoption_animals a ON a.id = i.animal_id
        WHERE a.id = $1 AND a.user_id = $2`,
      [id, req.userId],
    );
    const { rowCount } = await pool.query('DELETE FROM adoption_animals WHERE id = $1 AND user_id = $2', [
      id,
      req.userId,
    ]);
    if (rowCount === 0) return notFound(res, NOT_FOUND);
    deleteUploadedPhotos(photos.map((p) => p.url));
    return res.status(200).json({ code: 200, msg: 'Listing deleted', data: null });
  } catch (err) {
    return serverError(res, 'deleteAnimal', err);
  }
}

// POST /adoptions/:id/apply -> records my application (applying twice is fine) ,
// the app then opens the chat with the poster. The poster gets a push the first time.
async function applyToAdopt(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  try {
    const { rows } = await pool.query(
      `SELECT a.user_id, a.name, a.status, poster.firebase_uid AS poster_uid,
              (SELECT i.url FROM adoption_images i WHERE i.animal_id = a.id ORDER BY i.sort_order, i.id LIMIT 1) AS photo
         FROM adoption_animals a JOIN users poster ON poster.id = a.user_id
        WHERE a.id = $1`,
      [id],
    );
    if (rows.length === 0) return notFound(res, NOT_FOUND);
    const animal = rows[0];
    if (String(animal.user_id) === String(req.userId)) return badRequest(res, 'This is your own listing');
    if (animal.status !== 'available') return badRequest(res, `${animal.name} has already been adopted`);

    const { rowCount } = await pool.query(
      `INSERT INTO adoption_applications (animal_id, user_id) VALUES ($1, $2)
       ON CONFLICT (animal_id, user_id) DO NOTHING`,
      [id, req.userId],
    );
    if (rowCount > 0) {
      const { rows: me } = await pool.query('SELECT firebase_uid, name, avatar FROM users WHERE id = $1', [
        req.userId,
      ]);
      const name = me[0]?.name || FALLBACK_NAME;
      const body = `${name} would like to adopt ${animal.name}`;
      // not awaited , a failed push / notification never fails the application
      sendToUser(animal.user_id, {
        title: 'New adoption application',
        body,
        data: { type: 'adoption_application', animal_id: id },
      });
      notifyUser(animal.poster_uid, {
        type: 'adoption_application',
        title: 'New adoption application',
        body,
        animal_id: id,
        photo: animal.photo,
        actor_uid: me[0]?.firebase_uid || null,
        actor_name: name,
        actor_avatar: me[0]?.avatar || null,
      });
    }
    return res
      .status(rowCount > 0 ? 201 : 200)
      .json({ code: rowCount > 0 ? 201 : 200, msg: 'Application sent', data: await loadDetail(id, req.userId) });
  } catch (err) {
    return serverError(res, 'applyToAdopt', err);
  }
}

// GET /adoptions/:id/applications -> the poster's list of applicants , newest first
async function listApplications(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  try {
    const { rows: owner } = await pool.query('SELECT user_id FROM adoption_animals WHERE id = $1', [id]);
    if (owner.length === 0) return notFound(res, NOT_FOUND);
    if (String(owner[0].user_id) !== String(req.userId)) {
      return forbidden(res, 'Only the poster can see the applications');
    }
    const { rows } = await pool.query(
      `SELECT ap.id, ap.status, ap.created_at, u.firebase_uid AS uid, u.name, u.avatar
         FROM adoption_applications ap
         JOIN users u ON u.id = ap.user_id
        WHERE ap.animal_id = $1
        ORDER BY ap.created_at DESC`,
      [id],
    );
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: rows.map((r) => ({
        id: Number(r.id),
        status: r.status,
        created_at: r.created_at,
        applicant: { uid: r.uid, name: r.name || FALLBACK_NAME, avatar: r.avatar },
      })),
    });
  } catch (err) {
    return serverError(res, 'listApplications', err);
  }
}

// POST /adoptions/:id/adopted { adopter_uid? } -> adopter_uid = one of the applicants ,
// none = adopted by someone outside the app. Every other application is declined.
async function markAdopted(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, NOT_FOUND);
  const adopterUid = req.body?.adopter_uid || null;
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT user_id, status FROM adoption_animals WHERE id = $1 FOR UPDATE', [
      id,
    ]);
    const fail = async (send) => {
      await client.query('ROLLBACK');
      return send();
    };
    if (rows.length === 0 || String(rows[0].user_id) !== String(req.userId)) {
      return await fail(() => notFound(res, NOT_FOUND));
    }
    if (rows[0].status === 'adopted') {
      return await fail(() => badRequest(res, 'This animal is already marked as adopted'));
    }

    let adopterId = null;
    let adopterNotified = null;
    if (adopterUid) {
      const { rows: app } = await client.query(
        `SELECT ap.user_id FROM adoption_applications ap JOIN users u ON u.id = ap.user_id
          WHERE ap.animal_id = $1 AND u.firebase_uid = $2`,
        [id, adopterUid],
      );
      if (app.length === 0) return await fail(() => badRequest(res, 'This person has not applied'));
      adopterId = app[0].user_id;
      adopterNotified = adopterUid;
    }

    await client.query(
      `UPDATE adoption_animals SET status = 'adopted', adopted_by = $2, adopted_at = NOW(), updated_at = NOW()
        WHERE id = $1`,
      [id, adopterId],
    );
    await client.query(
      `UPDATE adoption_applications
          SET status = CASE WHEN user_id = $2 THEN 'approved' ELSE 'declined' END, updated_at = NOW()
        WHERE animal_id = $1`,
      [id, adopterId],
    );
    await client.query('COMMIT');
    client.release();
    client = null;
    const detail = await loadDetail(id, req.userId);
    if (adopterNotified) {
      const body = `${detail.poster.name} approved you to adopt ${detail.name}!`;
      sendToUser(adopterId, {
        title: 'Adoption approved 🎉',
        body,
        data: { type: 'adoption_approved', animal_id: id },
      });
      notifyUser(adopterNotified, {
        type: 'adoption_approved',
        title: 'Adoption approved 🎉',
        body,
        animal_id: id,
        photo: detail.photos[0] || null,
        actor_uid: detail.poster.uid,
        actor_name: detail.poster.name,
        actor_avatar: detail.poster.avatar,
      });
    }
    return res.status(200).json({ code: 200, msg: 'Marked as adopted', data: detail });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    return serverError(res, 'markAdopted', err);
  } finally {
    if (client) client.release();
  }
}

module.exports = {
  browseAnimals,
  myAnimals,
  getAnimal,
  createAnimal,
  updateAnimal,
  deleteAnimal,
  applyToAdopt,
  listApplications,
  markAdopted,
};
