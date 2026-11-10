// One-off script : make a user an admin (or remove it) until the admin website has its own login.
// Usage: node scripts/makeAdmin.js you@example.com          -> admin
//        node scripts/makeAdmin.js you@example.com --remove -> not admin
// The user must have signed in to the app once (so the users row exists).

require('dotenv').config();
const pool = require('../src/config/db');

async function main() {
  const email = process.argv[2];
  const remove = process.argv.includes('--remove');
  if (!email) throw new Error('Usage: node scripts/makeAdmin.js <email> [--remove]');

  const { rows } = await pool.query(
    'UPDATE users SET is_admin = $2, updated_at = NOW() WHERE LOWER(email) = LOWER($1) RETURNING id, name, email',
    [email, !remove],
  );
  if (rows.length === 0) throw new Error(`No user with email ${email}`);
  for (const user of rows) {
    console.log(`${user.email} (id ${user.id}) is ${remove ? 'no longer an admin' : 'now an admin'}`);
  }
  await pool.end();
}

main().catch(async (err) => {
  console.error('makeAdmin failed:', err.message);
  await pool.end();
  process.exit(1);
});
