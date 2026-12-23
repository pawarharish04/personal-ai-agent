// Redaction for audit logs + SSRF guard for the browser tool.
const SENSITIVE_KEY = /(password|passwd|secret|token|api[_-]?key|authorization|cookie|credential|otp|pin|body|content|value)/i;

function redactValue(key, value) {
  if (SENSITIVE_KEY.test(key)) {
    const s = String(value ?? '');
    return s ? `[redacted ${s.length} chars]` : '[redacted]';
  }
  if (typeof value === 'string' && value.length > 500) {
    return value.slice(0, 500) + `... [truncated ${value.length - 500} chars]`;
  }
  return value;
}

function redactParams(params) {
  if (!params || typeof params !== 'object') return params;
  const out = {};
  for (const [k, v] of Object.entries(params)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v)
      ? redactParams(v)
      : redactValue(k, v);
  }
  return out;
}

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true; // link-local incl. cloud metadata
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }
  return false;
}

function assertPublicUrl(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`Invalid URL: ${url}`); }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Blocked URL scheme: ${parsed.protocol}`);
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new Error(`Blocked private/local address: ${parsed.hostname}`);
  }
  return parsed.toString();
}

module.exports = { redactParams, redactValue, isPrivateHost, assertPublicUrl };
