// Becoming a pet sitter is a paid monthly subscription through Stripe.
//
//   1. the user saves their sitter profile (PUT /sitter/me)
//   2. POST /sitter/subscription/checkout -> a Stripe hosted payment page
//   3. Stripe tells us the result : the webhook , and the app asks again when it comes back
//
// Both end in syncCustomer , which reads the current state from Stripe. Events can arrive late
// or out of order , so nothing is ever worked out from the event itself.

const pool = require('../config/db');
const { getStripe } = require('../config/stripe');
const { publicBaseUrl } = require('../utils/uploads');

// RM19.90 a month , in sen
const MONTHLY_PRICE_SEN = 1990;
const CURRENCY = 'myr';
// Stripe shows "Subscribe to <name>" as the page heading
const PRODUCT_NAME = 'become a Smart Pet Care sitter';

// a sitter owners can find and book. For a query with sitter_profiles AS sp
const SITTER_ACTIVE = `(sp.subscription_status = 'active' AND sp.subscription_period_end > NOW())`;

// a problem the user can understand , sent as a 400
class SubscriptionError extends Error {}

// the subscription that counts : the active one , else the newest (Stripe lists newest first)
function chooseSubscription(subscriptions) {
  return subscriptions.find((s) => s.status === 'active') || subscriptions[0] || null;
}

// paid until , in seconds. Newer Stripe API versions keep it on the subscription item
function periodEnd(subscription) {
  if (!subscription) return null;
  return subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end ?? null;
}

async function syncCustomer(customerId) {
  const { data } = await getStripe().subscriptions.list({
    customer: customerId,
    status: 'all',
    limit: 10,
  });
  const subscription = chooseSubscription(data);
  await pool.query(
    `UPDATE sitter_profiles
        SET stripe_subscription_id = $2, subscription_status = $3,
            subscription_period_end = to_timestamp($4::double precision),
            subscription_cancel_at_period_end = $5, updated_at = NOW()
      WHERE stripe_customer_id = $1`,
    [
      customerId,
      subscription?.id ?? null,
      subscription?.status ?? null,
      periodEnd(subscription),
      Boolean(subscription?.cancel_at_period_end || subscription?.cancel_at),
    ],
  );
}

async function billingRow(userId) {
  const { rows } = await pool.query(
    `SELECT sp.id, sp.stripe_customer_id, sp.stripe_subscription_id, u.email, ${SITTER_ACTIVE} AS active
       FROM sitter_profiles sp JOIN users u ON u.id = sp.user_id
      WHERE sp.user_id = $1`,
    [userId],
  );
  return rows[0] || null;
}

// the Stripe customer of this sitter , made the first time they pay
async function ensureCustomer(row, userId) {
  if (row.stripe_customer_id) return row.stripe_customer_id;
  const customer = await getStripe().customers.create({
    email: row.email || undefined,
    metadata: { user_id: String(userId) },
  });
  await pool.query('UPDATE sitter_profiles SET stripe_customer_id = $1 WHERE id = $2', [customer.id, row.id]);
  return customer.id;
}

// a failed subscription still retries its payment , it must not run next to the new one
async function cancelUnpaidSubscriptions(customerId) {
  const stripe = getStripe();
  const { data } = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 10 });
  for (const s of data) {
    if (['past_due', 'unpaid', 'incomplete'].includes(s.status)) await stripe.subscriptions.cancel(s.id);
  }
}

// -> the url of the Stripe payment page
async function createCheckoutUrl(userId) {
  let row = await billingRow(userId);
  if (!row) throw new SubscriptionError('Please save your sitter profile first');

  const customerId = await ensureCustomer(row, userId);
  await syncCustomer(customerId);
  row = await billingRow(userId);
  if (row.active) throw new SubscriptionError('Your subscription is already active');
  await cancelUnpaidSubscriptions(customerId);

  const returnUrl = `${publicBaseUrl()}/stripe/return`;
  const session = await getStripe().checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    // card only for now , Apple Pay is switched off in the Stripe settings
    allowed_payment_method_types: ['card'],
    wallet_options: { link: { display: 'never' } },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: CURRENCY,
          unit_amount: MONTHLY_PRICE_SEN,
          recurring: { interval: 'month' },
          product_data: { name: PRODUCT_NAME },
        },
      },
    ],
    success_url: `${returnUrl}?status=success`,
    cancel_url: `${returnUrl}?status=cancel`,
  });
  return session.url;
}

// the app came back from the payment page / opened the sitter page
async function syncUser(userId) {
  const row = await billingRow(userId);
  if (row?.stripe_customer_id) await syncCustomer(row.stripe_customer_id);
}

// true = stop at the end of the paid period , false = keep renewing
async function setCancelAtPeriodEnd(userId, cancel) {
  const row = await billingRow(userId);
  if (!row?.active || !row.stripe_subscription_id) {
    throw new SubscriptionError('You have no active subscription');
  }
  await getStripe().subscriptions.update(row.stripe_subscription_id, { cancel_at_period_end: cancel });
  await syncCustomer(row.stripe_customer_id);
}

// account deleted : stop now , or Stripe keeps charging an account that no longer exists
async function cancelForDeletedAccount(userId) {
  const row = await billingRow(userId);
  if (!row?.stripe_customer_id) return;
  const stripe = getStripe();
  const { data } = await stripe.subscriptions.list({ customer: row.stripe_customer_id, status: 'all', limit: 10 });
  for (const s of data) {
    if (!['canceled', 'incomplete_expired'].includes(s.status)) await stripe.subscriptions.cancel(s.id);
  }
}

module.exports = {
  SITTER_ACTIVE,
  SubscriptionError,
  chooseSubscription,
  periodEnd,
  syncCustomer,
  createCheckoutUrl,
  syncUser,
  setCancelAtPeriodEnd,
  cancelForDeletedAccount,
};
