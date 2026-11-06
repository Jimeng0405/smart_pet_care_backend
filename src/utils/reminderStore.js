// Database helpers shared by the /tasks and /reminders controllers.

const pool = require('../config/db');
const { toTask, logMap, occurrenceKey } = require('./occurrences');

// every reminder column the occurrence helpers and the app need
// to_char keeps end_date as 'YYYY-MM-DD' , a JS Date would shift it by the server timezone
const REMINDER_SELECT = `
  SELECT r.id, r.group_id, r.pet_id, p.name AS pet_name, r.title, r.type, r.notes,
         r.location, r.portion, r.dose, r.start_at, r.repeat, r.repeat_every,
         r.repeat_days, to_char(r.end_date, 'YYYY-MM-DD') AS end_date,
         r.deleted_at, r.created_at
    FROM reminders r
    JOIN pets p ON p.id = r.pet_id`;

// the user's reminders that are not deleted , optionally for one pet
async function loadActiveReminders(userId, petId = null) {
  const { rows } = await pool.query(
    `${REMINDER_SELECT}
      WHERE r.user_id = $1
        AND r.deleted_at IS NULL
        AND ($2::bigint IS NULL OR r.pet_id = $2)
      ORDER BY r.start_at, r.id`,
    [userId, petId],
  );
  return rows;
}

// logs that can affect occurrences in [from, to) :
// the ones scheduled in the range , and the ones rescheduled into it
async function loadLogs(userId, from, to) {
  const { rows } = await pool.query(
    `SELECT l.reminder_id, l.scheduled_for, l.status, l.rescheduled_to, l.completed_at
       FROM reminder_logs l
       JOIN reminders r ON r.id = l.reminder_id
      WHERE r.user_id = $1
        AND ((l.scheduled_for >= $2 AND l.scheduled_for < $3)
          OR (l.rescheduled_to >= $2 AND l.rescheduled_to < $3))`,
    [userId, new Date(from), new Date(to)],
  );
  return rows;
}

// nextPending only looks from now on , so a one-off whose time has passed
// but was never ticked would look like "nothing coming up".
// Adds it to `next` as its (overdue) next occurrence , the same rule as today's tasks.
// next : Map(reminder id -> task) from nextPending , changed in place and returned
async function addOverdueOneOffs(reminders, next, now) {
  const missed = reminders.filter(
    (r) =>
      r.repeat === 'none' &&
      !r.deleted_at &&
      !next.has(Number(r.id)) &&
      new Date(r.start_at).getTime() < now,
  );
  if (missed.length === 0) return next;

  const { rows } = await pool.query(
    `SELECT reminder_id, scheduled_for, status, rescheduled_to
       FROM reminder_logs
      WHERE reminder_id = ANY($1::bigint[])`,
    [missed.map((r) => r.id)],
  );
  const logsByKey = logMap(rows);
  for (const reminder of missed) {
    const first = new Date(reminder.start_at).getTime();
    const task = toTask(reminder, first, logsByKey.get(occurrenceKey(reminder.id, first)), now);
    if (task.status === 'pending') next.set(Number(reminder.id), task);
  }
  return next;
}

// write what happened to one occurrence , returns false when the reminder is not the user's
// status : done | skipped | rescheduled (needs rescheduledTo) | undo
async function logOccurrence(userId, reminderId, scheduledFor, status, rescheduledTo = null) {
  if (status === 'undo') {
    // a rescheduled occurrence keeps its new time , it only goes back to waiting
    const params = [reminderId, userId, scheduledFor];
    await pool.query(
      `DELETE FROM reminder_logs l
        USING reminders r
        WHERE r.id = l.reminder_id
          AND l.reminder_id = $1 AND r.user_id = $2 AND l.scheduled_for = $3
          AND l.rescheduled_to IS NULL`,
      params,
    );
    await pool.query(
      `UPDATE reminder_logs l
          SET status = 'rescheduled', completed_at = NOW()
         FROM reminders r
        WHERE r.id = l.reminder_id
          AND l.reminder_id = $1 AND r.user_id = $2 AND l.scheduled_for = $3
          AND l.rescheduled_to IS NOT NULL`,
      params,
    );
    return true;
  }

  // INSERT ... SELECT only inserts when the reminder belongs to this user
  // done / skipped keep rescheduled_to , so a moved occurrence still shows its new time
  const { rowCount } = await pool.query(
    `INSERT INTO reminder_logs (reminder_id, scheduled_for, status, rescheduled_to)
     SELECT id, $3, $4, $5 FROM reminders
      WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
     ON CONFLICT (reminder_id, scheduled_for) DO UPDATE SET
       status         = EXCLUDED.status,
       rescheduled_to = COALESCE(EXCLUDED.rescheduled_to, reminder_logs.rescheduled_to),
       completed_at   = NOW(),
       hidden_at      = NULL`,
    [reminderId, userId, scheduledFor, status, rescheduledTo],
  );
  return rowCount > 0;
}

module.exports = {
  REMINDER_SELECT,
  loadActiveReminders,
  loadLogs,
  addOverdueOneOffs,
  logOccurrence,
};
