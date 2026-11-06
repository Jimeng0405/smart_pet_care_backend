// Dev-only script: turns a real account into an approved sitter (stands in for the admin website).
// Usage: node scripts/makeSitter.js <email> [lat] [lng]
// The user must have signed in on the app at least once (so the users row exists).
// An existing profile (made in the app with "Become a sitter") is only approved , not changed.

require('dotenv').config();
const pool = require('../src/config/db');

async function main() {
  const email = process.argv[2];
  if (!email) throw new Error('Usage: node scripts/makeSitter.js <email> [lat] [lng]');
  const lat = Number(process.argv[3] ?? 3.139);
  const lng = Number(process.argv[4] ?? 101.6869);

  const { rows: users } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  if (users.length === 0) throw new Error(`No user with email ${email}. Sign in on the app first`);
  const userId = users[0].id;

  const { rows } = await pool.query(
    `INSERT INTO sitter_profiles (user_id, bio, experience_years, animal_types, service_area, lat, lng, approved)
     VALUES ($1, 'Friendly pet sitter (demo profile).', 2, '{dog,cat,rabbit}', 'Kuala Lumpur', $2, $3, TRUE)
     ON CONFLICT (user_id) DO UPDATE SET approved = TRUE, updated_at = NOW()
     RETURNING id, (xmax = 0) AS created`,
    [userId, lat, lng],
  );
  const { id: sitterId, created } = rows[0];

  if (created) {
    for (const [service, price, unit] of [
      ['home_visit', 35, 'visit'],
      ['feeding', 20, 'visit'],
      ['walking', 25, 'hour'],
      ['overnight', 100, 'night'],
    ]) {
      await pool.query(
        'INSERT INTO sitter_services (sitter_id, service, price, unit) VALUES ($1, $2, $3, $4)',
        [sitterId, service, price, unit],
      );
    }
  }

  console.log(`${email} is now an approved sitter (#${sitterId}${created ? ', new profile' : ''})`);
  await pool.end();
}

main().catch(async (err) => {
  console.error('makeSitter failed:', err.message);
  await pool.end();
  process.exit(1);
});
