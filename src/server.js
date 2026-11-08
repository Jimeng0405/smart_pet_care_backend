// Entry point of the backend (run with `node src/server.js`).
// Loads environment variables from .env first, then starts the Express app
// defined in app.js on the configured port.

// must run before anything else so process.env is filled for every module below
require('dotenv').config();
const app = require('./app');
const { warmUpAuth } = require('./config/firebase');
const { startCommunityCleanup } = require('./services/communityCleanup');

// use PORT from .env if set, otherwise default to 8000
const PORT = process.env.PORT || 8000;

// 0.0.0.0 so the Android emulator / a real phone on the same wifi can reach it
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Smart Pet Care API listening on port ${PORT}`);
  // so the first sign in does not wait for Google's keys
  warmUpAuth();
  // lost & found posts still open after 60 days are deleted (now , then every hour)
  startCommunityCleanup();
});
