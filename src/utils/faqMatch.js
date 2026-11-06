// Finds the FAQ a typed question is asking , so it can be answered from the database
// without calling the AI. Only a close match counts , anything unsure goes to the AI.
//
// exp : "how often should i groom my dog"  -> FAQ "How often should I groom my dog?"
//       "how often should i groom my cat"  -> no match (cat vs dog , the AI answers)

// small words that don't change what is being asked
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'i', 'me', 'my', 'mine', 'we', 'our', 'you', 'your', 'it', 'its',
  'is', 'are', 'am', 'be', 'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will',
  'to', 'of', 'for', 'in', 'on', 'at', 'with', 'and', 'or', 'so', 'if', 'about',
  'what', 'which', 'how', 'when', 'why', 'who', 'please', 'pls', 'tell', 'any', 'some',
  'there', 'this', 'that', 'these', 'those', 'up', 'get', 'have', 'has',
]);

// how many of the words must be shared (shared / all words of both) to count as the same question
const MIN_SIMILARITY = 0.75;

// "Kittens?" -> "kitten" , very small stemmer so plurals still match
function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

// the meaningful words of a sentence
function keywords(text) {
  return new Set(
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !STOP_WORDS.has(w))
      .map(stem),
  );
}

// 0 (nothing shared) .. 1 (same words)
function similarity(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / (a.size + b.size - shared);
}

// faqs : [{ id , question , ... }] -> the best close match or null
function findFaq(text, faqs) {
  const asked = keywords(text);
  // "food?" alone is too vague to trust a prepared answer
  if (asked.size < 2) return null;

  let best = null;
  let bestScore = 0;
  for (const faq of faqs) {
    const score = similarity(asked, keywords(faq.question));
    if (score > bestScore) {
      best = faq;
      bestScore = score;
    }
  }
  return bestScore >= MIN_SIMILARITY ? best : null;
}

module.exports = { findFaq, keywords, similarity };
