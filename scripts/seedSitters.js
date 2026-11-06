// Dev-only script: adds approved demo sitters (with services , reviews and a few busy days)
// around a location , so the sitter list has data.
// Usage: node scripts/seedSitters.js [lat] [lng]     (default : Kuala Lumpur)
// Running it again replaces the demo sitters. They can't sign in (fake Firebase uid) ,
// use scripts/makeSitter.js to turn a real account into a sitter for the sitter side.

require('dotenv').config();
const pool = require('../src/config/db');

const DEMO_UID_PREFIX = 'demo-sitter-';
const DEMO_OWNER_UID = 'demo-owner';

const SITTERS = [
  {
    name: 'Aisyah Rahman',
    bio: 'Vet nursing student who grew up with three dogs. Calm with nervous pets and happy to send photo updates.',
    experience_years: 4,
    animal_types: ['dog', 'cat'],
    service_area: 'Bangsar, Mid Valley',
    offset: [0.012, -0.018],
    services: [
      ['walking', 25, 'hour'],
      ['home_visit', 40, 'visit'],
      ['feeding', 20, 'visit'],
    ],
    ratings: [5, 5, 4],
  },
  {
    name: 'Daniel Lim',
    bio: 'Work from home, have a fenced garden. Your dog can stay with me and my retired greyhound.',
    experience_years: 6,
    animal_types: ['dog'],
    service_area: 'Petaling Jaya, SS2',
    offset: [-0.025, -0.06],
    services: [
      ['sitter_place', 80, 'night'],
      ['overnight', 100, 'night'],
      ['walking', 30, 'hour'],
    ],
    ratings: [5, 4, 5, 5],
  },
  {
    name: 'Priya Nair',
    bio: 'Cat lover (two of my own). Feeding, litter, play time and medicine if needed.',
    experience_years: 3,
    animal_types: ['cat', 'rabbit'],
    service_area: 'Cheras, Taman Connaught',
    offset: [-0.06, 0.04],
    services: [
      ['feeding', 18, 'visit'],
      ['home_visit', 35, 'visit'],
    ],
    ratings: [5, 5],
  },
  {
    name: 'Jason Wong',
    bio: 'Part-time sitter, weekends and evenings. Experienced with birds and small animals.',
    experience_years: 2,
    animal_types: ['bird', 'rabbit', 'hamster', 'cat'],
    service_area: 'Kepong, Desa ParkCity',
    offset: [0.07, -0.04],
    services: [
      ['home_visit', 30, 'visit'],
      ['feeding', 15, 'visit'],
      ['overnight', 90, 'night'],
    ],
    ratings: [4, 3],
  },
  {
    name: 'Mei Ling Tan',
    bio: 'Pet first aid certified. Long walks for active dogs, gentle care for seniors.',
    experience_years: 8,
    animal_types: ['dog', 'cat'],
    service_area: 'Mont Kiara, Sri Hartamas',
    offset: [0.035, -0.035],
    services: [
      ['walking', 35, 'hour'],
      ['overnight', 120, 'night'],
      ['home_visit', 45, 'visit'],
    ],
    ratings: [5, 5, 5, 4, 5],
  },
];

const COMMENTS = {
  5: ['Amazing care, sent photos every visit!', 'My dog loved her. Will book again.', 'Very reliable and kind.'],
  4: ['Good service, a bit late once.', 'Friendly and careful with my cat.'],
  3: ['Okay, but replies slowly.'],
};

// 'YYYY-MM-DD' `days` from today
function dayFromToday(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

async function upsertUser(client, uid, name) {
  const { rows } = await client.query(
    `INSERT INTO users (firebase_uid, name, email, login_type, email_verified)
     VALUES ($1, $2, $3, 1, TRUE)
     ON CONFLICT (firebase_uid) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [uid, name, `${uid}@example.com`],
  );
  return rows[0].id;
}

async function main() {
  const lat = Number(process.argv[2] ?? 3.139);
  const lng = Number(process.argv[3] ?? 101.6869);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error('Usage: node scripts/seedSitters.js [lat] [lng]');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // profiles , services , bookings with them and reviews go with the users (CASCADE)
    await client.query('DELETE FROM users WHERE firebase_uid LIKE $1 OR firebase_uid = $2', [
      `${DEMO_UID_PREFIX}%`,
      DEMO_OWNER_UID,
    ]);

    // the past bookings the reviews belong to
    const ownerId = await upsertUser(client, DEMO_OWNER_UID, 'Demo Owner');
    const { rows: petRows } = await client.query(
      `INSERT INTO pets (user_id, name, species) VALUES ($1, 'Biscuit', 'Dog') RETURNING id`,
      [ownerId],
    );
    const petId = petRows[0].id;

    for (const [i, s] of SITTERS.entries()) {
      const userId = await upsertUser(client, `${DEMO_UID_PREFIX}${i + 1}`, s.name);
      const { rows } = await client.query(
        `INSERT INTO sitter_profiles (user_id, bio, experience_years, animal_types, service_area, lat, lng, approved)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE) RETURNING id`,
        [userId, s.bio, s.experience_years, s.animal_types, s.service_area, lat + s.offset[0], lng + s.offset[1]],
      );
      const sitterId = rows[0].id;

      for (const [service, price, unit] of s.services) {
        await client.query(
          'INSERT INTO sitter_services (sitter_id, service, price, unit) VALUES ($1, $2, $3, $4)',
          [sitterId, service, price, unit],
        );
      }

      // a couple of busy days in the next two weeks
      for (const days of [3 + i, 10 + i]) {
        await client.query('INSERT INTO sitter_unavailable_dates (sitter_id, date) VALUES ($1, $2)', [
          sitterId,
          dayFromToday(days),
        ]);
      }

      for (const [j, rating] of s.ratings.entries()) {
        const start = new Date(Date.now() - (j + 1) * 9 * 24 * 3600 * 1000);
        const { rows: booking } = await client.query(
          `INSERT INTO bookings (user_id, type, status, sitter_id, service, start_at, end_at, price)
           VALUES ($1, 'sitter', 'completed', $2, $3, $4, $5, $6) RETURNING id`,
          [ownerId, sitterId, s.services[0][0], start, new Date(start.getTime() + 3600 * 1000), s.services[0][1]],
        );
        await client.query('INSERT INTO booking_pets (booking_id, pet_id) VALUES ($1, $2)', [booking[0].id, petId]);
        const comments = COMMENTS[rating] || [null];
        await client.query(
          `INSERT INTO reviews (booking_id, sitter_id, user_id, rating, comment, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [booking[0].id, sitterId, ownerId, rating, comments[j % comments.length], start],
        );
      }
    }

    await client.query('COMMIT');
    console.log(`${SITTERS.length} demo sitters added around ${lat}, ${lng}`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await pool.end();
}

main().catch(async (err) => {
  console.error('Seed failed:', err.message);
  await pool.end();
  process.exit(1);
});
