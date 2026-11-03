// Routes for pets, mounted under /pets in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { listPets } = require('../controllers/pets.controller');

const router = express.Router();

// GET /pets -> the signed in user's pets
router.get('/', verifyFirebaseToken, loadUser, listPets);

module.exports = router;
