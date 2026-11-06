// Routes for sitters , mounted in app.js under
//   /sitters : owners browsing approved sitters
//   /sitter  : the signed in user's own sitter profile , availability and requests

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
  listSitters,
  getSitter,
  getMyProfile,
  saveMyProfile,
  saveAvailability,
} = require('../controllers/sitters.controller');
const { listSitterRequests } = require('../controllers/bookings.controller');

const sittersRouter = express.Router();
sittersRouter.use(verifyFirebaseToken, loadUser);
// GET /sitters?lat&lng&q&service&animal&max_price&min_rating&date
sittersRouter.get('/', listSitters);
// GET /sitters/:id?lat&lng -> profile , services , reviews , unavailable days
sittersRouter.get('/:id', getSitter);

const sitterRouter = express.Router();
sitterRouter.use(verifyFirebaseToken, loadUser);
// GET /sitter/me -> my sitter profile , null when I am not a sitter
sitterRouter.get('/me', getMyProfile);
// PUT /sitter/me { bio, experience_years, animal_types, service_area, lat, lng, services }
sitterRouter.put('/me', saveMyProfile);
// PUT /sitter/availability { dates: ['2026-11-20', ...] } -> my unavailable days
sitterRouter.put('/availability', saveAvailability);
// GET /sitter/requests -> bookings made with me
sitterRouter.get('/requests', listSitterRequests);

module.exports = { sittersRouter, sitterRouter };
