// Builds and configures the Express application (middleware + routes).
// Kept separate from server.js so the app can be imported (e.g. in tests)
// without actually opening a network port.
//
// Every response follows the same shape: { code, msg, data }

const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/auth.routes');
const meRoutes = require('./routes/me.routes');
const publicPetsRoutes = require('./routes/publicPets.routes');
const petsRoutes = require('./routes/pets.routes');
const tasksRoutes = require('./routes/tasks.routes');
const remindersRoutes = require('./routes/reminders.routes');
const chatRoutes = require('./routes/chat.routes');
const listingsRoutes = require('./routes/listings.routes');
const uploadsRoutes = require('./routes/uploads.routes');
const publicRoutes = require('./routes/public.routes');
const { UPLOADS_ROOT } = require('./utils/uploads');
const bookingsRoutes = require('./routes/bookings.routes');
const { sittersRouter, sitterRouter } = require('./routes/sitters.routes');
const reviewsRoutes = require('./routes/reviews.routes');
const devicesRoutes = require('./routes/devices.routes');
const placesRoutes = require('./routes/places.routes');
const adminRoutes = require('./routes/admin.routes');
const lostFoundRoutes = require('./routes/lostFound.routes');
const adoptionsRoutes = require('./routes/adoptions.routes');
const stripeRoutes = require('./routes/stripe.routes');
const messagesRoutes = require('./routes/messages.routes');
const expensesRoutes = require('./routes/expenses.routes');
const { maintenanceGate, featureGate, appStatus } = require('./middleware/appGate');

const app = express();

// allow requests from any origin (the mobile app / web clients)
app.use(cors());
// before express.json() : the Stripe webhook needs the raw body (see routes/stripe.routes.js)
app.use('/stripe', stripeRoutes);
// parse JSON request bodies into req.body
app.use(express.json());

// health check: GET / tells you the server is up
app.get('/', (req, res) => {
  res.json({ code: 200, msg: 'Smart Pet Care API is running', data: null });
});

// admins only : the admin website (see routes/admin.routes.js) , never blocked by maintenance
app.use('/admin', adminRoutes);
// no sign in : the page behind a pet's QR tag (see routes/publicPets.routes.js)
app.use('/public', publicPetsRoutes);
// public share page of a listing , opens the app (see routes/public.routes.js)
app.use('/l', publicRoutes);
// uploaded photos are still served during maintenance
app.use('/uploads', express.static(UPLOADS_ROOT, { maxAge: '7d', index: false }));

// maintenance + switched off sections , the app asks this to show its full page notices
app.get('/app-status', appStatus);

// maintenance mode (admin website > Settings) : every route below answers 503 + the message
app.use(maintenanceGate);

// all authentication endpoints live under /auth (see routes/auth.routes.js)
app.use('/auth', authRoutes);
// the signed in user's profile & settings (see routes/me.routes.js)
app.use('/me', meRoutes);
// the signed in user's pets (see routes/pets.routes.js)
app.use('/pets', petsRoutes);
// today's tasks + upcoming appointments (see routes/tasks.routes.js)
app.use('/tasks', tasksRoutes);
// create & manage reminders , calendar , history (see routes/reminders.routes.js)
app.use('/reminders', remindersRoutes);
// featureGate : a section the admin switched off answers 503 + the admin's message
// PetBot , the AI pet care assistant (see routes/chat.routes.js)
app.use('/chat', featureGate('petbot'), chatRoutes);
// Marketplace listings , wishlist , ratings (see routes/listings.routes.js)
app.use('/listings', featureGate('marketplace'), listingsRoutes);
// uploaded photos : POST /uploads/listing-photos (or /community-photos , /pet-photo , /avatar) , then GET /uploads/<folder>/<file> serves them
app.use('/uploads', uploadsRoutes);
// vet / hotel visits saved by the owner , sitter bookings (see routes/bookings.routes.js)
app.use('/bookings', featureGate('bookings'), bookingsRoutes);
// browse sitters , and my own sitter profile (see routes/sitters.routes.js)
app.use('/sitters', featureGate('bookings'), sittersRouter);
app.use('/sitter', featureGate('bookings'), sitterRouter);
// rate a sitter after a completed booking
app.use('/reviews', featureGate('bookings'), reviewsRoutes);
// vet clinics / pet hotels near a point , from TomTom + the places table (see routes/places.routes.js)
app.use('/places', featureGate('bookings'), placesRoutes);
// Community : lost pets (see routes/lostFound.routes.js) and stray adoption (see routes/adoptions.routes.js)
app.use('/lost-found', featureGate('lost_found'), lostFoundRoutes);
app.use('/adoptions', featureGate('adoption'), adoptionsRoutes);
// FCM tokens for push notifications
app.use('/devices', devicesRoutes);
// pushes for the chats in Messages (see routes/messages.routes.js)
app.use('/messages', messagesRoutes);
// Expenses calendar (Profile)
app.use('/expenses', featureGate('expenses'), expensesRoutes);

// unknown route
// registered last, so it only runs when no route above matched
app.use((req, res) => {
  res.status(404).json({ code: 404, msg: 'Not found', data: null });
});

module.exports = app;
