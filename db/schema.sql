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
