// Admin website : PetBot (A10) -> FAQs / suggested questions , AI settings , usage
// and app configuration (A11) -> feature switches , maintenance mode.

const pool = require('../../config/db');
const { FEATURES, getSettings, saveSetting } = require('../../services/settings');
const { ok, badRequest, notFound, serverError, parseId, text, dayRange } = require('./common');

const SPECIES = ['dog', 'cat', 'rabbit', 'hamster', 'other'];

// ---- FAQs ----

// GET /admin/faqs
async function listFaqs(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT f.id, f.question, f.answer, f.species, f.sort_order, f.is_active, f.created_at, f.updated_at,
              (SELECT COUNT(*)::int FROM chat_messages m WHERE m.faq_id = f.id) AS times_used
         FROM faqs f ORDER BY f.sort_order, f.id`,
    );
    return ok(res, rows);
  } catch (err) {
    return serverError(res, 'admin listFaqs', err);
  }
}

function readFaq(body, creating) {
  const out = {};
  const question = text(body, 'question', { min: 3, max: 200, required: creating, label: 'Question' });
  if (question.error || (creating && question.skip)) return { error: question.error || 'Question is required' };
  if (!question.skip) out.question = question.value;
  const answer = text(body, 'answer', { min: 1, max: 5000, required: creating, label: 'Answer' });
  if (answer.error || (creating && answer.skip)) return { error: answer.error || 'Answer is required' };
  if (!answer.skip) out.answer = answer.value;
  if (body.species !== undefined) {
    if (body.species !== null && body.species !== '' && !SPECIES.includes(body.species)) {
      return { error: 'Invalid species' };
    }
    out.species = body.species || null;
  }
  if (body.is_active !== undefined) {
    if (typeof body.is_active !== 'boolean') return { error: 'is_active must be true or false' };
    out.is_active = body.is_active;
  }
  return { value: out };
}

// POST /admin/faqs { question , answer , species? , is_active? } -> added at the end
async function createFaq(req, res) {
  const faq = readFaq(req.body || {}, true);
  if (faq.error) return badRequest(res, faq.error);
  const v = faq.value;
  try {
    const { rows } = await pool.query(
      `INSERT INTO faqs (question, answer, species, is_active, sort_order)
       VALUES ($1, $2, $3, $4, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM faqs)) RETURNING *`,
      [v.question, v.answer, v.species ?? null, v.is_active ?? true],
    );
    return ok(res, rows[0], 'FAQ added');
  } catch (err) {
    if (err.code === '23505') return badRequest(res, 'This question already exists');
    return serverError(res, 'admin createFaq', err);
  }
}

// PATCH /admin/faqs/:id
async function updateFaq(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'FAQ not found');
  const faq = readFaq(req.body || {}, false);
  if (faq.error) return badRequest(res, faq.error);
  const entries = Object.entries(faq.value);
  if (entries.length === 0) return badRequest(res, 'Nothing to change');
  try {
    const sets = entries.map(([column], i) => `${column} = $${i + 2}`);
    const { rows } = await pool.query(
      `UPDATE faqs SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id, ...entries.map(([, value]) => value)],
    );
    if (!rows[0]) return notFound(res, 'FAQ not found');
    return ok(res, rows[0], 'FAQ updated');
  } catch (err) {
    if (err.code === '23505') return badRequest(res, 'This question already exists');
    return serverError(res, 'admin updateFaq', err);
  }
}

// DELETE /admin/faqs/:id (old chat messages keep their text , faq_id has no foreign key)
async function deleteFaq(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'FAQ not found');
  try {
    const { rowCount } = await pool.query('DELETE FROM faqs WHERE id = $1', [id]);
    if (!rowCount) return notFound(res, 'FAQ not found');
    return ok(res, null, 'FAQ deleted');
  } catch (err) {
    return serverError(res, 'admin deleteFaq', err);
  }
}

// PUT /admin/faqs/order { ids: [...] } -> every FAQ id in the new order
async function reorderFaqs(req, res) {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(parseId) : null;
  if (!ids || ids.some((id) => !id)) return badRequest(res, 'ids must be a list of ids');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT id FROM faqs');
    const known = new Set(rows.map((r) => Number(r.id)));
    if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
      await client.query('ROLLBACK');
      return badRequest(res, 'Send every FAQ exactly once');
    }
    for (const [i, id] of ids.entries()) {
      await client.query('UPDATE faqs SET sort_order = $2 WHERE id = $1', [id, i + 1]);
    }
    await client.query('COMMIT');
    return ok(res, null, 'Order saved');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return serverError(res, 'admin reorderFaqs', err);
  } finally {
    client.release();
  }
}

// ---- usage ----

// GET /admin/ai/usage?from=&to= -> AI questions per day , users who asked , FAQ answers per day
async function getUsage(req, res) {
  const days = dayRange(req.query);
  if (days.error) return badRequest(res, days.error);
  const { from, to } = days;
  try {
    const { rows } = await pool.query(
      `SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
              COALESCE((SELECT SUM(ai_count) FROM chat_usage cu WHERE cu.day = d.day::date), 0)::int AS ai_questions,
              (SELECT COUNT(*) FROM chat_usage cu WHERE cu.day = d.day::date AND cu.ai_count > 0)::int AS users,
              (SELECT COUNT(*) FROM chat_messages m
                WHERE m.source = 'faq' AND m.created_at >= d.day AND m.created_at < d.day + INTERVAL '1 day')::int AS faq_answers
         FROM generate_series($1::date, $2::date, INTERVAL '1 day') AS d(day)
        ORDER BY d.day`,
      [from, to],
    );
    const { ai } = await getSettings();
    const { rows: limited } = await pool.query(
      'SELECT COUNT(*)::int AS count FROM chat_usage WHERE day BETWEEN $1 AND $2 AND ai_count >= $3',
      [from, to, ai.daily_limit],
    );
    const totals = rows.reduce(
      (t, r) => ({ ai_questions: t.ai_questions + r.ai_questions, faq_answers: t.faq_answers + r.faq_answers }),
      { ai_questions: 0, faq_answers: 0 },
    );
    return ok(res, { from, to, days: rows, totals: { ...totals, users_hit_limit: limited[0].count } });
  } catch (err) {
    return serverError(res, 'admin getUsage', err);
  }
}

// ---- settings (ai , features , maintenance) ----

// GET /admin/settings -> every setting (saved values over the defaults)
async function getAllSettings(req, res) {
  try {
    return ok(res, { ...(await getSettings()), feature_names: FEATURES });
  } catch (err) {
    return serverError(res, 'admin getSettings', err);
  }
}

function message(value, label) {
  if (value === undefined) return { skip: true };
  if (typeof value !== 'string' || value.length > 300) return { error: `${label} must be text up to 300 characters` };
  return { value: value.trim() };
}

// checks one key , returns { value } (the whole new value) or { error }
function readSetting(key, body, current) {
  if (key === 'ai') {
    const out = { ...current.ai };
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return { error: 'enabled must be true or false' };
      out.enabled = body.enabled;
    }
    if (body.daily_limit !== undefined) {
      const n = Number(body.daily_limit);
      if (!Number.isInteger(n) || n < 0 || n > 1000) return { error: 'Daily limit must be 0 - 1000' };
      out.daily_limit = n;
    }
    if (body.suggested_count !== undefined) {
      const n = Number(body.suggested_count);
      if (!Number.isInteger(n) || n < 0 || n > 20) return { error: 'Suggested questions must be 0 - 20' };
      out.suggested_count = n;
    }
    const fallback = message(body.fallback_message, 'Fallback message');
    if (fallback.error) return fallback;
    if (!fallback.skip) out.fallback_message = fallback.value;
    return { value: out };
  }
  if (key === 'maintenance') {
    const out = { ...current.maintenance };
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return { error: 'enabled must be true or false' };
      out.enabled = body.enabled;
    }
    const msg = message(body.message, 'Message');
    if (msg.error) return msg;
    if (!msg.skip) out.message = msg.value;
    return { value: out };
  }
  if (key === 'features') {
    const out = JSON.parse(JSON.stringify(current.features));
    for (const [name, change] of Object.entries(body)) {
      if (!FEATURES.includes(name)) return { error: `Unknown section ${name}` };
      if (change?.enabled !== undefined) {
        if (typeof change.enabled !== 'boolean') return { error: 'enabled must be true or false' };
        out[name].enabled = change.enabled;
      }
      const msg = message(change?.message, 'Message');
      if (msg.error) return msg;
      if (!msg.skip) out[name].message = msg.value;
    }
    return { value: out };
  }
  return { error: 'Unknown setting' };
}

// PUT /admin/settings/:key (ai | features | maintenance) -> the fields to change
async function updateSettings(req, res) {
  const { key } = req.params;
  try {
    const current = await getSettings();
    const next = readSetting(key, req.body || {}, current);
    if (next.error) return badRequest(res, next.error);
    await saveSetting(key, next.value, req.userId);
    return ok(res, { ...(await getSettings()), feature_names: FEATURES }, 'Settings saved');
  } catch (err) {
    return serverError(res, 'admin updateSettings', err);
  }
}

module.exports = {
  listFaqs,
  createFaq,
  updateFaq,
  deleteFaq,
  reorderFaqs,
  getUsage,
  getAllSettings,
  updateSettings,
};
