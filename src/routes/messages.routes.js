// Routes for the chats in Messages (sitters , Marketplace , Community) , mounted under /messages in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { notifyMessage } = require('../controllers/messages.controller');

const router = express.Router();
router.use(verifyFirebaseToken, loadUser);

// POST /messages/:chatId/notify { text } -> push the new message to the other member
router.post('/:chatId/notify', notifyMessage);

module.exports = router;
