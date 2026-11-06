// Routes for push tokens, mounted under /devices in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { saveDevice, deleteDevice } = require('../controllers/devices.controller');

const router = express.Router();
router.use(verifyFirebaseToken, loadUser);

// POST   /devices { token, platform } -> after signing in / when FCM gives a new token
router.post('/', saveDevice);
// DELETE /devices { token } -> before signing out
router.delete('/', deleteDevice);

module.exports = router;
