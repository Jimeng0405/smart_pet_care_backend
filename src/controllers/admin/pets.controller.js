// Admin website : pets and their vaccinations (A4).

const pool = require('../../config/db');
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
const GENDERS = ['male', 'female', 'unknown'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const PET_FIELDS = `p.id, p.user_id, p.name, p.species, p.breed, p.gender, to_char(p.dob, 'YYYY-MM-DD') AS dob,
  p.weight_kg, p.photo_url, p.qr_id, p.lost, p.lost_message, p.created_at, p.updated_at`;

// GET /admin/pets?q=&species=&owner=&page=&page_size=
async function listPets(req, res) {
  const { q, species, owner } = req.query;
  const w = where();
  if (q) w.add('(p.name ILIKE ? OR p.breed ILIKE ?)', likeParam(q), likeParam(q));
  if (species) {
    if (!SPECIES.includes(species)) return badRequest(res, 'Invalid species');
    w.add('p.species = ?', species);
  }
  if (owner) w.add('(u.name ILIKE ? OR u.email ILIKE ?)', likeParam(owner), likeParam(owner));
  const { page, pageSize, limit, offset } = paging(req.query);
  const from = 'FROM pets p JOIN users u ON u.id = p.user_id';
  try {
    const count = await pool.query(`SELECT COUNT(*)::int AS total ${from} ${w.sql()}`, w.params);
    const l = w.push(limit);
    const o = w.push(offset);
    const { rows } = await pool.query(
      `SELECT ${PET_FIELDS}, u.name AS owner_name, u.email AS owner_email
         ${from} ${w.sql()} ORDER BY p.created_at DESC LIMIT ${l} OFFSET ${o}`,
      w.params,
    );
    return ok(res, { items: rows, total: count.rows[0].total, page, page_size: pageSize });
  } catch (err) {
    return serverError(res, 'admin listPets', err);
  }
}

async function loadPet(id) {
  const { rows } = await pool.query(
    `SELECT ${PET_FIELDS}, u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone
       FROM pets p JOIN users u ON u.id = p.user_id WHERE p.id = $1`,
    [id],
  );
  return rows[0] || null;
}

// GET /admin/pets/:id -> profile , vaccinations , active reminders
async function getPet(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Pet not found');
  try {
    const pet = await loadPet(id);
    if (!pet) return notFound(res, 'Pet not found');
    const [vaccinations, reminders] = await Promise.all([
      pool.query(
        `SELECT id, vaccine, to_char(date_given, 'YYYY-MM-DD') AS date_given, to_char(next_due, 'YYYY-MM-DD') AS next_due,
                notes, created_at FROM vaccinations WHERE pet_id = $1 ORDER BY date_given DESC, id DESC`,
        [id],
      ),
      pool.query(
        `SELECT id, title, type, repeat, start_at, is_active FROM reminders
          WHERE pet_id = $1 AND deleted_at IS NULL ORDER BY start_at DESC LIMIT 50`,
        [id],
      ),
    ]);
    return ok(res, { pet, vaccinations: vaccinations.rows, reminders: reminders.rows });
  } catch (err) {
    return serverError(res, 'admin getPet', err);
  }
}

// PATCH /admin/pets/:id { name? , species? , breed? , gender? , dob? , weight_kg? }
async function updatePet(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Pet not found');
  const body = req.body || {};
  const changes = {};
  const name = text(body, 'name', { min: 1, max: 100, label: 'Name' });
  if (name.error) return badRequest(res, name.error);
  if (!name.skip) changes.name = name.value;
  const breed = text(body, 'breed', { max: 100, label: 'Breed' });
  if (breed.error) return badRequest(res, breed.error);
  if (!breed.skip) changes.breed = breed.value;
  if (body.species !== undefined) {
    if (!SPECIES.includes(body.species)) return badRequest(res, 'Invalid species');
    changes.species = body.species;
  }
  if (body.gender !== undefined) {
    if (!GENDERS.includes(body.gender)) return badRequest(res, 'Invalid gender');
    changes.gender = body.gender;
  }
  if (body.dob !== undefined) {
    if (body.dob !== null && body.dob !== '' && !DAY.test(body.dob)) return badRequest(res, 'Invalid date of birth');
    changes.dob = body.dob || null;
  }
  if (body.weight_kg !== undefined) {
    const weight = body.weight_kg === null || body.weight_kg === '' ? null : Number(body.weight_kg);
    if (weight !== null && !(weight > 0 && weight < 1000)) return badRequest(res, 'Invalid weight');
    changes.weight_kg = weight;
  }
  if (Object.keys(changes).length === 0) return badRequest(res, 'Nothing to change');
  try {
    const row = await updateRow(pool, 'pets', id, changes, 'id');
    if (!row) return notFound(res, 'Pet not found');
    return ok(res, await loadPet(id), 'Pet updated');
  } catch (err) {
    return serverError(res, 'admin updatePet', err);
  }
}

// DELETE /admin/pets/:id -> reminders and vaccinations go too (ON DELETE CASCADE)
async function deletePet(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'Pet not found');
  try {
    const { rowCount } = await pool.query('DELETE FROM pets WHERE id = $1', [id]);
    if (!rowCount) return notFound(res, 'Pet not found');
    return ok(res, null, 'Pet deleted');
  } catch (err) {
    return serverError(res, 'admin deletePet', err);
  }
}

function readVaccination(body) {
  const vaccine = text(body, 'vaccine', { min: 1, max: 100, required: true, label: 'Vaccine' });
  if (vaccine.error || vaccine.skip) return { error: vaccine.error || 'Vaccine is required' };
  if (!DAY.test(body.date_given || '')) return { error: 'Invalid date given' };
  const nextDue = body.next_due || null;
  if (nextDue !== null && !DAY.test(nextDue)) return { error: 'Invalid next due date' };
  if (nextDue && nextDue <= body.date_given) return { error: 'Next due must be after the date given' };
  const notes = text(body, 'notes', { max: 500, label: 'Notes' });
  if (notes.error) return { error: notes.error };
  return { value: [vaccine.value, body.date_given, nextDue, notes.skip ? null : notes.value] };
}

// POST /admin/pets/:id/vaccinations , PUT /admin/pets/:id/vaccinations/:vid
async function saveVaccination(req, res) {
  const petId = parseId(req.params.id);
  const vid = req.params.vid ? parseId(req.params.vid) : null;
  if (!petId || (req.params.vid && !vid)) return notFound(res, 'Vaccination not found');
  const v = readVaccination(req.body || {});
  if (v.error) return badRequest(res, v.error);
  try {
    const { rows: pet } = await pool.query('SELECT 1 FROM pets WHERE id = $1', [petId]);
    if (!pet[0]) return notFound(res, 'Pet not found');
    if (vid) {
      const { rowCount } = await pool.query(
        `UPDATE vaccinations SET vaccine = $1, date_given = $2, next_due = $3, notes = $4, updated_at = NOW()
          WHERE id = $5 AND pet_id = $6`,
        [...v.value, vid, petId],
      );
      if (!rowCount) return notFound(res, 'Vaccination not found');
    } else {
      await pool.query(
        'INSERT INTO vaccinations (pet_id, vaccine, date_given, next_due, notes) VALUES ($5, $1, $2, $3, $4)',
        [...v.value, petId],
      );
    }
    return ok(res, null, 'Vaccination saved');
  } catch (err) {
    return serverError(res, 'admin saveVaccination', err);
  }
}

// DELETE /admin/pets/:id/vaccinations/:vid
async function deleteVaccination(req, res) {
  const petId = parseId(req.params.id);
  const vid = parseId(req.params.vid);
  if (!petId || !vid) return notFound(res, 'Vaccination not found');
  try {
    const { rowCount } = await pool.query('DELETE FROM vaccinations WHERE id = $1 AND pet_id = $2', [vid, petId]);
    if (!rowCount) return notFound(res, 'Vaccination not found');
    return ok(res, null, 'Vaccination deleted');
  } catch (err) {
    return serverError(res, 'admin deleteVaccination', err);
  }
}

module.exports = { listPets, getPet, updatePet, deletePet, saveVaccination, deleteVaccination };
