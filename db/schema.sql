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
    -- dog , cat , bird , rabbit , ...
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
ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order;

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
