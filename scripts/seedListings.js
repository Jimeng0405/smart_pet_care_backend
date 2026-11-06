// Dev-only script: adds 2 marketplace listings to every real account , so two phones can test
// buyer <-> seller chat , wishlist , mark as sold and rating.
// Usage: node scripts/seedListings.js            -> every user except the demo-* accounts
//        node scripts/seedListings.js <email>... -> only these users
// Running it again replaces the seeded listings (same titles) of those users.
// Photos (Wikimedia Commons , free licences) are downloaded once into uploads/listings/seed-*.jpg

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');
const { LISTINGS_DIR } = require('../src/utils/uploads');

const COMMONS = 'https://thumb.wikimedia.org/wikipedia/commons/thumb';

const PHOTOS = {
  'seed-dog-food': `${COMMONS}/a/a5/8kg_Beneful_Original_Dog_Food_Bag_%2833239682124%29.jpg/960px-8kg_Beneful_Original_Dog_Food_Bag_%2833239682124%29.jpg`,
  'seed-bowl-blue': `${COMMONS}/a/a1/Blue_Slow_Feeder_Dog_Bowl_with_Raised_Studs_and_Ridges.jpg/960px-Blue_Slow_Feeder_Dog_Bowl_with_Raised_Studs_and_Ridges.jpg`,
  'seed-bowl-grey': `${COMMONS}/4/4c/Dark_Gray_Slow_Feeder_Dog_Bowl_with_Labyrinth_Pattern.jpg/960px-Dark_Gray_Slow_Feeder_Dog_Bowl_with_Labyrinth_Pattern.jpg`,
  'seed-collar-1': `${COMMONS}/2/22/Leather_dog_collar_made_by_Les_cuirs_d%27Agathe_%28DSC06406%29.jpg/960px-Leather_dog_collar_made_by_Les_cuirs_d%27Agathe_%28DSC06406%29.jpg`,
  'seed-collar-2': `${COMMONS}/e/e4/Leather_dog_collar_made_by_Les_cuirs_d%27Agathe_%28DSC07529%29.jpg/960px-Leather_dog_collar_made_by_Les_cuirs_d%27Agathe_%28DSC07529%29.jpg`,
  'seed-cat-bed': `${COMMONS}/5/5d/A_cat_sleeping_in_a_cat_bed.jpg/960px-A_cat_sleeping_in_a_cat_bed.jpg`,
  'seed-ball-track': `${COMMONS}/2/2a/Ball_Track_Cat_Toy_1_2017-01-13.jpg/960px-Ball_Track_Cat_Toy_1_2017-01-13.jpg`,
  'seed-rope-toy': `${COMMONS}/6/60/Maltipoo_with_rope_toy_%2895554%29.jpg/960px-Maltipoo_with_rope_toy_%2895554%29.jpg`,
  'seed-leash': `${COMMONS}/e/ee/Long-leash-for-dogs.jpg/960px-Long-leash-for-dogs.jpg`,
  'seed-scratch-pad': `${COMMONS}/7/76/Corrugated_fiberboard_scratch_pad_with_cat.jpg/960px-Corrugated_fiberboard_scratch_pad_with_cat.jpg`,
  'seed-scratch-post': `${COMMONS}/c/ca/Homemade_scratching_post.jpg/960px-Homemade_scratching_post.jpg`,
};

// hours_ago : spread them out , a few are "Just listed" (< 24 h)
const LISTINGS = [
  {
    title: 'Beneful Original Dog Food 8kg (unopened)',
    description: 'Bought 2 bags by mistake, this one is still sealed. Expiry date next year.\nSuitable for adult dogs.',
    price: 85, category: 'food_treats', condition: 'new', location: 'SS15, Subang Jaya',
    photos: ['seed-dog-food'], hours_ago: 3,
  },
  {
    title: 'Slow feeder dog bowl x2 (blue + grey)',
    description: 'Helps fast eaters slow down. Used for a few weeks only, washed and clean. Selling both together.',
    price: 18, original_price: 25, category: 'feeding_equipment', condition: 'used', location: 'Bangsar South, Kuala Lumpur',
    photos: ['seed-bowl-blue', 'seed-bowl-grey'], hours_ago: 30,
  },
  {
    title: 'Handmade leather dog collar (M size)',
    description: 'Genuine leather, neck 35-45 cm. My dog outgrew it. Small scratches on the buckle.',
    price: 45, category: 'collars_leashes', condition: 'used', location: 'Section 14, Petaling Jaya',
    photos: ['seed-collar-1', 'seed-collar-2'], hours_ago: 50,
  },
  {
    title: 'Soft round cat bed',
    description: 'Washable cushion, about 50 cm wide. My cat prefers the sofa so letting it go.',
    price: 30, category: 'beds', condition: 'used', location: 'Cheras, Kuala Lumpur',
    photos: ['seed-cat-bed'], hours_ago: 8,
  },
  {
    title: 'Ball track cat toy (3 levels)',
    description: 'Brand new in box, 3 balls included. Great for indoor cats.',
    price: 22, category: 'toys', condition: 'new', location: 'Puchong, Selangor',
    photos: ['seed-ball-track'], hours_ago: 72,
  },
  {
    title: 'Rope tug toy for small dogs',
    description: 'Cotton rope toy, good for puppies and small breeds. Used but still strong.',
    price: 8, category: 'toys', condition: 'used', location: 'Mont Kiara, Kuala Lumpur',
    photos: ['seed-rope-toy'], hours_ago: 120,
  },
  {
    title: 'Long training leash 10m',
    description: 'For recall training at the park. Never used, price reduced for a fast sale.',
    price: 35, original_price: 49, category: 'collars_leashes', condition: 'new', location: 'Section 7, Shah Alam',
    photos: ['seed-leash'], hours_ago: 15,
  },
  {
    title: 'Cardboard cat scratch pad + scratching post',
    description: 'Scratch pad still has plenty of life, post is homemade and sturdy. Take both.',
    price: 12, category: 'others', condition: 'used', location: 'Sunway, Subang Jaya',
    photos: ['seed-scratch-pad', 'seed-scratch-post'], hours_ago: 200,
  },
];

async function downloadPhotos() {
  for (const [name, url] of Object.entries(PHOTOS)) {
    const file = path.join(LISTINGS_DIR, `${name}.jpg`);
    if (fs.existsSync(file)) continue;
    const res = await fetch(url, { headers: { 'User-Agent': 'SmartPetCareSeed/1.0 (student project)' } });
    if (!res.ok || !String(res.headers.get('content-type')).startsWith('image/')) {
      throw new Error(`Could not download ${name} (${res.status})`);
    }
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    console.log(`downloaded ${name}.jpg`);
  }
}

async function main() {
  const emails = process.argv.slice(2);
  const { rows: users } = emails.length
    ? await pool.query('SELECT id, name, email, phone FROM users WHERE email = ANY($1) ORDER BY id', [emails])
    : await pool.query("SELECT id, name, email, phone FROM users WHERE firebase_uid NOT LIKE 'demo-%' ORDER BY id");
  if (users.length === 0) throw new Error('No users found. Sign in on the app first');

  await downloadPhotos();

  const titles = LISTINGS.map((l) => l.title);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // photos rows go with ON DELETE CASCADE , the seed-*.jpg files are shared and kept
    await client.query('DELETE FROM listings WHERE user_id = ANY($1) AND title = ANY($2)', [
      users.map((u) => u.id),
      titles,
    ]);

    for (let u = 0; u < users.length; u++) {
      // 2 per user , wraps around when there are more than 4 users
      const picks = [LISTINGS[(u * 2) % LISTINGS.length], LISTINGS[(u * 2 + 1) % LISTINGS.length]];
      for (const l of picks) {
        const { rows } = await client.query(
          `INSERT INTO listings (user_id, title, description, price, original_price, category, condition, location,
                                 created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW() - make_interval(hours => $9), NOW() - make_interval(hours => $9))
           RETURNING id`,
          [users[u].id, l.title, l.description, l.price, l.original_price || null, l.category, l.condition, l.location, l.hours_ago],
        );
        for (let i = 0; i < l.photos.length; i++) {
          await client.query('INSERT INTO listing_images (listing_id, url, sort_order) VALUES ($1, $2, $3)', [
            rows[0].id,
            `uploads/listings/${l.photos[i]}.jpg`,
            i,
          ]);
        }
        const who = users[u].name || users[u].email || users[u].phone || `user ${users[u].id}`;
        console.log(`#${rows[0].id}  ${who.padEnd(32)} ${l.title}`);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  console.log(`Seeded ${users.length * 2} listings for ${users.length} users`);
  await pool.end();
}

main().catch(async (err) => {
  console.error('Seed listings failed:', err.message);
  await pool.end().catch(() => {});
  process.exit(1);
});
