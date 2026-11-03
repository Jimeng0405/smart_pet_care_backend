// Routes for today's tasks (reminder occurrences), mounted under /tasks in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { getTasks, completeTask, uncompleteTask } = require('../controllers/tasks.controller');

const router = express.Router();

// every /tasks route needs a signed in, synced user
router.use(verifyFirebaseToken, loadUser);

// GET /tasks?date=today&tz_offset=480&pet_id=1 -> tasks for that day + next 3 appointments
router.get('/', getTasks);
// POST /tasks/complete   { reminder_id, scheduled_for } -> tick
router.post('/complete', completeTask);
// POST /tasks/uncomplete { reminder_id, scheduled_for } -> untick
router.post('/uncomplete', uncompleteTask);

module.exports = router;
