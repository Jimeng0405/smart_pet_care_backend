// Handlers (business logic) for the /auth routes.
// Firebase handles sign up / sign in on the client; this controller keeps a
// matching row in our own PostgreSQL `users` table so the rest of the app
// can store data (pets, records, ...) against a local user id.

const pool = require('../config/db');
const { removeStaleDuplicates } = require('../services/userCleanup');
const { normalizePhone } = require('../utils/phone');

// firebase sign in provider -> users.login_type
const LOGIN_TYPES = {
  password: 1,
  phone: 2,
  'google.com': 3,
};
// any other provider (e.g. facebook, anonymous) is not supported and gets rejected

// convert a database row into the user object sent back to the client
// (renames columns like firebase_uid -> open_id and hides internal fields such as timestamps)
function toUserProfile(row) {
  return {
    id: row.id,
    open_id: row.firebase_uid,
    name: row.name,
    email: row.email,
    phone: row.phone,
    avatar: row.avatar,
    description: row.description,
    type: row.login_type,
    email_verified: row.email_verified,
    contact_channels: row.contact_channels || [],
    show_contact: row.show_contact,
    notification_settings: row.notification_settings,
    language: row.language,
  };
}

// POST /auth/sync : create or update the users row of the signed in Firebase user
// Called by the app right after every successful Firebase sign in.
// Expects verifyFirebaseToken to have run first, so req.firebaseUser holds the decoded token.
// Optional body: { name, avatar } , only used while the user has none saved yet
// (after that the profile page owns them , see PUT /me).
async function syncUser(req, res) {
  // decoded Firebase ID token (set by verifyFirebaseToken)
  const token = req.firebaseUser;
  const body = req.body || {};

  // work out how the user signed in (email/password, phone or Google)
  const loginType = LOGIN_TYPES[token.firebase?.sign_in_provider];
  if (!loginType) {
    return res.status(400).json({ code: 400, msg: 'Unsupported sign in method', data: null });
  }

  // email & password accounts must verify their email before using the app
  if (loginType === LOGIN_TYPES.password && !token.email_verified) {
    return res.status(403).json({ code: 403, msg: 'Please verify your email address first', data: null });
  }

  // uid / email / phone / verified come from the verified token , not the request body
  // name / avatar: prefer what the client sent, fall back to the Firebase profile
  // the order must match $1..$7 in the query below
  const values = [
    token.uid,
    body.name || token.name || null,
    token.email || null,
    token.phone_number || null,
    body.avatar || token.picture || null,
    loginType,
    token.email_verified === true,
  ];

  try {
    // upsert in one query:
    // - new firebase_uid      -> INSERT a new user
    // - existing firebase_uid -> UPDATE that user instead (ON CONFLICT needs a UNIQUE constraint on firebase_uid)
    // COALESCE keeps the old value when the new one is NULL, so a missing name/avatar never wipes saved data
    // name / avatar : the saved value wins , so an edit on the profile page survives the next Google sign in
    // RETURNING * gives back the final row so we can send it to the client
    const { rows, rowCount } = await pool.query(
      `INSERT INTO users
         (firebase_uid, name, email, phone, avatar, login_type, email_verified)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (firebase_uid) DO UPDATE SET
         name              = COALESCE(users.name, EXCLUDED.name),
         email             = COALESCE(EXCLUDED.email, users.email),
         phone             = COALESCE(EXCLUDED.phone, users.phone),
         avatar            = COALESCE(users.avatar, EXCLUDED.avatar),
         login_type        = EXCLUDED.login_type,
         email_verified    = EXCLUDED.email_verified,
         last_login_at     = NOW(),
         updated_at        = NOW()
       RETURNING *`,
      values,
    );

    // the same person may have had an account that was deleted in Firebase and signed up
    // again : remove that old row so there are no duplicates (never blocks the sign in)
    try {
      await removeStaleDuplicates({ uid: token.uid, email: token.email, phone: token.phone_number });
    } catch (cleanupErr) {
      console.error('removeStaleDuplicates failed:', cleanupErr.message);
    }

    return res.status(200).json({ code: 200, msg: 'User synced', data: toUserProfile(rows[0]) });
  } catch (err) {
    // database error: log the details on the server, send a generic message to the client
    console.error('syncUser failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

// POST /auth/register : right after an email & password sign up , before the email is verified
// body : { name, phone } , saves the phone typed on the Register page (Firebase can't keep it)
// the user still can't use the app until the email is verified (see syncUser / loadUser)
async function registerUser(req, res) {
  const token = req.firebaseUser;
  const body = req.body || {};

  if (token.firebase?.sign_in_provider !== 'password') {
    return res.status(400).json({ code: 400, msg: 'Only email accounts register here', data: null });
  }
  const phone = normalizePhone(body.phone);
  if (!phone) {
    return res.status(400).json({ code: 400, msg: 'Please enter a valid phone number', data: null });
  }
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 100) : null;

  try {
    await pool.query(
      `INSERT INTO users (firebase_uid, name, email, phone, login_type, email_verified)
       VALUES ($1, $2, $3, $4, $5, FALSE)
       ON CONFLICT (firebase_uid) DO UPDATE SET
         name       = COALESCE(users.name, EXCLUDED.name),
         phone      = EXCLUDED.phone,
         updated_at = NOW()`,
      [token.uid, name || token.name || null, token.email || null, phone, LOGIN_TYPES.password],
    );
    return res.status(200).json({ code: 200, msg: 'Registered', data: null });
  } catch (err) {
    console.error('registerUser failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

module.exports = { syncUser, registerUser, toUserProfile };
