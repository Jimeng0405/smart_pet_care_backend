// Handlers for the /messages routes : pushes for the chats in Messages.
// The chats themselves live in Firestore (chats/{chatId} , written by the app) ,
// so this only sends the push to the other member , like WhatsApp.

const pool = require('../config/db');
const { firestore } = require('../config/firebase');
const { sendToUser } = require('../utils/push');
const { badRequest, forbidden, notFound, serverError, optionalText } = require('../utils/request');

const PREVIEW_LENGTH = 120;

// POST /messages/:chatId/notify { text } -> push a new message to the other member
// Skipped when they turned off chat notifications (or all notifications) in Settings.
async function notifyMessage(req, res) {
  const chatId = String(req.params.chatId || '');
  // Firestore ids can't contain '/'
  if (!chatId || chatId.length > 200 || chatId.includes('/')) return badRequest(res, 'Invalid chat');
  const text = optionalText(req.body, 'text', 2000);
  if (text.error || !text.value) return badRequest(res, text.error || 'text is required');

  try {
    const doc = await firestore.collection('chats').doc(chatId).get();
    if (!doc.exists) return notFound(res, 'Chat not found');
    const chat = doc.data();
    const me = req.firebaseUser.uid;
    const members = Array.isArray(chat.members) ? chat.members : [];
    if (!members.includes(me)) return forbidden(res, 'You are not in this chat');
    const otherUid = members.find((m) => m !== me);
    if (!otherUid) return res.status(200).json({ code: 200, msg: 'OK', data: null });

    const { rows } = await pool.query(
      'SELECT id, notification_settings FROM users WHERE firebase_uid = $1',
      [otherUid],
    );
    const other = rows[0];
    const settings = other?.notification_settings || {};
    if (other && settings.enabled !== false && settings.chat !== false) {
      const preview = text.value.length > PREVIEW_LENGTH ? `${text.value.slice(0, PREVIEW_LENGTH - 3)}...` : text.value;
      sendToUser(other.id, {
        title: chat.names?.[me] || 'New message',
        body: preview,
        data: { type: 'message', chat_id: chatId },
      });
    }
    return res.status(200).json({ code: 200, msg: 'OK', data: null });
  } catch (err) {
    return serverError(res, 'notifyMessage', err);
  }
}

module.exports = { notifyMessage };
