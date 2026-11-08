// Dev-only script: adds Lost & Found posts and Stray Adoption listings around Kuala Lumpur ,
// shared out between the real accounts , so two phones can test "I've seen this pet" ,
// "Apply to adopt" , the chat , Reunited and Adopted.
// Usage: node scripts/seedCommunity.js            -> every user except the demo-* accounts
//        node scripts/seedCommunity.js <email>... -> only these users
// Running it again replaces every seeded post (the ones using the seed-*.jpg photos).
// Photos (Wikimedia Commons , free licences) are downloaded once into uploads/community/seed-*.jpg

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');
const { COMMUNITY_DIR } = require('../src/utils/uploads');

const FILE_PATH = 'https://commons.wikimedia.org/wiki/Special:FilePath';

// local name -> Commons file name
const PHOTOS = {
  'seed-golden': 'Golde33443.jpg',
  'seed-labrador': 'YellowLabradorLooking_new.jpg',
  'seed-beagle-puppy': 'Beagle_puppy_Cadet.jpg',
  'seed-shih-tzu': 'Shih-Tzu.JPG',
  'seed-puppy': 'Puppy_on_Halong_Bay.jpg',
  'seed-tabby': 'Cat03.jpg',
  'seed-cat-grey': 'Cat_November_2010-1a.jpg',
  'seed-cat-snow': 'Felis_catus-cat_on_snow.jpg',
  'seed-kitten': 'Kittyply_edit1.jpg',
  'seed-red-kitten': 'Red_Kitten_01.jpg',
  'seed-black-cat': 'Black_cat_eyes.jpg',
  'seed-blue-eyes': 'Tabby_cat_with_blue_eyes-3336579.jpg',
  'seed-ragdoll': 'Juvenile_Ragdoll.jpg',
  'seed-rabbit': 'Rabbit_in_montana.jpg',
};

// hours_ago = when it was last seen
const LOST = [
  {
    pet_name: 'Mochi', species: 'cat', breed: 'Domestic shorthair', colour: 'Grey tabby with white paws',
    special_features: 'Red collar with a small bell. Very shy, may hide under cars.',
    lat: 3.1319, lng: 101.6841, place: 'Near KL Sentral, Jalan Stesen Sentral',
    hours_ago: 5, photos: ['seed-tabby', 'seed-cat-grey'],
  },
  {
    pet_name: 'Buddy', species: 'dog', breed: 'Golden Retriever', colour: 'Golden',
    special_features: 'Blue harness, microchipped. Friendly, answers to "Buddy".',
    lat: 3.1579, lng: 101.7116, place: 'Taman Tasik Titiwangsa, near the lake',
    hours_ago: 26, photos: ['seed-golden'],
  },
  {
    pet_name: 'Luna', species: 'cat', breed: null, colour: 'Black',
    special_features: 'Green eyes, small notch on the left ear.',
    lat: 3.1073, lng: 101.6067, place: 'SS2, Petaling Jaya',
    hours_ago: 60, photos: ['seed-black-cat'],
  },
  {
    pet_name: 'Coco', species: 'dog', breed: 'Shih Tzu', colour: 'White and brown',
    special_features: 'Pink bow on the head, recently groomed. Scared of loud noises.',
    lat: 3.0738, lng: 101.5183, place: 'Section 7, Shah Alam',
    hours_ago: 100, photos: ['seed-shih-tzu'],
  },
  {
    pet_name: 'Snowy', species: 'rabbit', breed: 'Lionhead', colour: 'White and grey',
    special_features: 'Missing a bit of fur on the right side.',
    lat: 3.1466, lng: 101.6155, place: 'Damansara Uptown',
    hours_ago: 170, photos: ['seed-rabbit'],
  },
  {
    pet_name: null, species: 'cat', breed: 'Ragdoll', colour: 'Cream with brown points',
    special_features: 'Blue eyes, very fluffy tail. No collar.',
    lat: 3.0566, lng: 101.5851, place: 'Sunway Pyramid area',
    hours_ago: 400, photos: ['seed-ragdoll'],
  },
];

const ADOPTIONS = [
  {
    name: 'Biscuit', species: 'dog', breed: 'Mixed breed', gender: 'male', age_months: 4,
    vaccinated: true, neutered: false,
    health_notes: 'Healthy, dewormed. First vaccination done, second one due next month.',
    temperament: ['playful', 'friendly', 'energetic'],
    care_needs: 'Needs a home with space to run and someone home most of the day.',
    lat: 3.1390, lng: 101.6869, area: 'Bukit Bintang, Kuala Lumpur',
    days_ago: 1, photos: ['seed-beagle-puppy', 'seed-puppy'],
  },
  {
    name: 'Ginger', species: 'cat', breed: null, gender: 'female', age_months: 3,
    vaccinated: false, neutered: false,
    health_notes: 'Found under a car, slightly underweight but eating well now.',
    temperament: ['playful', 'affectionate'],
    care_needs: 'Kitten food 4 times a day. Must be kept indoors.',
    lat: 3.1186, lng: 101.6779, area: 'Bangsar, Kuala Lumpur',
    days_ago: 2, photos: ['seed-red-kitten', 'seed-kitten'],
  },
  {
    name: 'Shadow', species: 'cat', breed: 'Domestic shorthair', gender: 'male', age_months: 30,
    vaccinated: true, neutered: true,
    health_notes: 'Vet checked, healthy. Neutered last year.',
    temperament: ['calm', 'independent', 'house_trained'],
    care_needs: 'Quiet home preferred. Good with older kids.',
    lat: 3.1025, lng: 101.6406, area: 'Section 14, Petaling Jaya',
    days_ago: 4, photos: ['seed-cat-snow'],
  },
  {
    name: 'Daisy', species: 'dog', breed: 'Labrador mix', gender: 'female', age_months: 60,
    vaccinated: true, neutered: true,
    health_notes: 'Mild skin allergy, needs a special shampoo once a week.',
    temperament: ['friendly', 'calm', 'good_with_kids', 'good_with_dogs'],
    care_needs: 'Two walks a day. Grain-free food.',
    lat: 3.0457, lng: 101.6186, area: 'Puchong, Selangor',
    days_ago: 7, photos: ['seed-labrador'],
  },
  {
    name: 'Blue', species: 'cat', breed: null, gender: 'unknown', age_months: 14,
    vaccinated: true, neutered: false,
    health_notes: null,
    temperament: ['shy', 'affectionate'],
    care_needs: 'Takes a few days to warm up to new people.',
    lat: 3.1714, lng: 101.6979, area: 'Setapak, Kuala Lumpur',
    days_ago: 12, photos: ['seed-blue-eyes'],
  },
  {
    name: 'Old Tom', species: 'cat', breed: null, gender: 'male', age_months: 120,
    vaccinated: true, neutered: true,
    health_notes: 'Senior cat, a few teeth missing. Soft food only.',
    temperament: ['calm', 'good_with_cats'],
    care_needs: 'Looking for a calm retirement home.',
    lat: 3.0733, lng: 101.6074, area: 'Subang Jaya, Selangor',
    days_ago: 20, photos: ['seed-cat-grey'],
  },
];

async function downloadPhotos() {
  for (const [name, file] of Object.entries(PHOTOS)) {
    const target = path.join(COMMUNITY_DIR, `${name}.jpg`);
    if (fs.existsSync(target)) continue;
    const res = await fetch(`${FILE_PATH}/${encodeURIComponent(file)}?width=960`, {
      headers: { 'User-Agent': 'SmartPetCareSeed/1.0 (student project)' },
    });
    if (!res.ok || !String(res.headers.get('content-type')).startsWith('image/')) {
      throw new Error(`Could not download ${name} (${res.status})`);
    }
    fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
    console.log(`downloaded ${name}.jpg`);
  }
}

const seedUrl = (name) => `uploads/community/${name}.jpg`;

async function main() {
  const emails = process.argv.slice(2);
  const { rows: users } = emails.length
    ? await pool.query('SELECT id, name, email, phone FROM users WHERE email = ANY($1) ORDER BY id', [emails])
    : await pool.query("SELECT id, name, email, phone FROM users WHERE firebase_uid NOT LIKE 'demo-%' ORDER BY id");
  if (users.length === 0) throw new Error('No users found. Sign in on the app first');
  const who = (u) => u.name || u.email || u.phone || `user ${u.id}`;

  await downloadPhotos();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // earlier seeds , found by their shared seed-*.jpg photos (image rows go with ON DELETE CASCADE)
    await client.query(
      `DELETE FROM lost_found_posts WHERE id IN
         (SELECT post_id FROM post_images WHERE url LIKE 'uploads/community/seed-%')`,
    );
    await client.query(
      `DELETE FROM adoption_animals WHERE id IN
         (SELECT animal_id FROM adoption_images WHERE url LIKE 'uploads/community/seed-%')`,
    );

    for (let i = 0; i < LOST.length; i++) {
      const p = LOST[i];
      const user = users[i % users.length];
      const { rows } = await client.query(
        `INSERT INTO lost_found_posts
           (user_id, pet_name, species, breed, colour, special_features,
            last_seen_lat, last_seen_lng, last_seen_place, last_seen_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
                 NOW() - make_interval(hours => $10),
                 NOW() - make_interval(hours => $10) + INTERVAL '1 hour',
                 NOW() - make_interval(hours => $10) + INTERVAL '1 hour')
         RETURNING id`,
        [user.id, p.pet_name, p.species, p.breed, p.colour, p.special_features, p.lat, p.lng, p.place, p.hours_ago],
      );
      for (let j = 0; j < p.photos.length; j++) {
        await client.query('INSERT INTO post_images (post_id, url, sort_order) VALUES ($1, $2, $3)', [
          rows[0].id,
          seedUrl(p.photos[j]),
          j,
        ]);
      }
      console.log(`lost   #${rows[0].id}  ${who(user).padEnd(32)} ${p.pet_name || `(${p.breed})`}`);
    }

    for (let i = 0; i < ADOPTIONS.length; i++) {
      const a = ADOPTIONS[i];
      // offset by one , so a user's adoption listings are not all next to their own lost posts
      const user = users[(i + 1) % users.length];
      const { rows } = await client.query(
        `INSERT INTO adoption_animals
           (user_id, name, species, breed, gender, age_months, vaccinated, neutered,
            health_notes, temperament, care_needs, lat, lng, area, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                 NOW() - make_interval(days => $15), NOW() - make_interval(days => $15))
         RETURNING id`,
        [
          user.id, a.name, a.species, a.breed, a.gender, a.age_months, a.vaccinated, a.neutered,
          a.health_notes, a.temperament, a.care_needs, a.lat, a.lng, a.area, a.days_ago,
        ],
      );
      for (let j = 0; j < a.photos.length; j++) {
        await client.query('INSERT INTO adoption_images (animal_id, url, sort_order) VALUES ($1, $2, $3)', [
          rows[0].id,
          seedUrl(a.photos[j]),
          j,
        ]);
      }
      console.log(`adopt  #${rows[0].id}  ${who(user).padEnd(32)} ${a.name}`);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  console.log(`Seeded ${LOST.length} lost posts and ${ADOPTIONS.length} adoption listings for ${users.length} users`);
  await pool.end();
}

main().catch(async (err) => {
  console.error('Seed community failed:', err.message);
  await pool.end().catch(() => {});
  process.exit(1);
});
