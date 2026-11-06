// Routes for authentication, mounted under /auth in app.js.
// Each route lists its middleware in order: the request goes through
// verifyFirebaseToken first, and only reaches the controller if the token is valid.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const { syncUser, registerUser } = require('../controllers/auth.controller');

const router = express.Router();

// POST /auth/sync -> verify Firebase token -> create / update the user in our database
router.post('/sync', verifyFirebaseToken, syncUser);

// POST /auth/register -> verify Firebase token -> save the phone typed on the Register page
router.post('/register', verifyFirebaseToken, registerUser);

module.exports = router;
