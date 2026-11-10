// Routes for sitters , mounted in app.js under
//   /sitters : owners browsing subscribed sitters
//   /sitter  : the signed in user's own sitter profile , subscription and requests

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
  listSitters,
  getSitter,
  getMyProfile,
  saveMyProfile,
  startCheckout,
  syncSubscription,
  cancelSubscription,
  resumeSubscription,
} = require('../controllers/sitters.controller');
const { listSitterRequests } = require('../controllers/bookings.controller');

const sittersRouter = express.Router();
sittersRouter.use(verifyFirebaseToken, loadUser);
// GET /sitters?lat&lng&q&service&animal&max_price&min_rating
sittersRouter.get('/', listSitters);
// GET /sitters/:id?lat&lng -> profile , services , reviews
sittersRouter.get('/:id', getSitter);

const sitterRouter = express.Router();
sitterRouter.use(verifyFirebaseToken, loadUser);
// GET /sitter/me -> my sitter profile , null when I am not a sitter
sitterRouter.get('/me', getMyProfile);
// PUT /sitter/me { bio, experience_years, animal_types, service_area, lat, lng, services }
sitterRouter.put('/me', saveMyProfile);
// POST /sitter/subscription/checkout -> { url } of the Stripe payment page
sitterRouter.post('/subscription/checkout', startCheckout);
// POST /sitter/subscription/sync -> my profile with the latest state from Stripe
sitterRouter.post('/subscription/sync', syncSubscription);
// POST /sitter/subscription/cancel , /resume : stop or keep renewing at the end of the paid period
sitterRouter.post('/subscription/cancel', cancelSubscription);
sitterRouter.post('/subscription/resume', resumeSubscription);
// GET /sitter/requests -> bookings made with me
sitterRouter.get('/requests', listSitterRequests);

module.exports = { sittersRouter, sitterRouter };
