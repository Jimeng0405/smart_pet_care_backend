// Works out when a reminder is due.
// An "occurrence" is one due time of a reminder (a daily feeding reminder has one every day).
// Shared by /tasks (home dashboard) and /reminders (list , calendar , history)
// so both always agree on what is due.
//
// Times are UTC milliseconds. tzOffset is the phone's offset from UTC in minutes
// (Malaysia = 480) , so "a day" and "the same time of day" follow the phone's clock.

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// the phone's local day [start, end) as UTC milliseconds , date = 'YYYY-MM-DD'
function dayRange(date, tzOffset) {
  const [y, m, d] = date.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d) - tzOffset * 60000;
  return { start, end: start + DAY_MS };
}

// 'today' -> the phone's current date as 'YYYY-MM-DD'
function localToday(tzOffset) {
  return new Date(Date.now() + tzOffset * 60000).toISOString().slice(0, 10);
}

// local date of a UTC time as 'YYYY-MM-DD'
function localDate(ms, tzOffset) {
  return new Date(ms + tzOffset * 60000).toISOString().slice(0, 10);
}

// due time of the reminder on the local day starting at dayStart , or null if not due that day
// repeats keep the time of day of start_at (fixed offset , so no daylight saving handling)
function occurrenceOnDay(reminder, dayStart, tzOffset) {
  const first = new Date(reminder.start_at).getTime();

  if (reminder.repeat === 'none') {
    return first >= dayStart && first < dayStart + DAY_MS ? first : null;
  }

  // shift by the offset so the getUTC* methods read the phone's wall clock
  const offsetMs = tzOffset * 60000;
  const firstLocal = new Date(first + offsetMs);
  const dayLocal = new Date(dayStart + offsetMs);
  const timeOfDay = (((first + offsetMs) % DAY_MS) + DAY_MS) % DAY_MS;
  const due = dayStart + timeOfDay;

  // not started yet , or already ended (end_date is the last local day , inclusive)
  if (due < first) return null;
  if (reminder.end_date && localDate(dayStart, tzOffset) > reminder.end_date) return null;

  switch (reminder.repeat) {
    case 'weekly': {
      // no chosen days = the weekday of the first occurrence
      const days = reminder.repeat_days?.length ? reminder.repeat_days : [firstLocal.getUTCDay()];
      return days.includes(dayLocal.getUTCDay()) ? due : null;
    }
    case 'monthly':
      // a reminder on the 31st is skipped in shorter months
      return dayLocal.getUTCDate() === firstLocal.getUTCDate() ? due : null;
    case 'interval': {
      // every N days counted from the first local day
      const daysSinceFirst =
        Math.floor((dayStart + offsetMs) / DAY_MS) - Math.floor((first + offsetMs) / DAY_MS);
      return daysSinceFirst % (reminder.repeat_every || 1) === 0 ? due : null;
    }
    default:
      // daily
      return due;
  }
}

// every original due time of the reminder in [from, to)
function dueTimesBetween(reminder, from, to, tzOffset) {
  if (reminder.repeat === 'none') {
    const first = new Date(reminder.start_at).getTime();
    return first >= from && first < to ? [first] : [];
  }

  const times = [];
  // start from the local day that contains `from`
  const { start } = dayRange(localDate(from, tzOffset), tzOffset);
  for (let dayStart = start; dayStart < to; dayStart += DAY_MS) {
    const due = occurrenceOnDay(reminder, dayStart, tzOffset);
    if (due !== null && due >= from && due < to) times.push(due);
  }
  return times;
}

// key of one occurrence , the same for the reminder and its reminder_logs row
function occurrenceKey(reminderId, scheduledFor) {
  return `${reminderId}-${new Date(scheduledFor).getTime()}`;
}

// reminder_logs rows -> Map(key -> log)
function logMap(logs) {
  return new Map(logs.map((l) => [occurrenceKey(l.reminder_id, l.scheduled_for), l]));
}

// one occurrence as sent to the app
// scheduled_for = the original due time (send it back when logging)
// due_at        = when it is really due (moved there if it was rescheduled)
function toTask(reminder, scheduled, log, now) {
  const due = log?.rescheduled_to ? new Date(log.rescheduled_to).getTime() : scheduled;
  // 'rescheduled' only moves the time , it is still waiting to be done
  const status = log?.status === 'done' || log?.status === 'skipped' ? log.status : 'pending';
  return {
    // unique per occurrence , handy as a list key on the app
    id: `${reminder.id}-${scheduled}`,
    reminder_id: Number(reminder.id),
    pet_id: Number(reminder.pet_id),
    pet_name: reminder.pet_name,
    title: reminder.title,
    type: reminder.type,
    notes: reminder.notes,
    location: reminder.location,
    portion: reminder.portion,
    dose: reminder.dose,
    repeat: reminder.repeat,
    scheduled_for: new Date(scheduled).toISOString(),
    due_at: new Date(due).toISOString(),
    status,
    done: status === 'done',
    skipped: status === 'skipped',
    rescheduled: Boolean(log?.rescheduled_to),
    overdue: status === 'pending' && due < now,
  };
}

// every occurrence whose real due time is in [from, to) , sorted by due time
// logs must hold the rows with scheduled_for or rescheduled_to in that range
function occurrencesBetween(reminders, logs, from, to, tzOffset, now) {
  const logsByKey = logMap(logs);
  const byId = new Map(reminders.map((r) => [String(r.id), r]));
  const tasks = [];
  const seen = new Set();

  for (const reminder of reminders) {
    for (const scheduled of dueTimesBetween(reminder, from, to, tzOffset)) {
      const key = occurrenceKey(reminder.id, scheduled);
      const task = toTask(reminder, scheduled, logsByKey.get(key), now);
      seen.add(key);
      // rescheduled out of the range
      const due = new Date(task.due_at).getTime();
      if (due >= from && due < to) tasks.push(task);
    }
  }

  // occurrences from outside the range that were rescheduled into it
  for (const log of logs) {
    if (!log.rescheduled_to) continue;
    const key = occurrenceKey(log.reminder_id, log.scheduled_for);
    const reminder = byId.get(String(log.reminder_id));
    const due = new Date(log.rescheduled_to).getTime();
    if (seen.has(key) || !reminder || due < from || due >= to) continue;
    tasks.push(toTask(reminder, new Date(log.scheduled_for).getTime(), log, now));
  }

  tasks.sort((a, b) => a.due_at.localeCompare(b.due_at));
  return tasks;
}

// first occurrence of each reminder that is still waiting (not done / skipped) from `now` on
// looks up to a year ahead , returns Map(reminder id -> task)
function nextPending(reminders, logs, now, tzOffset) {
  const end = now + 366 * DAY_MS;
  const tasks = occurrencesBetween(reminders, logs, now, end, tzOffset, now);
  const next = new Map();
  for (const task of tasks) {
    if (task.status === 'pending' && !next.has(task.reminder_id)) {
      next.set(task.reminder_id, task);
    }
  }

  // a reminder that only starts after that year (exp : a vaccination due in 13 months)
  // has nothing in the window , its first occurrence is still its next one
  // (nothing can be logged that far ahead , so no logs are needed)
  for (const reminder of reminders) {
    const first = new Date(reminder.start_at).getTime();
    if (next.has(Number(reminder.id)) || first < end) continue;
    const [task] = occurrencesBetween([reminder], [], first, first + 366 * DAY_MS, tzOffset, now);
    if (task) next.set(task.reminder_id, task);
  }
  return next;
}

// read and check ?tz_offset= , returns { error } or { tzOffset }
function parseTzOffset(value) {
  const tzOffset = value === undefined ? 0 : Number(value);
  if (!Number.isInteger(tzOffset) || Math.abs(tzOffset) > 14 * 60) {
    return { error: 'Invalid tz_offset' };
  }
  return { tzOffset };
}

// read and check ?pet_id= , returns { error } or { petId } (null = all pets)
function parsePetId(value) {
  if (value === undefined || value === '') return { petId: null };
  const petId = Number(value);
  if (!Number.isInteger(petId) || petId <= 0) {
    return { error: 'Invalid pet_id' };
  }
  return { petId };
}

function isValidDate(date) {
  return typeof date === 'string' && DATE_RE.test(date) && !Number.isNaN(Date.parse(date));
}

module.exports = {
  DAY_MS,
  dayRange,
  localToday,
  occurrenceOnDay,
  dueTimesBetween,
  occurrenceKey,
  logMap,
  toTask,
  occurrencesBetween,
  nextPending,
  parseTzOffset,
  parsePetId,
  isValidDate,
};
