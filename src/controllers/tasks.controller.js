// Handlers for the /tasks routes (home dashboard).
// A "task" is one occurrence of a reminder on a given day
// (a daily feeding reminder gives one task every day).
// reminder_logs keeps a row for every occurrence the user ticked , skipped or rescheduled.
// The occurrence maths lives in utils/occurrences.js , shared with /reminders.

const pool = require('../config/db');
const {
  DAY_MS,
  dayRange,
  localToday,
  occurrenceKey,
  logMap,
  toTask,
  occurrencesBetween,
  nextPending,
  parseTzOffset,
  parsePetId,
  isValidDate,
} = require('../utils/occurrences');
const { loadActiveReminders, loadLogs, logOccurrence } = require('../utils/reminderStore');

// read and check ?date= , ?tz_offset= and ?pet_id= , returns { error } or the parsed values
function parseTaskQuery(query) {
  const tz = parseTzOffset(query.tz_offset);
  if (tz.error) return tz;

  const date = !query.date || query.date === 'today' ? localToday(tz.tzOffset) : query.date;
  if (!isValidDate(date)) {
    return { error: 'Invalid date, use YYYY-MM-DD or today' };
  }

  const pet = parsePetId(query.pet_id);
  if (pet.error) return pet;

  return { date, tzOffset: tz.tzOffset, petId: pet.petId };
}

// types done at a clinic / salon : shown under "Upcoming appointments" until their day ,
// then in that day's tasks (tick it there) , like any other reminder
// (the same types that have a location field on the app's form)
const APPOINTMENT_TYPES = ['appointment', 'vaccination', 'deworming', 'grooming'];

// GET /tasks?date=today&tz_offset=480&pet_id=1
// -> { tasks: [...] , upcoming_appointments: [next 3 after that day] }
// tasks = reminders due on that day (appointments too) + one-off reminders from
// earlier days that were never ticked or skipped (carried forward as overdue).
// Missed occurrences of repeating reminders are not carried forward, otherwise
// a daily feeding reminder would pile up.
async function getTasks(req, res) {
  const parsed = parseTaskQuery(req.query);
  if (parsed.error) {
    return res.status(400).json({ code: 400, msg: parsed.error, data: null });
  }
  const { date, tzOffset, petId } = parsed;
  const { start, end } = dayRange(date, tzOffset);
  const now = Date.now();

  try {
    const reminders = await loadActiveReminders(req.userId, petId);
    const appointmentReminders = reminders.filter((r) => APPOINTMENT_TYPES.includes(r.type));

    const dayLogs = await loadLogs(req.userId, start, end);
    const tasks = occurrencesBetween(reminders, dayLogs, start, end, tzOffset, now);

    // one-off reminders from an earlier day that are still waiting
    const oneOffs = reminders.filter(
      (r) => r.repeat === 'none' && new Date(r.start_at).getTime() < start,
    );
    if (oneOffs.length > 0) {
      const { rows: oneOffLogs } = await pool.query(
        `SELECT reminder_id, scheduled_for, status, rescheduled_to
           FROM reminder_logs
          WHERE reminder_id = ANY($1::bigint[])`,
        [oneOffs.map((r) => r.id)],
      );
      const logsByKey = logMap(oneOffLogs);
      for (const reminder of oneOffs) {
        const first = new Date(reminder.start_at).getTime();
        const task = toTask(reminder, first, logsByKey.get(occurrenceKey(reminder.id, first)), now);
        // rescheduled into this day or later is not overdue
        if (task.status === 'pending' && new Date(task.due_at).getTime() < start) {
          tasks.unshift(task);
        }
      }
    }

    // after that day : the day's own appointments are already in its tasks
    const from = Math.max(now, end);
    const upcomingLogs = await loadLogs(req.userId, from, from + 366 * DAY_MS);
    const appointments = [
      ...nextPending(appointmentReminders, upcomingLogs, from, tzOffset).values(),
    ].sort((a, b) => a.due_at.localeCompare(b.due_at));

    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: { date, tasks, upcoming_appointments: appointments.slice(0, 3) },
    });
  } catch (err) {
    console.error('getTasks failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

// read and check { reminder_id, scheduled_for } , returns { error } or the parsed values
function parseTaskBody(body) {
  const reminderId = Number(body?.reminder_id);
  const scheduledFor = new Date(body?.scheduled_for);
  if (!Number.isInteger(reminderId) || reminderId <= 0 || Number.isNaN(scheduledFor.getTime())) {
    return { error: 'reminder_id and scheduled_for are required' };
  }
  return { reminderId, scheduledFor };
}

// POST /tasks/complete { reminder_id, scheduled_for } : tick one occurrence
async function completeTask(req, res) {
  const parsed = parseTaskBody(req.body);
  if (parsed.error) {
    return res.status(400).json({ code: 400, msg: parsed.error, data: null });
  }

  try {
    const found = await logOccurrence(req.userId, parsed.reminderId, parsed.scheduledFor, 'done');
    if (!found) {
      return res.status(404).json({ code: 404, msg: 'Reminder not found', data: null });
    }
    return res.status(200).json({ code: 200, msg: 'Task completed', data: null });
  } catch (err) {
    console.error('completeTask failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

// POST /tasks/uncomplete { reminder_id, scheduled_for } : untick one occurrence
async function uncompleteTask(req, res) {
  const parsed = parseTaskBody(req.body);
  if (parsed.error) {
    return res.status(400).json({ code: 400, msg: parsed.error, data: null });
  }

  try {
    await logOccurrence(req.userId, parsed.reminderId, parsed.scheduledFor, 'undo');
    return res.status(200).json({ code: 200, msg: 'Task reopened', data: null });
  } catch (err) {
    console.error('uncompleteTask failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

module.exports = { getTasks, completeTask, uncompleteTask };
