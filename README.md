# Smart Pet Care API

Express + PostgreSQL backend. Users sign in with Firebase Authentication on the mobile app,
then the app calls `POST /auth/sync` to create / update their row in the `users` table.

## Setup

1. `npm install`
2. Create the database: `createdb smart_pet_care`
3. `cp .env.example .env` and fill in `DATABASE_URL`
4. Firebase console > Project settings > Service accounts > **Generate new private key**,
   save it as `serviceAccountKey.json` in this folder (it is git-ignored)
5. `npm run db:init` to create the tables (safe to run again , it also upgrades an older database)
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

## Home dashboard

All routes below need `Authorization: Bearer <Firebase ID token>` and a user that has called `POST /auth/sync`.

| Route | Description |
| --- | --- |
| `GET /pets` | The user's pets: `[{ id, name, species, breed, dob: "YYYY-MM-DD", photo_url }]` |
| `GET /tasks?date=YYYY-MM-DD\|today&tz_offset=480&pet_id=1` | `{ date, tasks, upcoming_appointments }` |
| `POST /tasks/complete` | Body `{ reminder_id, scheduled_for }`: tick one occurrence (adds a `reminder_logs` row) |
| `POST /tasks/uncomplete` | Same body: untick it |

- `tz_offset` is the phone's offset from UTC in minutes, so "today" is the phone's day.
- A task is one occurrence of a reminder. Send its `scheduled_for` back when ticking
  (`due_at` differs from it only when that occurrence was rescheduled).
- `overdue` = due time has passed and not ticked / skipped. One-off reminders from earlier days that
  were never ticked are carried into today as overdue; missed repeating ones are not.
- Appointments are reminders with `type` appointment (vet visit), vaccination, deworming or grooming; they are left out of `tasks` and `upcoming_appointments` holds the next 3.

## Reminders

Same auth as above. A reminder created for several pets is saved as **one row per pet**
(linked by `group_id`), so each pet keeps its own ticks, history and edits.

| Route | Description |
| --- | --- |
| `GET /reminders?pet_id=1&tz_offset=480` | Active reminders with `next_due_at` / `next_scheduled_for`, soonest first |
| `GET /reminders/:id` | One reminder (deleted ones too) |
| `POST /reminders` | Body below + `pet_ids: [1, 2]` → `201`, one reminder per pet |
| `PUT /reminders/:id` | Body below (+ optional `pet_id`) → edits this pet's copy only |
| `DELETE /reminders/:id` | Soft delete (`deleted_at`), shows in history |
| `POST /reminders/:id/log` | `{ scheduled_for, status, rescheduled_to? }` → `reminder_logs` |
| `GET /reminders/occurrences?from=YYYY-MM-DD&to=YYYY-MM-DD&tz_offset=480&pet_id=1` | Every occurrence in the range (max 62 days) for the calendar and local notifications |
| `GET /reminders/history?status=completed\|deleted&tz_offset=480&pet_id=1&days=7` | Completed = done + skipped; deleted reminders; both only from the last `days` local days (default 7, today included) |

Reminder body:

```json
{
  "title": "Breakfast",
  "type": "feeding",
  "portion": "1 cup dry food",
  "dose": null,
  "notes": null,
  "location": null,
  "start_at": "2026-11-03T00:00:00.000Z",
  "repeat": "weekly",
  "repeat_days": [1, 3, 5],
  "repeat_every": null,
  "end_date": "2026-12-31"
}
```

- `type`: feeding, medication, grooming, bath, nail, vaccination, deworming, walk, appointment, other
- `repeat`: none, daily, weekly (`repeat_days`, 0 = Sun ... 6 = Sat, empty = the weekday of `start_at`),
  monthly, interval (every `repeat_every` days). `end_date` is the last local day (inclusive).
- Log `status`: `done`, `skipped`, `rescheduled` (moves only this occurrence to `rescheduled_to`),
  `undo` (back to waiting; a rescheduled occurrence keeps its new time).
- Snooze is handled on the phone (local notification), the server is not involved.

### Demo data

`npm run db:seed -- <email>` adds two demo pets (Milo, Luna) with reminders and appointments
to an account that has signed in at least once. Running it again replaces them.

## PetBot (AI chatbot)

Same auth as above. Answers come from Google Gemini, called only from this server.

Setup:

1. Get a free API key at <https://aistudio.google.com/apikey> and set `GEMINI_API_KEY` in `.env`
   (optional `GEMINI_MODEL`: comma separated model ids tried in order, default
   `gemini-flash-lite-latest,gemini-flash-latest`. A busy (503), rate limited (429) or retired (404)
   model falls through to the next one)
2. `npm run db:init` (creates the chat tables) then `npm run db:seed-faqs` (suggested questions)

| Route | Description |
| --- | --- |
| `GET /chat/faqs?tz_offset=480` | `{ faqs: [{ id, question }], usage: { limit, used, remaining } }`: 5 random suggested questions, a new set every call |
| `GET /chat/conversations` | Chat history, latest first: `[{ id, title, last_message, created_at, updated_at }]` |
| `GET /chat/conversations/:id` | `{ conversation, messages: [{ id, role: user\|assistant, content, source: ai\|faq\|null, created_at }] }` |
| `PUT /chat/conversations/:id` | Body `{ title }` (max 80 chars) → renames it, returns the conversation |
| `DELETE /chat/conversations/:id` | Deletes the conversation and its messages for good |
| `POST /chat/messages` | Body `{ message, conversation_id?, faq_id?, tz_offset }` → `{ conversation, user_message, reply, usage }` |

- No `conversation_id` = start a new conversation. Its title is the first question (max 40 chars).
  PetBot is a general pet care chatbot, it is not tied to one of the user's pets.
- `faq_id` (tapped suggestion) or a typed question that closely matches an FAQ is answered from the
  `faqs` table **without calling the AI** and does not count toward the limit.
- Every other question counts toward **30 AI answers per user per local day** (`chat_usage`,
  deleting a conversation does not reset it). Over the limit → `429`.
- Gemini down / quota used up / no key / timeout → `503` "Sorry, the AI assistant is temporarily
  unavailable. Please try again later." Nothing is saved, so the app can send it again.
- The system prompt (`src/services/gemini.js`) keeps answers on pet care, refuses other topics,
  never gives medicine doses or diagnoses, and recommends seeing a vet.
