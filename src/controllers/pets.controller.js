// Handlers for the /pets routes : the signed in user's pets and their vaccinations.

const crypto = require('crypto');
const os = require('os');
const pool = require('../config/db');
const { isPetPhotoPath, isFullUrl, deleteUploadedPhotos } = require('../utils/uploads');

const SPECIES = ['dog', 'cat', 'rabbit', 'hamster', 'other'];
const GENDERS = ['male', 'female', 'unknown'];

// to_char keeps dates as 'YYYY-MM-DD' , a JS Date would shift them by the server timezone
const PET_SELECT = `SELECT id, name, species, breed, gender, to_char(dob, 'YYYY-MM-DD') AS dob,
                           weight_kg, photo_url, qr_id, lost, lost_message, qr_show_contact
                      FROM pets`;

const VACCINATION_SELECT = `SELECT v.id, v.pet_id, v.vaccine, to_char(v.date_given, 'YYYY-MM-DD') AS date_given,
                                   to_char(v.next_due, 'YYYY-MM-DD') AS next_due, v.notes, v.reminder_id,
                                   (r.id IS NOT NULL AND r.deleted_at IS NULL) AS has_reminder
                              FROM vaccinations v
                              LEFT JOIN reminders r ON r.id = v.reminder_id`;

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '10.0.2.2', '[::1]'];

// this computer's wifi address , exp : 192.168.1.20 (null when offline)
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return null;
}

// where the QR tag points to : PUBLIC_BASE_URL (the deployed / tunnelled server)
// or the address the app used to reach this server (fine on the same wifi)
// the simulator / emulator reach it as 127.0.0.1 / 10.0.2.2 , which a finder's phone can't open ,
// so those become this computer's wifi address
function publicBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const [host, port] = req.get('host').split(/:(?=\d+$)/);
  const lan = LOCAL_HOSTS.includes(host) ? lanAddress() : null;
  return `${req.protocol}://${lan || host}${port ? `:${port}` : ''}`;
}

// convert a database row into the pet object sent back to the client
function toPet(row, req) {
  return {
    id: Number(row.id),
    name: row.name,
    species: row.species,
    breed: row.breed,
    gender: row.gender,
    dob: row.dob,
    // NUMERIC comes back as a string from pg
    weight_kg: row.weight_kg === null ? null : Number(row.weight_kg),
    photo_url: row.photo_url,
    qr_id: row.qr_id,
    qr_url: `${publicBaseUrl(req)}/public/pets/${row.qr_id}`,
    lost: row.lost,
    lost_message: row.lost_message,
    qr_show_contact: row.qr_show_contact,
  };
}

function toVaccination(row) {
  return {
    id: Number(row.id),
    pet_id: Number(row.pet_id),
    vaccine: row.vaccine,
    date_given: row.date_given,
    next_due: row.next_due,
    notes: row.notes,
    // a reminder for next_due is still active (the user may have deleted it on the reminders page)
    has_reminder: row.has_reminder,
  };
}

function badRequest(res, msg) {
  return res.status(400).json({ code: 400, msg, data: null });
}

function notFound(res, msg = 'Pet not found') {
  return res.status(404).json({ code: 404, msg, data: null });
}

function serverError(res, name, err) {
  console.error(`${name} failed:`, err);
  return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
}

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// 'YYYY-MM-DD' that is a real day , returns null when invalid
function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

// optional text : '' / null -> null , too long -> error
function optionalText(value, max) {
  if (value === undefined || value === null) return { value: null };
  if (typeof value !== 'string') return { error: true };
  const text = value.trim();
  if (text.length > max) return { error: true };
  return { value: text === '' ? null : text };
}

// checks the pet body , partial = PUT (only the fields sent)
// returns { changes } (column -> value) or { error }
function parsePetBody(body, partial) {
  const changes = {};
  const has = (field) => body[field] !== undefined;

  if (!partial || has('name')) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 1 || name.length > 100) return { error: 'Name must be 1 - 100 characters' };
    changes.name = name;
  }
  if (!partial || has('species')) {
    if (!SPECIES.includes(body.species)) return { error: 'Please choose a species' };
    changes.species = body.species;
  }
  if (has('breed')) {
    const breed = optionalText(body.breed, 100);
    if (breed.error) return { error: 'Breed must be at most 100 characters' };
    changes.breed = breed.value;
  }
  if (has('gender')) {
    if (!GENDERS.includes(body.gender)) return { error: 'Invalid gender' };
    changes.gender = body.gender;
  }
  // birthday and weight are required
  if (!partial || has('dob')) {
    if (body.dob === undefined || body.dob === null || body.dob === '') return { error: 'Please pick a birthday' };
    const dob = parseDate(body.dob);
    // a day ahead allows for timezones
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10);
    if (!dob || dob > tomorrow) return { error: 'Invalid birthday' };
    changes.dob = dob;
  }
  if (!partial || has('weight_kg')) {
    if (body.weight_kg === undefined || body.weight_kg === null || body.weight_kg === '') {
      return { error: 'Please enter the weight' };
    }
    const weight = Number(body.weight_kg);
    if (!Number.isFinite(weight) || weight <= 0 || weight > 500) return { error: 'Weight must be 0 - 500 kg' };
    changes.weight_kg = Math.round(weight * 100) / 100;
  }
  if (has('photo_url')) {
    // a path from POST /uploads/pet-photo , or a full url (older photos)
    const url = body.photo_url || null;
    if (url !== null && !isPetPhotoPath(url) && !isFullUrl(url)) return { error: 'Invalid photo' };
    changes.photo_url = url;
  }
  if (has('lost')) {
    if (typeof body.lost !== 'boolean') return { error: 'Invalid lost mode' };
    changes.lost = body.lost;
  }
  if (has('lost_message')) {
    const message = optionalText(body.lost_message, 300);
    if (message.error) return { error: 'Message must be at most 300 characters' };
    changes.lost_message = message.value;
  }
  if (has('qr_show_contact')) {
    if (typeof body.qr_show_contact !== 'boolean') return { error: 'Invalid contact setting' };
    changes.qr_show_contact = body.qr_show_contact;
  }
  return { changes };
}

async function loadPet(userId, petId) {
  const { rows } = await pool.query(`${PET_SELECT} WHERE id = $1 AND user_id = $2`, [petId, userId]);
  return rows[0] || null;
}

// GET /pets : every pet of the signed in user, oldest first (same order as the pet switcher)
async function listPets(req, res) {
  try {
    const { rows } = await pool.query(`${PET_SELECT} WHERE user_id = $1 ORDER BY created_at, id`, [
      req.userId,
    ]);
    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map((row) => toPet(row, req)) });
  } catch (err) {
    return serverError(res, 'listPets', err);
  }
}

// GET /pets/:id
async function getPet(req, res) {
  const petId = parseId(req.params.id);
  if (!petId) return notFound(res);
  try {
    const pet = await loadPet(req.userId, petId);
    if (!pet) return notFound(res);
    return res.status(200).json({ code: 200, msg: 'OK', data: toPet(pet, req) });
  } catch (err) {
    return serverError(res, 'getPet', err);
  }
}

// POST /pets : name + species are required , the QR id is made here
async function createPet(req, res) {
  const parsed = parsePetBody(req.body || {}, false);
  if (parsed.error) return badRequest(res, parsed.error);

  // 12 url-safe characters (72 bits) , can't be guessed from the pet id
  const changes = { ...parsed.changes, user_id: req.userId, qr_id: crypto.randomBytes(9).toString('base64url') };
  const columns = Object.keys(changes);
  try {
    const { rows } = await pool.query(
      `INSERT INTO pets (${columns.join(', ')})
       VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})
       RETURNING id`,
      columns.map((column) => changes[column]),
    );
    const pet = await loadPet(req.userId, rows[0].id);
    return res.status(201).json({ code: 201, msg: 'Pet added', data: toPet(pet, req) });
  } catch (err) {
    return serverError(res, 'createPet', err);
  }
}

// PUT /pets/:id : only the fields sent (the QR page switches send lost / lost_message / qr_show_contact)
async function updatePet(req, res) {
  const petId = parseId(req.params.id);
  if (!petId) return notFound(res);
  const parsed = parsePetBody(req.body || {}, true);
  if (parsed.error) return badRequest(res, parsed.error);
  const columns = Object.keys(parsed.changes);
  if (columns.length === 0) return badRequest(res, 'Nothing to update');

  try {
    const old = await loadPet(req.userId, petId);
    if (!old) return notFound(res);
    const setSql = columns.map((column, i) => `${column} = $${i + 1}`).join(', ');
    const { rowCount } = await pool.query(
      `UPDATE pets SET ${setSql}, updated_at = NOW()
        WHERE id = $${columns.length + 1} AND user_id = $${columns.length + 2}`,
      [...columns.map((column) => parsed.changes[column]), petId, req.userId],
    );
    if (rowCount === 0) return notFound(res);
    // the old photo file is not used any more
    if ('photo_url' in parsed.changes && old.photo_url && old.photo_url !== parsed.changes.photo_url) {
      deleteUploadedPhotos([old.photo_url]);
    }
    const pet = await loadPet(req.userId, petId);
    return res.status(200).json({ code: 200, msg: 'Pet updated', data: toPet(pet, req) });
  } catch (err) {
    return serverError(res, 'updatePet', err);
  }
}

// DELETE /pets/:id : the pet , its reminders and vaccinations (ON DELETE CASCADE)
// and its photo file , the QR page then says "not found"
async function deletePet(req, res) {
  const petId = parseId(req.params.id);
  if (!petId) return notFound(res);
  try {
    const { rows } = await pool.query('DELETE FROM pets WHERE id = $1 AND user_id = $2 RETURNING photo_url', [
      petId,
      req.userId,
    ]);
    if (rows.length === 0) return notFound(res);
    if (rows[0].photo_url) deleteUploadedPhotos([rows[0].photo_url]);
    return res.status(200).json({ code: 200, msg: 'Pet deleted', data: null });
  } catch (err) {
    return serverError(res, 'deletePet', err);
  }
}

// ---------------------------------------------------------------------------
// vaccinations
// ---------------------------------------------------------------------------

// checks the vaccination body , returns { values } or { error }
// (a reminder for next_due is made by the app as a normal reminder , POST /reminders)
function parseVaccinationBody(body) {
  const vaccine = typeof body.vaccine === 'string' ? body.vaccine.trim() : '';
  if (vaccine.length < 1 || vaccine.length > 100) return { error: 'Vaccine must be 1 - 100 characters' };

  const dateGiven = parseDate(body.date_given);
  if (!dateGiven) return { error: 'Invalid date given' };

  let nextDue = null;
  if (body.next_due !== undefined && body.next_due !== null && body.next_due !== '') {
    nextDue = parseDate(body.next_due);
    if (!nextDue) return { error: 'Invalid next due date' };
    if (nextDue <= dateGiven) return { error: 'The next due date must be after the date given' };
  }

  const notes = optionalText(body.notes, 1000);
  if (notes.error) return { error: 'Notes must be at most 1000 characters' };

  return { values: { vaccine, dateGiven, nextDue, notes: notes.value } };
}

// GET /pets/:id/vaccinations : newest first
async function listVaccinations(req, res) {
  const petId = parseId(req.params.id);
  if (!petId) return notFound(res);
  try {
    if (!(await loadPet(req.userId, petId))) return notFound(res);
    const { rows } = await pool.query(
      `${VACCINATION_SELECT} WHERE v.pet_id = $1 ORDER BY v.date_given DESC, v.id DESC`,
      [petId],
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map(toVaccination) });
  } catch (err) {
    return serverError(res, 'listVaccinations', err);
  }
}

// POST /pets/:id/vaccinations and PUT /pets/:id/vaccinations/:vid
async function saveVaccination(req, res) {
  const petId = parseId(req.params.id);
  const editing = req.params.vid !== undefined;
  const vaccinationId = editing ? parseId(req.params.vid) : null;
  if (!petId || (editing && !vaccinationId)) return notFound(res, 'Vaccination not found');

  const parsed = parseVaccinationBody(req.body || {});
  if (parsed.error) return badRequest(res, parsed.error);
  const v = parsed.values;

  try {
    if (!(await loadPet(req.userId, petId))) return notFound(res);
    const values = [v.vaccine, v.dateGiven, v.nextDue, v.notes];
    let id = vaccinationId;
    if (editing) {
      const { rowCount } = await pool.query(
        `UPDATE vaccinations SET vaccine = $1, date_given = $2, next_due = $3, notes = $4, updated_at = NOW()
          WHERE id = $5 AND pet_id = $6`,
        [...values, vaccinationId, petId],
      );
      if (rowCount === 0) return notFound(res, 'Vaccination not found');
    } else {
      const { rows } = await pool.query(
        `INSERT INTO vaccinations (pet_id, vaccine, date_given, next_due, notes)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [petId, ...values],
      );
      id = rows[0].id;
    }

    const { rows } = await pool.query(`${VACCINATION_SELECT} WHERE v.id = $1`, [id]);
    const status = editing ? 200 : 201;
    const msg = editing ? 'Vaccination updated' : 'Vaccination added';
    return res.status(status).json({ code: status, msg, data: toVaccination(rows[0]) });
  } catch (err) {
    return serverError(res, 'saveVaccination', err);
  }
}

// DELETE /pets/:id/vaccinations/:vid : reminders made for it stay (they are normal reminders)
async function deleteVaccination(req, res) {
  const petId = parseId(req.params.id);
  const vaccinationId = parseId(req.params.vid);
  if (!petId || !vaccinationId) return notFound(res, 'Vaccination not found');

  try {
    if (!(await loadPet(req.userId, petId))) return notFound(res);
    const { rowCount } = await pool.query('DELETE FROM vaccinations WHERE id = $1 AND pet_id = $2', [
      vaccinationId,
      petId,
    ]);
    if (rowCount === 0) return notFound(res, 'Vaccination not found');
    return res.status(200).json({ code: 200, msg: 'Vaccination deleted', data: null });
  } catch (err) {
    return serverError(res, 'deleteVaccination', err);
  }
}

module.exports = {
  listPets,
  getPet,
  createPet,
  updatePet,
  deletePet,
  listVaccinations,
  saveVaccination,
  deleteVaccination,
};
