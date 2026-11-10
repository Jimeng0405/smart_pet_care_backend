// In-app notifications (the bell on Home) live in Firestore : notifications/{auto id}
//   { uid (who gets it) , type , title , body , animal_id? , booking_id? , photo? ,
//     actor_uid? , actor_name? , actor_avatar? , read: false , created_at }
// Written here with firebase-admin (skips the rules) , the app reads its own live and marks them read.
// Every bell notification is also sent as a push (same title / body) to that user's phones ,
// tapping it opens the same page as tapping it in the bell.
// A failed write / push never fails the request , it is only logged.

const { FieldValue } = require('firebase-admin/firestore');
const pool = require('../config/db');
const { firestore } = require('../config/firebase');
const { sendToUser } = require('./push');

async function addToBell(uid, notification) {
  try {
    await firestore.collection('notifications').add({
      ...notification,
      uid,
      read: false,
      created_at: FieldValue.serverTimestamp(),
    });
  } catch (err) {
    console.error('notifyUser failed:', err.message);
  }
}

async function pushTo(uid, { type, title, body, animal_id, booking_id }) {
  try {
    const { rows } = await pool.query('SELECT id FROM users WHERE firebase_uid = $1', [uid]);
    if (rows.length === 0) return;
    await sendToUser(rows[0].id, { title, body, data: { type, animal_id, booking_id } });
  } catch (err) {
    console.error('notifyUser push failed:', err.message);
  }
}

// uid : the Firebase uid of who gets it
async function notifyUser(uid, notification) {
  if (!uid) return;
  await Promise.all([addToBell(uid, notification), pushTo(uid, notification)]);
}

module.exports = { notifyUser };
