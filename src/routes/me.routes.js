// Routes for the signed in user's own profile, mounted under /me in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { getMe, updateMe, deleteMe } = require('../controllers/me.controller');

const router = express.Router();

// GET /me -> profile + settings
router.get('/', verifyFirebaseToken, loadUser, getMe);
// PUT /me -> edit profile / settings (only the fields sent)
router.put('/', verifyFirebaseToken, loadUser, updateMe);
// DELETE /me -> delete the account (needs a recent sign in)
router.delete('/', verifyFirebaseToken, loadUser, deleteMe);

module.exports = router;
