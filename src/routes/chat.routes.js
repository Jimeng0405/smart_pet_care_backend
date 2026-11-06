// Routes for PetBot (AI pet care chatbot), mounted under /chat in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
  listFaqs,
  listConversations,
  getConversation,
  renameConversation,
  deleteConversation,
  sendMessage,
} = require('../controllers/chat.controller');

const router = express.Router();

// every /chat route needs a signed in, synced user
router.use(verifyFirebaseToken, loadUser);

// GET    /chat/faqs?tz_offset=480 -> 5 random suggested questions + today's AI usage
router.get('/faqs', listFaqs);
// GET    /chat/conversations -> chat history , latest first
router.get('/conversations', listConversations);
// GET    /chat/conversations/:id -> one conversation + its messages
router.get('/conversations/:id', getConversation);
// PUT    /chat/conversations/:id { title } -> rename
router.put('/conversations/:id', renameConversation);
// DELETE /chat/conversations/:id
router.delete('/conversations/:id', deleteConversation);
// POST   /chat/messages { message, conversation_id?, faq_id?, tz_offset }
router.post('/messages', sendMessage);

module.exports = router;
