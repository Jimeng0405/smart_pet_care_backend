// Routes for the Marketplace , mounted under /listings in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
  listCategories,
  browseListings,
  myListings,
  myFavourites,
  getListing,
  createListing,
  updateListing,
  deleteListing,
  markSold,
  addFavourite,
  removeFavourite,
  rateSeller,
} = require('../controllers/listings.controller');

const router = express.Router();

// every /listings route needs a signed in , synced user
router.use(verifyFirebaseToken, loadUser);

// fixed paths first , so they are not taken as an :id
// GET    /listings/categories
router.get('/categories', listCategories);
// GET    /listings/mine -> my listings (active + sold)
router.get('/mine', myListings);
// GET    /listings/favourites -> my wishlist
router.get('/favourites', myFavourites);

// GET    /listings?q=&category=&min_price=&max_price=&condition=&sort=&page=&limit=
router.get('/', browseListings);
// POST   /listings
router.post('/', createListing);
// GET    /listings/:id
router.get('/:id', getListing);
// PUT    /listings/:id
router.put('/:id', updateListing);
// DELETE /listings/:id
router.delete('/:id', deleteListing);
// POST   /listings/:id/sold { buyer_uid? }
router.post('/:id/sold', markSold);
// POST   /listings/:id/favourite , DELETE /listings/:id/favourite
router.post('/:id/favourite', addFavourite);
router.delete('/:id/favourite', removeFavourite);
// POST   /listings/:id/rating { stars , comment? }
router.post('/:id/rating', rateSeller);

module.exports = router;
