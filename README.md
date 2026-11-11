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

## Reset & test data

| Command | What it does |
| --- | --- |
| `npm run db:seed-test -- --fresh` | Deletes all app data but **keeps the accounts** (and categories, FAQs, places, settings), then fills every account with test data. Use this to start testing over |
| `npm run db:seed-test` | Adds test data to every signed-in account. Needs at least 4 accounts and refuses if there is already app data |
| `npm run db:reset` | Only lists what would be deleted (nothing is deleted) |
| `npm run db:reset -- --yes` | Deletes **everything, including every account** (Firebase Auth, Storage, Firestore chats, all PostgreSQL tables except categories / FAQs, uploaded photos) |

To wipe everything and start from zero:

```bash
npm run db:reset -- --yes
# sign up / sign in with at least 4 accounts in the app
npm run db:seed-test
```

## POST /auth/register

Called by the Register page right after an email & password sign up (before the email is verified).
Body: `{ "name": "Ali", "phone": "012-345 6789" }`. The phone is saved as `+60123456789`
(numbers without a country code are Malaysian). Email accounts still can't use any other route
until their email is verified.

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

## Profile & settings

Same auth as below (`Authorization` header + a user that has called `POST /auth/sync`).

| Route | Description |
| --- | --- |
| `GET /me` | `{ id, open_id, name, email, phone, avatar, type, email_verified, contact_channels, show_contact, notification_settings, language }` |
| `PUT /me` | Change only the fields sent (body below) → the updated profile |
| `DELETE /me` | Delete the user and all their pets / reminders, and the Firebase account. Needs a sign in from the last 5 minutes (`401` otherwise), the app asks the user to sign in again first |

```json
{
  "name": "Ali",
  "phone": "+60123456789",
  "avatar": "https://firebasestorage.googleapis.com/...",
  "contact_channels": ["call", "whatsapp", "sms", "email"],
  "show_contact": true,
  "notification_settings": { "enabled": true, "reminders": true, "bookings": true, "chat": false, "promotions": false },
  "language": "en"
}
```

- `phone` can't be changed for phone login accounts (it is their sign in), `""` removes it for the others.
- `avatar: ""` removes the photo. `POST /auth/sync` never overwrites a saved name / photo, so profile edits survive the next Google sign in.
- `notification_settings` is merged into the saved one, so `{ "chat": false }` only changes chat.
- `language`: `en`, `zh` or `ms`.

## Pets & vaccinations

Same auth as the profile routes.

| Route | Description |
| --- | --- |
| `GET /pets` | `[{ id, name, species, breed, gender, dob, weight_kg, photo_url, qr_id, qr_url, lost, lost_message, qr_show_contact }]` |
| `GET /pets/:id` | One pet |
| `POST /pets` | `{ name, species, breed?, gender?, dob?, weight_kg?, photo_url? }` → `201`, the server makes the random `qr_id` |
| `PUT /pets/:id` | Only the fields sent (also `lost`, `lost_message`, `qr_show_contact` from the QR page) |
| `DELETE /pets/:id` | The pet + its reminders + vaccinations; its QR page then shows "not found" |
| `GET /pets/:id/vaccinations` | Newest first: `[{ id, vaccine, date_given, next_due, notes }]` |
| `POST /pets/:id/vaccinations` | `{ vaccine, date_given, next_due?, notes? }` |
| `PUT /pets/:id/vaccinations/:vid` | Same body |
| `DELETE /pets/:id/vaccinations/:vid` | Reminders made for it are kept |

- `species`: `dog`, `cat`, `rabbit`, `hamster`, `other`. `dob` and `weight_kg` are required. `gender`: `male`, `female`, `unknown`.
- A reminder for `next_due` is a normal reminder: the app opens Add reminder filled in (type `vaccination`, the
  vaccine as the title, 7:00 AM on the next due date) and saves it with `POST /reminders`.

## Public QR page (no sign in)

`GET /public/pets/:qrId` returns an HTML page: photo, name, species / breed / gender / age, a red banner + message in
lost mode, and the owner's first name with buttons for the contact channels chosen in their profile (call, WhatsApp,
SMS, email; call + email when none are chosen) unless the pet's `qr_show_contact` is off. The text follows the
finder's browser language (en / zh / ms).

`qr_url` is built from `PUBLIC_BASE_URL` in `.env` when set (a deployed server or a tunnel such as ngrok), otherwise
from the address the app used, which only works for phones on the same wifi.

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
- Appointments are reminders with `type` appointment (vet visit / hotel check-in), vaccination, deworming or grooming. `upcoming_appointments` holds the next 3 after that day; on their own day (and overdue after it, if a one-off) they are in `tasks` so they can be ticked.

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

## Bookings

Same auth as above.

- **Vet / hotel** are not partners of the app. The owner finds them on the map (OpenStreetMap), calls,
  then saves the booking: it is stored as `accepted`, an `appointment` reminder is added per pet
  (`create_reminder: false` to skip), and it turns `completed` by itself once the visit / check-out has passed.
- **Sitter** bookings are made in the app: `pending` → `accepted` / `rejected` → `completed`,
  or `cancelled` by the owner. The sitter can complete it only once its start time has passed.
  Older bookings may still be `in_progress` and can be completed the same way.
  Every change is logged (`booking_status_logs`) and pushed to the other side.
- **Cancel policy**: vet / hotel while still coming; sitter while `pending`, or `accepted` and more than 24h before start.
- **Price** of a sitter booking is worked out on the server: `hour` = started hours, `night` = started 24h blocks,
  `visit` = one per local day.

| Route | Description |
| --- | --- |
| `GET /bookings?type=vet\|hotel\|sitter` | My bookings as an owner (newest first), each with `can_cancel`, `can_review`, `role` |
| `GET /bookings/:id` | One booking (owner or sitter) + `timeline: [{ status, note, created_at }]` |
| `POST /bookings` | See bodies below → `201` |
| `POST /bookings/:id/cancel` | `{ reason? }`, owner only |
| `POST /bookings/:id/accept\|reject\|complete` | `{ note? }`, the sitter only; complete once the start time has passed |
| `POST /messages/:chatId/notify` | `{ text }` push a new Messages chat message (written to Firestore `chats/{id}` by the app) to the other member, unless they turned chat notifications off |
| `POST /reviews` | `{ booking_id, rating: 1-5, comment? }`, once per completed sitter booking |
| `GET /sitters?lat&lng&q&service&animal&max_price&min_rating` | Sitters with an active subscription (not yourself), nearest first with `distance_km` |
| `GET /sitters/:id?lat&lng` | Profile + `services`, `reviews` (latest 20) |
| `GET /sitter/me` | My sitter profile + `subscription: { status, period_end, cancel_at_period_end }`, `null` when I have no profile |
| `PUT /sitter/me` | `{ bio, experience_years, animal_types, service_area, lat, lng, services: [{ service, price, unit }] }`, listed once the subscription is paid |
| `POST /sitter/subscription/checkout` | RM19.90 / month → `{ url }` of the Stripe payment page |
| `POST /sitter/subscription/sync` | Reads the latest state from Stripe → my profile |
| `POST /sitter/subscription/cancel` / `resume` | Stop / keep renewing at the end of the paid period → my profile |
| `POST /stripe/webhook` | Stripe events, checked with `STRIPE_WEBHOOK_SECRET` (no sign in) |
| `GET /sitter/requests` | Bookings made with me as the sitter |
| `GET /places?type=vet\|hotel&lat&lng&radius=2000\|5000\|10000\|20000` | Vet clinics / pet hotels from the `places` table, which the TomTom Search API (`TOMTOM_API_KEY`, free, no card) fills (asked once a day per ~1 km area). Only when TomTom fails and nothing is saved nearby: Geoapify (`GEOAPIFY_API_KEY`) / the public Overpass servers → `{ elements }` (`tags.verified = "yes"` when an admin checked it) |
| `GET /admin/places?type&q&hidden&page` | Admins only (`npm run make-admin -- <email>`): saved places, 50 a page |
| `PATCH /admin/places/:id` | `{ verified?, hidden? }` only. Places are never added or edited by hand, all data comes from the API |
| `POST /devices` / `DELETE /devices` | `{ token, platform }` FCM token of this phone (push) |

```json
// vet
{ "type": "vet", "pet_ids": [1], "start_at": "2026-11-20T02:30:00Z", "title": "Vaccination",
  "place_name": "Happy Paws Vet", "place_phone": "+603...", "place_address": "...", "place_lat": 3.1, "place_lng": 101.6,
  "place_ref": "node/123", "price": 80, "notes": null }
// hotel : vet fields + "end_at", "diet", "medication"
// sitter
{ "type": "sitter", "pet_ids": [1], "sitter_id": 3, "service": "walking", "start_at": "...", "end_at": "...",
  "notes": "Pulls on the leash", "emergency_contact": "Ali 012-345 6789", "tz_offset": 480 }
```

Services: `home_visit`, `feeding`, `walking`, `overnight`, `sitter_place`; units: `visit`, `hour`, `night`.

### Demo data & setup

- **Sitter subscription** uses Stripe in test mode: set `STRIPE_SECRET_KEY` (`sk_test_...`), run
  `stripe listen --forward-to localhost:8000/stripe/webhook` and put the `whsec_...` it prints in `STRIPE_WEBHOOK_SECRET`.
  Pay with the test card `4242 4242 4242 4242`, any future expiry and any CVC.
- **Chat** needs Cloud Firestore: Firebase console → Firestore Database → Create database,
  then deploy `firestore.rules` from the mobile repo
- **Push** uses FCM through the same service account; iOS also needs an APNs key in Firebase console → Cloud Messaging
