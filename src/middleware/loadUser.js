// Express middleware that finds our own users row for the signed in Firebase user.
// Must run after verifyFirebaseToken (it needs req.firebaseUser).
// Puts the local user id on req.userId so controllers can query pets, reminders, ...

const pool = require('../config/db');

async function loadUser(req, res, next) {
  try {
    const { rows } = await pool.query('SELECT id FROM users WHERE firebase_uid = $1', [
      req.firebaseUser.uid,
    ]);

    // signed in to Firebase but never called POST /auth/sync
    if (rows.length === 0) {
      return res.status(403).json({ code: 403, msg: 'User not found. Please sign in again', data: null });
    }

    // BIGSERIAL comes back as a string from pg
    req.userId = rows[0].id;
    return next();
  } catch (err) {
    console.error('loadUser failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

module.exports = loadUser;
