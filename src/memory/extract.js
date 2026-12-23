// Memory extraction: turn durable user statements into facts.
// Heuristic + explicit ("remember ...") extraction that runs locally with no
// extra API call. The orchestrator calls this after every user turn and
// upserts results via MemoryManager.upsertFact, so the facts table actually
// learns instead of staying empty.

function clean(s) {
  return String(s || '').trim().replace(/\s+/g, ' ').replace(/[.\s]+$/, '');
}

function slug(s) {
  return clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
}

const PATTERNS = [
  { re: /\bremember(?: that)?\s+(.+)/i, make: (m) => ({ category: 'preference', key: slug(m[1]) || 'note', value: clean(m[1]), confidence: 0.95 }) },
  { re: /\bmy name is\s+([A-Za-z][A-Za-z .'-]{1,60})/i, make: (m) => ({ category: 'person', key: 'name', value: clean(m[1]), confidence: 0.95 }) },
  { re: /\bi (?:live|am based|stay) in\s+([A-Za-z][A-Za-z .'-]{1,60})/i, make: (m) => ({ category: 'person', key: 'city', value: clean(m[1]), confidence: 0.9 }) },
  { re: /\bi (?:study|am studying|am a student)(?: at| in)?\s+(.+)/i, make: (m) => ({ category: 'person', key: 'education', value: clean(m[1]), confidence: 0.85 }) },
  { re: /\bi (?:prefer|like|love|want)\s+(.+)/i, make: (m) => ({ category: 'preference', key: slug(m[1]) || 'preference', value: clean(m[1]), confidence: 0.8 }) },
  { re: /\bi (?:don'?t like|dislike|hate|avoid)\s+(.+)/i, make: (m) => ({ category: 'preference', key: 'avoid_' + (slug(m[1]) || 'item'), value: 'Avoid: ' + clean(m[1]), confidence: 0.8 }) },
  { re: /\bmy goal is\s+(?:to\s+)?(.+)/i, make: (m) => ({ category: 'goal', key: slug(m[1]) || 'goal', value: clean(m[1]), confidence: 0.9 }) },
  { re: /\bi (?:am working on|built|am building)\s+(.+)/i, make: (m) => ({ category: 'project', key: slug(m[1]) || 'project', value: clean(m[1]), confidence: 0.85 }) },
  { re: /\bmy interview is\s+(.+)/i, make: (m) => ({ category: 'goal', key: 'interview', value: 'Interview: ' + clean(m[1]), confidence: 0.9 }) },
  { re: /\bcall me\s+([A-Za-z][A-Za-z .'-]{0,40})/i, make: (m) => ({ category: 'preference', key: 'call_me', value: clean(m[1]), confidence: 0.95 }) },
];

function extractFacts(userText) {
  const text = String(userText || '');
  if (!text.trim()) return [];
  const facts = [];
  const seen = new Set();
  for (const { re, make } of PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const fact = make(m);
    if (!fact.value || fact.value.length < 2) continue;
    const id = fact.category + ':' + fact.key;
    if (seen.has(id)) continue;
    seen.add(id);
    facts.push({ ...fact, source: 'conversation' });
  }
  return facts;
}

// Score facts against a query for relevance recall (FTS-lite, no embeddings yet).
function scoreFact(fact, query) {
  const terms = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 2);
  if (!terms.length) return fact.confidence || 0;
  const hay = `${fact.category} ${fact.key} ${fact.value}`.toLowerCase();
  let score = (fact.confidence || 0) * 0.5;
  for (const t of terms) if (hay.includes(t)) score += 1;
  return score;
}

module.exports = { extractFacts, scoreFact, slug };
