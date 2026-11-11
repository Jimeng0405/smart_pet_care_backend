// Dev-only script: fills the app with test data for EVERY account already in the users table
// (except the demo-* ones) , so each feature has something to show on every phone :
//   profiles (name , bio , photo , contact) , pets (+ photos , vaccinations , lost mode) ,
//   reminders (+ ticked / skipped history) , PetBot chats , vet / hotel / sitter bookings
//   (every status , reviews) , 3 pet sitters , marketplace (wishlist , sold , ratings) ,
//   Lost & Found , Stray Adoption (applications , adopted) , expenses ,
//   Firestore chats in Messages and bell notifications.
//
// Usage: npm run db:seed-test             -> refuses when there is already app data
//        npm run db:seed-test -- --fresh  -> deletes ALL app data first (keeps the accounts ,
//                                            categories , FAQs , places , settings) , then seeds
//
// Sitters are listed without Stripe : their subscription is written as active for 30 days.
// Photos (Wikimedia Commons , pravatar.cc) are downloaded once into uploads/.seed-cache ,
// every pet / listing / post gets its own copy , so deleting one in the app is safe.
// Times use this computer's timezone , run it on the same timezone as the phones.

require('dotenv').config({ quiet: true });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Timestamp } = require('firebase-admin/firestore');
const pool = require('../src/config/db');
const { firestore } = require('../src/config/firebase');
const { sitterPrice } = require('../src/controllers/bookings.controller');

const UPLOADS = path.join(__dirname, '..', 'uploads');
const CACHE_DIR = path.join(UPLOADS, '.seed-cache');
const SEED_DIRS = ['pets', 'listings', 'community', 'avatars'];

// tables emptied by --fresh (users , listing_categories , faqs , places , app_settings are kept)
const CONTENT_TABLES = [
  'reminder_logs', 'vaccinations', 'reminders', 'chat_messages', 'chat_conversations', 'chat_usage',
  'favourites', 'seller_ratings', 'listing_images', 'listings', 'reviews', 'booking_status_logs',
  'booking_pets', 'bookings', 'sitter_services', 'sitter_profiles', 'post_images', 'lost_found_posts',
  'adoption_applications', 'adoption_images', 'adoption_animals', 'expenses', 'pets',
];

// ---------------------------------------------------------------------------
// photos
// ---------------------------------------------------------------------------

const COMMONS_FILE = 'https://commons.wikimedia.org/wiki/Special:FilePath';
const COMMONS_THUMB = 'https://thumb.wikimedia.org/wikipedia/commons/thumb';
const commons = (file) => `${COMMONS_FILE}/${file}?width=960`;

const PHOTOS = {
  // animals
  golden: commons('Golde33443.jpg'),
  labrador: commons('YellowLabradorLooking_new.jpg'),
  beagle: commons('Beagle_puppy_Cadet.jpg'),
  shihtzu: commons('Shih-Tzu.JPG'),
  puppy: commons('Puppy_on_Halong_Bay.jpg'),
  husky: commons('Siberian-husky.jpg'),
  pomeranian: commons('Pomeranian.JPG'),
  springer: commons('Welsh_Springer_Spaniel.jpg'),
  tabby: commons('Cat03.jpg'),
  greycat: commons('Cat_November_2010-1a.jpg'),
  snowcat: commons('Felis_catus-cat_on_snow.jpg'),
  kitten: commons('Kittyply_edit1.jpg'),
  redkitten: commons('Red_Kitten_01.jpg'),
  blackcat: commons('Black_cat_eyes.jpg'),
  blueeyes: commons('Tabby_cat_with_blue_eyes-3336579.jpg'),
  ragdoll: commons('Juvenile_Ragdoll.jpg'),
  siamese: commons('Siam_lilacpoint.jpg'),
  mainecoon: commons('Maine_Coon_cat_by_Tomitheos.JPG'),
  catmouse: commons('Kot_z_mysz%C4%85.jpg'),
  rabbit: commons('Rabbit_in_montana.jpg'),
  hollandlop: commons('Holland_Lop.jpg'),
  hamster: commons('Hamster.jpg'),
  goldhamster: commons('Goldhamster.jpg'),
  dwarfhamster: commons('Pearl_Winter_White_Russian_Dwarf_Hamster_-_Front.jpg'),
  // products
  dogfood: `${COMMONS_THUMB}/a/a5/8kg_Beneful_Original_Dog_Food_Bag_%2833239682124%29.jpg/960px-8kg_Beneful_Original_Dog_Food_Bag_%2833239682124%29.jpg`,
  bowlblue: `${COMMONS_THUMB}/a/a1/Blue_Slow_Feeder_Dog_Bowl_with_Raised_Studs_and_Ridges.jpg/960px-Blue_Slow_Feeder_Dog_Bowl_with_Raised_Studs_and_Ridges.jpg`,
  bowlgrey: `${COMMONS_THUMB}/4/4c/Dark_Gray_Slow_Feeder_Dog_Bowl_with_Labyrinth_Pattern.jpg/960px-Dark_Gray_Slow_Feeder_Dog_Bowl_with_Labyrinth_Pattern.jpg`,
  collar1: `${COMMONS_THUMB}/2/22/Leather_dog_collar_made_by_Les_cuirs_d%27Agathe_%28DSC06406%29.jpg/960px-Leather_dog_collar_made_by_Les_cuirs_d%27Agathe_%28DSC06406%29.jpg`,
  collar2: `${COMMONS_THUMB}/e/e4/Leather_dog_collar_made_by_Les_cuirs_d%27Agathe_%28DSC07529%29.jpg/960px-Leather_dog_collar_made_by_Les_cuirs_d%27Agathe_%28DSC07529%29.jpg`,
  catbed: `${COMMONS_THUMB}/5/5d/A_cat_sleeping_in_a_cat_bed.jpg/960px-A_cat_sleeping_in_a_cat_bed.jpg`,
  balltrack: `${COMMONS_THUMB}/2/2a/Ball_Track_Cat_Toy_1_2017-01-13.jpg/960px-Ball_Track_Cat_Toy_1_2017-01-13.jpg`,
  ropetoy: `${COMMONS_THUMB}/6/60/Maltipoo_with_rope_toy_%2895554%29.jpg/960px-Maltipoo_with_rope_toy_%2895554%29.jpg`,
  leash: `${COMMONS_THUMB}/e/ee/Long-leash-for-dogs.jpg/960px-Long-leash-for-dogs.jpg`,
  scratchpad: `${COMMONS_THUMB}/7/76/Corrugated_fiberboard_scratch_pad_with_cat.jpg/960px-Corrugated_fiberboard_scratch_pad_with_cat.jpg`,
  scratchpost: `${COMMONS_THUMB}/c/ca/Homemade_scratching_post.jpg/960px-Homemade_scratching_post.jpg`,
};
// profile photos (placeholder faces)
for (const n of [3, 5, 8, 11, 12, 15, 20, 32, 33, 47, 49, 52]) PHOTOS[`face${n}`] = `https://i.pravatar.cc/400?img=${n}`;

async function downloadPhotos() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  let failed = 0;
  for (const [key, url] of Object.entries(PHOTOS)) {
    const file = path.join(CACHE_DIR, `${key}.jpg`);
    if (fs.existsSync(file)) continue;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'SmartPetCareSeed/1.0 (student project)' } });
      if (!res.ok || !String(res.headers.get('content-type')).startsWith('image/')) throw new Error(res.status);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    } catch (err) {
      failed += 1;
      console.log(`  could not download photo ${key} (${err.message}) , it is left out`);
    }
  }
  if (failed === 0) console.log('Photos ready');
}

// a copy of a cached photo for one pet / listing / post -> 'uploads/<dir>/seed-...jpg' , null if missing
function photo(key, dir) {
  const src = path.join(CACHE_DIR, `${key}.jpg`);
  if (!fs.existsSync(src)) return null;
  const name = `seed-${key}-${crypto.randomBytes(4).toString('hex')}.jpg`;
  fs.copyFileSync(src, path.join(UPLOADS, dir, name));
  return `uploads/${dir}/${name}`;
}

function deleteSeedFiles() {
  for (const dir of SEED_DIRS) {
    const full = path.join(UPLOADS, dir);
    if (!fs.existsSync(full)) continue;
    for (const f of fs.readdirSync(full)) if (f.startsWith('seed-')) fs.rmSync(path.join(full, f));
  }
}

// ---------------------------------------------------------------------------
// time helpers (this computer's timezone)
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const TZ_OFFSET = -new Date().getTimezoneOffset();

// local time `days` from today at hh:mm
function at(days, hh = 9, mm = 0) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hh, mm, 0, 0);
  return d;
}

// local 'YYYY-MM-DD' `days` from today
function day(days) {
  const d = at(days, 12);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dobAgo(years, months) {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years, d.getMonth() - months);
  return d.toISOString().slice(0, 10);
}

const minutesAfter = (date, min) => new Date(date.getTime() + min * 60000);

// same numbers every run
let seed = 20261111;
function rand() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
const pick = (list) => list[Math.floor(rand() * list.length)];

// ---------------------------------------------------------------------------
// the data
// ---------------------------------------------------------------------------

// filled in only where the account has nothing yet (a name / photo already set is kept)
// position 2 - 4 are the sitters (see SITTER_PROFILES) , each matches its PET_SETS entry
const PROFILES = [
  { name: 'Jason Lee', face: 'face8', bio: 'Rescued 3 strays so far. Always happy to help find lost pets.' },
  { name: 'Aisyah Rahman', face: 'face5', bio: 'Mum to a Labrador, a black cat and a tiny hamster. Weekend shelter volunteer in Bangsar.' },
  { name: 'Daniel Lim', face: 'face12', bio: 'Dog lover and part time pet sitter in Petaling Jaya. Husky dad 🐺' },
  { name: 'Priya Nair', face: 'face47', bio: 'Vet nurse by day, pet sitter on weekends. Cats, dogs and hamsters welcome!' },
  { name: 'Kevin Tan', face: 'face11', bio: 'Full time pet sitter in Cheras. 6 years of looking after other people’s babies.' },
  { name: 'Nurul Huda', face: 'face32', bio: 'Ragdoll and Shih Tzu owner. Love trying new pet cafes around KL.' },
  { name: 'Marcus Wong', face: 'face15', bio: 'Living with a cat, a rabbit and a very energetic spaniel.' },
  { name: 'Siti Aminah', face: 'face49', bio: 'First time pet owner, learning every day.' },
];
const DEFAULT_BIO = 'Pet owner in the Klang Valley. Happy to chat about anything pets!';

// pets per user (by position in the user list , wraps around)
const PET_SETS = [
  [
    { name: 'Max', species: 'dog', breed: 'Golden Retriever', gender: 'male', dob: dobAgo(3, 2), weight_kg: 31.5, photo: 'golden' },
    { name: 'Kiki', species: 'cat', breed: 'Siamese', gender: 'female', dob: dobAgo(2, 0), weight_kg: 3.8, photo: 'siamese' },
  ],
  [
    { name: 'Bella', species: 'dog', breed: 'Labrador Retriever', gender: 'female', dob: dobAgo(4, 5), weight_kg: 28, photo: 'labrador' },
    { name: 'Oreo', species: 'cat', breed: 'Domestic Shorthair', gender: 'male', dob: dobAgo(1, 7), weight_kg: 4.2, photo: 'blackcat' },
    { name: 'Nibbles', species: 'hamster', breed: 'Syrian', gender: 'female', dob: dobAgo(0, 9), weight_kg: 0.15, photo: 'goldhamster' },
  ],
  [
    { name: 'Rocky', species: 'dog', breed: 'Siberian Husky', gender: 'male', dob: dobAgo(2, 8), weight_kg: 24, photo: 'husky' },
    { name: 'Snowball', species: 'rabbit', breed: 'Holland Lop', gender: 'female', dob: dobAgo(1, 1), weight_kg: 1.6, photo: 'hollandlop' },
  ],
  [
    { name: 'Simba', species: 'cat', breed: 'Maine Coon', gender: 'male', dob: dobAgo(3, 0), weight_kg: 7.4, photo: 'mainecoon' },
    { name: 'Coco', species: 'dog', breed: 'Pomeranian', gender: 'female', dob: dobAgo(5, 3), weight_kg: 3.1, photo: 'pomeranian' },
  ],
  [
    { name: 'Charlie', species: 'dog', breed: 'Beagle', gender: 'male', dob: dobAgo(0, 11), weight_kg: 9.5, photo: 'beagle' },
    { name: 'Peanut', species: 'hamster', breed: 'Winter White Dwarf', gender: 'unknown', dob: dobAgo(0, 6), weight_kg: 0.04, photo: 'dwarfhamster' },
  ],
  [
    { name: 'Milo', species: 'cat', breed: 'Ragdoll', gender: 'male', dob: dobAgo(1, 4), weight_kg: 5.2, photo: 'ragdoll' },
    { name: 'Lucky', species: 'dog', breed: 'Shih Tzu', gender: 'female', dob: dobAgo(6, 0), weight_kg: 6.3, photo: 'shihtzu' },
  ],
  [
    { name: 'Tiger', species: 'cat', breed: 'Tabby', gender: 'male', dob: dobAgo(2, 3), weight_kg: 4.6, photo: 'tabby', lost: true },
    { name: 'Bun Bun', species: 'rabbit', breed: 'Mixed', gender: 'female', dob: dobAgo(2, 0), weight_kg: 2.1, photo: 'rabbit' },
    { name: 'Buddy', species: 'dog', breed: 'Welsh Springer Spaniel', gender: 'male', dob: dobAgo(3, 6), weight_kg: 19, photo: 'springer' },
  ],
  [
    { name: 'Luna', species: 'cat', breed: 'British Shorthair', gender: 'female', dob: dobAgo(1, 2), weight_kg: 4, photo: 'greycat' },
    { name: 'Mochi', species: 'dog', breed: 'Mixed breed', gender: 'male', dob: dobAgo(0, 7), weight_kg: 8.2, photo: 'puppy' },
    { name: 'Ginger', species: 'cat', breed: 'Domestic Shorthair', gender: 'female', dob: dobAgo(4, 0), weight_kg: 3.9, photo: 'catmouse' },
  ],
];

// reminders by species (type / repeat as the app saves them)
function remindersFor(pet) {
  const list = [];
  if (pet.species === 'dog') {
    list.push(
      { title: 'Breakfast', type: 'feeding', portion: '1 cup dry kibble', start_at: at(-20, 8), repeat: 'daily', logs: true },
      { title: 'Dinner', type: 'feeding', portion: '1 cup dry kibble + topper', start_at: at(-20, 19), repeat: 'daily', logs: true },
      { title: 'Evening walk', type: 'walk', start_at: at(-14, 18, 30), repeat: 'weekly', repeat_days: [1, 3, 5] },
      { title: 'Heartworm pill', type: 'medication', dose: '1 chewable tablet with food', start_at: at(-40, 9), repeat: 'monthly' },
      { title: 'Bath time', type: 'bath', start_at: at(-6, 15), repeat: 'interval', repeat_every: 14 },
      { title: 'Nail trim', type: 'nail', start_at: at(-1, 17) },
    );
  } else if (pet.species === 'cat') {
    list.push(
      { title: 'Breakfast', type: 'feeding', portion: '40 g wet food', start_at: at(-20, 7, 30), repeat: 'daily', logs: true },
      { title: 'Dinner', type: 'feeding', portion: '40 g wet food', start_at: at(-20, 19), repeat: 'daily', logs: true },
      { title: 'Brushing', type: 'grooming', start_at: at(-10, 20), repeat: 'weekly', repeat_days: [0, 3] },
      { title: 'Flea treatment', type: 'medication', dose: '1 pipette on the back of the neck', start_at: at(2, 20), repeat: 'monthly' },
      { title: 'Deworming', type: 'deworming', start_at: at(-60, 9), repeat: 'interval', repeat_every: 90 },
    );
  } else if (pet.species === 'rabbit') {
    list.push(
      { title: 'Hay & pellets', type: 'feeding', portion: '1/4 cup pellets + unlimited hay', start_at: at(-14, 8, 30), repeat: 'daily', logs: true },
      { title: 'Fresh greens', type: 'feeding', portion: '1 cup leafy greens', start_at: at(-14, 18), repeat: 'daily' },
      { title: 'Brushing', type: 'grooming', start_at: at(-10, 10), repeat: 'weekly', repeat_days: [6] },
      { title: 'Nail trim', type: 'nail', start_at: at(3, 11), repeat: 'interval', repeat_every: 30 },
    );
  } else {
    list.push(
      { title: 'Refill food & water', type: 'feeding', portion: '1 tbsp seed mix', start_at: at(-10, 20), repeat: 'daily', logs: true },
      { title: 'Clean the cage', type: 'other', notes: 'Change the bedding, wash the wheel', start_at: at(-4, 10), repeat: 'weekly' },
      { title: 'Vitamin drops', type: 'medication', dose: '2 drops in the water bottle', start_at: at(-5, 9), repeat: 'interval', repeat_every: 3 },
    );
  }
  return list;
}

const VACCINES = {
  dog: [
    { vaccine: 'DHPPi (5-in-1)', given: -330, next: 35, notes: 'Annual booster' },
    { vaccine: 'Rabies', given: -200, next: 165, notes: null },
  ],
  cat: [
    { vaccine: 'FVRCP (3-in-1)', given: -300, next: 65, notes: 'No reaction after the shot' },
    { vaccine: 'FeLV', given: -120, next: null, notes: 'One-off, indoor cat' },
  ],
  rabbit: [{ vaccine: 'RHDV2', given: -90, next: 275, notes: null }],
  hamster: [],
};

const VETS = [
  { name: 'Happy Paws Veterinary Clinic', phone: '+60378801234', address: '12, Jalan SS 2/24, SS 2, 47300 Petaling Jaya, Selangor', lat: 3.1186, lng: 101.6201 },
  { name: 'Bangsar Animal Hospital', phone: '+60322823456', address: '8, Jalan Telawi 3, Bangsar Baru, 59100 Kuala Lumpur', lat: 3.1297, lng: 101.6713 },
  { name: 'Cheras Pet Care Clinic', phone: '+60391317788', address: '21, Jalan Manis 4, Taman Segar, 56100 Cheras, Kuala Lumpur', lat: 3.0921, lng: 101.7436 },
  { name: 'Subang Vet Centre', phone: '+60356329900', address: '3, Jalan SS 15/4, SS 15, 47500 Subang Jaya, Selangor', lat: 3.0757, lng: 101.5866 },
];
const HOTELS = [
  { name: 'Pawradise Pet Hotel', phone: '+60377321100', address: '5, Jalan PJU 5/9, Kota Damansara, 47810 Petaling Jaya', lat: 3.1529, lng: 101.5888 },
  { name: 'Furry Inn Boarding', phone: '+60341424545', address: '18, Jalan Genting Klang, Setapak, 53300 Kuala Lumpur', lat: 3.1903, lng: 101.7127 },
  { name: 'Woof & Meow Hotel', phone: '+60380706060', address: '2, Jalan Puteri 2/4, Bandar Puteri, 47100 Puchong', lat: 3.0236, lng: 101.6172 },
];

// sitters : positions in the user list (the first one is skipped , often the admin)
const SITTER_POSITIONS = [2, 3, 4];
const SITTER_PROFILES = [
  {
    bio: 'Husky owner with 4 years of pet sitting. I can do long walks, home visits and send photo updates every visit.',
    experience_years: 4, animal_types: ['dog', 'cat', 'rabbit'], service_area: 'Petaling Jaya, Damansara',
    lat: 3.1073, lng: 101.6067,
    services: [
      { service: 'home_visit', price: 35, unit: 'visit' },
      { service: 'walking', price: 20, unit: 'hour' },
      { service: 'feeding', price: 25, unit: 'visit' },
    ],
  },
  {
    bio: 'Vet nurse, comfortable giving medication. Your pet can stay at my place (no other pets at home).',
    experience_years: 3, animal_types: ['cat', 'dog', 'hamster'], service_area: 'Subang Jaya, Puchong',
    lat: 3.0738, lng: 101.5888,
    services: [
      { service: 'feeding', price: 25, unit: 'visit' },
      { service: 'sitter_place', price: 60, unit: 'night' },
      { service: 'overnight', price: 90, unit: 'night' },
    ],
  },
  {
    bio: 'Full time sitter since 2020. Dogs, cats, rabbits and hamsters. Pet first aid certified.',
    experience_years: 6, animal_types: ['dog', 'cat', 'rabbit', 'hamster'], service_area: 'Cheras, Kuala Lumpur',
    lat: 3.0921, lng: 101.7436,
    services: [
      { service: 'home_visit', price: 40, unit: 'visit' },
      { service: 'walking', price: 25, unit: 'hour' },
      { service: 'overnight', price: 100, unit: 'night' },
      { service: 'feeding', price: 30, unit: 'visit' },
    ],
  },
];

// sitter bookings : owner = user position , sitter = 0..2 , pets = pet positions of the owner ,
// days / hours = start , length in hours
const SITTER_BOOKINGS = [
  { owner: 7, sitter: 1, service: 'feeding', pets: [0], start: [-10, 9], hours: 1, status: 'completed', review: [5, 'Priya sent photos every visit, Luna loved her!'] },
  { owner: 7, sitter: 0, service: 'walking', pets: [1], start: [3, 17], hours: 2, status: 'pending', notes: 'Mochi pulls on the leash, please use the harness.' },
  { owner: 7, sitter: 2, service: 'overnight', pets: [0, 2], start: [7, 20], hours: 48, status: 'accepted', notes: 'Wet food twice a day, litter box in the bathroom.' },
  { owner: 1, sitter: 0, service: 'home_visit', pets: [0], start: [-18, 10], hours: 2, status: 'completed', review: [4, 'Good care, arrived a bit late once.'] },
  { owner: 1, sitter: 2, service: 'walking', pets: [0], start: [5, 7], hours: 1, status: 'rejected', sitterNote: 'Sorry, I am fully booked that morning.' },
  { owner: 1, sitter: 1, service: 'overnight', pets: [2], start: [-25, 20], hours: 24, status: 'completed', review: [5, 'Nibbles came back healthy and happy.'] },
  { owner: 5, sitter: 1, service: 'sitter_place', pets: [0, 1], start: [2, 10], hours: 72, status: 'accepted', notes: 'Milo is shy for the first day.' },
  { owner: 5, sitter: 0, service: 'home_visit', pets: [1], start: [6, 9], hours: 1, status: 'cancelled', cancel: 'Change of plans, we are not travelling any more.' },
  { owner: 6, sitter: 2, service: 'home_visit', pets: [1], start: [-8, 11], hours: 1, status: 'completed', review: [5, 'Kevin is amazing with rabbits!'] },
  { owner: 6, sitter: 1, service: 'feeding', pets: [2], start: [5, 8], hours: 1, status: 'pending' },
  { owner: 0, sitter: 2, service: 'walking', pets: [0], start: [-4, 7], hours: 1, status: 'completed' },
  { owner: 2, sitter: 1, service: 'feeding', pets: [0], start: [-12, 8], hours: 1, status: 'completed', review: [4, 'Reliable and friendly.'] },
  { owner: 3, sitter: 2, service: 'walking', pets: [1], start: [1, 18], hours: 1, status: 'accepted' },
  { owner: 4, sitter: 0, service: 'home_visit', pets: [0], start: [4, 10], hours: 1, status: 'pending', notes: 'Charlie is still a puppy, lots of energy.' },
];

const SERVICE_LABELS = {
  home_visit: 'Home visit', feeding: 'Feeding', walking: 'Walking', overnight: 'Overnight', sitter_place: "Stay at sitter's place",
};

const CHAT_LINES = {
  pending: [
    ['owner', 'Hi! I just sent you a booking request. Are you free that day?'],
    ['owner', 'Let me know if you need anything else 🙏'],
  ],
  accepted: [
    ['owner', 'Hi! Just booked you, hope that is okay.'],
    ['sitter', 'Hi! Accepted 😊 Any allergies or things I should know?'],
    ['owner', 'No allergies. The spare key will be with the guard house.'],
    ['sitter', 'Noted, see you then!'],
  ],
  completed: [
    ['owner', 'Thanks for taking care of them!'],
    ['sitter', 'My pleasure, they were very good today 🐾'],
    ['sitter', 'Sent you some photos earlier, hope you like them.'],
    ['owner', 'Love them, will book you again!'],
  ],
  rejected: [
    ['owner', 'Hi, is that morning possible?'],
    ['sitter', 'Sorry, already booked that day. Maybe the week after?'],
  ],
  cancelled: [
    ['owner', 'Sorry, I had to cancel, our trip got postponed.'],
    ['sitter', 'No worries, hope to see you next time!'],
  ],
};

const LISTINGS = [
  { title: 'Beneful Original Dog Food 8kg (unopened)', description: 'Bought 2 bags by mistake, this one is still sealed. Expiry date next year.\nSuitable for adult dogs.', price: 85, category: 'food_treats', condition: 'new', location: 'SS15, Subang Jaya', photos: ['dogfood'], hours: 3 },
  { title: 'Slow feeder dog bowl x2 (blue + grey)', description: 'Helps fast eaters slow down. Used for a few weeks only, washed and clean.', price: 18, original_price: 25, category: 'feeding_equipment', condition: 'used', location: 'Bangsar South, Kuala Lumpur', photos: ['bowlblue', 'bowlgrey'], hours: 30 },
  { title: 'Handmade leather dog collar (M size)', description: 'Genuine leather, neck 35-45 cm. My dog outgrew it. Small scratches on the buckle.', price: 45, category: 'collars_leashes', condition: 'used', location: 'Section 14, Petaling Jaya', photos: ['collar1', 'collar2'], hours: 50 },
  { title: 'Soft round cat bed', description: 'Washable cushion, about 50 cm wide. My cat prefers the sofa so letting it go.', price: 30, category: 'beds', condition: 'used', location: 'Cheras, Kuala Lumpur', photos: ['catbed'], hours: 8 },
  { title: 'Ball track cat toy (3 levels)', description: 'Brand new in box, 3 balls included. Great for indoor cats.', price: 22, category: 'toys', condition: 'new', location: 'Puchong, Selangor', photos: ['balltrack'], hours: 72 },
  { title: 'Rope tug toy for small dogs', description: 'Cotton rope toy, good for puppies and small breeds. Used but still strong.', price: 8, category: 'toys', condition: 'used', location: 'Mont Kiara, Kuala Lumpur', photos: ['ropetoy'], hours: 120 },
  { title: 'Long training leash 10m', description: 'For recall training at the park. Never used, price reduced for a fast sale.', price: 35, original_price: 49, category: 'collars_leashes', condition: 'new', location: 'Section 7, Shah Alam', photos: ['leash'], hours: 15 },
  { title: 'Cardboard cat scratch pad + scratching post', description: 'Scratch pad still has plenty of life, post is homemade and sturdy. Take both.', price: 12, category: 'others', condition: 'used', location: 'Sunway, Subang Jaya', photos: ['scratchpad', 'scratchpost'], hours: 200 },
  { title: 'Grey slow feeder bowl (large)', description: 'Labyrinth pattern, non-slip base. For medium to large dogs.', price: 15, category: 'feeding_equipment', condition: 'used', location: 'Kota Damansara, Petaling Jaya', photos: ['bowlgrey'], hours: 26 },
  { title: 'Puppy starter pack: collar + rope toy', description: 'Small leather collar and a rope toy, both lightly used. Great for a new puppy.', price: 28, category: 'others', condition: 'used', location: 'Setapak, Kuala Lumpur', photos: ['collar2', 'ropetoy'], hours: 96 },
  { title: 'Cat bed with removable cushion', description: 'Cushion can go in the washing machine. Moving house, must go this week.', price: 25, original_price: 40, category: 'beds', condition: 'used', location: 'Ara Damansara, Petaling Jaya', photos: ['catbed'], hours: 5 },
  { title: 'Dog food 8kg, adult formula', description: 'Sealed bag, my dog switched to a vet diet.', price: 80, category: 'food_treats', condition: 'new', location: 'Bukit Jalil, Kuala Lumpur', photos: ['dogfood'], hours: 160 },
  { title: 'Retractable-style long leash (blue)', description: 'Used twice. Strong clip, comfortable handle.', price: 20, category: 'collars_leashes', condition: 'used', location: 'USJ, Subang Jaya', photos: ['leash'], hours: 40 },
  { title: 'Cat toy tower + spare balls', description: 'Kittens love it. Some marks from use but everything works.', price: 15, category: 'toys', condition: 'used', location: 'Seri Kembangan, Selangor', photos: ['balltrack'], hours: 230 },
  { title: 'Scratching post, homemade sisal', description: 'About 60 cm tall, heavy base so it does not tip over.', price: 18, category: 'others', condition: 'used', location: 'Wangsa Maju, Kuala Lumpur', photos: ['scratchpost'], hours: 60 },
  { title: 'Leather collar, brown (L size)', description: 'Neck 45-55 cm. Brand new, wrong size ordered.', price: 50, category: 'collars_leashes', condition: 'new', location: 'Klang, Selangor', photos: ['collar1'], hours: 12 },
];

const LOST = [
  // the first one is linked to the pet marked lost (Tiger) , its owner is set below
  { petLost: true, pet_name: 'Tiger', species: 'cat', breed: 'Tabby', colour: 'Brown tabby with white chest', special_features: 'Blue collar with a name tag. Very friendly, comes when you shake a treat bag.', lat: 3.1466, lng: 101.6155, place: 'Damansara Uptown, near the Jalan SS21/37 shops', hours: 20, photos: ['tabby'] },
  { pet_name: 'Mochi', species: 'cat', breed: 'Domestic shorthair', colour: 'Grey tabby with white paws', special_features: 'Red collar with a small bell. Very shy, may hide under cars.', lat: 3.1319, lng: 101.6841, place: 'Near KL Sentral, Jalan Stesen Sentral', hours: 5, photos: ['greycat'] },
  { pet_name: 'Buddy', species: 'dog', breed: 'Golden Retriever', colour: 'Golden', special_features: 'Blue harness, microchipped. Friendly, answers to "Buddy".', lat: 3.1579, lng: 101.7116, place: 'Taman Tasik Titiwangsa, near the lake', hours: 26, photos: ['golden'] },
  { pet_name: 'Luna', species: 'cat', breed: null, colour: 'Black', special_features: 'Green eyes, small notch on the left ear.', lat: 3.1073, lng: 101.6067, place: 'SS2, Petaling Jaya', hours: 60, photos: ['blackcat'] },
  { pet_name: 'Coco', species: 'dog', breed: 'Shih Tzu', colour: 'White and brown', special_features: 'Pink bow on the head, recently groomed. Scared of loud noises.', lat: 3.0738, lng: 101.5183, place: 'Section 7, Shah Alam', hours: 100, photos: ['shihtzu'] },
  { pet_name: 'Snowy', species: 'rabbit', breed: 'Lionhead', colour: 'White and grey', special_features: 'Missing a bit of fur on the right side.', lat: 3.1466, lng: 101.6155, place: 'Damansara Uptown', hours: 170, photos: ['rabbit'] },
  { pet_name: null, species: 'cat', breed: 'Ragdoll', colour: 'Cream with brown points', special_features: 'Blue eyes, very fluffy tail. No collar.', lat: 3.0566, lng: 101.5851, place: 'Sunway Pyramid area', hours: 400, photos: ['ragdoll'] },
  { pet_name: 'Rex', species: 'dog', breed: 'Beagle', colour: 'Tricolour', special_features: 'Loud bark, loves food. Red collar.', lat: 3.0457, lng: 101.6186, place: 'Puchong Jaya', hours: 300, photos: ['beagle'], reunited: true },
  { pet_name: 'Hammy', species: 'hamster', breed: 'Syrian', colour: 'Golden and white', special_features: 'Escaped from the cage, probably still inside the condo block.', lat: 3.1714, lng: 101.6979, place: 'Setapak, Kuala Lumpur', hours: 500, photos: ['hamster'], reunited: true },
];

const ADOPTIONS = [
  { name: 'Biscuit', species: 'dog', breed: 'Mixed breed', gender: 'male', age_months: 4, vaccinated: true, neutered: false, health_notes: 'Healthy, dewormed. First vaccination done, second one due next month.', temperament: ['playful', 'friendly', 'energetic'], care_needs: 'Needs a home with space to run and someone home most of the day.', lat: 3.139, lng: 101.6869, area: 'Bukit Bintang, Kuala Lumpur', days: 1, photos: ['beagle', 'puppy'] },
  { name: 'Ginger', species: 'cat', breed: null, gender: 'female', age_months: 3, vaccinated: false, neutered: false, health_notes: 'Found under a car, slightly underweight but eating well now.', temperament: ['playful', 'affectionate'], care_needs: 'Kitten food 4 times a day. Must be kept indoors.', lat: 3.1186, lng: 101.6779, area: 'Bangsar, Kuala Lumpur', days: 2, photos: ['redkitten', 'kitten'] },
  { name: 'Shadow', species: 'cat', breed: 'Domestic shorthair', gender: 'male', age_months: 30, vaccinated: true, neutered: true, health_notes: 'Vet checked, healthy. Neutered last year.', temperament: ['calm', 'independent', 'house_trained'], care_needs: 'Quiet home preferred. Good with older kids.', lat: 3.1025, lng: 101.6406, area: 'Section 14, Petaling Jaya', days: 4, photos: ['snowcat'] },
  { name: 'Daisy', species: 'dog', breed: 'Labrador mix', gender: 'female', age_months: 60, vaccinated: true, neutered: true, health_notes: 'Mild skin allergy, needs a special shampoo once a week.', temperament: ['friendly', 'calm', 'good_with_kids', 'good_with_dogs'], care_needs: 'Two walks a day. Grain-free food.', lat: 3.0457, lng: 101.6186, area: 'Puchong, Selangor', days: 7, photos: ['labrador'] },
  { name: 'Blue', species: 'cat', breed: null, gender: 'unknown', age_months: 14, vaccinated: true, neutered: false, health_notes: null, temperament: ['shy', 'affectionate'], care_needs: 'Takes a few days to warm up to new people.', lat: 3.1714, lng: 101.6979, area: 'Setapak, Kuala Lumpur', days: 12, photos: ['blueeyes'] },
  { name: 'Old Tom', species: 'cat', breed: null, gender: 'male', age_months: 120, vaccinated: true, neutered: true, health_notes: 'Senior cat, a few teeth missing. Soft food only.', temperament: ['calm', 'good_with_cats'], care_needs: 'Looking for a calm retirement home.', lat: 3.0733, lng: 101.6074, area: 'Subang Jaya, Selangor', days: 20, photos: ['greycat'] },
  { name: 'Cotton', species: 'rabbit', breed: 'Mixed', gender: 'female', age_months: 10, vaccinated: false, neutered: true, health_notes: 'Spayed. Healthy appetite.', temperament: ['calm', 'friendly'], care_needs: 'Needs an indoor pen and daily time out of it.', lat: 3.1529, lng: 101.5888, area: 'Kota Damansara, Petaling Jaya', days: 15, photos: ['rabbit'], adopted: true },
  { name: 'Pepper', species: 'dog', breed: 'Mixed breed', gender: 'male', age_months: 18, vaccinated: true, neutered: true, health_notes: 'Fully vaccinated and microchipped.', temperament: ['friendly', 'energetic', 'good_with_dogs'], care_needs: 'Loves long walks.', lat: 3.0921, lng: 101.7436, area: 'Cheras, Kuala Lumpur', days: 30, photos: ['springer'], adopted: true },
];

// PetBot : questions answered by the AI (the FAQ ones use the faqs table)
const AI_CHATS = [
  {
    turns: [
      ['Is it normal for my dog to sleep so much during the day?', 'Yes, that is quite normal. Adult dogs sleep around 12–14 hours a day, and puppies or senior dogs even more (up to 18 hours). Plenty of naps are fine as long as your dog is alert and playful when awake, eating normally and not showing other changes.\n\nSee a vet if the sleepiness is new and sudden, or comes with vomiting, not eating, limping or breathing changes.'],
      ['What if he also drinks a lot of water?', 'Drinking more on hot days or after exercise is normal. But a lasting increase in thirst together with more sleep can be a sign of problems such as diabetes, kidney disease or an infection.\n\nA good rule: a dog drinks about 50 ml per kg of body weight a day. If yours is clearly drinking more than that for a few days, book a vet check and mention both changes.'],
    ],
  },
  {
    turns: [
      ['My cat keeps scratching the sofa, how do I stop it?', 'Scratching is natural, so the goal is to redirect it rather than stop it:\n\n1. Put a sturdy scratching post right next to the sofa (tall enough for a full stretch).\n2. Make the post attractive – rub catnip or silvervine on it and reward your cat when she uses it.\n3. Make the sofa less attractive for a while with double-sided tape or a throw blanket.\n4. Trim her nails every 2–3 weeks.\n\nNever punish her; it only makes her scratch when you are not around.'],
    ],
  },
  {
    turns: [
      ['How do I know if my rabbit is too hot?', 'Rabbits handle heat badly, and in Malaysia that is a real risk. Signs of overheating: fast breathing through the mouth, very warm ears, lying stretched out and floppy, drooling, or not responding.\n\nKeep the room below about 28°C, give a frozen water bottle wrapped in a towel to lean on, and keep fresh water available. If you see mouth breathing or weakness, cool the ears with a damp cloth and go to a vet straight away.'],
    ],
  },
  {
    turns: [
      ['How often should I change my hamster’s bedding?', 'Spot clean the toilet corner every 2–3 days and do a full bedding change about every 2–4 weeks, depending on the cage size. Keep some of the old clean bedding and mix it in, so the cage still smells familiar and your hamster is less stressed. Use paper-based bedding and avoid pine or cedar shavings.'],
    ],
  },
];

const EXPENSE_NOTES = {
  food: ['Dry food 7kg', 'Wet food carton', 'Treats', 'Kibble refill', 'Hay bale', 'Cat litter + food'],
  vet: ['Annual checkup', 'Vaccination', 'Ear infection', 'Deworming tablets', 'Dental cleaning'],
  grooming: ['Full groom', 'Bath & trim', 'Nail clipping'],
  toys: ['Chew toy', 'Feather wand', 'Tunnel toy'],
  supplies: ['Litter box', 'Shampoo', 'Poop bags', 'New leash', 'Water fountain filter'],
  insurance: ['Pet insurance (monthly)'],
  sitter: ['Pet sitter', 'Dog walker'],
  other: ['Pet taxi', 'Pet cafe'],
};
const EXPENSE_AMOUNTS = {
  food: [25, 140], vet: [60, 380], grooming: [40, 120], toys: [8, 45], supplies: [10, 90],
  insurance: [45, 45], sitter: [30, 150], other: [10, 60],
};

// ---------------------------------------------------------------------------
// writers
// ---------------------------------------------------------------------------

async function insert(client, table, row, returning = 'id') {
  const keys = Object.keys(row);
  const { rows } = await client.query(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})
     ${returning ? `RETURNING ${returning}` : ''}`,
    keys.map((k) => row[k]),
  );
  return rows[0];
}

const who = (u) => u.name || u.email || u.phone || `user ${u.id}`;

// Firestore writes are collected and committed at the end (500 per batch)
const fsWrites = [];
const ts = (date) => Timestamp.fromDate(date);

// one chat with its messages , lines : [[senderUid , text , extra?]] spread over the time
function addChat(id, chat, lines, startAt, stepMin = 37) {
  let time = startAt;
  const messages = lines.map(([sender, text, extra]) => {
    const msg = { sender_uid: sender, text, type: 'text', created_at: ts(time), ...extra };
    time = minutesAfter(time, stepMin);
    return msg;
  });
  const last = messages[messages.length - 1];
  // unread for the receiver : the messages after their own last one
  let unread = 0;
  for (let i = messages.length - 1; i >= 0 && messages[i].sender_uid === last.sender_uid; i--) unread += 1;
  const receiver = chat.members.find((m) => m !== last.sender_uid);
  // older chats were already read
  const read = startAt < at(-3);
  fsWrites.push({
    ref: firestore.collection('chats').doc(id),
    data: {
      ...chat,
      seed: true,
      last_message: last.text,
      last_sender_uid: last.sender_uid,
      last_at: last.created_at,
      unread: { [last.sender_uid]: 0, [receiver]: read ? 0 : unread },
    },
  });
  for (const m of messages) fsWrites.push({ ref: firestore.collection('chats').doc(id).collection('messages').doc(), data: m });
}

function addNotification(uid, n, createdAt, read = false) {
  fsWrites.push({
    ref: firestore.collection('notifications').doc(),
    data: { ...n, uid, read, seed: true, created_at: ts(createdAt) },
  });
}

async function commitFirestore() {
  for (let i = 0; i < fsWrites.length; i += 450) {
    const batch = firestore.batch();
    for (const w of fsWrites.slice(i, i + 450)) batch.set(w.ref, w.data);
    await batch.commit();
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function hasContent() {
  const { rows } = await pool.query(
    `SELECT (SELECT COUNT(*) FROM pets) + (SELECT COUNT(*) FROM listings) + (SELECT COUNT(*) FROM bookings)
          + (SELECT COUNT(*) FROM lost_found_posts) + (SELECT COUNT(*) FROM adoption_animals)
          + (SELECT COUNT(*) FROM expenses) + (SELECT COUNT(*) FROM sitter_profiles) AS n`,
  );
  return Number(rows[0].n) > 0;
}

async function wipe() {
  // the sitters' Stripe test subscriptions , before the rows holding their ids are gone
  if ((process.env.STRIPE_SECRET_KEY || '').startsWith('sk_test_')) {
    const stripe = require('../src/config/stripe').getStripe();
    const { rows } = await pool.query('SELECT stripe_subscription_id AS id FROM sitter_profiles WHERE stripe_subscription_id IS NOT NULL');
    for (const { id } of rows) {
      await stripe.subscriptions.cancel(id).catch(() => {});
    }
  }
  await pool.query(`TRUNCATE ${CONTENT_TABLES.join(', ')} RESTART IDENTITY CASCADE`);
  // chats / notifications point at rows that are gone now
  await firestore.recursiveDelete(firestore.collection('chats'));
  await firestore.recursiveDelete(firestore.collection('notifications'));
  deleteSeedFiles();
  console.log('Old app data deleted (PostgreSQL content tables , Firestore chats + notifications , seed photos)');
}

// Real Stripe TEST subscriptions for the sitters (paid with Stripe's test card) , so
// cancel / resume in the app work. Skipped with a live key : the sitters then stay active
// for 30 days from the database only.
async function subscribeSitters() {
  if (!(process.env.STRIPE_SECRET_KEY || '').startsWith('sk_test_')) {
    console.log('No Stripe test key : sitters are active from the database only (cancel / resume will fail)');
    return;
  }
  const { getStripe } = require('../src/config/stripe');
  const { syncCustomer } = require('../src/services/sitterSubscription');
  const stripe = getStripe();
  const { rows } = await pool.query(
    `SELECT sp.id, sp.user_id, sp.stripe_customer_id, sp.subscription_status, u.email, u.name
       FROM sitter_profiles sp JOIN users u ON u.id = sp.user_id ORDER BY sp.id`,
  );
  let product = null;
  for (const s of rows) {
    // already a real subscription (run twice)
    if (s.stripe_customer_id && s.subscription_status === 'active') continue;
    let customerId = s.stripe_customer_id;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: s.email || undefined,
        name: s.name || undefined,
        metadata: { user_id: String(s.user_id), seed: 'true' },
      });
      customerId = customer.id;
      await pool.query('UPDATE sitter_profiles SET stripe_customer_id = $1 WHERE id = $2', [customerId, s.id]);
    }
    // Stripe's always-succeeds test card
    const pm = await stripe.paymentMethods.attach('pm_card_visa', { customer: customerId });
    await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: pm.id } });
    if (!product) product = await stripe.products.create({ name: 'become a Smart Pet Care sitter' });
    await stripe.subscriptions.create({
      customer: customerId,
      items: [{ price_data: { currency: 'myr', unit_amount: 1990, recurring: { interval: 'month' }, product: product.id } }],
      default_payment_method: pm.id,
    });
    // same code path as the app's sync : status + paid-until from Stripe
    await syncCustomer(customerId);
    console.log(`  Stripe test subscription active for ${s.name}`);
  }
}

async function main() {
  // --stripe-only : just give the existing sitters a Stripe test subscription
  if (process.argv.includes('--stripe-only')) {
    await subscribeSitters();
    return;
  }
  const fresh = process.argv.includes('--fresh');
  const { rows: users } = await pool.query(
    "SELECT * FROM users WHERE firebase_uid NOT LIKE 'demo-%' ORDER BY id",
  );
  if (users.length < 4) throw new Error(`Needs at least 4 accounts , found ${users.length}. Sign in on the app first`);

  if (await hasContent()) {
    if (!fresh) {
      throw new Error('There is already app data. Run with --fresh to delete it and seed again: npm run db:seed-test -- --fresh');
    }
    await wipe();
  } else if (fresh) {
    await wipe();
  }

  await downloadPhotos();
  const { rows: faqs } = await pool.query('SELECT id, question, answer, species FROM faqs WHERE is_active ORDER BY sort_order, id');

  const client = await pool.connect();
  const stats = {};
  const count = (k, n = 1) => { stats[k] = (stats[k] || 0) + n; };
  try {
    await client.query('BEGIN');

    // ---- profiles ----------------------------------------------------------
    // the first account keeps its own name (often the admin) , the others get one when empty
    for (let i = 0; i < users.length; i++) {
      const u = users[i];
      const p = PROFILES[i % PROFILES.length];
      const name = u.name || p.name;
      const avatar = u.avatar || photo(p.face, 'avatars');
      // call / whatsapp need a phone , without one the saved channels are kept
      const channels = u.phone ? ['call', 'whatsapp', ...(u.email ? ['email'] : [])] : u.contact_channels;
      const { rows } = await client.query(
        `UPDATE users SET name = $2, avatar = $3, description = COALESCE(description, $4),
                contact_channels = $5, show_contact = $6, updated_at = NOW()
          WHERE id = $1 RETURNING *`,
        [u.id, name, avatar, u.name ? DEFAULT_BIO : p.bio, channels, i % 3 !== 2],
      );
      users[i] = rows[0];
      count('profiles');
    }

    // ---- pets , vaccinations , reminders ----------------------------------
    const petsOf = [];
    for (let i = 0; i < users.length; i++) {
      const u = users[i];
      const set = PET_SETS[i % PET_SETS.length];
      const pets = [];
      for (const p of set) {
        const row = await insert(client, 'pets', {
          user_id: u.id, name: p.name, species: p.species, breed: p.breed, gender: p.gender, dob: p.dob,
          weight_kg: p.weight_kg, photo_url: photo(p.photo, 'pets'), qr_id: crypto.randomBytes(8).toString('hex'),
          lost: Boolean(p.lost), lost_message: p.lost ? 'Please call me if you find him! Reward offered.' : null,
          qr_show_contact: true, created_at: at(-60 + pets.length), updated_at: at(-5),
        }, 'id, name, species, photo_url');
        pets.push({ ...row, lost: Boolean(p.lost) });
        count('pets');

        for (const r of remindersFor(p)) {
          const rem = await insert(client, 'reminders', {
            user_id: u.id, pet_id: row.id, title: r.title, type: r.type, notes: r.notes || null,
            portion: r.portion || null, dose: r.dose || null, start_at: r.start_at, repeat: r.repeat || 'none',
            repeat_every: r.repeat_every || null, repeat_days: r.repeat_days || null, group_id: crypto.randomUUID(),
            created_at: minutesAfter(r.start_at, -60),
          });
          count('reminders');
          // the last few days ticked (one skipped) , today left open
          if (r.logs) {
            for (let d = 1; d <= 6; d++) {
              const due = at(-d, r.start_at.getHours(), r.start_at.getMinutes());
              await insert(client, 'reminder_logs', {
                reminder_id: rem.id, scheduled_for: due, status: d === 4 ? 'skipped' : 'done',
                completed_at: minutesAfter(due, 10 + d),
              }, null);
              count('reminder logs');
            }
          }
        }

        for (const v of VACCINES[p.species] || []) {
          let reminderId = null;
          if (v.next !== null) {
            const rem = await insert(client, 'reminders', {
              user_id: u.id, pet_id: row.id, title: `${v.vaccine} booster`, type: 'vaccination',
              location: pick(VETS).name, start_at: at(v.next, 10), repeat: 'none', group_id: crypto.randomUUID(),
            });
            reminderId = rem.id;
            count('reminders');
          }
          await insert(client, 'vaccinations', {
            pet_id: row.id, vaccine: v.vaccine, date_given: day(v.given), next_due: v.next === null ? null : day(v.next),
            notes: v.notes, reminder_id: reminderId,
          }, null);
          count('vaccinations');
        }
      }
      petsOf.push(pets);
    }

    // ---- vet / hotel bookings ---------------------------------------------
    async function addLog(bookingId, status, by, note, when) {
      await insert(client, 'booking_status_logs', { booking_id: bookingId, status, note, changed_by: by, created_at: when }, null);
    }
    async function placeBooking(u, pets, type, place, startAt, endAt, extra) {
      const future = startAt > new Date();
      let groupId = null;
      if (future) {
        groupId = crypto.randomUUID();
        for (const p of pets) {
          await insert(client, 'reminders', {
            user_id: u.id, pet_id: p.id, title: extra.title, type: 'appointment', notes: extra.notes || null,
            location: place.name, start_at: startAt, repeat: 'none', group_id: groupId,
          }, null);
          count('reminders');
        }
      }
      const createdAt = future ? at(-3, 14) : minutesAfter(startAt, -5 * 24 * 60);
      const b = await insert(client, 'bookings', {
        user_id: u.id, type, status: future ? 'accepted' : 'completed', title: extra.title,
        place_name: place.name, place_phone: place.phone, place_address: place.address,
        place_lat: place.lat, place_lng: place.lng, start_at: startAt, end_at: endAt, price: extra.price ?? null,
        notes: extra.notes || null, diet: extra.diet || null, medication: extra.medication || null,
        reminder_group_id: groupId, created_at: createdAt, updated_at: createdAt,
      });
      for (const p of pets) await insert(client, 'booking_pets', { booking_id: b.id, pet_id: p.id }, null);
      await addLog(b.id, 'accepted', u.id, 'Booked by phone', createdAt);
      if (!future) await addLog(b.id, 'completed', null, 'The visit date has passed', endAt || minutesAfter(startAt, 60));
      count(`${type} bookings`);
    }

    for (let i = 0; i < users.length; i++) {
      const u = users[i];
      const pets = petsOf[i];
      const vet1 = VETS[i % VETS.length];
      const vet2 = VETS[(i + 1) % VETS.length];
      await placeBooking(u, [pets[0]], 'vet', vet1, at(-15 - i, 10, 30), null, { title: 'Annual checkup', price: 120, notes: 'Bring the vaccination card' });
      await placeBooking(u, [pets[pets.length - 1]], 'vet', vet2, at(4 + (i % 6), 15), null, { title: pick(['Vaccination', 'Skin check', 'Dental check', 'Follow-up visit']), notes: 'Fasting not needed' });
      if (i % 2 === 0) {
        const hotel = HOTELS[i % HOTELS.length];
        await placeBooking(u, pets.slice(0, 2), 'hotel', hotel, at(-35 + i, 12), at(-31 + i, 11), { title: 'Holiday stay', price: 280, diet: 'Own food provided, twice a day' });
      } else {
        const hotel = HOTELS[(i + 1) % HOTELS.length];
        await placeBooking(u, [pets[0]], 'hotel', hotel, at(10 + i, 14), at(13 + i, 11), { title: 'Balik kampung stay', price: 210, diet: 'Dry food, 1 cup morning and night', medication: 'None' });
      }
    }

    // ---- sitters ------------------------------------------------------------
    const sitterPos = SITTER_POSITIONS.map((p) => p % users.length);
    const sitters = [];
    for (let s = 0; s < sitterPos.length; s++) {
      const u = users[sitterPos[s]];
      const sp = SITTER_PROFILES[s];
      const row = await insert(client, 'sitter_profiles', {
        user_id: u.id, bio: sp.bio, experience_years: sp.experience_years, animal_types: sp.animal_types,
        service_area: sp.service_area, lat: sp.lat, lng: sp.lng, subscription_status: 'active',
        subscription_period_end: at(30, 23, 59), created_at: at(-45), updated_at: at(-45),
      });
      const services = {};
      for (const sv of sp.services) {
        await insert(client, 'sitter_services', { sitter_id: row.id, ...sv }, null);
        services[sv.service] = sv;
      }
      sitters.push({ id: row.id, user: u, services, animals: sp.animal_types });
      count('sitters');
    }

    // ---- sitter bookings + chats -------------------------------------------
    const dmLines = new Map();
    for (const sb of SITTER_BOOKINGS) {
      const ownerPos = sb.owner % users.length;
      const owner = users[ownerPos];
      const sitter = sitters[sb.sitter];
      if (String(owner.id) === String(sitter.user.id)) continue;
      const pets = sb.pets.map((p) => petsOf[ownerPos][p % petsOf[ownerPos].length]).filter((p, i, a) => a.indexOf(p) === i);
      if (pets.some((p) => !sitter.animals.includes(p.species))) {
        throw new Error(`Sitter ${who(sitter.user)} doesn't take ${pets.map((p) => p.species).join(', ')}`);
      }
      const service = sitter.services[sb.service];
      const startAt = at(sb.start[0], sb.start[1]);
      const endAt = minutesAfter(startAt, sb.hours * 60);
      const price = sitterPrice(service, startAt, endAt, TZ_OFFSET).total;
      const createdAt = minutesAfter(startAt, -(sb.start[0] > 0 ? 2 : 6) * 24 * 60);
      const b = await insert(client, 'bookings', {
        user_id: owner.id, type: 'sitter', status: sb.status, sitter_id: sitter.id, service: sb.service,
        emergency_contact: owner.phone || null, start_at: startAt, end_at: endAt, price, notes: sb.notes || null,
        cancel_reason: sb.cancel || null, created_at: createdAt, updated_at: createdAt,
      });
      for (const p of pets) await insert(client, 'booking_pets', { booking_id: b.id, pet_id: p.id }, null);
      await addLog(b.id, 'pending', owner.id, 'Request sent to the sitter', createdAt);
      const step = (h) => minutesAfter(createdAt, h * 60);
      if (['accepted', 'completed', 'cancelled'].includes(sb.status)) await addLog(b.id, 'accepted', sitter.user.id, null, step(3));
      if (sb.status === 'rejected') await addLog(b.id, 'rejected', sitter.user.id, sb.sitterNote || null, step(5));
      if (sb.status === 'cancelled') await addLog(b.id, 'cancelled', owner.id, sb.cancel || null, step(20));
      if (sb.status === 'completed') await addLog(b.id, 'completed', sitter.user.id, 'All done, thank you!', endAt);
      if (sb.review) {
        await insert(client, 'reviews', {
          booking_id: b.id, sitter_id: sitter.id, user_id: owner.id, rating: sb.review[0], comment: sb.review[1],
          created_at: minutesAfter(endAt, 120),
        }, null);
        count('reviews');
      }
      count('sitter bookings');

      if (sb.status === 'pending') {
        addNotification(sitter.user.firebase_uid, {
          type: 'booking_request', title: 'New booking request',
          body: `${owner.name} wants to book you : ${SERVICE_LABELS[sb.service]} · ${pets.map((p) => p.name).join(', ')}`,
          booking_id: Number(b.id), actor_uid: owner.firebase_uid, actor_name: owner.name, actor_avatar: owner.avatar || null,
        }, createdAt);
        count('notifications');
      }

      // one Messages chat per owner + sitter pair , lines from every booking between them
      const pair = [owner.firebase_uid, sitter.user.firebase_uid].sort();
      const id = `dm_${pair[0]}_${pair[1]}`;
      if (!dmLines.has(id)) dmLines.set(id, { owner, sitter: sitter.user, start: createdAt, lines: [] });
      const entry = dmLines.get(id);
      if (createdAt < entry.start) entry.start = createdAt;
      for (const [side, text] of CHAT_LINES[sb.status]) {
        entry.lines.push([side === 'owner' ? owner.firebase_uid : sitter.user.firebase_uid, text]);
      }
    }
    for (const [id, c] of dmLines) {
      addChat(id, {
        members: [c.owner.firebase_uid, c.sitter.firebase_uid].sort(),
        names: { [c.owner.firebase_uid]: c.owner.name, [c.sitter.firebase_uid]: c.sitter.name },
        avatars: Object.fromEntries([c.owner, c.sitter].filter((x) => x.avatar).map((x) => [x.firebase_uid, x.avatar])),
      }, c.lines, c.start, 90);
      count('chats');
    }

    // ---- marketplace ---------------------------------------------------------
    const listings = [];
    for (let i = 0; i < LISTINGS.length; i++) {
      const l = LISTINGS[i];
      const seller = users[i % users.length];
      const createdAt = new Date(Date.now() - l.hours * 3600 * 1000);
      const row = await insert(client, 'listings', {
        user_id: seller.id, title: l.title, description: l.description, price: l.price,
        original_price: l.original_price || null, category: l.category, condition: l.condition, location: l.location,
        created_at: createdAt, updated_at: createdAt,
      });
      const photos = l.photos.map((k) => photo(k, 'listings')).filter(Boolean);
      for (let j = 0; j < photos.length; j++) {
        await insert(client, 'listing_images', { listing_id: row.id, url: photos[j], sort_order: j }, null);
      }
      listings.push({ id: Number(row.id), ...l, seller, createdAt, cover: photos[0] || null, pos: i % users.length });
      count('listings');
    }

    function listingChat(l, buyer, lines, start, extra = {}) {
      addChat(`listing_${l.id}_${buyer.firebase_uid}`, {
        members: [l.seller.firebase_uid, buyer.firebase_uid],
        names: { [l.seller.firebase_uid]: l.seller.name, [buyer.firebase_uid]: buyer.name },
        avatars: Object.fromEntries([l.seller, buyer].filter((x) => x.avatar).map((x) => [x.firebase_uid, x.avatar])),
        listing_id: l.id, listing_title: l.title, listing_price: l.price, listing_photo: l.cover,
        seller_uid: l.seller.firebase_uid, buyer_uid: buyer.firebase_uid, ...extra,
      }, lines, start, 25);
      count('chats');
    }

    // sold : 3 listings , two of them rated by the buyer
    const soldIdx = [5, 7, 13].filter((i) => i < listings.length);
    for (let k = 0; k < soldIdx.length; k++) {
      const l = listings[soldIdx[k]];
      const buyer = users[(l.pos + 2) % users.length];
      const soldAt = minutesAfter(l.createdAt, 24 * 60);
      await client.query(
        "UPDATE listings SET status = 'sold', sold_to_user_id = $2, sold_at = $3, updated_at = $3 WHERE id = $1",
        [l.id, buyer.id, soldAt],
      );
      l.status = 'sold';
      const rated = k < 2;
      const stars = k === 0 ? 5 : 4;
      if (rated) {
        await insert(client, 'seller_ratings', {
          listing_id: l.id, seller_id: l.seller.id, buyer_id: buyer.id, stars,
          comment: k === 0 ? 'Item exactly as described, smooth meet-up!' : 'Good condition, seller was on time.',
          created_at: minutesAfter(soldAt, 180),
        }, null);
        count('seller ratings');
      }
      const S = l.seller.firebase_uid;
      const B = buyer.firebase_uid;
      const lines = [
        [B, 'Hi, is this still available?'],
        [S, 'Yes, still available!'],
        [B, `Can do RM${Math.max(5, l.price - 3)}?`],
        [S, 'Ok deal 👍 Can meet tomorrow evening?'],
        [B, 'Sure, see you at 7pm.'],
        [S, 'Marked this item as sold to you. Thank you!', { type: 'sold' }],
      ];
      if (rated) lines.push([B, `Rated the seller ${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}`, { type: 'rated' }]);
      listingChat(l, buyer, lines, minutesAfter(l.createdAt, 60), { sold_to_buyer: true, rated });
    }

    // questions on active listings
    const active = listings.filter((l) => l.status !== 'sold');
    for (let k = 0; k < Math.min(6, active.length); k++) {
      const l = active[k];
      const buyer = users[(l.pos + 1 + (k % 3)) % users.length];
      if (buyer.id === l.seller.id) continue;
      const S = l.seller.firebase_uid;
      const B = buyer.firebase_uid;
      const lines = k % 2 === 0
        ? [[B, 'Hi! Is the price negotiable?'], [S, 'Hi, a little bit. What is your offer?'], [B, 'Let me think and get back to you 🙂']]
        : [[B, `Hello, where exactly in ${l.location.split(',')[0]} can we meet?`], [S, 'Near the main mall entrance is easiest.']];
      listingChat(l, buyer, lines, minutesAfter(l.createdAt, 30));
    }

    // wishlist : 3 active listings of other people each
    for (let i = 0; i < users.length; i++) {
      const others = active.filter((l) => l.seller.id !== users[i].id);
      for (let k = 0; k < Math.min(3, others.length); k++) {
        const l = others[(i * 2 + k) % others.length];
        await client.query('INSERT INTO favourites (user_id, listing_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [users[i].id, l.id]);
        count('favourites');
      }
    }

    // ---- lost & found ---------------------------------------------------------
    for (let i = 0; i < LOST.length; i++) {
      const p = LOST[i];
      let ownerPos = (i + 1) % users.length;
      if (p.petLost) {
        // the user who has the pet in lost mode (wraps when there are fewer users)
        ownerPos = petsOf.findIndex((pets) => pets.some((x) => x.lost));
        if (ownerPos < 0) continue;
      }
      const owner = users[ownerPos];
      const seenAt = new Date(Date.now() - p.hours * 3600 * 1000);
      const createdAt = minutesAfter(seenAt, 60);
      const row = await insert(client, 'lost_found_posts', {
        user_id: owner.id, pet_name: p.pet_name, species: p.species, breed: p.breed, colour: p.colour,
        special_features: p.special_features, last_seen_lat: p.lat, last_seen_lng: p.lng, last_seen_place: p.place,
        last_seen_at: seenAt, status: p.reunited ? 'reunited' : 'active',
        reunited_at: p.reunited ? minutesAfter(createdAt, 2 * 24 * 60) : null, created_at: createdAt, updated_at: createdAt,
      });
      const photos = p.photos.map((k) => photo(k, 'community')).filter(Boolean);
      for (let j = 0; j < photos.length; j++) {
        await insert(client, 'post_images', { post_id: row.id, url: photos[j], sort_order: j }, null);
      }
      count('lost & found posts');

      // someone saw it : a sighting chat (with a map pin) on 4 of the posts
      if (i < 3 || p.reunited) {
        const asker = users[(ownerPos + 3) % users.length];
        if (asker.id === owner.id) continue;
        const O = owner.firebase_uid;
        const A = asker.firebase_uid;
        const title = p.pet_name || `Lost ${p.species}`;
        const lines = [
          [A, `Hi, I think I saw ${p.pet_name || 'your pet'} this morning!`],
          [A, '📍 Saw it near here, walking towards the playground', { type: 'sighting', lat: p.lat + 0.0021, lng: p.lng - 0.0014 }],
          [O, 'Thank you so much!! Going there now 🙏'],
        ];
        if (p.reunited) lines.push([O, `🎉 ${title} is home safe. Thank you for your help!`, { type: 'reunited' }]);
        addChat(`lost_${row.id}_${A}`, {
          members: [O, A],
          names: { [O]: owner.name, [A]: asker.name },
          avatars: Object.fromEntries([owner, asker].filter((x) => x.avatar).map((x) => [x.firebase_uid, x.avatar])),
          post_type: 'lost', post_id: Number(row.id), post_title: title, post_photo: photos[0] || null,
          poster_uid: O, asker_uid: A,
        }, lines, minutesAfter(createdAt, 90), 45);
        count('chats');
      }
    }

    // ---- stray adoption ---------------------------------------------------------
    for (let i = 0; i < ADOPTIONS.length; i++) {
      const a = ADOPTIONS[i];
      const posterPos = (i + 2) % users.length;
      const poster = users[posterPos];
      const createdAt = at(-a.days, 11);
      const row = await insert(client, 'adoption_animals', {
        user_id: poster.id, name: a.name, species: a.species, breed: a.breed, gender: a.gender, age_months: a.age_months,
        vaccinated: a.vaccinated, neutered: a.neutered, health_notes: a.health_notes, temperament: a.temperament,
        care_needs: a.care_needs, lat: a.lat, lng: a.lng, area: a.area, created_at: createdAt, updated_at: createdAt,
      });
      const photos = a.photos.map((k) => photo(k, 'community')).filter(Boolean);
      for (let j = 0; j < photos.length; j++) {
        await insert(client, 'adoption_images', { animal_id: row.id, url: photos[j], sort_order: j }, null);
      }
      count('adoption listings');

      // applicants : 1 - 3 other people
      const applicants = [1, 3, 5].slice(0, 1 + (i % 3)).map((k) => users[(posterPos + k) % users.length])
        .filter((x, k, list) => x.id !== poster.id && list.findIndex((y) => y.id === x.id) === k);
      for (let k = 0; k < applicants.length; k++) {
        const ap = applicants[k];
        const appliedAt = minutesAfter(createdAt, (k + 1) * 5 * 60);
        const status = a.adopted ? (k === 0 ? 'approved' : 'declined') : 'pending';
        await insert(client, 'adoption_applications', {
          animal_id: row.id, user_id: ap.id, status, created_at: appliedAt, updated_at: appliedAt,
        }, null);
        count('adoption applications');

        const P = poster.firebase_uid;
        const A = ap.firebase_uid;
        const lines = [
          [A, `Hi! I'd love to adopt ${a.name}. Is ${a.gender === 'female' ? 'she' : a.gender === 'male' ? 'he' : 'it'} still available?`],
          [P, 'Hi, yes! Do you have other pets at home?'],
          [A, 'One cat, very calm. I work from home most days.'],
        ];
        if (a.adopted && k === 0) lines.push([P, `🎉 You have been approved to adopt ${a.name}!`, { type: 'adopted' }]);
        addChat(`adopt_${row.id}_${A}`, {
          members: [P, A],
          names: { [P]: poster.name, [A]: ap.name },
          avatars: Object.fromEntries([poster, ap].filter((x) => x.avatar).map((x) => [x.firebase_uid, x.avatar])),
          post_type: 'adoption', post_id: Number(row.id), post_title: a.name, post_photo: photos[0] || null,
          poster_uid: P, asker_uid: A,
        }, lines, appliedAt, 50);
        count('chats');

        addNotification(P, {
          type: 'adoption_application', title: 'New adoption application', body: `${ap.name} would like to adopt ${a.name}`,
          animal_id: Number(row.id), photo: photos[0] || null, actor_uid: A, actor_name: ap.name, actor_avatar: ap.avatar || null,
        }, appliedAt, a.adopted || a.days > 5);
        count('notifications');
        if (a.adopted && k === 0) {
          const adoptedAt = minutesAfter(appliedAt, 3 * 24 * 60);
          await client.query(
            "UPDATE adoption_animals SET status = 'adopted', adopted_by = $2, adopted_at = $3, updated_at = $3 WHERE id = $1",
            [row.id, ap.id, adoptedAt],
          );
          addNotification(A, {
            type: 'adoption_approved', title: 'Adoption approved 🎉', body: `${poster.name} approved you to adopt ${a.name}!`,
            animal_id: Number(row.id), photo: photos[0] || null, actor_uid: P, actor_name: poster.name, actor_avatar: poster.avatar || null,
          }, adoptedAt);
          count('notifications');
        }
      }
    }

    // ---- expenses ---------------------------------------------------------------
    const sitterUserIds = sitters.map((s) => String(s.user.id));
    for (let i = 0; i < users.length; i++) {
      const u = users[i];
      for (let d = 0; d < 90; d += 3 + Math.floor(rand() * 5)) {
        const category = pick(['food', 'food', 'food', 'vet', 'grooming', 'toys', 'supplies', 'supplies', 'other', 'sitter']);
        const [lo, hi] = EXPENSE_AMOUNTS[category];
        await insert(client, 'expenses', {
          user_id: u.id, kind: 'expense', amount: Math.round((lo + rand() * (hi - lo)) * 100) / 100, category,
          note: pick(EXPENSE_NOTES[category]), spent_on: day(-d),
        }, null);
        count('expenses');
      }
      // monthly insurance
      for (const m of [0, 30, 60]) {
        await insert(client, 'expenses', { user_id: u.id, kind: 'expense', amount: 45, category: 'insurance', note: 'Pet insurance (monthly)', spent_on: day(-m - 2) }, null);
        count('expenses');
      }
      // income : marketplace sales , sitter pay , a gift now and then
      for (const l of listings.filter((x) => x.status === 'sold' && x.seller.id === u.id)) {
        await insert(client, 'expenses', { user_id: u.id, kind: 'income', amount: l.price, category: 'sale', note: `Sold: ${l.title}`.slice(0, 300), spent_on: day(-Math.ceil(l.hours / 24)) }, null);
        count('expenses');
      }
      if (sitterUserIds.includes(String(u.id))) {
        for (let d = 2; d < 90; d += 6) {
          await insert(client, 'expenses', { user_id: u.id, kind: 'income', amount: pick([35, 40, 60, 90, 120]), category: 'sitter_pay', note: 'Pet sitting job', spent_on: day(-d) }, null);
          count('expenses');
        }
      }
      if (i % 2 === 0) {
        await insert(client, 'expenses', { user_id: u.id, kind: 'income', amount: 100, category: 'gift', note: 'Ang pow for the pets 🧧', spent_on: day(-20) }, null);
        count('expenses');
      }
    }

    // ---- PetBot ----------------------------------------------------------------
    for (let i = 0; i < users.length; i++) {
      const u = users[i];
      const pets = petsOf[i];
      // 1) a suggested question (FAQ answer) for the first pet
      const species = pets[0].species;
      const forPet = faqs.filter((f) => !f.species || f.species === species);
      const faqTurns = [forPet[i % forPet.length], forPet[(i + 3) % forPet.length]].filter(Boolean);
      // 2) an AI chat
      const ai = AI_CHATS[i % AI_CHATS.length];
      const aiPet = pets.find((p) => ai.turns[0][0].toLowerCase().includes(p.species)) || null;
      const convs = [
        { pet: pets[0], start: at(-9 + (i % 4), 21), turns: faqTurns.map((f) => [f.question, f.answer, 'faq', f.id]) },
        { pet: aiPet, start: at(-2, 22, 15), turns: ai.turns.map(([q, a]) => [q, a, 'ai', null]) },
      ];
      let aiToday = 0;
      for (const c of convs) {
        if (c.turns.length === 0) continue;
        const title = c.turns[0][0].length <= 40 ? c.turns[0][0] : `${c.turns[0][0].slice(0, 38).trim()}…`;
        let time = c.start;
        const conv = await insert(client, 'chat_conversations', {
          user_id: u.id, pet_id: c.pet ? c.pet.id : null, title, created_at: time, updated_at: time,
        });
        for (const [q, a, source, faqId] of c.turns) {
          await insert(client, 'chat_messages', { conversation_id: conv.id, role: 'user', content: q, created_at: time }, null);
          time = minutesAfter(time, 1);
          await insert(client, 'chat_messages', { conversation_id: conv.id, role: 'assistant', content: a, source, faq_id: faqId, created_at: time }, null);
          time = minutesAfter(time, 3);
          count('PetBot messages', 2);
          if (source === 'ai') aiToday += 1;
        }
        await client.query('UPDATE chat_conversations SET updated_at = $2 WHERE id = $1', [conv.id, time]);
        count('PetBot conversations');
      }
      if (aiToday > 0) {
        await client.query(
          'INSERT INTO chat_usage (user_id, day, ai_count) VALUES ($1, $2, $3) ON CONFLICT (user_id, day) DO UPDATE SET ai_count = EXCLUDED.ai_count',
          [u.id, day(-2), aiToday],
        );
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Firestore after PostgreSQL : chats point at ids that now exist
  await commitFirestore();
  count('Firestore docs', fsWrites.length);
  await subscribeSitters();

  console.log('\nAccounts:');
  const { rows: summary } = await pool.query(
    `SELECT u.id, u.name, u.phone, u.email, sp.id IS NOT NULL AS sitter,
            (SELECT COUNT(*) FROM pets WHERE user_id = u.id) AS pets
       FROM users u LEFT JOIN sitter_profiles sp ON sp.user_id = u.id
      WHERE u.firebase_uid NOT LIKE 'demo-%' ORDER BY u.id`,
  );
  for (const r of summary) {
    console.log(`  #${String(r.id).padEnd(3)} ${String(r.name).padEnd(16)} ${String(r.email || r.phone).padEnd(32)} ${r.pets} pets${r.sitter ? '  · SITTER' : ''}`);
  }
  console.log('\nCreated:');
  for (const [k, v] of Object.entries(stats)) console.log(`  ${k.padEnd(24)} ${v}`);
}

main()
  .catch((err) => {
    console.error('Seed test data failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end().catch(() => {}));
