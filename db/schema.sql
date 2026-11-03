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
