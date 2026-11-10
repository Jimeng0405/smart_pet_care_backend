// Handlers for the /expenses routes : the owner's money in (income) / out (expense) ,
// shown on the Expenses calendar in Profile. Only the owner can see / change their own.

const pool = require('../config/db');
const { badRequest, notFound, serverError, parseId, optionalText } = require('../utils/request');
const { isValidDate } = require('../utils/occurrences');

const KINDS = ['income', 'expense'];
const CATEGORIES = {
  expense: ['food', 'vet', 'grooming', 'toys', 'supplies', 'insurance', 'sitter', 'other'],
  income: ['sale', 'sitter_pay', 'gift', 'other'],
};
const MAX_AMOUNT = 99999999.99;
const NOTE_MAX = 300;
// the calendar asks for one month at a time , a little more is fine
const MAX_RANGE_DAYS = 62;
const DAY_MS = 24 * 60 * 60 * 1000;

function toExpense(row) {
  return {
    id: Number(row.id),
    kind: row.kind,
    amount: Number(row.amount),
    category: row.category,
    note: row.note,
    // DATE -> "2026-11-10" (to_char , so the server time zone can't shift it)
    date: row.day,
    created_at: new Date(row.created_at).toISOString(),
  };
}

const SELECT = `SELECT id, kind, amount, category, note, to_char(spent_on, 'YYYY-MM-DD') AS day, created_at FROM expenses`;

// body -> the values to save , or { error }
function readBody(body) {
  const kind = body?.kind;
  if (!KINDS.includes(kind)) return { error: 'kind must be income or expense' };
  const amount = Math.round(Number(body?.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Amount must be more than 0' };
  if (amount > MAX_AMOUNT) return { error: 'Amount is too large' };
  const category = body?.category ?? 'other';
  if (!CATEGORIES[kind].includes(category)) return { error: 'Invalid category' };
  const note = optionalText(body, 'note', NOTE_MAX);
  if (note.error) return { error: note.error };
  if (!isValidDate(body?.date)) return { error: 'date must be YYYY-MM-DD' };
  return { kind, amount, category, note: note.value, date: body.date };
}

// GET /expenses?from=2026-11-01&to=2026-11-30 -> entries in the range (both days included)
async function listExpenses(req, res) {
  const { from, to } = req.query;
  if (!isValidDate(from) || !isValidDate(to)) return badRequest(res, 'from and to must be YYYY-MM-DD');
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS;
  if (days < 0 || days > MAX_RANGE_DAYS) return badRequest(res, `Range must be 0 - ${MAX_RANGE_DAYS} days`);
  try {
    const { rows } = await pool.query(
      `${SELECT} WHERE user_id = $1 AND spent_on BETWEEN $2 AND $3 ORDER BY spent_on, created_at`,
      [req.userId, from, to],
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map(toExpense) });
  } catch (err) {
    return serverError(res, 'listExpenses', err);
  }
}

// POST /expenses { kind , amount , category , note? , date }
async function createExpense(req, res) {
  const v = readBody(req.body);
  if (v.error) return badRequest(res, v.error);
  try {
    const { rows } = await pool.query(
      `WITH added AS (
         INSERT INTO expenses (user_id, kind, amount, category, note, spent_on)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *
       ) ${SELECT.replace('FROM expenses', 'FROM added')}`,
      [req.userId, v.kind, v.amount, v.category, v.note, v.date],
    );
    return res.status(201).json({ code: 201, msg: 'Saved', data: toExpense(rows[0]) });
  } catch (err) {
    return serverError(res, 'createExpense', err);
  }
}

// PUT /expenses/:id { kind , amount , category , note? , date } -> replaces the entry
async function updateExpense(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');
  const v = readBody(req.body);
  if (v.error) return badRequest(res, v.error);
  try {
    const { rows } = await pool.query(
      `WITH changed AS (
         UPDATE expenses SET kind = $3, amount = $4, category = $5, note = $6, spent_on = $7, updated_at = NOW()
         WHERE id = $1 AND user_id = $2 RETURNING *
       ) ${SELECT.replace('FROM expenses', 'FROM changed')}`,
      [id, req.userId, v.kind, v.amount, v.category, v.note, v.date],
    );
    if (rows.length === 0) return notFound(res, 'Entry not found');
    return res.status(200).json({ code: 200, msg: 'Saved', data: toExpense(rows[0]) });
  } catch (err) {
    return serverError(res, 'updateExpense', err);
  }
}

// DELETE /expenses/:id
async function deleteExpense(req, res) {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid id');
  try {
    const { rowCount } = await pool.query('DELETE FROM expenses WHERE id = $1 AND user_id = $2', [id, req.userId]);
    if (rowCount === 0) return notFound(res, 'Entry not found');
    return res.status(200).json({ code: 200, msg: 'Deleted', data: null });
  } catch (err) {
    return serverError(res, 'deleteExpense', err);
  }
}

module.exports = { listExpenses, createExpense, updateExpense, deleteExpense };
