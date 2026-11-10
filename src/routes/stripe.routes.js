// Stripe's side of the sitter subscription , mounted at /stripe in app.js (no sign in).
//   POST /stripe/webhook : Stripe tells us a subscription changed (renewed , failed , ended)
//   GET  /stripe/return  : where the payment page sends the browser , jumps back into the app
//
// Mounted before express.json() : the webhook signature is checked against the raw body.

const express = require('express');
const { getStripe } = require('../config/stripe');
const { syncCustomer } = require('../services/sitterSubscription');

const router = express.Router();

const ANDROID_PACKAGE = 'com.example.smart_pet_care';
const APP_URL = 'smartpetcare://sitter-subscription';
const INTENT_URL = `intent://sitter-subscription#Intent;scheme=smartpetcare;package=${ANDROID_PACKAGE};end`;

const SUBSCRIPTION_EVENTS = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
]);

router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    console.error('stripe webhook: set STRIPE_WEBHOOK_SECRET in .env');
    return res.status(500).send('Webhook is not set up');
  }

  let event;
  try {
    event = getStripe().webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret);
  } catch (err) {
    console.error('stripe webhook rejected:', err.message);
    return res.status(400).send('Invalid signature');
  }

  try {
    const customerId = event.data.object.customer;
    if (SUBSCRIPTION_EVENTS.has(event.type) && customerId) await syncCustomer(customerId);
    return res.status(200).json({ received: true });
  } catch (err) {
    // not a 200 : Stripe sends the event again later
    console.error('stripe webhook failed:', err);
    return res.status(500).send('Could not process the event');
  }
});

router.get('/return', (req, res) => {
  const paid = req.query.status === 'success';
  res.type('html').send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Smart Pet Care</title>
<style>
  :root { --brand: #3d3dd8; --text: #111; --muted: #666; --bg: #f7f7f9; }
  @media (prefers-color-scheme: dark) { :root { --text: #eee; --muted: #aaa; --bg: #121214; } }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); }
  main { max-width: 480px; margin: 0 auto; padding: 48px 16px; text-align: center; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { color: var(--muted); font-size: 15px; margin: 0; }
  a { display: block; background: var(--brand); color: #fff; text-decoration: none; font-weight: 600; padding: 14px; border-radius: 12px; margin-top: 24px; }
</style>
</head>
<body>
<main>
  <h1>${paid ? 'Payment successful' : 'Payment cancelled'}</h1>
  <p>${paid ? 'You can go back to the app now.' : 'You have not been charged.'}</p>
  <a id="open" href="${APP_URL}">Back to Smart Pet Care</a>
</main>
<script>
  // jump into the app straight away , the button above is the fallback
  var target = /android/i.test(navigator.userAgent) ? ${JSON.stringify(INTENT_URL)} : ${JSON.stringify(APP_URL)};
  document.getElementById('open').setAttribute('href', target);
  setTimeout(function () { window.location.href = target; }, 50);
</script>
</body>
</html>`);
});

module.exports = router;
