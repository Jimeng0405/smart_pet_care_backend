-- users synced from Firebase Authentication (POST /auth/sync)
CREATE TABLE IF NOT EXISTS users (
    id                BIGSERIAL PRIMARY KEY,
    firebase_uid      VARCHAR(128) NOT NULL UNIQUE,
    name              VARCHAR(100),
    email             VARCHAR(255),
    phone             VARCHAR(20),
    avatar            TEXT,
    description       TEXT,
    -- 1 = email & password , 2 = phone , 3 = google
    login_type        SMALLINT     NOT NULL,
    email_verified    BOOLEAN      NOT NULL DEFAULT FALSE,
    last_login_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS users_email_idx ON users (email);

-- pets owned by a user (GET /pets)
CREATE TABLE IF NOT EXISTS pets (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name              VARCHAR(100) NOT NULL,
    -- dog , cat , rabbit , hamster , other
    species           VARCHAR(50)  NOT NULL,
    breed             VARCHAR(100),
    -- age is calculated on the app from this
    dob               DATE,
    photo_url         TEXT,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS pets_user_id_idx ON pets (user_id);

-- care reminders , appointments are reminders with type = 'appointment'
-- a reminder for several pets is saved as one row per pet , linked by group_id
-- the CHECK constraints are added at the bottom , so older databases get them too
CREATE TABLE IF NOT EXISTS reminders (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    pet_id            BIGINT       NOT NULL REFERENCES pets (id) ON DELETE CASCADE,
    title             VARCHAR(150) NOT NULL,
    type              VARCHAR(20)  NOT NULL DEFAULT 'other',
    notes             TEXT,
    -- clinic / address , mostly for appointments
    location          VARCHAR(255),
    -- first time it is due , repeats keep the same time of day
    start_at          TIMESTAMPTZ  NOT NULL,
    repeat            VARCHAR(10)  NOT NULL DEFAULT 'none',
    is_active         BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS reminders_user_id_idx ON reminders (user_id);
CREATE INDEX IF NOT EXISTS reminders_pet_id_idx ON reminders (pet_id);

-- one row per occurrence the user ticked , skipped or rescheduled
-- (a repeating reminder has many occurrences)
CREATE TABLE IF NOT EXISTS reminder_logs (
    id                BIGSERIAL PRIMARY KEY,
    reminder_id       BIGINT       NOT NULL REFERENCES reminders (id) ON DELETE CASCADE,
    -- which occurrence this is for (the original due time of that occurrence)
    scheduled_for     TIMESTAMPTZ  NOT NULL,
    status            VARCHAR(12)  NOT NULL DEFAULT 'done',
    -- when it was logged
    completed_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (reminder_id, scheduled_for)
);

-- ---------------------------------------------------------------------------
-- reminders v2 : more types , every N days / weekly on chosen days , end date ,
-- feeding portion , medication dose , multi pet groups , soft delete , reschedule
-- safe to run again , it also upgrades a database created by the first version
-- ---------------------------------------------------------------------------

-- links the copies of a reminder that was created for several pets
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS group_id     UUID;
-- feeding , exp : "1 cup dry food"
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS portion      VARCHAR(100);
-- medication , dose instructions from the owner / vet
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS dose         TEXT;
-- repeat = 'interval' : every N days
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS repeat_every SMALLINT;
-- repeat = 'weekly' : 0 = Sunday ... 6 = Saturday , NULL = the weekday of start_at
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS repeat_days  SMALLINT[];
-- last local day it repeats on (inclusive) , NULL = forever
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS end_date     DATE;
-- set when deleted , the row stays for the history tab
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS deleted_at   TIMESTAMPTZ;

ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_type_check;
ALTER TABLE reminders ADD CONSTRAINT reminders_type_check
    CHECK (type IN ('feeding', 'medication', 'grooming', 'bath', 'nail', 'vaccination',
                    'deworming', 'walk', 'appointment', 'other'));

ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_repeat_check;
ALTER TABLE reminders ADD CONSTRAINT reminders_repeat_check
    CHECK (repeat IN ('none', 'daily', 'weekly', 'monthly', 'interval'));

ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_repeat_every_check;
ALTER TABLE reminders ADD CONSTRAINT reminders_repeat_every_check
    CHECK (repeat <> 'interval' OR repeat_every BETWEEN 1 AND 365);

CREATE INDEX IF NOT EXISTS reminders_group_id_idx ON reminders (group_id);

-- rescheduled = this one occurrence was moved to rescheduled_to , still waiting to be done
-- done / skipped keep rescheduled_to so the moved time is still shown
ALTER TABLE reminder_logs ALTER COLUMN status TYPE VARCHAR(12);
ALTER TABLE reminder_logs ADD COLUMN IF NOT EXISTS rescheduled_to TIMESTAMPTZ;

ALTER TABLE reminder_logs DROP CONSTRAINT IF EXISTS reminder_logs_status_check;
ALTER TABLE reminder_logs ADD CONSTRAINT reminder_logs_status_check
    CHECK (status IN ('done', 'skipped', 'rescheduled'));
ALTER TABLE reminder_logs DROP CONSTRAINT IF EXISTS reminder_logs_rescheduled_check;
ALTER TABLE reminder_logs ADD CONSTRAINT reminder_logs_rescheduled_check
    CHECK (status <> 'rescheduled' OR rescheduled_to IS NOT NULL);

CREATE INDEX IF NOT EXISTS reminder_logs_rescheduled_to_idx ON reminder_logs (rescheduled_to);

-- ---------------------------------------------------------------------------
-- PetBot chatbot : conversations , messages , FAQ , daily AI usage
-- ---------------------------------------------------------------------------

-- one chat in the history list , pet_id = the pet picked when it started (NULL = general)
CREATE TABLE IF NOT EXISTS chat_conversations (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- the pet stays optional , deleting the pet keeps the conversation
    pet_id            BIGINT       REFERENCES pets (id) ON DELETE SET NULL,
    -- the first question , trimmed
    title             VARCHAR(80)  NOT NULL,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    -- moves to the top of the history when a new message comes in
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS chat_conversations_user_id_idx ON chat_conversations (user_id, updated_at DESC);

-- role : user = the owner , assistant = PetBot
-- source (assistant only) : ai = Gemini , faq = prepared answer from the faqs table
CREATE TABLE IF NOT EXISTS chat_messages (
    id                BIGSERIAL PRIMARY KEY,
    conversation_id   BIGINT       NOT NULL REFERENCES chat_conversations (id) ON DELETE CASCADE,
    role              VARCHAR(10)  NOT NULL CHECK (role IN ('user', 'assistant')),
    content           TEXT         NOT NULL,
    source            VARCHAR(10)  CHECK (source IN ('ai', 'faq')),
    faq_id            BIGINT,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS chat_messages_conversation_id_idx ON chat_messages (conversation_id, id);

-- prepared answers , shown as suggested-question chips and answered without calling the AI
-- species NULL = for every pet , exp : 'cat' only shows when a cat is picked
CREATE TABLE IF NOT EXISTS faqs (
    id                BIGSERIAL PRIMARY KEY,
    question          VARCHAR(200) NOT NULL UNIQUE,
    answer            TEXT         NOT NULL,
    species           VARCHAR(50),
    sort_order        INT          NOT NULL DEFAULT 0,
    is_active         BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- AI answers per user per local day , kept apart from the messages
-- so deleting a conversation does not give the questions back
CREATE TABLE IF NOT EXISTS chat_usage (
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    day               DATE         NOT NULL,
    ai_count          INT          NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
);

-- ---------------------------------------------------------------------------
-- Marketplace : peer-to-peer listings , photos , wishlist , seller ratings
-- buyer <-> seller chat lives in Firestore (market_chats) , not here
-- ---------------------------------------------------------------------------

-- the fixed categories , slug is what listings.category stores
CREATE TABLE IF NOT EXISTS listing_categories (
    slug              VARCHAR(30)  PRIMARY KEY,
    name              VARCHAR(50)  NOT NULL,
    sort_order        SMALLINT     NOT NULL DEFAULT 0
);

INSERT INTO listing_categories (slug, name, sort_order) VALUES
    ('food_treats',       'Food & Treats',      1),
    ('toys',              'Toys',               2),
    ('collars_leashes',   'Collars & Leashes',  3),
    ('beds',              'Beds',               4),
    ('feeding_equipment', 'Feeding Equipment',  5),
    ('others',            'Others',             6)
-- DO NOTHING : the admin website renames / reorders categories , running this again keeps those changes
ON CONFLICT (slug) DO NOTHING;

-- one item for sale , listings never expire (removed from the spec on purpose)
CREATE TABLE IF NOT EXISTS listings (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    title             VARCHAR(80)   NOT NULL,
    description       TEXT,
    price             NUMERIC(10,2) NOT NULL CHECK (price >= 0),
    -- set when the seller lowers the price , shown crossed out (cleared when the price goes back up)
    original_price    NUMERIC(10,2),
    category          VARCHAR(30)   NOT NULL REFERENCES listing_categories (slug),
    condition         VARCHAR(10)   NOT NULL CHECK (condition IN ('new', 'used')),
    -- meet-up area , free text , exp : "Sunway Pyramid, Subang Jaya"
    location          VARCHAR(120)  NOT NULL,
    status            VARCHAR(10)   NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'sold')),
    -- the chat buyer the seller picked on "Mark as sold" , NULL = sold to someone outside the app
    sold_to_user_id   BIGINT        REFERENCES users (id) ON DELETE SET NULL,
    sold_at           TIMESTAMPTZ,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS listings_browse_idx ON listings (status, created_at DESC);
CREATE INDEX IF NOT EXISTS listings_user_id_idx ON listings (user_id);

-- up to 8 photos per listing , sort_order 0 = the cover
-- url : 'uploads/listings/<file>' served by this backend (or a full http url)
CREATE TABLE IF NOT EXISTS listing_images (
    id                BIGSERIAL PRIMARY KEY,
    listing_id        BIGINT       NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
    url               TEXT         NOT NULL,
    sort_order        SMALLINT     NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS listing_images_listing_id_idx ON listing_images (listing_id, sort_order);

-- the wishlist
CREATE TABLE IF NOT EXISTS favourites (
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    listing_id        BIGINT       NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, listing_id)
);

-- optional rating from the buyer the listing was sold to , one per listing
-- deleting the listing keeps the rating , so the seller's average does not change
CREATE TABLE IF NOT EXISTS seller_ratings (
    id                BIGSERIAL PRIMARY KEY,
    listing_id        BIGINT       UNIQUE REFERENCES listings (id) ON DELETE SET NULL,
    seller_id         BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    buyer_id          BIGINT       REFERENCES users (id) ON DELETE SET NULL,
    stars             SMALLINT     NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment           VARCHAR(500),
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS seller_ratings_seller_id_idx ON seller_ratings (seller_id);

-- ---------------------------------------------------------------------------
-- profile & settings (GET / PUT / DELETE /me)
-- ---------------------------------------------------------------------------

-- how other people (sitters , someone who found the pet) may contact the user
-- call , whatsapp , sms , email
ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_channels      VARCHAR(20)[] NOT NULL DEFAULT '{call,email}';
-- call + email by default , at least two are picked (checked in PUT /me)
ALTER TABLE users ALTER COLUMN contact_channels SET DEFAULT '{call,email}';
-- false = phone / email stay hidden from other users
ALTER TABLE users ADD COLUMN IF NOT EXISTS show_contact          BOOLEAN      NOT NULL DEFAULT FALSE;
-- enabled is the master switch , the others are the categories
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_settings JSONB        NOT NULL
    DEFAULT '{"enabled": true, "reminders": true, "chat": true}';
ALTER TABLE users ALTER COLUMN notification_settings SET DEFAULT '{"enabled": true, "reminders": true, "chat": true}';
-- app language , en / zh / ms
ALTER TABLE users ADD COLUMN IF NOT EXISTS language              VARCHAR(5)   NOT NULL DEFAULT 'en';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_language_check;
ALTER TABLE users ADD CONSTRAINT users_language_check CHECK (language IN ('en', 'zh', 'ms'));

-- ---------------------------------------------------------------------------
-- pet profiles , vaccinations , QR tag (spec 7.2 / 7.4)
-- ---------------------------------------------------------------------------

-- male , female , unknown
ALTER TABLE pets ADD COLUMN IF NOT EXISTS gender          VARCHAR(10)  NOT NULL DEFAULT 'unknown';
ALTER TABLE pets ADD COLUMN IF NOT EXISTS weight_kg       NUMERIC(5, 2);
-- random id printed in the QR tag (GET /public/pets/:qr_id) , never changes
ALTER TABLE pets ADD COLUMN IF NOT EXISTS qr_id           VARCHAR(32);
-- lost mode : the public page shows a red "I'm lost" banner + the owner's message
ALTER TABLE pets ADD COLUMN IF NOT EXISTS lost            BOOLEAN      NOT NULL DEFAULT FALSE;
ALTER TABLE pets ADD COLUMN IF NOT EXISTS lost_message    VARCHAR(300);
-- false = the public page hides the owner's call / whatsapp / sms / email buttons
ALTER TABLE pets ADD COLUMN IF NOT EXISTS qr_show_contact BOOLEAN      NOT NULL DEFAULT TRUE;

-- pets created before the QR tag existed get an id too
UPDATE pets SET qr_id = substr(md5(random()::text || id::text || clock_timestamp()::text), 1, 16)
 WHERE qr_id IS NULL;
ALTER TABLE pets ALTER COLUMN qr_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pets_qr_id_idx ON pets (qr_id);

ALTER TABLE pets DROP CONSTRAINT IF EXISTS pets_gender_check;
ALTER TABLE pets ADD CONSTRAINT pets_gender_check CHECK (gender IN ('male', 'female', 'unknown'));

CREATE TABLE IF NOT EXISTS vaccinations (
    id                BIGSERIAL PRIMARY KEY,
    pet_id            BIGINT       NOT NULL REFERENCES pets (id) ON DELETE CASCADE,
    vaccine           VARCHAR(100) NOT NULL,
    date_given        DATE         NOT NULL,
    -- the next dose / booster , NULL = none
    next_due          DATE,
    notes             TEXT,
    -- the one-off reminder made for next_due (it may have been deleted since , see deleted_at)
    reminder_id       BIGINT       REFERENCES reminders (id) ON DELETE SET NULL,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS vaccinations_pet_id_idx ON vaccinations (pet_id);

-- Birds are no longer a species , SMS is no longer a contact channel ,
-- bookings / promotions are no longer notification settings
UPDATE pets  SET species = 'other' WHERE lower(species) = 'bird';
UPDATE users SET contact_channels = array_remove(contact_channels, 'sms') WHERE 'sms' = ANY(contact_channels);
UPDATE users SET notification_settings = notification_settings - 'bookings' - 'promotions'
 WHERE notification_settings ?| ARRAY['bookings', 'promotions'];
-- everyone has at least two contact methods (call + email added where fewer were picked)
UPDATE users SET contact_channels = ARRAY(
         SELECT DISTINCT c FROM unnest(contact_channels || '{call,email}'::VARCHAR(20)[]) AS c)
 WHERE cardinality(contact_channels) < 2;
-- phones typed without a country code are Malaysian : 0123456789 -> +60123456789
UPDATE users SET phone = '+60' || substr(phone, 2) WHERE phone ~ '^0[0-9]{7,14}$';
-- a ticked occurrence the user removed from History > Completed (it still counts as done)
ALTER TABLE reminder_logs ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- bookings : vet & hotel visits the owner booked by phone (saved in the app) ,
-- and sitter bookings made in the app (pending -> accepted -> in progress -> completed)
-- ---------------------------------------------------------------------------

-- a user who also works as a pet sitter , only ones with an active subscription are listed
CREATE TABLE IF NOT EXISTS sitter_profiles (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT       NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
    bio               TEXT,
    experience_years  SMALLINT     NOT NULL DEFAULT 0,
    -- dog , cat , bird , rabbit , ...
    animal_types      VARCHAR(30)[] NOT NULL DEFAULT '{}',
    -- exp : "Petaling Jaya, Subang"
    service_area      VARCHAR(150),
    lat               DOUBLE PRECISION,
    lng               DOUBLE PRECISION,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- becoming a sitter is a paid Stripe subscription (it replaced the admin's approval)
ALTER TABLE sitter_profiles DROP COLUMN IF EXISTS approved;
ALTER TABLE sitter_profiles
    ADD COLUMN IF NOT EXISTS stripe_customer_id                VARCHAR(255),
    ADD COLUMN IF NOT EXISTS stripe_subscription_id            VARCHAR(255),
    -- Stripe's status , active = listed , NULL = never subscribed
    ADD COLUMN IF NOT EXISTS subscription_status               VARCHAR(30),
    -- paid until
    ADD COLUMN IF NOT EXISTS subscription_period_end           TIMESTAMPTZ,
    -- cancelled in the app , stays active until subscription_period_end
    ADD COLUMN IF NOT EXISTS subscription_cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS sitter_profiles_stripe_customer_idx ON sitter_profiles (stripe_customer_id);

-- what a sitter offers and the price of one unit
CREATE TABLE IF NOT EXISTS sitter_services (
    id                BIGSERIAL PRIMARY KEY,
    sitter_id         BIGINT       NOT NULL REFERENCES sitter_profiles (id) ON DELETE CASCADE,
    service           VARCHAR(20)  NOT NULL
        CHECK (service IN ('home_visit', 'feeding', 'walking', 'overnight', 'sitter_place')),
    price             NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
    -- visit = per day , hour = per hour , night = per night
    unit              VARCHAR(10)  NOT NULL DEFAULT 'visit' CHECK (unit IN ('visit', 'hour', 'night')),
    UNIQUE (sitter_id, service)
);

-- sitter days off were removed (the sitter rejects a request instead)
DROP TABLE IF EXISTS sitter_unavailable_dates;

CREATE TABLE IF NOT EXISTS bookings (
    id                BIGSERIAL PRIMARY KEY,
    -- the pet owner
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    type              VARCHAR(10)  NOT NULL CHECK (type IN ('vet', 'hotel', 'sitter')),
    -- vet / hotel are saved as accepted (already booked by phone)
    status            VARCHAR(12)  NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'rejected', 'in_progress', 'completed', 'cancelled')),
    -- exp : "Annual checkup"
    title             VARCHAR(150),
    -- sitter bookings
    sitter_id         BIGINT       REFERENCES sitter_profiles (id) ON DELETE SET NULL,
    service           VARCHAR(20),
    emergency_contact VARCHAR(100),
    -- vet / hotel : the place found on the map (not a partner , so only a copy)
    place_name        VARCHAR(200),
    place_phone       VARCHAR(50),
    place_address     TEXT,
    place_lat         DOUBLE PRECISION,
    place_lng         DOUBLE PRECISION,
    -- exp : "node/123456" from OpenStreetMap
    place_ref         VARCHAR(40),
    start_at          TIMESTAMPTZ  NOT NULL,
    -- hotel check-out , sitter end , NULL for a vet visit
    end_at            TIMESTAMPTZ,
    price             NUMERIC(10, 2),
    -- special / care instructions
    notes             TEXT,
    diet              TEXT,
    medication        TEXT,
    cancel_reason     TEXT,
    -- the reminders made for this booking (one per pet , same group)
    reminder_group_id UUID,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CHECK (end_at IS NULL OR end_at >= start_at)
);

CREATE INDEX IF NOT EXISTS bookings_user_id_idx ON bookings (user_id);
CREATE INDEX IF NOT EXISTS bookings_sitter_id_idx ON bookings (sitter_id);

CREATE TABLE IF NOT EXISTS booking_pets (
    booking_id        BIGINT       NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    pet_id            BIGINT       NOT NULL REFERENCES pets (id) ON DELETE CASCADE,
    PRIMARY KEY (booking_id, pet_id)
);

-- every status change , for the timeline on the booking detail
CREATE TABLE IF NOT EXISTS booking_status_logs (
    id                BIGSERIAL PRIMARY KEY,
    booking_id        BIGINT       NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    status            VARCHAR(12)  NOT NULL,
    note              TEXT,
    -- NULL = changed by the server , exp : a vet visit that passed
    changed_by        BIGINT       REFERENCES users (id) ON DELETE SET NULL,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS booking_status_logs_booking_id_idx ON booking_status_logs (booking_id);

-- owner's review of a completed sitter booking , one per booking
CREATE TABLE IF NOT EXISTS reviews (
    id                BIGSERIAL PRIMARY KEY,
    booking_id        BIGINT       NOT NULL UNIQUE REFERENCES bookings (id) ON DELETE CASCADE,
    sitter_id         BIGINT       NOT NULL REFERENCES sitter_profiles (id) ON DELETE CASCADE,
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    rating            SMALLINT     NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment           TEXT,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS reviews_sitter_id_idx ON reviews (sitter_id);

-- FCM tokens of the phones a user is signed in on (push for booking changes)
CREATE TABLE IF NOT EXISTS device_tokens (
    token             VARCHAR(255) PRIMARY KEY,
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    platform          VARCHAR(10),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS device_tokens_user_id_idx ON device_tokens (user_id);

-- bookings v2 : "hostel" was renamed to "hotel" (pet hotels) , move older rows over
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_type_check;
UPDATE bookings SET type = 'hotel' WHERE type = 'hostel';
ALTER TABLE bookings ADD CONSTRAINT bookings_type_check CHECK (type IN ('vet', 'hotel', 'sitter'));

-- ---------------------------------------------------------------------------
-- Community : Lost & Found posts and Stray Adoption listings
-- ---------------------------------------------------------------------------

-- a pet its owner lost , shown in the feed and on the map until it is reunited.
-- An active post is deleted by the server 60 days after it was made (services/communityCleanup.js).
CREATE TABLE IF NOT EXISTS lost_found_posts (
    id                BIGSERIAL PRIMARY KEY,
    -- the owner who lost the pet
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- only "lost" for now : someone who found a pet chats with the owner from the lost post
    type              VARCHAR(10)  NOT NULL DEFAULT 'lost' CHECK (type IN ('lost')),
    pet_name          VARCHAR(60),
    -- dog , cat , rabbit , hamster , other
    species           VARCHAR(20)  NOT NULL,
    breed             VARCHAR(80),
    colour            VARCHAR(80)  NOT NULL,
    -- exp : red collar , scar on the left ear
    special_features  TEXT,
    -- where it was last seen : the map pin + an optional landmark the owner typed
    last_seen_lat     DOUBLE PRECISION NOT NULL,
    last_seen_lng     DOUBLE PRECISION NOT NULL,
    last_seen_place   VARCHAR(150),
    last_seen_at      TIMESTAMPTZ  NOT NULL,
    status            VARCHAR(10)  NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reunited')),
    reunited_at       TIMESTAMPTZ,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS lost_found_posts_user_id_idx ON lost_found_posts (user_id);
CREATE INDEX IF NOT EXISTS lost_found_posts_status_idx ON lost_found_posts (status, last_seen_at DESC);

-- photos of a lost & found post (up to 5) , the first is the cover
CREATE TABLE IF NOT EXISTS post_images (
    id                BIGSERIAL PRIMARY KEY,
    post_id           BIGINT       NOT NULL REFERENCES lost_found_posts (id) ON DELETE CASCADE,
    -- 'uploads/community/<uuid>.jpg' (or a full url for seeded posts)
    url               TEXT         NOT NULL,
    sort_order        SMALLINT     NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS post_images_post_id_idx ON post_images (post_id);

-- a stray (or rehomed) animal that needs a home , posted by any user
CREATE TABLE IF NOT EXISTS adoption_animals (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name              VARCHAR(60)  NOT NULL,
    species           VARCHAR(20)  NOT NULL,
    breed             VARCHAR(80),
    gender            VARCHAR(10)  NOT NULL DEFAULT 'unknown' CHECK (gender IN ('male', 'female', 'unknown')),
    -- strays rarely have a birthday , so an estimate in months (exp : 18 = about 1.5 years)
    age_months        SMALLINT     NOT NULL CHECK (age_months BETWEEN 0 AND 360),
    vaccinated        BOOLEAN      NOT NULL DEFAULT FALSE,
    neutered          BOOLEAN      NOT NULL DEFAULT FALSE,
    health_notes      TEXT,
    -- exp : {friendly , playful , good_with_kids}
    temperament       VARCHAR(30)[] NOT NULL DEFAULT '{}',
    care_needs        TEXT,
    lat               DOUBLE PRECISION NOT NULL,
    lng               DOUBLE PRECISION NOT NULL,
    -- exp : "Taman Tun Dr Ismail" , shown instead of the exact pin
    area              VARCHAR(150) NOT NULL,
    status            VARCHAR(10)  NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'adopted')),
    adopted_by        BIGINT       REFERENCES users (id) ON DELETE SET NULL,
    adopted_at        TIMESTAMPTZ,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS adoption_animals_user_id_idx ON adoption_animals (user_id);
CREATE INDEX IF NOT EXISTS adoption_animals_status_idx ON adoption_animals (status, created_at DESC);

-- photos of an adoption listing (up to 5) , the first is the cover
CREATE TABLE IF NOT EXISTS adoption_images (
    id                BIGSERIAL PRIMARY KEY,
    animal_id         BIGINT       NOT NULL REFERENCES adoption_animals (id) ON DELETE CASCADE,
    url               TEXT         NOT NULL,
    sort_order        SMALLINT     NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS adoption_images_animal_id_idx ON adoption_images (animal_id);

-- "Apply to adopt" : one row per person per animal , the talk itself happens in the chat.
-- The poster picks one applicant on "Mark as adopted" -> approved , the others -> declined.
CREATE TABLE IF NOT EXISTS adoption_applications (
    id                BIGSERIAL PRIMARY KEY,
    animal_id         BIGINT       NOT NULL REFERENCES adoption_animals (id) ON DELETE CASCADE,
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    status            VARCHAR(10)  NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (animal_id, user_id)
);

CREATE INDEX IF NOT EXISTS adoption_applications_user_id_idx ON adoption_applications (user_id);

-- community v2 : "bird" was removed from the species choices
UPDATE lost_found_posts SET species = 'other' WHERE species = 'bird';
UPDATE adoption_animals SET species = 'other' WHERE species = 'bird';

-- Expenses (Profile) : money in / out the owner writes down , one row per entry.
-- spent_on is the phone's local day (no time) , the calendar groups by it.
CREATE TABLE IF NOT EXISTS expenses (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind              VARCHAR(10)   NOT NULL CHECK (kind IN ('income', 'expense')),
    amount            NUMERIC(10,2) NOT NULL CHECK (amount > 0),
    -- exp : food , vet , sale (the app knows which belong to income / expense)
    category          VARCHAR(20)   NOT NULL DEFAULT 'other',
    note              TEXT,
    spent_on          DATE          NOT NULL,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS expenses_user_day_idx ON expenses (user_id, spent_on);

-- Admins (the coming admin website) : set with scripts/makeAdmin.js
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;

-- Vet clinics / pet hotels (GET /places). Filled automatically from TomTom searches ,
-- so the list grows as people search and still works when TomTom is down.
-- Only API data : nobody adds or types over a place. An admin can only mark one verified
-- or hide it (hidden , not deleted , so the next TomTom search doesn't bring it back).
CREATE TABLE IF NOT EXISTS places (
    id                BIGSERIAL PRIMARY KEY,
    source            VARCHAR(10)      NOT NULL CHECK (source IN ('tomtom')),
    -- TomTom's POI id
    source_id         VARCHAR(100)     NOT NULL,
    type              VARCHAR(10)      NOT NULL CHECK (type IN ('vet', 'hotel')),
    name              VARCHAR(200)     NOT NULL,
    lat               DOUBLE PRECISION NOT NULL,
    lng               DOUBLE PRECISION NOT NULL,
    phone             VARCHAR(50),
    address           TEXT,
    website           TEXT,
    -- OpenStreetMap style , exp : "Mo-Fr 09:00-18:00; Sa 09:00-13:00; Su off" or "24/7"
    opening_hours     TEXT,
    verified          BOOLEAN          NOT NULL DEFAULT FALSE,
    hidden            BOOLEAN          NOT NULL DEFAULT FALSE,
    -- last time TomTom sent it
    fetched_at        TIMESTAMPTZ,
    created_at        TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
    UNIQUE (source, source_id)
);

CREATE INDEX IF NOT EXISTS places_type_lat_lng_idx ON places (type, lat, lng);
-- places v2 : API data only (the first version allowed admin-added places)
ALTER TABLE places DROP CONSTRAINT IF EXISTS places_source_check;
ALTER TABLE places ADD CONSTRAINT places_source_check CHECK (source IN ('tomtom'));

-- ---------------------------------------------------------------------------
-- Admin website : suspend users , hide content , app settings
-- ---------------------------------------------------------------------------

-- suspended by an admin : Firebase account disabled + every API request refused (loadUser)
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended        BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason TEXT;

-- every suspend / reactivate , for the history on the admin user page
CREATE TABLE IF NOT EXISTS user_status_logs (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    action            VARCHAR(12)  NOT NULL CHECK (action IN ('suspended', 'reactivated')),
    reason            TEXT,
    -- the admin who did it
    admin_id          BIGINT       REFERENCES users (id) ON DELETE SET NULL,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS user_status_logs_user_id_idx ON user_status_logs (user_id, created_at DESC);

-- hidden by an admin : gone from browse / search / detail for everyone except the owner
ALTER TABLE listings         ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE lost_found_posts ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE adoption_animals ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE sitter_profiles  ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT FALSE;

-- settings the admin website changes and the backend reads (see src/services/settings.js)
--   ai          : { enabled , daily_limit , suggested_count , fallback_message }
--   features    : { marketplace: { enabled , message } , sitters , vets_hotels , lost_found , adoption , petbot , expenses }
--   maintenance : { enabled , message }
CREATE TABLE IF NOT EXISTS app_settings (
    key               VARCHAR(50)  PRIMARY KEY,
    value             JSONB        NOT NULL,
    updated_by        BIGINT       REFERENCES users (id) ON DELETE SET NULL,
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
