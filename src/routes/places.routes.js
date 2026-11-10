// Routes for map search (vet clinics , pet hotels : TomTom + the places table), mounted under /places in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { listPlaces } = require('../controllers/places.controller');

const router = express.Router();

// GET /places?type=vet|hotel&lat&lng&radius=2000|5000|10000|20000 -> places near the point
router.get('/', verifyFirebaseToken, loadUser, listPlaces);

module.exports = router;
