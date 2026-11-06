// Handlers for the /bookings routes (+ GET /sitter/requests and POST /reviews).
//
// vet / hotel : not partners of the app , the owner books by phone and saves it here
//   -> saved as accepted , becomes completed by itself once the visit / stay has passed
// sitter       : booked in the app
//   -> pending -> accepted / rejected -> in_progress -> completed , or cancelled by the owner
//
// Every status change is written to booking_status_logs (the timeline on the detail page)
// and pushed to the other side (owner <-> sitter).

const crypto = require('crypto');
const pool = require('../config/db');
const {
  badRequest,
  notFound,
  forbidden,
  serverError,
  parseId,
  optionalText,
  optionalNumber,
  parseTime,
} = require('../utils/request');
const { parseTzOffset } = require('../utils/occurrences');
const { sendToUser } = require('../utils/push');
const { ensureChatRoom } = require('../utils/chat');

const TYPES = ['vet', 'hotel', 'sitter'];
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// an accepted sitter booking can be cancelled until this long before it starts
const CANCEL_BEFORE_MS = 24 * HOUR_MS;
// a booking can't last longer than this
const MAX_LENGTH_DAYS = 60;

const SERVICE_LABELS = {
  home_visit: 'Home visit',
  feeding: 'Feeding',
  walking: 'Walking',
  overnight: 'Overnight',
  sitter_place: "Stay at sitter's place",
};

// booking + owner + sitter + pets + review , one row per booking
const BOOKING_SELECT = `
  SELECT b.*,
         ou.name AS owner_name, ou.phone AS owner_phone, ou.avatar AS owner_avatar,
         ou.firebase_uid AS owner_uid,
         su.id AS sitter_user_id, su.name AS sitter_name, su.phone AS sitter_phone,
         su.avatar AS sitter_avatar, su.firebase_uid AS sitter_uid,
         COALESCE(p.pets, '[]') AS pets,
         rv.rating AS review_rating, rv.comment AS review_comment
    FROM bookings b
    JOIN users ou ON ou.id = b.user_id
    LEFT JOIN sitter_profiles sp ON sp.id = b.sitter_id
    LEFT JOIN users su ON su.id = sp.user_id
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('id', pe.id, 'name', pe.name, 'species', pe.species,
                                        'photo_url', pe.photo_url) ORDER BY pe.id) AS pets
        FROM booking_pets bp JOIN pets pe ON pe.id = bp.pet_id
       WHERE bp.booking_id = b.id
    ) p ON TRUE
    LEFT JOIN reviews rv ON rv.booking_id = b.id`;

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

// the owner may cancel : a saved vet / hotel visit that is still coming ,
// a sitter booking while pending , or accepted and more than 24h before it starts
function canCancel(row, now = Date.now()) {
  if (row.type !== 'sitter') return row.status === 'accepted';
  if (row.status === 'pending') return true;
  if (row.status === 'accepted') return new Date(row.start_at).getTime() - now > CANCEL_BEFORE_MS;
  return false;
}

// convert a booking row into the object sent back to the client
// role : the viewer is the owner or the sitter of this booking
function toBooking(row, viewerId) {
  const isOwner = String(row.user_id) === String(viewerId);
  return {
    id: Number(row.id),
    type: row.type,
    status: row.status,
    role: isOwner ? 'owner' : 'sitter',
    title: row.title,
    service: row.service,
    start_at: iso(row.start_at),
    end_at: iso(row.end_at),
    price: row.price === null ? null : Number(row.price),
    notes: row.notes,
    diet: row.diet,
    medication: row.medication,
    emergency_contact: row.emergency_contact,
    cancel_reason: row.cancel_reason,
    place_name: row.place_name,
    place_phone: row.place_phone,
    place_address: row.place_address,
    place_lat: row.place_lat,
    place_lng: row.place_lng,
    place_ref: row.place_ref,
    sitter_id: row.sitter_id === null ? null : Number(row.sitter_id),
    sitter_name: row.sitter_name,
    sitter_phone: row.sitter_phone,
    sitter_avatar: row.sitter_avatar,
    owner_name: row.owner_name,
    owner_phone: row.owner_phone,
    owner_avatar: row.owner_avatar,
    pets: (row.pets || []).map((p) => ({ ...p, id: Number(p.id) })),
    review: row.review_rating ? { rating: row.review_rating, comment: row.review_comment } : null,
    can_cancel: isOwner && canCancel(row),
    can_review: isOwner && row.type === 'sitter' && row.status === 'completed' && !row.review_rating,
    // chat room id in Firestore (booking_chats/{id}) , sitter bookings only
    has_chat: row.type === 'sitter' && row.sitter_user_id !== null,
    created_at: iso(row.created_at),
  };
}

// the sitter profile id of the signed in user , or null
async function mySitterId(userId) {
  const { rows } = await pool.query('SELECT id FROM sitter_profiles WHERE user_id = $1', [userId]);
  return rows[0] ? rows[0].id : null;
}

// the booking when the user is its owner or its sitter , else null
async function loadBooking(id, userId) {
  const { rows } = await pool.query(
    `${BOOKING_SELECT} WHERE b.id = $1 AND (b.user_id = $2 OR su.id = $2)`,
    [id, userId],
  );
  return rows[0] || null;
}

async function addLog(client, bookingId, status, changedBy, note = null) {
  await client.query(
    'INSERT INTO booking_status_logs (booking_id, status, note, changed_by) VALUES ($1, $2, $3, $4)',
    [bookingId, status, note, changedBy],
  );
}

// a saved vet / hotel visit whose day has passed is done , nothing to confirm
async function completePastVisits(userId) {
  const { rows } = await pool.query(
    `UPDATE bookings SET status = 'completed', updated_at = NOW()
      WHERE user_id = $1 AND type <> 'sitter' AND status = 'accepted'
        AND COALESCE(end_at, start_at) < NOW()
      RETURNING id`,
    [userId],
  );
  for (const row of rows) {
    await addLog(pool, row.id, 'completed', null, 'The visit date has passed');
  }
}

// exp : "Walking · Milo" , used in push messages
function bookingLabel(row) {
  const what = row.type === 'sitter' ? SERVICE_LABELS[row.service] || 'Sitter booking' : row.place_name;
  const pets = (row.pets || []).map((p) => p.name).join(', ');
  return pets ? `${what} · ${pets}` : what;
}

// GET /bookings?type=vet|hotel|sitter -> my bookings as an owner , newest start first
async function listBookings(req, res) {
  const { type } = req.query;
  if (type && !TYPES.includes(type)) return badRequest(res, 'Invalid type');

  try {
    await completePastVisits(req.userId);
    const params = [req.userId];
    let sql = `${BOOKING_SELECT} WHERE b.user_id = $1`;
    if (type) {
      params.push(type);
      sql += ` AND b.type = $${params.length}`;
    }
    const { rows } = await pool.query(`${sql} ORDER BY b.start_at DESC, b.id DESC`, params);
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: rows.map((row) => toBooking(row, req.userId)),
    });
  } catch (err) {
    return serverError(res, 'listBookings', err);
  }
}

// GET /sitter/requests -> bookings made with me as the sitter , soonest first
async function listSitterRequests(req, res) {
  try {
    const sitterId = await mySitterId(req.userId);
    if (!sitterId) return notFound(res, 'You are not a sitter');
    const { rows } = await pool.query(
      `${BOOKING_SELECT} WHERE b.sitter_id = $1 ORDER BY b.start_at, b.id`,
      [sitterId],
    );
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: rows.map((row) => toBooking(row, req.userId)),
    });
  } catch (err) {
    return serverError(res, 'listSitterRequests', err);
  }
}

// GET /bookings/:id -> one booking (owner or sitter) + its status timeline
async function getBooking(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');

  try {
    await completePastVisits(req.userId);
    const row = await loadBooking(id, req.userId);
    if (!row) return notFound(res, 'Booking not found');

    const { rows: logs } = await pool.query(
      `SELECT status, note, created_at FROM booking_status_logs
        WHERE booking_id = $1 ORDER BY created_at, id`,
      [id],
    );
    const booking = toBooking(row, req.userId);
    booking.timeline = logs.map((l) => ({ status: l.status, note: l.note, created_at: iso(l.created_at) }));
    return res.status(200).json({ code: 200, msg: 'OK', data: booking });
  } catch (err) {
    return serverError(res, 'getBooking', err);
  }
}

// local date of a time as 'YYYY-MM-DD'
function localDate(ms, tzOffset) {
  return new Date(ms + tzOffset * 60000).toISOString().slice(0, 10);
}

// every local day from start to end (both included)
function localDays(start, end, tzOffset) {
  const days = [];
  const last = localDate(end.getTime(), tzOffset);
  for (let ms = start.getTime(); ; ms += DAY_MS) {
    const day = localDate(ms, tzOffset);
    days.push(day);
    if (day >= last || days.length > MAX_LENGTH_DAYS + 1) break;
  }
  if (days[days.length - 1] !== last) days.push(last);
  return days;
}

// price of a sitter booking from the service's unit price
// hour : started hours , night : started 24h blocks , visit : one per local day
function sitterPrice(service, start, end, tzOffset) {
  const price = Number(service.price);
  const length = end.getTime() - start.getTime();
  let units;
  if (service.unit === 'hour') units = Math.max(1, Math.ceil(length / HOUR_MS));
  else if (service.unit === 'night') units = Math.max(1, Math.ceil(length / DAY_MS));
  else units = localDays(start, end, tzOffset).length;
  return { units, total: Math.round(price * units * 100) / 100 };
}

// read and check the fields of POST /bookings , returns { error } or the values
function parseBookingBody(body) {
  const type = body?.type;
  if (!TYPES.includes(type)) return { error: 'Invalid type' };

  const petIds = Array.isArray(body.pet_ids) ? [...new Set(body.pet_ids.map(Number))] : [];
  if (petIds.length === 0 || petIds.some((id) => !Number.isInteger(id) || id <= 0)) {
    return { error: 'Choose at least one pet' };
  }

  const startAt = parseTime(body.start_at);
  if (!startAt) return { error: 'start_at is required' };
  // a few minutes back is fine (the time picker has no seconds)
  if (startAt.getTime() < Date.now() - 10 * 60000) return { error: 'Pick a time in the future' };

  const endAt = body.end_at ? parseTime(body.end_at) : null;
  if (body.end_at && !endAt) return { error: 'Invalid end_at' };
  if ((type === 'hotel' || type === 'sitter') && !endAt) {
    return { error: type === 'hotel' ? 'Check-out is required' : 'End time is required' };
  }
  if (endAt && endAt <= startAt) return { error: 'The end must be after the start' };
  if (endAt && endAt - startAt > MAX_LENGTH_DAYS * DAY_MS) {
    return { error: `A booking can be at most ${MAX_LENGTH_DAYS} days` };
  }

  const fields = {
    title: 150,
    notes: 1000,
    diet: 500,
    medication: 500,
    emergency_contact: 100,
    place_name: 200,
    place_phone: 50,
    place_address: 500,
    place_ref: 40,
  };
  const values = {};
  for (const [field, max] of Object.entries(fields)) {
    const parsed = optionalText(body, field, max);
    if (parsed.error) return parsed;
    values[field] = parsed.value;
  }

  const price = optionalNumber(body.price);
  const placeLat = optionalNumber(body.place_lat);
  const placeLng = optionalNumber(body.place_lng);
  if (Number.isNaN(price) || (price !== null && (price < 0 || price > 1000000))) {
    return { error: 'Invalid price' };
  }
  if (Number.isNaN(placeLat) || Number.isNaN(placeLng)) return { error: 'Invalid place location' };

  if (type !== 'sitter' && !values.place_name) return { error: 'place_name is required' };

  const tz = parseTzOffset(body.tz_offset);
  if (tz.error) return tz;

  return {
    type,
    petIds,
    startAt,
    endAt,
    price,
    placeLat,
    placeLng,
    tzOffset: tz.tzOffset,
    // vet / hotel : add a reminder for the visit / check-in (on by default)
    createReminder: body.create_reminder !== false,
    sitterId: type === 'sitter' ? parseId(body.sitter_id) : null,
    service: type === 'sitter' ? body.service : null,
    ...values,
  };
}

// one appointment reminder per pet for the visit / check-in , linked by group_id
async function addReminders(client, userId, b) {
  const groupId = crypto.randomUUID();
  const title = b.title || (b.type === 'vet' ? 'Vet visit' : 'Hotel check-in');
  for (const petId of b.petIds) {
    await client.query(
      `INSERT INTO reminders (user_id, pet_id, title, type, notes, location, start_at, repeat, group_id)
       VALUES ($1, $2, $3, 'appointment', $4, $5, $6, 'none', $7)`,
      [userId, petId, title, b.notes, b.place_name, b.startAt, groupId],
    );
  }
  return groupId;
}

// checks for a sitter booking , returns { error } or { sitter , service }
async function checkSitterBooking(client, userId, b, pets) {
  if (!b.sitterId) return { error: 'sitter_id is required' };
  const { rows } = await client.query(
    `SELECT sp.id, sp.user_id, sp.animal_types, u.name, u.firebase_uid
       FROM sitter_profiles sp JOIN users u ON u.id = sp.user_id
      WHERE sp.id = $1 AND sp.approved`,
    [b.sitterId],
  );
  const sitter = rows[0];
  if (!sitter) return { error: 'Sitter not found' };
  if (String(sitter.user_id) === String(userId)) return { error: "You can't book yourself" };

  const { rows: services } = await client.query(
    'SELECT service, price, unit FROM sitter_services WHERE sitter_id = $1 AND service = $2',
    [b.sitterId, b.service],
  );
  if (services.length === 0) return { error: "This sitter doesn't offer that service" };

  // the sitter only takes some animals
  const animals = (sitter.animal_types || []).map((a) => a.toLowerCase());
  const other = pets.find((p) => animals.length > 0 && !animals.includes(String(p.species).toLowerCase()));
  if (other) return { error: `This sitter doesn't take care of ${other.species.toLowerCase()}s` };

  const days = localDays(b.startAt, b.endAt, b.tzOffset);
  const { rows: blocked } = await client.query(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date FROM sitter_unavailable_dates
      WHERE sitter_id = $1 AND date = ANY($2::date[]) ORDER BY date LIMIT 1`,
    [b.sitterId, days],
  );
  if (blocked.length > 0) return { error: `The sitter is not available on ${blocked[0].date}` };

  return { sitter, service: services[0] };
}

// POST /bookings
//   vet    { type, pet_ids, start_at, title?, place_name, place_phone?, place_address?, place_lat?,
//            place_lng?, place_ref?, price?, notes?, create_reminder? }
//   hotel { ...vet , end_at , diet? , medication? }
//   sitter { type, pet_ids, sitter_id, service, start_at, end_at, notes?, emergency_contact?, tz_offset }
async function createBooking(req, res) {
  const b = parseBookingBody(req.body);
  if (b.error) return badRequest(res, b.error);

  const client = await pool.connect();
  try {
    const { rows: pets } = await client.query(
      'SELECT id, name, species FROM pets WHERE user_id = $1 AND id = ANY($2::bigint[])',
      [req.userId, b.petIds],
    );
    if (pets.length !== b.petIds.length) return badRequest(res, 'Pet not found');

    let sitter = null;
    let price = b.price;
    let status = 'accepted';
    if (b.type === 'sitter') {
      const check = await checkSitterBooking(client, req.userId, b, pets);
      if (check.error) return badRequest(res, check.error);
      sitter = check.sitter;
      price = sitterPrice(check.service, b.startAt, b.endAt, b.tzOffset).total;
      status = 'pending';
    }

    await client.query('BEGIN');
    const reminderGroupId =
      b.type !== 'sitter' && b.createReminder ? await addReminders(client, req.userId, b) : null;

    const { rows } = await client.query(
      `INSERT INTO bookings (user_id, type, status, title, sitter_id, service, emergency_contact,
                             place_name, place_phone, place_address, place_lat, place_lng, place_ref,
                             start_at, end_at, price, notes, diet, medication, reminder_group_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING id`,
      [
        req.userId,
        b.type,
        status,
        b.title,
        sitter ? sitter.id : null,
        b.service,
        b.emergency_contact,
        b.type === 'sitter' ? null : b.place_name,
        b.type === 'sitter' ? null : b.place_phone,
        b.type === 'sitter' ? null : b.place_address,
        b.type === 'sitter' ? null : b.placeLat,
        b.type === 'sitter' ? null : b.placeLng,
        b.type === 'sitter' ? null : b.place_ref,
        b.startAt,
        b.endAt,
        price,
        b.notes,
        b.type === 'hotel' ? b.diet : null,
        b.type === 'sitter' ? null : b.medication,
        reminderGroupId,
      ],
    );
    const bookingId = rows[0].id;
    for (const pet of pets) {
      await client.query('INSERT INTO booking_pets (booking_id, pet_id) VALUES ($1, $2)', [bookingId, pet.id]);
    }
    await addLog(
      client,
      bookingId,
      status,
      req.userId,
      b.type === 'sitter' ? 'Request sent to the sitter' : 'Booked by phone',
    );
    await client.query('COMMIT');

    const row = await loadBooking(bookingId, req.userId);
    if (sitter) {
      await ensureChatRoom(bookingId, { uid: row.owner_uid, name: row.owner_name }, {
        uid: sitter.firebase_uid,
        name: sitter.name,
      });
      sendToUser(sitter.user_id, {
        title: 'New booking request',
        body: `${row.owner_name || 'A pet owner'} : ${bookingLabel(row)}`,
        data: { type: 'booking', booking_id: bookingId, role: 'sitter' },
      });
    }

    return res.status(201).json({
      code: 201,
      msg: b.type === 'sitter' ? 'Booking request sent' : 'Booking saved',
      data: toBooking(row, req.userId),
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return serverError(res, 'createBooking', err);
  } finally {
    client.release();
  }
}

// POST /bookings/:id/cancel { reason? } -> the owner cancels (see canCancel)
async function cancelBooking(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');
  const reason = optionalText(req.body, 'reason', 500);
  if (reason.error) return badRequest(res, reason.error);

  const client = await pool.connect();
  try {
    const row = await loadBooking(id, req.userId);
    if (!row) return notFound(res, 'Booking not found');
    if (String(row.user_id) !== String(req.userId)) return forbidden(res, 'Only the owner can cancel');
    if (!canCancel(row)) {
      return badRequest(
        res,
        row.type === 'sitter' && row.status === 'accepted'
          ? 'An accepted booking can only be cancelled more than 24 hours before it starts'
          : 'This booking can no longer be cancelled',
      );
    }

    await client.query('BEGIN');
    await client.query(
      `UPDATE bookings SET status = 'cancelled', cancel_reason = $2, updated_at = NOW() WHERE id = $1`,
      [id, reason.value],
    );
    // the visit won't happen , its reminders go to the deleted history
    if (row.reminder_group_id) {
      await client.query(
        'UPDATE reminders SET deleted_at = NOW() WHERE group_id = $1 AND deleted_at IS NULL',
        [row.reminder_group_id],
      );
    }
    await addLog(client, id, 'cancelled', req.userId, reason.value);
    await client.query('COMMIT');

    if (row.type === 'sitter' && row.sitter_user_id) {
      sendToUser(row.sitter_user_id, {
        title: 'Booking cancelled',
        body: `${row.owner_name || 'The owner'} cancelled : ${bookingLabel(row)}`,
        data: { type: 'booking', booking_id: id, role: 'sitter' },
      });
    }

    const updated = await loadBooking(id, req.userId);
    return res.status(200).json({ code: 200, msg: 'Booking cancelled', data: toBooking(updated, req.userId) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return serverError(res, 'cancelBooking', err);
  } finally {
    client.release();
  }
}

// what the sitter can do : from -> to , and the push sent to the owner
const SITTER_ACTIONS = {
  accept: { from: 'pending', to: 'accepted', title: 'Booking accepted', verb: 'accepted' },
  reject: { from: 'pending', to: 'rejected', title: 'Booking rejected', verb: 'rejected' },
  start: { from: 'accepted', to: 'in_progress', title: 'Booking started', verb: 'started' },
  complete: { from: 'in_progress', to: 'completed', title: 'Booking completed', verb: 'completed' },
};

// POST /bookings/:id/accept|reject|start|complete { note? } -> the sitter moves the booking on
function sitterAction(action) {
  const step = SITTER_ACTIONS[action];
  return async function handler(req, res) {
    const id = parseId(req.params.id);
    if (!id) return badRequest(res, 'Invalid id');
    const note = optionalText(req.body, 'note', 500);
    if (note.error) return badRequest(res, note.error);

    const client = await pool.connect();
    try {
      const row = await loadBooking(id, req.userId);
      if (!row) return notFound(res, 'Booking not found');
      if (String(row.sitter_user_id) !== String(req.userId)) {
        return forbidden(res, 'Only the sitter can do this');
      }
      if (row.status !== step.from) {
        return badRequest(res, `This booking is ${row.status.replace('_', ' ')}, it can't be ${step.verb}`);
      }

      await client.query('BEGIN');
      // status in WHERE : two taps at once only change it once
      const { rowCount } = await client.query(
        'UPDATE bookings SET status = $2, updated_at = NOW() WHERE id = $1 AND status = $3',
        [id, step.to, step.from],
      );
      if (rowCount === 0) {
        await client.query('ROLLBACK');
        return badRequest(res, 'This booking was just changed. Please refresh');
      }
      await addLog(client, id, step.to, req.userId, note.value);
      await client.query('COMMIT');

      sendToUser(row.user_id, {
        title: step.title,
        body: `${row.sitter_name || 'Your sitter'} ${step.verb} : ${bookingLabel(row)}`,
        data: { type: 'booking', booking_id: id, role: 'owner' },
      });

      const updated = await loadBooking(id, req.userId);
      return res.status(200).json({ code: 200, msg: step.title, data: toBooking(updated, req.userId) });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return serverError(res, `${action}Booking`, err);
    } finally {
      client.release();
    }
  };
}

// POST /bookings/:id/chat -> makes sure the Firestore room exists before the app opens it
// (the room is also made with the booking , this covers Firestore being enabled later)
async function openChat(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');

  try {
    const row = await loadBooking(id, req.userId);
    if (!row) return notFound(res, 'Booking not found');
    if (row.type !== 'sitter' || !row.sitter_uid) return badRequest(res, 'This booking has no chat');

    const ok = await ensureChatRoom(
      id,
      { uid: row.owner_uid, name: row.owner_name },
      { uid: row.sitter_uid, name: row.sitter_name },
    );
    if (!ok) {
      return res.status(503).json({ code: 503, msg: 'Chat is not available right now', data: null });
    }
    const isOwner = String(row.user_id) === String(req.userId);
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: { chat_id: String(id), other_name: isOwner ? row.sitter_name : row.owner_name },
    });
  } catch (err) {
    return serverError(res, 'openChat', err);
  }
}

// POST /bookings/:id/chat/notify { text } -> push a new chat message to the other side
// (messages are written to Firestore by the app , this only sends the push)
async function notifyChat(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');
  const text = optionalText(req.body, 'text', 2000);
  if (text.error || !text.value) return badRequest(res, text.error || 'text is required');

  try {
    const row = await loadBooking(id, req.userId);
    if (!row || row.type !== 'sitter' || !row.sitter_user_id) return notFound(res, 'Booking not found');
    const isOwner = String(row.user_id) === String(req.userId);
    const preview = text.value.length > 120 ? `${text.value.slice(0, 117)}...` : text.value;
    sendToUser(isOwner ? row.sitter_user_id : row.user_id, {
      title: (isOwner ? row.owner_name : row.sitter_name) || 'New message',
      body: preview,
      data: { type: 'chat', booking_id: id, role: isOwner ? 'sitter' : 'owner' },
    });
    return res.status(200).json({ code: 200, msg: 'OK', data: null });
  } catch (err) {
    return serverError(res, 'notifyChat', err);
  }
}

// POST /reviews { booking_id , rating 1-5 , comment? } -> review a completed sitter booking once
async function createReview(req, res) {
  const bookingId = parseId(req.body?.booking_id);
  const rating = Number(req.body?.rating);
  const comment = optionalText(req.body, 'comment', 1000);
  if (!bookingId) return badRequest(res, 'Invalid booking_id');
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return badRequest(res, 'Rating must be 1 - 5');
  if (comment.error) return badRequest(res, comment.error);

  try {
    const row = await loadBooking(bookingId, req.userId);
    if (!row || String(row.user_id) !== String(req.userId)) return notFound(res, 'Booking not found');
    if (row.type !== 'sitter' || row.status !== 'completed') {
      return badRequest(res, 'Only a completed sitter booking can be reviewed');
    }

    const { rowCount } = await pool.query(
      `INSERT INTO reviews (booking_id, sitter_id, user_id, rating, comment)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (booking_id) DO NOTHING`,
      [bookingId, row.sitter_id, req.userId, rating, comment.value],
    );
    if (rowCount === 0) return badRequest(res, 'You already reviewed this booking');

    if (row.sitter_user_id) {
      sendToUser(row.sitter_user_id, {
        title: 'New review',
        body: `${row.owner_name || 'A pet owner'} rated you ${rating}/5`,
        data: { type: 'booking', booking_id: bookingId, role: 'sitter' },
      });
    }
    const updated = await loadBooking(bookingId, req.userId);
    return res.status(201).json({ code: 201, msg: 'Thanks for your review', data: toBooking(updated, req.userId) });
  } catch (err) {
    return serverError(res, 'createReview', err);
  }
}

module.exports = {
  listBookings,
  listSitterRequests,
  getBooking,
  createBooking,
  cancelBooking,
  acceptBooking: sitterAction('accept'),
  rejectBooking: sitterAction('reject'),
  startBooking: sitterAction('start'),
  completeBooking: sitterAction('complete'),
  createReview,
  openChat,
  notifyChat,
  // exported for tests
  canCancel,
  sitterPrice,
  localDays,
};
