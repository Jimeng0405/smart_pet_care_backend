// Dev-only script: adds demo pets + reminders to one account so the home dashboard has data.
// Usage: node scripts/seedDemo.js <email>
// The user must have signed in on the app at least once (so the users row exists).
// Running it again replaces the demo pets (Milo , Luna , Mochi) of that user.
// Times use this computer's timezone , run it on the same timezone as the phone.

require('dotenv').config();
const pool = require('../src/config/db');

const DEMO_PET_NAMES = ['Milo', 'Luna', 'Mochi'];

// local time `days` from today at hh:mm
function at(days, hh, mm = 0) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hh, mm, 0, 0);
  return d;
}

// date `years` / `months` ago as 'YYYY-MM-DD'
function dobAgo(years, months) {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years, d.getMonth() - months);
  return d.toISOString().slice(0, 10);
}

async function insertPet(client, userId, pet) {
  const { rows } = await client.query(
    `INSERT INTO pets (user_id, name, species, breed, dob, photo_url)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [userId, pet.name, pet.species, pet.breed, pet.dob, pet.photo_url || null],
  );
  return rows[0].id;
}

async function insertReminder(client, userId, petId, r) {
  await client.query(
    `INSERT INTO reminders (user_id, pet_id, title, type, notes, location, portion, dose,
                            start_at, repeat, repeat_every, repeat_days)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      userId,
      petId,
      r.title,
      r.type,
      r.notes || null,
      r.location || null,
      r.portion || null,
      r.dose || null,
      r.start_at,
      r.repeat || 'none',
      r.repeat_every || null,
      r.repeat_days || null,
    ],
  );
}

async function main() {
  const email = process.argv[2];
  if (!email) {
    throw new Error('Usage: node scripts/seedDemo.js <email>');
  }

  const { rows: users } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  if (users.length === 0) {
    throw new Error(`No user with email ${email}. Sign in on the app first`);
  }
  const userId = users[0].id;

  // one transaction , so a failure leaves nothing half inserted
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // reminders and logs are removed by ON DELETE CASCADE
    await client.query('DELETE FROM pets WHERE user_id = $1 AND name = ANY($2)', [
      userId,
      DEMO_PET_NAMES,
    ]);

    const miloId = await insertPet(client, userId, {
      name: 'Milo',
      species: 'Dog',
      breed: 'Golden Retriever',
      dob: dobAgo(2, 3),
    });
    const lunaId = await insertPet(client, userId, {
      name: 'Luna',
      species: 'Cat',
      breed: 'British Shorthair',
      dob: dobAgo(0, 8),
    });
    const mochiId = await insertPet(client, userId, {
      name: 'Mochi',
      species: 'Rabbit',
      breed: 'Holland Lop',
      dob: dobAgo(1, 2),
    });

    const miloReminders = [
      { title: 'Morning feeding', type: 'feeding', portion: '1 cup dry food', start_at: at(-7, 8), repeat: 'daily' },
      // Mon , Wed , Fri
      { title: 'Evening walk', type: 'walk', start_at: at(-7, 18, 30), repeat: 'weekly', repeat_days: [1, 3, 5] },
      // one-off from yesterday , shows as overdue until ticked
      { title: 'Heartworm pill', type: 'medication', dose: '1 chewable tablet with food', start_at: at(-1, 9) },
      { title: 'Bath & brush', type: 'bath', start_at: at(0, 15) },
      { title: 'Nail trim', type: 'nail', start_at: at(-3, 17), repeat: 'interval', repeat_every: 14 },
      {
        title: 'Annual checkup',
        type: 'appointment',
        location: 'Happy Paws Vet Clinic',
        start_at: at(2, 10, 30),
      },
      { title: 'Grooming salon', type: 'appointment', location: 'Pet Spa KL', start_at: at(9, 14) },
      {
        title: 'Rabies booster',
        type: 'appointment',
        location: 'Happy Paws Vet Clinic',
        start_at: at(20, 11),
      },
    ];
    const lunaReminders = [
      { title: 'Breakfast', type: 'feeding', portion: '40 g wet food', start_at: at(-30, 7, 30), repeat: 'daily' },
      { title: 'Dinner', type: 'feeding', portion: '40 g wet food', start_at: at(-30, 19), repeat: 'daily' },
      { title: 'Deworming', type: 'deworming', start_at: at(-60, 9), repeat: 'interval', repeat_every: 90 },
      { title: 'Flea treatment', type: 'medication', start_at: at(0, 20), repeat: 'monthly' },
      {
        title: 'Dental check',
        type: 'appointment',
        location: 'Meow Care Clinic',
        start_at: at(5, 16),
      },
    ];

    for (const r of miloReminders) await insertReminder(client, userId, miloId, r);
    const mochiReminders = [
      { title: 'Hay & pellets', type: 'feeding', portion: '1/4 cup pellets + unlimited hay', start_at: at(-14, 8, 30), repeat: 'daily' },
      { title: 'Fresh greens', type: 'feeding', portion: '1 cup leafy greens', start_at: at(-14, 18), repeat: 'daily' },
      // Sat
      { title: 'Brushing', type: 'grooming', start_at: at(-10, 10), repeat: 'weekly', repeat_days: [6] },
      { title: 'Vitamin drops', type: 'medication', dose: '2 drops in water, as the vet said', start_at: at(-5, 9), repeat: 'interval', repeat_every: 3 },
      {
        title: 'Myxomatosis vaccine',
        type: 'vaccination',
        location: 'Happy Paws Vet Clinic',
        start_at: at(12, 15),
      },
    ];

    for (const r of lunaReminders) await insertReminder(client, userId, lunaId, r);
    for (const r of mochiReminders) await insertReminder(client, userId, mochiId, r);

    await client.query('COMMIT');
    console.log(`Demo data added for ${email}: Milo (#${miloId}) , Luna (#${lunaId}) , Mochi (#${mochiId})`);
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
