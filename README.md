# Smart Pet Care API

Express + PostgreSQL backend. Users sign in with Firebase Authentication on the mobile app,
then the app calls `POST /auth/sync` to create / update their row in the `users` table.

## Setup

1. `npm install`
2. Create the database: `createdb smart_pet_care`
3. `cp .env.example .env` and fill in `DATABASE_URL`
4. Firebase console > Project settings > Service accounts > **Generate new private key**,
   save it as `serviceAccountKey.json` in this folder (it is git-ignored)
5. `npm run db:init` to create the tables
6. `npm run dev` (port 8000)

## POST /auth/sync

Header: `Authorization: Bearer <Firebase ID token>`

Body (all optional):

```json
{
  "name": "Ali",
  "avatar": "https://..."
}
```

`uid`, `email`, `phone`, `email_verified` and the login type are taken from the verified token, never from the body.

| Status | Meaning |
| --- | --- |
| 200 | `{ code: 200, msg, data: { id, open_id, name, email, phone, avatar, type, ... } }` |
| 401 | Missing / invalid / expired token |
| 403 | Email & password account whose email is not verified |
| 500 | Database error |
