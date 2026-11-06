// Pages anyone can open without signing in , mounted under /public in app.js (the marketplace share page is routes/public.routes.js at /l).

const express = require('express');
const { showPetPage } = require('../controllers/public.controller');

const router = express.Router();

// GET /public/pets/:qrId -> the page behind a pet's QR tag
router.get('/pets/:qrId', showPetPage);

module.exports = router;
