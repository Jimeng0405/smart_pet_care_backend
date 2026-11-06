// Routes for sitter reviews, mounted under /reviews in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { createReview } = require('../controllers/bookings.controller');

const router = express.Router();

// POST /reviews { booking_id, rating, comment? } -> after a completed sitter booking
router.post('/', verifyFirebaseToken, loadUser, createReview);

module.exports = router;
