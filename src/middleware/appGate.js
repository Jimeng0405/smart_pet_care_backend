// Express middleware for the switches on the admin website (services/settings.js).
// The app shows the msg of any error response , so a switched off section answers
// 503 + the admin's message and the app needs no change.
//
//   maintenanceGate      : the whole API (except /admin , /stripe , the health check)
//   featureGate('name')  : one section , exp : app.use('/listings', featureGate('marketplace'), ...)

const { getSettings } = require('../services/settings');

function unavailable(res, msg) {
  return res.status(503).json({ code: 503, msg, data: null });
}

async function maintenanceGate(req, res, next) {
  const { maintenance } = await getSettings();
  if (maintenance.enabled) return unavailable(res, maintenance.message || 'Under maintenance. Please try again later.');
  return next();
}

function featureGate(name) {
  return async (req, res, next) => {
    const { features } = await getSettings();
    const feature = features[name];
    if (feature && !feature.enabled) {
      return unavailable(res, feature.message || 'This section is turned off for now. Please try again later.');
    }
    return next();
  };
}

// GET /app-status : what is switched off , so the app can show a full page notice
// (never blocked itself : it sits before maintenanceGate in app.js)
async function appStatus(req, res) {
  const { maintenance, features } = await getSettings();
  return res.json({ code: 200, msg: 'ok', data: { maintenance, features } });
}

module.exports = { maintenanceGate, featureGate, appStatus };
