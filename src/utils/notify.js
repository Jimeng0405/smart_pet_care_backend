// In-app notifications (the bell on Home) live in Firestore : notifications/{auto id}
//   { uid (who gets it) , type , title , body , animal_id? , photo? ,
//     actor_uid? , actor_name? , actor_avatar? , read: false , created_at }
// Written here with firebase-admin (skips the rules) , the app reads its own live and marks them read.
// A failed write never fails the request , it is only logged.

const { FieldValue } = require('firebase-admin/firestore');
const { firestore } = require('../config/firebase');

async function notifyUser(uid, notification) {
  if (!uid) return;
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

module.exports = { notifyUser };
