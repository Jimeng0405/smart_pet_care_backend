// The Stripe client , created on first use so the server still starts without a key
// (only the sitter subscription needs it).

const Stripe = require('stripe');

let client = null;

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) {
    const err = new Error('STRIPE_SECRET_KEY is not set');
    err.code = 'stripe_not_configured';
    throw err;
  }
  if (!client) client = new Stripe(process.env.STRIPE_SECRET_KEY);
  return client;
}

module.exports = { getStripe };
