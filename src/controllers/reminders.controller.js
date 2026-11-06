// Handlers for the /reminders routes : create & manage care schedules.
// A reminder for several pets is saved as one row per pet , linked by group_id ,
// so every pet keeps its own ticks , history and edits.
// Deleting only marks the row (deleted_at) so the history tab can still show it.

const crypto = require('crypto');
const pool = require('../config/db');
const {
  DAY_MS,
  dayRange,
  localToday,
  toTask,
  occurrencesBetween,
  nextPending,
  parseTzOffset,
  parsePetId,
  isValidDate,
} = require('../utils/occurrences');
const {
  REMINDER_SELECT,
  loadActiveReminders,
  loadLogs,
  addOverdueOneOffs,
  logOccurrence,
} = require('../utils/reminderStore');

const TYPES = [
  'feeding',
  'medication',
  'grooming',
  'bath',
  'nail',
  'vaccination',
  'deworming',
  'walk',
  'appointment',
  'other',
];
const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'interval'];
const LOG_STATUSES = ['done', 'skipped', 'rescheduled', 'undo'];
// calendar asks for one month at a time , a little more is fine
const MAX_RANGE_DAYS = 62;
const HISTORY_LIMIT = 100;

// convert a reminder row into the object sent back to the client
// next = the next waiting occurrence (from nextPending) , if known
function toReminder(row, next = null) {
  return {
    id: Number(row.id),
    group_id: row.group_id,
    pet_id: Number(row.pet_id),
    pet_name: row.pet_name,
    title: row.title,
    type: row.type,
    notes: row.notes,
    location: row.location,
    portion: row.portion,
    dose: row.dose,
    start_at: new Date(row.start_at).toISOString(),
    repeat: row.repeat,
    repeat_every: row.repeat_every,
    repeat_days: row.repeat_days,
    end_date: row.end_date,
    next_due_at: next ? next.due_at : null,
    // send this back as scheduled_for to tick / skip / reschedule the next occurrence
    next_scheduled_for: next ? next.scheduled_for : null,
    deleted_at: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
  };
}

function badRequest(res, msg) {
  return res.status(400).json({ code: 400, msg, data: null });
}

function serverError(res, name, err) {
  console.error(`${name} failed:`, err);
  return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
}

// optional text field : empty -> null , too long -> error
function optionalText(body, field, max) {
  const value = body?.[field];
  if (value === undefined || value === null || String(value).trim() === '') return { value: null };
  const text = String(value).trim();
  if (text.length > max) return { error: `${field} is too long (max ${max})` };
  return { value: text };
}

// read and check the reminder fields of POST / PUT , returns { error } or the values
function parseReminderBody(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 150) {
    return { error: 'Title is required (max 150 characters)' };
  }

  const type = body.type || 'other';
  if (!TYPES.includes(type)) return { error: 'Invalid type' };

  const startAt = new Date(body.start_at);
  if (!body.start_at || Number.isNaN(startAt.getTime())) {
    return { error: 'start_at is required' };
  }

  const repeat = body.repeat || 'none';
  if (!REPEATS.includes(repeat)) return { error: 'Invalid repeat' };

  // every N days
  let repeatEvery = null;
  if (repeat === 'interval') {
    repeatEvery = Number(body.repeat_every);
    if (!Number.isInteger(repeatEvery) || repeatEvery < 1 || repeatEvery > 365) {
      return { error: 'repeat_every must be 1 - 365 days' };
    }
  }

  // weekly on chosen days , 0 = Sunday ... 6 = Saturday
  let repeatDays = null;
  if (repeat === 'weekly' && Array.isArray(body.repeat_days) && body.repeat_days.length > 0) {
    repeatDays = [...new Set(body.repeat_days.map(Number))].sort();
    if (repeatDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      return { error: 'repeat_days must be 0 (Sun) - 6 (Sat)' };
    }
  }

  // a one-off reminder has no end date
  let endDate = null;
  if (repeat !== 'none' && body.end_date) {
    if (!isValidDate(body.end_date)) return { error: 'Invalid end_date, use YYYY-MM-DD' };
    endDate = body.end_date;
  }

  const fields = { notes: 1000, location: 255, portion: 100, dose: 500 };
  const values = {};
  for (const [field, max] of Object.entries(fields)) {
    const parsed = optionalText(body, field, max);
    if (parsed.error) return parsed;
    values[field] = parsed.value;
  }

  return { title, type, startAt, repeat, repeatEvery, repeatDays, endDate, ...values };
}

// ?id in the path , returns null when it is not a valid id
function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// how many of these pets belong to the user
async function countOwnedPets(userId, petIds) {
  const { rows } = await pool.query(
    'SELECT COUNT(*)::int AS count FROM pets WHERE user_id = $1 AND id = ANY($2::bigint[])',
    [userId, petIds],
  );
  return rows[0].count;
}

async function loadReminder(userId, id) {
  const { rows } = await pool.query(`${REMINDER_SELECT} WHERE r.id = $1 AND r.user_id = $2`, [
    id,
    userId,
  ]);
  return rows[0] || null;
}

// GET /reminders?pet_id=1&tz_offset=480
// -> active reminders , the ones with a next due time first (soonest first)
// next due time : the next waiting occurrence , or a missed one-off (overdue)
// none = everything is done / it has ended , the app hides those
async function listReminders(req, res) {
  const tz = parseTzOffset(req.query.tz_offset);
  const pet = parsePetId(req.query.pet_id);
  if (tz.error || pet.error) return badRequest(res, tz.error || pet.error);

  try {
    const now = Date.now();
    const rows = await loadActiveReminders(req.userId, pet.petId);
    const logs = await loadLogs(req.userId, now, now + 366 * DAY_MS);
    const next = await addOverdueOneOffs(rows, nextPending(rows, logs, now, tz.tzOffset), now);

    const reminders = rows.map((row) => toReminder(row, next.get(Number(row.id))));
    reminders.sort((a, b) => {
      if (a.next_due_at && b.next_due_at) return a.next_due_at.localeCompare(b.next_due_at);
      if (a.next_due_at) return -1;
      if (b.next_due_at) return 1;
      // nothing coming up any more , newest first
      return b.start_at.localeCompare(a.start_at);
    });

    return res.status(200).json({ code: 200, msg: 'OK', data: reminders });
  } catch (err) {
    return serverError(res, 'listReminders', err);
  }
}

// GET /reminders/:id?tz_offset=480 -> one reminder (also a deleted one , for the history tab)
async function getReminder(req, res) {
  const id = parseId(req.params.id);
  const tz = parseTzOffset(req.query.tz_offset);
  if (!id) return badRequest(res, 'Invalid id');
  if (tz.error) return badRequest(res, tz.error);

  try {
    const row = await loadReminder(req.userId, id);
    if (!row) {
      return res.status(404).json({ code: 404, msg: 'Reminder not found', data: null });
    }
    const now = Date.now();
    const logs = await loadLogs(req.userId, now, now + 366 * DAY_MS);
    const next = row.deleted_at
      ? null
      : (await addOverdueOneOffs([row], nextPending([row], logs, now, tz.tzOffset), now)).get(id);
    return res.status(200).json({ code: 200, msg: 'OK', data: toReminder(row, next) });
  } catch (err) {
    return serverError(res, 'getReminder', err);
  }
}

// POST /reminders { pet_ids: [1, 2], title, type, start_at, repeat, ... }
// -> one reminder per pet , returns all of them
async function createReminder(req, res) {
  const parsed = parseReminderBody(req.body);
  if (parsed.error) return badRequest(res, parsed.error);

  const petIds = Array.isArray(req.body.pet_ids) ? [...new Set(req.body.pet_ids.map(Number))] : [];
  if (petIds.length === 0 || petIds.some((id) => !parseId(id))) {
    return badRequest(res, 'Choose at least one pet');
  }

  const client = await pool.connect();
  try {
    if ((await countOwnedPets(req.userId, petIds)) !== petIds.length) {
      return res.status(404).json({ code: 404, msg: 'Pet not found', data: null });
    }

    // only link rows when there is more than one pet
    const groupId = petIds.length > 1 ? crypto.randomUUID() : null;
    const ids = [];
    // one transaction , so a failure leaves no half created group
    await client.query('BEGIN');
    for (const petId of petIds) {
      const { rows } = await client.query(
        `INSERT INTO reminders (user_id, pet_id, group_id, title, type, notes, location,
                                portion, dose, start_at, repeat, repeat_every, repeat_days, end_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id`,
        [
          req.userId,
          petId,
          groupId,
          parsed.title,
          parsed.type,
          parsed.notes,
          parsed.location,
          parsed.portion,
          parsed.dose,
          parsed.startAt,
          parsed.repeat,
          parsed.repeatEvery,
          parsed.repeatDays,
          parsed.endDate,
        ],
      );
      ids.push(rows[0].id);
    }
    await client.query('COMMIT');

    const { rows } = await pool.query(`${REMINDER_SELECT} WHERE r.id = ANY($1::bigint[])`, [ids]);
    return res.status(201).json({ code: 201, msg: 'Reminder created', data: rows.map((r) => toReminder(r)) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return serverError(res, 'createReminder', err);
  } finally {
    client.release();
  }
}

// PUT /reminders/:id { pet_id?, title, type, start_at, repeat, ... } -> the updated reminder
// only this row changes , the other pets of the same group keep their own copy
async function updateReminder(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');
  const parsed = parseReminderBody(req.body);
  if (parsed.error) return badRequest(res, parsed.error);

  let petId = null;
  if (req.body.pet_id !== undefined && req.body.pet_id !== null) {
    petId = parseId(req.body.pet_id);
    if (!petId) return badRequest(res, 'Invalid pet_id');
  }

  try {
    if (petId && (await countOwnedPets(req.userId, [petId])) !== 1) {
      return res.status(404).json({ code: 404, msg: 'Pet not found', data: null });
    }

    const { rowCount } = await pool.query(
      `UPDATE reminders SET
         pet_id = COALESCE($3, pet_id), title = $4, type = $5, notes = $6, location = $7,
         portion = $8, dose = $9, start_at = $10, repeat = $11, repeat_every = $12,
         repeat_days = $13, end_date = $14, updated_at = NOW()
       WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [
        id,
        req.userId,
        petId,
        parsed.title,
        parsed.type,
        parsed.notes,
        parsed.location,
        parsed.portion,
        parsed.dose,
        parsed.startAt,
        parsed.repeat,
        parsed.repeatEvery,
        parsed.repeatDays,
        parsed.endDate,
      ],
    );
    if (rowCount === 0) {
      return res.status(404).json({ code: 404, msg: 'Reminder not found', data: null });
    }

    const row = await loadReminder(req.userId, id);
    return res.status(200).json({ code: 200, msg: 'Reminder updated', data: toReminder(row) });
  } catch (err) {
    return serverError(res, 'updateReminder', err);
  }
}

// DELETE /reminders/:id -> soft delete , it moves to the history "deleted" tab
async function deleteReminder(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');

  try {
    const { rowCount } = await pool.query(
      `UPDATE reminders SET is_active = FALSE, deleted_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [id, req.userId],
    );
    if (rowCount === 0) {
      return res.status(404).json({ code: 404, msg: 'Reminder not found', data: null });
    }
    return res.status(200).json({ code: 200, msg: 'Reminder deleted', data: null });
  } catch (err) {
    return serverError(res, 'deleteReminder', err);
  }
}

// DELETE /reminders/:id/history?scheduled_for=ISO -> removes one ticked occurrence from History > Completed
// it stays done (the task does not come back) , only hidden from the list
async function hideHistoryEntry(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');
  const scheduledFor = new Date(req.query.scheduled_for);
  if (Number.isNaN(scheduledFor.getTime())) return badRequest(res, 'scheduled_for is required');

  try {
    const { rowCount } = await pool.query(
      `UPDATE reminder_logs l SET hidden_at = NOW()
         FROM reminders r
        WHERE l.reminder_id = r.id AND r.id = $1 AND r.user_id = $2
          AND l.scheduled_for = $3 AND l.status IN ('done', 'skipped')`,
      [id, req.userId, scheduledFor],
    );
    if (rowCount === 0) return res.status(404).json({ code: 404, msg: 'Not found', data: null });
    return res.status(200).json({ code: 200, msg: 'Removed from history', data: null });
  } catch (err) {
    return serverError(res, 'hideHistoryEntry', err);
  }
}

// DELETE /reminders/:id/permanent -> a reminder in History > Deleted is removed for good (with its ticks)
async function deleteReminderForever(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');

  try {
    const { rowCount } = await pool.query(
      'DELETE FROM reminders WHERE id = $1 AND user_id = $2 AND deleted_at IS NOT NULL',
      [id, req.userId],
    );
    if (rowCount === 0) {
      return res.status(404).json({ code: 404, msg: 'Reminder not found', data: null });
    }
    return res.status(200).json({ code: 200, msg: 'Removed from history', data: null });
  } catch (err) {
    return serverError(res, 'deleteReminderForever', err);
  }
}

// POST /reminders/:id/log { scheduled_for, status, rescheduled_to? }
// status : done | skipped | rescheduled (move this occurrence only) | undo
// scheduled_for is the occurrence's original due time (the task's scheduled_for)
async function logReminder(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');

  const scheduledFor = new Date(req.body?.scheduled_for);
  const status = req.body?.status;
  if (Number.isNaN(scheduledFor.getTime())) return badRequest(res, 'scheduled_for is required');
  if (!LOG_STATUSES.includes(status)) {
    return badRequest(res, 'status must be done, skipped, rescheduled or undo');
  }

  let rescheduledTo = null;
  if (status === 'rescheduled') {
    rescheduledTo = new Date(req.body?.rescheduled_to);
    if (Number.isNaN(rescheduledTo.getTime())) return badRequest(res, 'rescheduled_to is required');
  }

  try {
    const found = await logOccurrence(req.userId, id, scheduledFor, status, rescheduledTo);
    if (!found) {
      return res.status(404).json({ code: 404, msg: 'Reminder not found', data: null });
    }
    return res.status(200).json({ code: 200, msg: 'Saved', data: null });
  } catch (err) {
    return serverError(res, 'logReminder', err);
  }
}

// GET /reminders/occurrences?from=2026-11-01&to=2026-11-30&tz_offset=480&pet_id=1
// -> every occurrence (appointments too) between the two local days , both included
// used by the calendar , and by the app to schedule local notifications
async function listOccurrences(req, res) {
  const { from, to } = req.query;
  const tz = parseTzOffset(req.query.tz_offset);
  const pet = parsePetId(req.query.pet_id);
  if (tz.error || pet.error) return badRequest(res, tz.error || pet.error);
  if (!isValidDate(from) || !isValidDate(to) || from > to) {
    return badRequest(res, 'from and to are required (YYYY-MM-DD , from <= to)');
  }

  const start = dayRange(from, tz.tzOffset).start;
  const end = dayRange(to, tz.tzOffset).end;
  if ((end - start) / DAY_MS > MAX_RANGE_DAYS) {
    return badRequest(res, `Range is too long (max ${MAX_RANGE_DAYS} days)`);
  }

  try {
    const now = Date.now();
    const reminders = await loadActiveReminders(req.userId, pet.petId);
    const logs = await loadLogs(req.userId, start, end);
    const occurrences = occurrencesBetween(reminders, logs, start, end, tz.tzOffset, now);
    return res.status(200).json({ code: 200, msg: 'OK', data: { from, to, occurrences } });
  } catch (err) {
    return serverError(res, 'listOccurrences', err);
  }
}

// GET /reminders/history?status=completed|deleted&tz_offset=480&pet_id=1&days=7
// completed : ticked or skipped occurrences of reminders that still exist , latest first
// deleted   : deleted reminders , latest first
// both only from the last `days` local days , today included
// (days=7 on 7 Nov -> 1 Nov 00:00 until now , 31 Oct and before are left out)
async function getHistory(req, res) {
  const status = req.query.status || 'completed';
  const tz = parseTzOffset(req.query.tz_offset);
  const pet = parsePetId(req.query.pet_id);
  const days = req.query.days === undefined ? 7 : Number(req.query.days);
  if (tz.error || pet.error) return badRequest(res, tz.error || pet.error);
  if (!['completed', 'deleted'].includes(status)) {
    return badRequest(res, 'status must be completed or deleted');
  }
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    return badRequest(res, 'days must be 1 - 90');
  }

  try {
    const now = Date.now();
    // start of the oldest local day shown
    const since = new Date(
      dayRange(localToday(tz.tzOffset), tz.tzOffset).start - (days - 1) * DAY_MS,
    );
    let items;

    if (status === 'completed') {
      const { rows } = await pool.query(
        `SELECT r.id, r.pet_id, p.name AS pet_name, r.title, r.type, r.notes, r.location,
                r.portion, r.dose, r.repeat,
                l.scheduled_for, l.status AS log_status, l.rescheduled_to, l.completed_at
           FROM reminder_logs l
           JOIN reminders r ON r.id = l.reminder_id
           JOIN pets p ON p.id = r.pet_id
          WHERE r.user_id = $1
            -- a deleted reminder's ticks are not shown , it is in the Deleted tab
            -- (marking them not done could never bring them back)
            AND r.deleted_at IS NULL
            AND l.status IN ('done', 'skipped')
            -- removed from history by the user (still counts as done)
            AND l.hidden_at IS NULL
            AND ($2::bigint IS NULL OR r.pet_id = $2)
            AND l.completed_at >= $4
          ORDER BY l.completed_at DESC
          LIMIT $3`,
        [req.userId, pet.petId, HISTORY_LIMIT, since],
      );
      items = rows.map((row) => ({
        ...toTask(
          row,
          new Date(row.scheduled_for).getTime(),
          { status: row.log_status, rescheduled_to: row.rescheduled_to },
          now,
        ),
        logged_at: new Date(row.completed_at).toISOString(),
      }));
    } else {
      const { rows } = await pool.query(
        `${REMINDER_SELECT}
          WHERE r.user_id = $1
            AND r.deleted_at IS NOT NULL
            AND ($2::bigint IS NULL OR r.pet_id = $2)
            AND r.deleted_at >= $4
          ORDER BY r.deleted_at DESC
          LIMIT $3`,
        [req.userId, pet.petId, HISTORY_LIMIT, since],
      );
      items = rows.map((row) => toReminder(row));
    }

    return res.status(200).json({ code: 200, msg: 'OK', data: { status, items } });
  } catch (err) {
    return serverError(res, 'getHistory', err);
  }
}

module.exports = {
  listReminders,
  getReminder,
  createReminder,
  updateReminder,
  deleteReminder,
  logReminder,
  listOccurrences,
  getHistory,
  hideHistoryEntry,
  deleteReminderForever,
};
