const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_TEXT_LENGTH = 5000;
const MAX_BODY_BYTES = 16 * 1024;
const UPSTREAM_TIMEOUT_MS = 10_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;

const LANGUAGES = [
  { code: 'en', name: 'English', speechLang: 'en-US' },
  { code: 'es', name: 'Spanish', speechLang: 'es-ES' },
  { code: 'fr', name: 'French', speechLang: 'fr-FR' },
  { code: 'de', name: 'German', speechLang: 'de-DE' },
  { code: 'hi', name: 'Hindi', speechLang: 'hi-IN' },
  { code: 'zh-CN', name: 'Chinese (Simplified)', speechLang: 'zh-CN' },
  { code: 'zh-TW', name: 'Chinese (Traditional)', speechLang: 'zh-TW' },
  { code: 'ja', name: 'Japanese', speechLang: 'ja-JP' },
  { code: 'ko', name: 'Korean', speechLang: 'ko-KR' },
  { code: 'ar', name: 'Arabic', speechLang: 'ar-SA' },
  { code: 'pt', name: 'Portuguese', speechLang: 'pt-BR' },
  { code: 'ru', name: 'Russian', speechLang: 'ru-RU' },
  { code: 'it', name: 'Italian', speechLang: 'it-IT' },
  { code: 'nl', name: 'Dutch', speechLang: 'nl-NL' },
  { code: 'tr', name: 'Turkish', speechLang: 'tr-TR' },
  { code: 'pl', name: 'Polish', speechLang: 'pl-PL' },
  { code: 'vi', name: 'Vietnamese', speechLang: 'vi-VN' },
  { code: 'th', name: 'Thai', speechLang: 'th-TH' },
  { code: 'id', name: 'Indonesian', speechLang: 'id-ID' },
  { code: 'bn', name: 'Bengali', speechLang: 'bn-IN' },
  { code: 'ta', name: 'Tamil', speechLang: 'ta-IN' },
  { code: 'te', name: 'Telugu', speechLang: 'te-IN' },
  { code: 'ur', name: 'Urdu', speechLang: 'ur-PK' },
  { code: 'uk', name: 'Ukrainian', speechLang: 'uk-UA' },
  { code: 'sv', name: 'Swedish', speechLang: 'sv-SE' },
];

const ALLOWED_LANG_CODES = new Set(LANGUAGES.map((lang) => lang.code));
const ALLOWED_PROVIDERS = new Set([
  'auto',
  'mymemory',
  'google-free',
  'google-official',
  'microsoft',
]);

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * Load key=value pairs from a local .env file if present without overriding existing env vars.
 */
function loadDotEnv(envPath = path.join(__dirname, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

class TranslationError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.name = 'TranslationError';
    this.statusCode = statusCode;
  }
}

/**
 * Redact any configured secrets before returning or logging error strings.
 */
function redactSecrets(message, env = process.env) {
  let safe = String(message || 'Translation failed.');
  const secrets = [env.GOOGLE_TRANSLATE_API_KEY, env.MICROSOFT_TRANSLATOR_KEY].filter(
    (value) => typeof value === 'string' && value.length >= 6
  );
  for (const secret of secrets) {
    safe = safe.split(secret).join('[REDACTED]');
  }
  return safe;
}

/**
 * Strip disallowed ASCII control characters while preserving newlines and tabs.
 */
function sanitizeInputText(text) {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/**
 * Normalize language codes for Microsoft Translator API v3.
 */
function toMicrosoftLang(code) {
  if (code === 'zh-CN') return 'zh-Hans';
  if (code === 'zh-TW') return 'zh-Hant';
  return code;
}

/**
 * Create a bounded in-memory sliding-window rate limiter per client IP.
 */
function createRateLimiter({
  windowMs = RATE_LIMIT_WINDOW_MS,
  maxRequests = RATE_LIMIT_MAX_REQUESTS,
} = {}) {
  const hits = new Map();

  return function checkRateLimit(clientKey) {
    const now = Date.now();
    const key = String(clientKey || 'unknown');
    const cutoff = now - windowMs;

    if (hits.size > 5000) {
      for (const [entryKey, timestamps] of hits.entries()) {
        const recent = timestamps.filter((ts) => ts > cutoff);
        if (recent.length === 0) hits.delete(entryKey);
        else hits.set(entryKey, recent);
      }
    }

    const recent = (hits.get(key) || []).filter((ts) => ts > cutoff);
    if (recent.length >= maxRequests) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    recent.push(now);
    hits.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function buildFetchOptions(options = {}) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return { ...options, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) };
  }
  return options;
}

/**
 * Translate text via official Google Cloud Translation API v2 using header auth.
 */
async function translateWithGoogleOfficial({ text, sourceLang, targetLang, apiKey, fetchImpl }) {
  if (!apiKey) {
    throw new TranslationError('Google Translate API key is not configured on the server.', 503);
  }

  const body = {
    q: text,
    target: targetLang,
    format: 'text',
  };
  if (sourceLang && sourceLang !== 'auto') {
    body.source = sourceLang;
  }

  const url = 'https://translation.googleapis.com/language/translate/v2';
  const response = await fetchImpl(
    url,
    buildFetchOptions({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
      },
      body: JSON.stringify(body),
    })
  );

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new TranslationError(
      'Google Translate service returned an error.',
      response.status >= 400 && response.status < 500 ? 502 : 502
    );
  }

  const translation = payload?.data?.translations?.[0];
  if (!translation || typeof translation.translatedText !== 'string') {
    throw new TranslationError('Unexpected response format from Google Translate service.');
  }

  return {
    translatedText: translation.translatedText,
    detectedSourceLang: translation.detectedSourceLanguage || sourceLang,
    provider: 'google-official',
    providerLabel: 'Google Cloud Translate',
  };
}

/**
 * Translate text via official Microsoft Translator Text API v3 using server env credentials.
 */
async function translateWithMicrosoft({
  text,
  sourceLang,
  targetLang,
  apiKey,
  region,
  fetchImpl,
}) {
  if (!apiKey) {
    throw new TranslationError('Microsoft Translator API key is not configured on the server.', 503);
  }

  const params = new URLSearchParams({
    'api-version': '3.0',
    to: toMicrosoftLang(targetLang),
  });
  if (sourceLang && sourceLang !== 'auto') {
    params.set('from', toMicrosoftLang(sourceLang));
  }

  const headers = {
    'Ocp-Apim-Subscription-Key': apiKey,
    'Content-Type': 'application/json',
  };
  if (region) {
    headers['Ocp-Apim-Subscription-Region'] = region;
  }

  const url = `https://api.cognitive.microsofttranslator.com/translate?${params.toString()}`;
  const response = await fetchImpl(
    url,
    buildFetchOptions({
      method: 'POST',
      headers,
      body: JSON.stringify([{ Text: text }]),
    })
  );

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new TranslationError('Microsoft Translator service returned an error.', 502);
  }

  const entry = Array.isArray(payload) ? payload[0] : null;
  const translation = entry?.translations?.[0];
  if (!translation || typeof translation.text !== 'string') {
    throw new TranslationError('Unexpected response format from Microsoft Translator service.');
  }

  return {
    translatedText: translation.text,
    detectedSourceLang: entry?.detectedLanguage?.language || sourceLang,
    provider: 'microsoft',
    providerLabel: 'Microsoft Translator',
  };
}

/**
 * Translate text via keyless Google Translate GTX endpoint.
 */
async function translateWithGoogleFree({ text, sourceLang, targetLang, fetchImpl }) {
  const params = new URLSearchParams({
    client: 'gtx',
    sl: sourceLang || 'auto',
    tl: targetLang,
    dt: 't',
    q: text,
  });

  const url = `https://translate.googleapis.com/translate_a/single?${params.toString()}`;
  const response = await fetchImpl(
    url,
    buildFetchOptions({
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
  );

  if (!response.ok) {
    throw new TranslationError(`Google Translate (keyless) failed (${response.status}).`);
  }

  const payload = await response.json().catch(() => null);
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
    throw new TranslationError('Unexpected response format from translation service.');
  }

  const translatedText = payload[0]
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
    .join('');

  if (!translatedText) {
    throw new TranslationError('No translation returned by translation service.');
  }

  const detected = typeof payload[2] === 'string' ? payload[2] : sourceLang;
  return {
    translatedText,
    detectedSourceLang: detected,
    provider: 'google-free',
    providerLabel: 'Google Translate',
  };
}

/**
 * Split text into chunks up to maxChars without breaking words when possible.
 */
function splitTextIntoChunks(text, maxChars = 450) {
  if (text.length <= maxChars) return [text];

  const chunks = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf('\n', maxChars);
    if (splitAt <= 0) splitAt = remaining.lastIndexOf('. ', maxChars);
    if (splitAt <= 0) splitAt = remaining.lastIndexOf(' ', maxChars);
    if (splitAt <= 0) splitAt = maxChars;
    else splitAt += 1;

    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt);
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

/**
 * Translate a single chunk via keyless MyMemory Translation API.
 */
async function translateChunkWithMyMemory({ text, sourceLang, targetLang, fetchImpl }) {
  const effectiveSource = !sourceLang || sourceLang === 'auto' ? 'autodetect' : sourceLang;
  const params = new URLSearchParams({
    q: text,
    langpair: `${effectiveSource}|${targetLang}`,
  });

  const url = `https://api.mymemory.translated.net/get?${params.toString()}`;
  const response = await fetchImpl(
    url,
    buildFetchOptions({
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
  );

  const payload = await response.json().catch(() => ({}));
  const statusNum = Number(payload?.responseStatus || response.status);
  const details = String(payload?.responseDetails || '');

  if (
    effectiveSource === 'autodetect' &&
    statusNum === 403 &&
    details.toUpperCase().includes('TWO DISTINCT LANGUAGES')
  ) {
    return {
      translatedText: text,
      detectedSourceLang: targetLang,
    };
  }

  if (!response.ok || statusNum >= 400) {
    throw new TranslationError('MyMemory translation service is temporarily unavailable.');
  }

  const translatedText = payload?.responseData?.translatedText;
  if (typeof translatedText !== 'string' || !translatedText) {
    throw new TranslationError('Unexpected response format from translation service.');
  }

  return {
    translatedText,
    detectedSourceLang: payload?.responseData?.detectedLanguage || sourceLang,
  };
}

/**
 * Translate text via keyless MyMemory Translation API.
 */
async function translateWithMyMemory({ text, sourceLang, targetLang, fetchImpl }) {
  const chunks = splitTextIntoChunks(text, 450);
  const results = [];
  let detectedSourceLang = sourceLang;

  for (const chunk of chunks) {
    if (!chunk.trim()) {
      results.push(chunk);
      continue;
    }
    const res = await translateChunkWithMyMemory({
      text: chunk,
      sourceLang,
      targetLang,
      fetchImpl,
    });
    results.push(res.translatedText);
    if (res.detectedSourceLang && res.detectedSourceLang !== 'auto') {
      detectedSourceLang = res.detectedSourceLang;
    }
  }

  return {
    translatedText: results.join(''),
    detectedSourceLang,
    provider: 'mymemory',
    providerLabel: 'MyMemory Translation',
  };
}

/**
 * Validate input, resolve server-side provider credentials, and return translation result.
 * Client-supplied API credentials are never accepted.
 */
async function translateText(
  { text, sourceLang = 'auto', targetLang, provider = 'auto' },
  { fetchImpl = globalThis.fetch, env = process.env } = {}
) {
  if (typeof text !== 'string') {
    throw new TranslationError('Please enter text to translate.', 400);
  }

  const cleanText = sanitizeInputText(text);
  if (!cleanText.trim()) {
    throw new TranslationError('Please enter text to translate.', 400);
  }
  if (cleanText.length > MAX_TEXT_LENGTH) {
    throw new TranslationError(`Text exceeds the ${MAX_TEXT_LENGTH}-character limit.`, 400);
  }

  const normalizedSource =
    typeof sourceLang === 'string' && sourceLang.trim() ? sourceLang.trim() : 'auto';
  const normalizedTarget = typeof targetLang === 'string' ? targetLang.trim() : '';

  if (normalizedSource !== 'auto' && !ALLOWED_LANG_CODES.has(normalizedSource)) {
    throw new TranslationError('Unsupported source language.', 400);
  }
  if (!ALLOWED_LANG_CODES.has(normalizedTarget)) {
    throw new TranslationError('Please select a valid target language.', 400);
  }

  const normalizedProvider =
    typeof provider === 'string' && provider.trim() ? provider.trim() : 'auto';
  if (!ALLOWED_PROVIDERS.has(normalizedProvider)) {
    throw new TranslationError('Unsupported translation provider.', 400);
  }

  if (normalizedSource !== 'auto' && normalizedSource === normalizedTarget) {
    return {
      translatedText: cleanText,
      detectedSourceLang: normalizedSource,
      provider: 'passthrough',
      providerLabel: 'Same Language',
    };
  }

  const googleKey = env.GOOGLE_TRANSLATE_API_KEY || '';
  const microsoftKey = env.MICROSOFT_TRANSLATOR_KEY || '';
  const microsoftRegion = env.MICROSOFT_TRANSLATOR_REGION || '';

  if (normalizedProvider === 'google-official') {
    return translateWithGoogleOfficial({
      text: cleanText,
      sourceLang: normalizedSource,
      targetLang: normalizedTarget,
      apiKey: googleKey,
      fetchImpl,
    });
  }

  if (normalizedProvider === 'microsoft') {
    return translateWithMicrosoft({
      text: cleanText,
      sourceLang: normalizedSource,
      targetLang: normalizedTarget,
      apiKey: microsoftKey,
      region: microsoftRegion,
      fetchImpl,
    });
  }

  if (normalizedProvider === 'google-free') {
    return translateWithGoogleFree({
      text: cleanText,
      sourceLang: normalizedSource,
      targetLang: normalizedTarget,
      fetchImpl,
    });
  }

  if (normalizedProvider === 'mymemory') {
    return translateWithMyMemory({
      text: cleanText,
      sourceLang: normalizedSource,
      targetLang: normalizedTarget,
      fetchImpl,
    });
  }

  if (googleKey) {
    return translateWithGoogleOfficial({
      text: cleanText,
      sourceLang: normalizedSource,
      targetLang: normalizedTarget,
      apiKey: googleKey,
      fetchImpl,
    });
  }

  if (microsoftKey) {
    return translateWithMicrosoft({
      text: cleanText,
      sourceLang: normalizedSource,
      targetLang: normalizedTarget,
      apiKey: microsoftKey,
      region: microsoftRegion,
      fetchImpl,
    });
  }

  if (env.VERCEL) {
    try {
      return await translateWithMyMemory({
        text: cleanText,
        sourceLang: normalizedSource,
        targetLang: normalizedTarget,
        fetchImpl,
      });
    } catch {
      return translateWithGoogleFree({
        text: cleanText,
        sourceLang: normalizedSource,
        targetLang: normalizedTarget,
        fetchImpl,
      });
    }
  }

  try {
    return await translateWithGoogleFree({
      text: cleanText,
      sourceLang: normalizedSource,
      targetLang: normalizedTarget,
      fetchImpl,
    });
  } catch {
    return translateWithMyMemory({
      text: cleanText,
      sourceLang: normalizedSource,
      targetLang: normalizedTarget,
      fetchImpl,
    });
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    ...extraHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      reject(new TranslationError('Content-Type must be application/json.', 415));
      return;
    }

    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new TranslationError('Request body too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = raw ? JSON.parse(raw) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new TranslationError('JSON body must be an object.', 400));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new TranslationError('Invalid JSON request body.', 400));
      }
    });

    req.on('error', () => reject(new TranslationError('Failed to read request body.', 400)));
  });
}

function serveStaticFile(reqPath, res) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(reqPath);
  } catch {
    sendJson(res, 400, { error: 'Bad request path' });
    return;
  }

  if (decodedPath.includes('..') || decodedPath.includes('\0')) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  const safePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, safePath);

  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': data.length,
    });
    res.end(data);
  });
}

/**
 * Create the HTTP server for static assets and hardened translation API endpoints.
 */
function createServer({
  fetchImpl = globalThis.fetch,
  env = process.env,
  rateLimitMax = RATE_LIMIT_MAX_REQUESTS,
} = {}) {
  const checkRateLimit = createRateLimiter({ maxRequests: rateLimitMax });

  const server = http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = requestUrl.pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/languages') {
      sendJson(res, 200, { languages: LANGUAGES });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/translate') {
      const limit = checkRateLimit(getClientIp(req));
      if (!limit.allowed) {
        sendJson(
          res,
          429,
          { error: 'Too many translation requests. Please wait a moment and try again.' },
          { 'Retry-After': String(limit.retryAfterSeconds) }
        );
        return;
      }

      try {
        const body = await readJsonBody(req);
        const result = await translateText(body, { fetchImpl, env });
        sendJson(res, 200, result);
      } catch (err) {
        const statusCode = err instanceof TranslationError ? err.statusCode : 500;
        const safeMessage =
          err instanceof TranslationError
            ? redactSecrets(err.message, env)
            : 'Translation service temporarily unavailable.';
        sendJson(res, statusCode, { error: safeMessage });
      }
      return;
    }

    if (req.method === 'GET') {
      serveStaticFile(pathname, res);
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  return server;
}

if (require.main === module) {
  loadDotEnv();
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`Language Translation Tool running at http://${host}:${port}`);
  });
}

module.exports = {
  ALLOWED_LANG_CODES,
  ALLOWED_PROVIDERS,
  LANGUAGES,
  MAX_BODY_BYTES,
  MAX_TEXT_LENGTH,
  SECURITY_HEADERS,
  TranslationError,
  createRateLimiter,
  createServer,
  loadDotEnv,
  redactSecrets,
  translateText,
};
