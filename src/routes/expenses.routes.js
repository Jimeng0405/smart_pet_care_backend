// Routes for Expenses (Profile) , mounted under /expenses in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { listExpenses, createExpense, updateExpense, deleteExpense } = require('../controllers/expenses.controller');

const router = express.Router();
router.use(verifyFirebaseToken, loadUser);

// GET    /expenses?from=2026-11-01&to=2026-11-30 -> entries for the calendar month
router.get('/', listExpenses);
// POST   /expenses { kind: income|expense , amount , category , note? , date: YYYY-MM-DD }
router.post('/', createExpense);
// PUT    /expenses/:id -> edit
router.put('/:id', updateExpense);
// DELETE /expenses/:id
router.delete('/:id', deleteExpense);

module.exports = router;
