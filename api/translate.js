const {
  MAX_BODY_BYTES,
  SECURITY_HEADERS,
  TranslationError,
  createRateLimiter,
  redactSecrets,
  translateText,
} = require('../server');

const checkRateLimit = createRateLimiter();

function applySecurityHeaders(res) {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(key, value);
  }
}

function getClientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

module.exports = async (req, res) => {
  applySecurityHeaders(res);

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const limit = checkRateLimit(getClientIp(req));
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    res.status(429).json({
      error: 'Too many translation requests. Please wait a moment and try again.',
    });
    return;
  }

  const contentType = String(req.headers?.['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    res.status(415).json({ error: 'Content-Type must be application/json.' });
    return;
  }

  try {
    let body = req.body;
    if (typeof body === 'string') {
      if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
        res.status(413).json({ error: 'Request body too large.' });
        return;
      }
      body = body ? JSON.parse(body) : {};
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'JSON body must be an object.' });
      return;
    }

    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BODY_BYTES) {
      res.status(413).json({ error: 'Request body too large.' });
      return;
    }

    const result = await translateText(body);
    res.status(200).json(result);
  } catch (err) {
    const statusCode = err instanceof TranslationError ? err.statusCode : 500;
    const safeMessage =
      err instanceof TranslationError
        ? redactSecrets(err.message)
        : 'Translation service temporarily unavailable.';
    res.status(statusCode).json({ error: safeMessage });
  }
};
