// Express middleware that finds our own users row for the signed in Firebase user.
// Must run after verifyFirebaseToken (it needs req.firebaseUser).
// Puts the local user id on req.userId so controllers can query pets, reminders, ...

const pool = require('../config/db');

async function loadUser(req, res, next) {
  const token = req.firebaseUser;
  // email accounts have a row from POST /auth/register , but may only use the app once verified
  if (token.firebase?.sign_in_provider === 'password' && !token.email_verified) {
    return res.status(403).json({ code: 403, msg: 'Please verify your email address first', data: null });
  }
  try {
    const { rows } = await pool.query('SELECT id, suspended, suspended_reason FROM users WHERE firebase_uid = $1', [
      req.firebaseUser.uid,
    ]);

    // signed in to Firebase but never called POST /auth/sync
    if (rows.length === 0) {
      return res.status(403).json({ code: 403, msg: 'User not found. Please sign in again', data: null });
    }

    // suspended on the admin website : refused at once (the Firebase account is disabled too ,
    // but a token that was already given out stays valid for up to an hour)
    if (rows[0].suspended) {
      const reason = rows[0].suspended_reason ? `: ${rows[0].suspended_reason}` : '';
      return res.status(403).json({ code: 403, msg: `Your account has been suspended${reason}`, data: null });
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
