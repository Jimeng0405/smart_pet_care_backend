// Removes users rows whose Firebase account was deleted (in the Firebase console , ...).
// Usage: node scripts/cleanupUsers.js         -> only lists them (nothing is deleted)
//        node scripts/cleanupUsers.js --yes   -> deletes them , with their pets , reminders ,
//                                                listings (and photos) , chats ...
// demo-* accounts from the seed scripts are kept.

require('dotenv').config({ quiet: true });
const pool = require('../src/config/db');
const { findMissingInFirebase, deleteUsers } = require('../src/services/userCleanup');

async function main() {
  const confirm = process.argv.includes('--yes');
  const { rows } = await pool.query(
    `SELECT u.id, u.firebase_uid, u.name, u.email, u.phone,
            (SELECT COUNT(*) FROM pets p WHERE p.user_id = u.id) AS pets,
            (SELECT COUNT(*) FROM listings l WHERE l.user_id = u.id) AS listings
       FROM users u ORDER BY u.id`,
  );
  const missing = await findMissingInFirebase(rows);

  if (missing.length === 0) {
    console.log('Every user still has a Firebase account. Nothing to clean up.');
  } else {
    console.log(`${missing.length} user(s) no longer in Firebase Auth:`);
    for (const r of missing) {
      console.log(
        `  #${r.id}  ${(r.name || '-').padEnd(16)} ${(r.email || r.phone || '').padEnd(32)} pets ${r.pets}  listings ${r.listings}`,
      );
    }
    if (confirm) {
      const deleted = await deleteUsers(missing.map((r) => r.id));
      console.log(`Deleted ${deleted} user(s) and their data.`);
    } else {
      console.log('Nothing deleted. Run again with --yes to delete them.');
    }
  }
  await pool.end();
}

main().catch(async (err) => {
  console.error('Cleanup failed:', err.message);
  await pool.end().catch(() => {});
  process.exit(1);
});
