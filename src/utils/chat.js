// Chat rooms of sitter bookings live in Firestore : booking_chats/{bookingId}
//   { booking_id , members: [owner uid , sitter uid] , names: { uid: name } , ... }
//   booking_chats/{bookingId}/messages/{auto id} -> { sender , text , created_at }
// The room is made here (not by the app) , so firestore.rules can trust `members`.

const { firestore } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');

// owner / sitter : { uid , name }
async function ensureChatRoom(bookingId, owner, sitter) {
  try {
    await firestore
      .collection('booking_chats')
      .doc(String(bookingId))
      .set(
        {
          booking_id: Number(bookingId),
          members: [owner.uid, sitter.uid],
          names: { [owner.uid]: owner.name || 'Owner', [sitter.uid]: sitter.name || 'Sitter' },
          created_at: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
    return true;
  } catch (err) {
    // Firestore not enabled on the project , the booking still works without chat
    console.error('ensureChatRoom failed:', err.message);
    return false;
  }
}

module.exports = { ensureChatRoom };
