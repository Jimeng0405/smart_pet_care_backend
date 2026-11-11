// Handlers for the /chat routes (PetBot , the AI pet care assistant).
//
// Flow of POST /chat/messages :
//   1. a tapped suggestion (faq_id) or a typed question that matches an FAQ
//      -> the prepared answer from the faqs table , no AI call , not counted
//   2. otherwise -> Gemini , counted in chat_usage (ai.daily_limit per local day , admin settings)
// Messages are only saved once there is an answer , so when the AI is down
// nothing half done is left in the history and the app can simply send it again.

const pool = require('../config/db');
const { askGemini, AiUnavailableError } = require('../services/gemini');
const { findFaq } = require('../utils/faqMatch');
const { localToday, parseTzOffset } = require('../utils/occurrences');
const { getSettings } = require('../services/settings');

const MAX_MESSAGE_LENGTH = 1000;
const TITLE_LENGTH = 40;
// a renamed title , the column is VARCHAR(80)
const MAX_TITLE_LENGTH = 80;
// how many earlier messages Gemini sees , keeps the request small
const HISTORY_FOR_AI = 20;

const AI_DOWN_MSG = 'Sorry, the AI assistant is temporarily unavailable. Please try again later.';
// the daily limit , number of suggestions and the AI switch come from the admin website (services/settings.js)
const limitMsg = (limit) =>
  `You have used all ${limit} AI questions for today. Suggested questions still work, or come back tomorrow.`;

function serverError(res, where, err) {
  console.error(`${where} failed:`, err);
  return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
}

// ?id in the path , returns null when it is not a valid id
function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// "What food is suitable for my cat?" -> "What food is suitable for my cat?" (<= 40)
// longer ones are cut at a word and get "…"
function makeTitle(text) {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  if (oneLine.length <= TITLE_LENGTH) return oneLine;
  const cut = oneLine.slice(0, TITLE_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

function toConversation(row) {
  return {
    id: Number(row.id),
    title: row.title,
    last_message: row.last_message ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toMessage(row) {
  return {
    id: Number(row.id),
    role: row.role,
    content: row.content,
    source: row.source,
    created_at: row.created_at,
  };
}

// only when it belongs to the user
const CONVERSATION_SELECT = `
  SELECT c.id, c.title, c.created_at, c.updated_at
    FROM chat_conversations c`;

async function loadConversation(userId, id) {
  const { rows } = await pool.query(`${CONVERSATION_SELECT} WHERE c.id = $1 AND c.user_id = $2`, [
    id,
    userId,
  ]);
  return rows[0] || null;
}

// every active FAQ (for matching typed questions)
async function loadFaqs() {
  const { rows } = await pool.query(
    'SELECT id, question, answer FROM faqs WHERE is_active ORDER BY sort_order, id',
  );
  return rows;
}

async function usedToday(userId, day) {
  const { rows } = await pool.query('SELECT ai_count FROM chat_usage WHERE user_id = $1 AND day = $2', [
    userId,
    day,
  ]);
  return rows[0]?.ai_count || 0;
}

function usage(used, limit) {
  return { limit, used, remaining: Math.max(0, limit - used) };
}

// GET /chat/faqs?tz_offset=480 -> ai.suggested_count random suggested questions + today's AI usage
// a new random set every call (new chat , reopening the tab)
async function listFaqs(req, res) {
  const tz = parseTzOffset(req.query.tz_offset);
  if (tz.error) return res.status(400).json({ code: 400, msg: tz.error, data: null });

  try {
    const { ai } = await getSettings();
    const { rows: faqs } = await pool.query(
      'SELECT id, question FROM faqs WHERE is_active ORDER BY random() LIMIT $1',
      [ai.suggested_count],
    );
    const used = await usedToday(req.userId, localToday(tz.tzOffset));
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: {
        // the answer stays on the server , it comes back when the chip is tapped
        faqs: faqs.map((f) => ({ id: Number(f.id), question: f.question })),
        usage: usage(used, ai.daily_limit),
      },
    });
  } catch (err) {
    return serverError(res, 'listFaqs', err);
  }
}

// GET /chat/conversations -> chat history , latest first
async function listConversations(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT c.id, c.title, c.created_at, c.updated_at,
              (SELECT m.content FROM chat_messages m
                WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message
         FROM chat_conversations c
        WHERE c.user_id = $1
        ORDER BY c.updated_at DESC, c.id DESC`,
      [req.userId],
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map(toConversation) });
  } catch (err) {
    return serverError(res, 'listConversations', err);
  }
}

// GET /chat/conversations/:id -> the conversation + every message , oldest first
async function getConversation(req, res) {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ code: 400, msg: 'Invalid conversation id', data: null });

  try {
    const conversation = await loadConversation(req.userId, id);
    if (!conversation) {
      return res.status(404).json({ code: 404, msg: 'Conversation not found', data: null });
    }
    const { rows } = await pool.query(
      `SELECT id, role, content, source, created_at
         FROM chat_messages WHERE conversation_id = $1 ORDER BY id`,
      [id],
    );
    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: { conversation: toConversation(conversation), messages: rows.map(toMessage) },
    });
  } catch (err) {
    return serverError(res, 'getConversation', err);
  }
}

// PUT /chat/conversations/:id { title } -> rename it in the history
async function renameConversation(req, res) {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ code: 400, msg: 'Invalid conversation id', data: null });

  const title = typeof req.body?.title === 'string' ? req.body.title.replace(/\s+/g, ' ').trim() : '';
  if (!title) return res.status(400).json({ code: 400, msg: 'Please enter a name', data: null });
  if (title.length > MAX_TITLE_LENGTH) {
    return res.status(400).json({
      code: 400,
      msg: `Please keep the name under ${MAX_TITLE_LENGTH} characters`,
      data: null,
    });
  }

  try {
    // updated_at is left alone , renaming should not move it to the top of the history
    const { rowCount } = await pool.query(
      'UPDATE chat_conversations SET title = $1 WHERE id = $2 AND user_id = $3',
      [title, id, req.userId],
    );
    if (rowCount === 0) {
      return res.status(404).json({ code: 404, msg: 'Conversation not found', data: null });
    }
    const conversation = await loadConversation(req.userId, id);
    return res.status(200).json({ code: 200, msg: 'Conversation renamed', data: toConversation(conversation) });
  } catch (err) {
    return serverError(res, 'renameConversation', err);
  }
}

// DELETE /chat/conversations/:id -> removed for good (messages too)
async function deleteConversation(req, res) {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ code: 400, msg: 'Invalid conversation id', data: null });

  try {
    const { rowCount } = await pool.query(
      'DELETE FROM chat_conversations WHERE id = $1 AND user_id = $2',
      [id, req.userId],
    );
    if (rowCount === 0) {
      return res.status(404).json({ code: 404, msg: 'Conversation not found', data: null });
    }
    return res.status(200).json({ code: 200, msg: 'Conversation deleted', data: null });
  } catch (err) {
    return serverError(res, 'deleteConversation', err);
  }
}

// POST /chat/messages
// body : { message , conversation_id? , faq_id? , tz_offset? }
// -> { conversation , user_message , reply , usage }
async function sendMessage(req, res) {
  const body = req.body || {};
  const tz = parseTzOffset(body.tz_offset);
  if (tz.error) return res.status(400).json({ code: 400, msg: tz.error, data: null });

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) return res.status(400).json({ code: 400, msg: 'Please type a question', data: null });
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({
      code: 400,
      msg: `Please keep your question under ${MAX_MESSAGE_LENGTH} characters`,
      data: null,
    });
  }

  const conversationId = body.conversation_id == null ? null : parseId(body.conversation_id);
  if (body.conversation_id != null && !conversationId) {
    return res.status(400).json({ code: 400, msg: 'Invalid conversation_id', data: null });
  }
  const faqIdInput = body.faq_id == null ? null : parseId(body.faq_id);
  if (body.faq_id != null && !faqIdInput) {
    return res.status(400).json({ code: 400, msg: 'Invalid faq_id', data: null });
  }

  const today = localToday(tz.tzOffset);

  try {
    const { ai } = await getSettings();
    // ---- which conversation ----
    let conversation = null;
    if (conversationId) {
      conversation = await loadConversation(req.userId, conversationId);
      if (!conversation) {
        return res.status(404).json({ code: 404, msg: 'Conversation not found', data: null });
      }
    }

    // ---- 1. prepared FAQ answer ----
    let faq = null;
    if (faqIdInput) {
      // a tapped suggestion
      const { rows } = await pool.query('SELECT id, question, answer FROM faqs WHERE id = $1 AND is_active', [
        faqIdInput,
      ]);
      faq = rows[0] || null;
      if (!faq) return res.status(404).json({ code: 404, msg: 'Suggested question not found', data: null });
    } else {
      faq = findFaq(message, await loadFaqs());
    }

    let replyText;
    let source;
    let used = await usedToday(req.userId, today);

    if (faq) {
      replyText = faq.answer;
      source = 'faq';
    } else {
      // ---- 2. ask the AI ----
      // PetBot AI switched off on the admin website : only prepared answers work
      if (!ai.enabled) {
        return res.status(503).json({ code: 503, msg: ai.fallback_message, data: null });
      }
      if (used >= ai.daily_limit) {
        return res
          .status(429)
          .json({ code: 429, msg: limitMsg(ai.daily_limit), data: { usage: usage(used, ai.daily_limit) } });
      }

      let history = [];
      if (conversation) {
        const { rows } = await pool.query(
          `SELECT role, content FROM (
             SELECT id, role, content FROM chat_messages
              WHERE conversation_id = $1 ORDER BY id DESC LIMIT $2
           ) recent ORDER BY id`,
          [conversation.id, HISTORY_FOR_AI],
        );
        history = rows;
      }
      history.push({ role: 'user', content: message });

      try {
        replyText = await askGemini(history);
      } catch (err) {
        if (err instanceof AiUnavailableError) {
          return res.status(503).json({ code: 503, msg: AI_DOWN_MSG, data: null });
        }
        throw err;
      }
      source = 'ai';
    }

    // ---- save both messages together ----
    const client = await pool.connect();
    let userRow;
    let replyRow;
    try {
      await client.query('BEGIN');
      let id = conversation ? conversation.id : null;
      if (!id) {
        const { rows } = await client.query(
          `INSERT INTO chat_conversations (user_id, title) VALUES ($1, $2) RETURNING id`,
          [req.userId, makeTitle(message)],
        );
        id = rows[0].id;
      } else {
        await client.query('UPDATE chat_conversations SET updated_at = NOW() WHERE id = $1', [id]);
      }

      ({
        rows: [userRow],
      } = await client.query(
        `INSERT INTO chat_messages (conversation_id, role, content)
         VALUES ($1, 'user', $2) RETURNING id, role, content, source, created_at`,
        [id, message],
      ));
      ({
        rows: [replyRow],
      } = await client.query(
        `INSERT INTO chat_messages (conversation_id, role, content, source, faq_id)
         VALUES ($1, 'assistant', $2, $3, $4) RETURNING id, role, content, source, created_at`,
        [id, replyText, source, faq ? faq.id : null],
      ));

      if (source === 'ai') {
        const { rows } = await client.query(
          `INSERT INTO chat_usage (user_id, day, ai_count) VALUES ($1, $2, 1)
           ON CONFLICT (user_id, day) DO UPDATE SET ai_count = chat_usage.ai_count + 1
           RETURNING ai_count`,
          [req.userId, today],
        );
        used = rows[0].ai_count;
      }
      await client.query('COMMIT');
      conversation = await loadConversation(req.userId, id);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    return res.status(200).json({
      code: 200,
      msg: 'OK',
      data: {
        conversation: toConversation(conversation),
        user_message: toMessage(userRow),
        reply: toMessage(replyRow),
        usage: usage(used, ai.daily_limit),
      },
    });
  } catch (err) {
    return serverError(res, 'sendMessage', err);
  }
}

module.exports = {
  listFaqs,
  listConversations,
  getConversation,
  renameConversation,
  deleteConversation,
  sendMessage,
  // exported for tests
  makeTitle,
};
