// Keeps the users table in step with Firebase Authentication.
//
// Deleting a user in the Firebase console does NOT touch PostgreSQL (an auth-delete trigger
// needs Cloud Functions = the paid Blaze plan). The old row would stay , and signing up again
// with the same email makes a second row. So :
//   - POST /auth/sync removes old rows with the same email / phone whose Firebase account is gone
//   - scripts/cleanupUsers.js removes every row whose Firebase account is gone
// Deleting a row also deletes its pets , reminders , chats , listings (ON DELETE CASCADE)
// and the listing photo files on disk.

const pool = require('../config/db');
const { auth } = require('../config/firebase');
const { deleteListingPhotos } = require('../utils/uploads');

// demo accounts from the seed scripts have no Firebase account on purpose
const DEMO_PREFIX = 'demo-';
// getUsers accepts at most 100 identifiers per call
const BATCH = 100;

// the rows (of the given ones) whose firebase_uid no longer exists in Firebase Auth
async function findMissingInFirebase(rows) {
  const real = rows.filter((r) => !r.firebase_uid.startsWith(DEMO_PREFIX));
  const missing = [];
  for (let i = 0; i < real.length; i += BATCH) {
    const batch = real.slice(i, i + BATCH);
    const { notFound } = await auth.getUsers(batch.map((r) => ({ uid: r.firebase_uid })));
    const gone = new Set(notFound.map((n) => n.uid));
    missing.push(...batch.filter((r) => gone.has(r.firebase_uid)));
  }
  return missing;
}

// hard delete users rows + everything that cascades , and their listing photos
async function deleteUsers(userIds) {
  if (userIds.length === 0) return 0;
  const { rows: photos } = await pool.query(
    `SELECT i.url FROM listing_images i JOIN listings l ON l.id = i.listing_id
      WHERE l.user_id = ANY($1)`,
    [userIds],
  );
  const { rowCount } = await pool.query('DELETE FROM users WHERE id = ANY($1)', [userIds]);
  deleteListingPhotos(photos.map((p) => p.url));
  return rowCount;
}

// on sign in : other rows with the same email / phone whose Firebase account was deleted
async function removeStaleDuplicates({ uid, email, phone }) {
  if (!email && !phone) return 0;
  const { rows } = await pool.query(
    `SELECT id, firebase_uid FROM users
      WHERE firebase_uid <> $1
        AND firebase_uid NOT LIKE '${DEMO_PREFIX}%'
        AND ((LOWER(email) = LOWER($2)) OR (phone = $3))`,
    [uid, email || null, phone || null],
  );
  if (rows.length === 0) return 0;
  const missing = await findMissingInFirebase(rows);
  const deleted = await deleteUsers(missing.map((r) => r.id));
  if (deleted > 0) {
    console.log(`removed ${deleted} old user row(s) of a deleted Firebase account (${email || phone})`);
  }
  return deleted;
}

module.exports = { findMissingInFirebase, deleteUsers, removeStaleDuplicates };
