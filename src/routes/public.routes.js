// Public share page for a marketplace listing , mounted at /l in app.js (no sign in needed).
//
// The app shares  http://<server>/l/:id  (chat apps only make http(s) links tappable).
// Opening it on a phone jumps straight into the app at  smartpetcare://listing/:id ,
// and when the app is not installed the page shows a small preview of the listing.
// Once the backend has a real domain this can become a verified App Link / Universal Link.

const express = require('express');
const pool = require('../config/db');
const { absoluteUrl } = require('../utils/uploads');

const router = express.Router();

const ANDROID_PACKAGE = 'com.example.smart_pet_care';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

function rm(value) {
  const n = Number(value);
  return `RM${Number.isInteger(n) ? n.toLocaleString('en-MY') : n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function page({ title, body, image, appUrl, intentUrl }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Smart Pet Care Marketplace</title>
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:site_name" content="Smart Pet Care Marketplace">
${image ? `<meta property="og:image" content="${escapeHtml(image)}">` : ''}
<style>
  :root { --brand: #3d3dd8; --text: #111; --muted: #666; --bg: #f7f7f9; --card: #fff; }
  @media (prefers-color-scheme: dark) { :root { --text: #eee; --muted: #aaa; --bg: #121214; --card: #1d1d21; } }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); }
  main { max-width: 480px; margin: 0 auto; padding: 16px; }
  .card { background: var(--card); border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,.08); }
  .photo { width: 100%; aspect-ratio: 1; object-fit: cover; display: block; background: #ddd; }
  .info { padding: 16px; }
  .price { font-size: 22px; font-weight: 700; }
  .old { color: var(--muted); text-decoration: line-through; font-weight: 400; font-size: 16px; margin-left: 6px; }
  h1 { font-size: 18px; margin: 6px 0 4px; }
  .muted { color: var(--muted); font-size: 14px; margin: 2px 0; }
  .sold { display: inline-block; background: #e53935; color: #fff; border-radius: 6px; padding: 2px 8px; font-size: 12px; font-weight: 700; }
  p.desc { white-space: pre-wrap; line-height: 1.45; font-size: 15px; }
  .btn { display: block; text-align: center; background: var(--brand); color: #fff; text-decoration: none; font-weight: 600; padding: 14px; border-radius: 12px; margin-top: 16px; }
  .note { text-align: center; color: var(--muted); font-size: 13px; margin-top: 10px; }
</style>
</head>
<body>
<main>
${body}
${appUrl ? `<a class="btn" id="open" href="${escapeHtml(appUrl)}">Open in Smart Pet Care</a>
<div class="note">Don't have the app? Install Smart Pet Care to chat with the seller.</div>` : ''}
</main>
${appUrl ? `<script>
  // jump into the app straight away , the button above is the fallback
  var android = /android/i.test(navigator.userAgent);
  var target = android ? ${JSON.stringify(intentUrl)} : ${JSON.stringify(appUrl)};
  document.getElementById('open').setAttribute('href', target);
  setTimeout(function () { window.location.href = target; }, 50);
</script>` : ''}
</body>
</html>`;
}

// GET /l/:id
router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  res.type('html');
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(404).send(page({ title: 'Listing not found', body: '<div class="card"><div class="info"><h1>Listing not found</h1><p class="muted">This listing may have been removed by the seller.</p></div></div>' }));
  }
  try {
    const { rows } = await pool.query(
      `SELECT l.id, l.title, l.description, l.price, l.original_price, l.location, l.status, l.condition,
              (SELECT i.url FROM listing_images i WHERE i.listing_id = l.id ORDER BY i.sort_order, i.id LIMIT 1) AS cover_url
         FROM listings l WHERE l.id = $1 AND NOT l.hidden`,
      [id],
    );
    if (rows.length === 0) {
      return res.status(404).send(page({ title: 'Listing not found', body: '<div class="card"><div class="info"><h1>Listing not found</h1><p class="muted">This listing may have been removed by the seller.</p></div></div>' }));
    }
    const l = rows[0];
    const image = absoluteUrl(l.cover_url);
    const appUrl = `smartpetcare://listing/${l.id}`;
    const intentUrl = `intent://listing/${l.id}#Intent;scheme=smartpetcare;package=${ANDROID_PACKAGE};end`;
    const body = `<div class="card">
  ${image ? `<img class="photo" src="${escapeHtml(image)}" alt="">` : ''}
  <div class="info">
    <div class="price">${escapeHtml(rm(l.price))}${l.original_price ? `<span class="old">${escapeHtml(rm(l.original_price))}</span>` : ''}</div>
    <h1>${escapeHtml(l.title)} ${l.status === 'sold' ? '<span class="sold">SOLD</span>' : ''}</h1>
    <p class="muted">${l.condition === 'new' ? 'New' : 'Used'} · Meet-up: ${escapeHtml(l.location)}</p>
    ${l.description ? `<p class="desc">${escapeHtml(l.description)}</p>` : ''}
  </div>
</div>`;
    return res.status(200).send(page({ title: `${rm(l.price)} · ${l.title}`, body, image, appUrl, intentUrl }));
  } catch (err) {
    console.error('public listing page failed:', err);
    return res.status(500).send(page({ title: 'Something went wrong', body: '<div class="card"><div class="info"><h1>Something went wrong</h1><p class="muted">Please try again later.</p></div></div>' }));
  }
});

module.exports = router;
