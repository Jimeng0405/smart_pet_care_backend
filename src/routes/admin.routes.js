// Routes for admins (the coming admin website) , mounted under /admin in app.js.
// Every route : signed in + users.is_admin (scripts/makeAdmin.js).

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const requireAdmin = require('../middleware/requireAdmin');
const places = require('../controllers/adminPlaces.controller');

const router = express.Router();
router.use(verifyFirebaseToken, loadUser, requireAdmin);

// vet clinics / pet hotels (the places table , filled from TomTom) : list , verify , hide
router.get('/places', places.listPlaces);
router.patch('/places/:id', places.updatePlace);

module.exports = router;
