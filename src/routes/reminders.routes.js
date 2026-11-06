// Routes for reminders (care schedules), mounted under /reminders in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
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
} = require('../controllers/reminders.controller');

const router = express.Router();

// every /reminders route needs a signed in, synced user
router.use(verifyFirebaseToken, loadUser);

// registered before /:id , otherwise "occurrences" would be read as an id
// GET /reminders/occurrences?from=2026-11-01&to=2026-11-30&tz_offset=480&pet_id=1 -> calendar
router.get('/occurrences', listOccurrences);
// GET /reminders/history?status=completed|deleted&tz_offset=480&pet_id=1&days=7
router.get('/history', getHistory);

// GET    /reminders?pet_id=1&tz_offset=480 -> active reminders + next due time
router.get('/', listReminders);
// POST   /reminders { pet_ids: [1, 2], title, type, start_at, repeat, ... } -> one per pet
router.post('/', createReminder);
// GET    /reminders/:id
router.get('/:id', getReminder);
// PUT    /reminders/:id -> edit this reminder only
router.put('/:id', updateReminder);
// DELETE /reminders/:id -> soft delete (shows in history)
router.delete('/:id', deleteReminder);
// POST   /reminders/:id/log { scheduled_for, status: done|skipped|rescheduled|undo, rescheduled_to? }
router.post('/:id/log', logReminder);
// DELETE /reminders/:id/history?scheduled_for=ISO -> hide one ticked occurrence from History > Completed
router.delete('/:id/history', hideHistoryEntry);
// DELETE /reminders/:id/permanent -> remove a deleted reminder from History > Deleted for good
router.delete('/:id/permanent', deleteReminderForever);

module.exports = router;
