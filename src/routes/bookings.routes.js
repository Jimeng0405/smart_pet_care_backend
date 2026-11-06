// Routes for bookings (vet , hotel , sitter), mounted under /bookings in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
  listBookings,
  getBooking,
  createBooking,
  cancelBooking,
  acceptBooking,
  rejectBooking,
  startBooking,
  completeBooking,
  openChat,
  notifyChat,
} = require('../controllers/bookings.controller');

const router = express.Router();

// every /bookings route needs a signed in, synced user
router.use(verifyFirebaseToken, loadUser);

// GET  /bookings?type=vet|hotel|sitter -> my bookings as an owner
router.get('/', listBookings);
// POST /bookings { type, pet_ids, start_at, ... } -> vet / hotel saved , sitter request sent
router.post('/', createBooking);
// GET  /bookings/:id -> detail + status timeline (owner or sitter)
router.get('/:id', getBooking);
// POST /bookings/:id/cancel { reason? } -> owner
router.post('/:id/cancel', cancelBooking);
// POST /bookings/:id/accept|reject|start|complete { note? } -> sitter
router.post('/:id/accept', acceptBooking);
router.post('/:id/reject', rejectBooking);
router.post('/:id/start', startBooking);
router.post('/:id/complete', completeBooking);
// POST /bookings/:id/chat -> the Firestore chat room of a sitter booking (owner or sitter)
router.post('/:id/chat', openChat);
// POST /bookings/:id/chat/notify { text } -> push the message to the other side
router.post('/:id/chat/notify', notifyChat);

module.exports = router;
