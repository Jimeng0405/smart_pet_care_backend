// Keeps the users table in step with Firebase Authentication.
//
// Deleting a user in the Firebase console does NOT touch PostgreSQL (an auth-delete trigger
// needs Cloud Functions = the paid Blaze plan). The old row would stay , and signing up again
// with the same email makes a second row. So :
//   - POST /auth/sync removes old rows with the same email / phone whose Firebase account is gone
//   - scripts/cleanupUsers.js removes every row whose Firebase account is gone
// Deleting a row also deletes its pets , reminders , chats , listings , community posts
// (ON DELETE CASCADE) and their photo files on disk.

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

// every photo file of these users : profile photo , pets , marketplace listings , lost & found posts , adoption listings
// (full urls are skipped by deleteUploadedPhotos , only our own files are removed)
// (read before the rows are deleted , the image rows go with ON DELETE CASCADE)
async function photoUrlsOfUsers(userIds, db = pool) {
  const { rows } = await db.query(
    `SELECT avatar AS url FROM users WHERE id = ANY($1) AND avatar <> ''
     UNION ALL
     SELECT photo_url FROM pets WHERE user_id = ANY($1) AND photo_url IS NOT NULL
     UNION ALL
     SELECT i.url FROM listing_images i JOIN listings l ON l.id = i.listing_id WHERE l.user_id = ANY($1)
     UNION ALL
     SELECT i.url FROM post_images i JOIN lost_found_posts p ON p.id = i.post_id WHERE p.user_id = ANY($1)
     UNION ALL
     SELECT i.url FROM adoption_images i JOIN adoption_animals a ON a.id = i.animal_id WHERE a.user_id = ANY($1)`,
    [userIds],
  );
  return rows.map((r) => r.url);
}

// hard delete users rows + everything that cascades , and their photo files
async function deleteUsers(userIds) {
  if (userIds.length === 0) return 0;
  const photos = await photoUrlsOfUsers(userIds);
  const { rowCount } = await pool.query('DELETE FROM users WHERE id = ANY($1)', [userIds]);
  deleteListingPhotos(photos);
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

module.exports = { findMissingInFirebase, deleteUsers, removeStaleDuplicates, photoUrlsOfUsers };
