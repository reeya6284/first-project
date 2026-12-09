const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer, redactSecrets, translateText, TranslationError } = require('../server');

function mockJsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return body;
    },
  };
}

test('validates empty text, unsupported languages, and unsupported providers', async () => {
  await assert.rejects(
    () => translateText({ text: '   ', sourceLang: 'en', targetLang: 'es' }),
    (err) => err instanceof TranslationError && err.statusCode === 400
  );

  await assert.rejects(
    () => translateText({ text: 'Hello', sourceLang: 'en', targetLang: 'auto' }),
    (err) => err instanceof TranslationError && err.statusCode === 400
  );

  await assert.rejects(
    () => translateText({ text: 'Hello', sourceLang: 'en&evil=1', targetLang: 'es' }),
    (err) => err instanceof TranslationError && err.statusCode === 400
  );

  await assert.rejects(
    () => translateText({ text: 'Hello', sourceLang: 'en', targetLang: 'es|../admin' }),
    (err) => err instanceof TranslationError && err.statusCode === 400
  );

  await assert.rejects(
    () => translateText({ text: 'Hello', sourceLang: 'en', targetLang: 'es', provider: 'bad' }),
    (err) => err instanceof TranslationError && err.statusCode === 400
  );
});

test('ignores client-supplied credentials and only reads server env keys', async () => {
  await assert.rejects(
    () =>
      translateText(
        {
          text: 'Hello',
          sourceLang: 'en',
          targetLang: 'es',
          provider: 'google-official',
          credentials: { googleApiKey: 'attacker-supplied-key' },
        },
        { env: {} }
      ),
    (err) => err instanceof TranslationError && err.statusCode === 503
  );
});

test('returns passthrough when source and target languages match', async () => {
  const result = await translateText({
    text: 'Hello world',
    sourceLang: 'en',
    targetLang: 'en',
  });
  assert.equal(result.translatedText, 'Hello world');
  assert.equal(result.provider, 'passthrough');
});

test('translates via official Google Cloud Translate API v2 using header auth (not URL query)', async () => {
  let capturedUrl = '';
  let capturedHeaders = null;
  let capturedBody = null;

  const result = await translateText(
    {
      text: 'Good morning',
      sourceLang: 'auto',
      targetLang: 'fr',
      provider: 'google-official',
    },
    {
      env: { GOOGLE_TRANSLATE_API_KEY: 'server-secret-google-key' },
      fetchImpl: async (url, options) => {
        capturedUrl = url;
        capturedHeaders = options.headers;
        capturedBody = JSON.parse(options.body);
        return mockJsonResponse({
          data: {
            translations: [
              {
                translatedText: 'Bonjour',
                detectedSourceLanguage: 'en',
              },
            ],
          },
        });
      },
    }
  );

  assert.equal(capturedUrl, 'https://translation.googleapis.com/language/translate/v2');
  assert.equal(capturedHeaders['X-Goog-Api-Key'], 'server-secret-google-key');
  assert.deepEqual(capturedBody, { q: 'Good morning', target: 'fr', format: 'text' });
  assert.equal(result.translatedText, 'Bonjour');
  assert.equal(result.detectedSourceLang, 'en');
  assert.equal(result.provider, 'google-official');
});

test('translates via official Microsoft Translator API v3 using server env keys', async () => {
  let capturedUrl = '';
  let capturedHeaders = null;

  const result = await translateText(
    {
      text: 'Hello',
      sourceLang: 'en',
      targetLang: 'zh-CN',
      provider: 'microsoft',
    },
    {
      env: { MICROSOFT_TRANSLATOR_KEY: 'ms-server-key', MICROSOFT_TRANSLATOR_REGION: 'eastus' },
      fetchImpl: async (url, options) => {
        capturedUrl = url;
        capturedHeaders = options.headers;
        return mockJsonResponse([
          {
            translations: [{ text: '你好', to: 'zh-Hans' }],
          },
        ]);
      },
    }
  );

  assert.match(capturedUrl, /api\.cognitive\.microsofttranslator\.com\/translate/);
  assert.match(capturedUrl, /to=zh-Hans/);
  assert.match(capturedUrl, /from=en/);
  assert.equal(capturedHeaders['Ocp-Apim-Subscription-Key'], 'ms-server-key');
  assert.equal(capturedHeaders['Ocp-Apim-Subscription-Region'], 'eastus');
  assert.equal(result.translatedText, '你好');
  assert.equal(result.provider, 'microsoft');
});

test('redacts server secrets from error messages', () => {
  const redacted = redactSecrets('Request failed with key super-secret-key-123', {
    GOOGLE_TRANSLATE_API_KEY: 'super-secret-key-123',
  });
  assert.equal(redacted, 'Request failed with key [REDACTED]');
});

test('falls back to MyMemory with autodetect when keyless Google endpoint fails', async () => {
  let calls = 0;
  const result = await translateText(
    {
      text: 'Hello',
      sourceLang: 'auto',
      targetLang: 'de',
      provider: 'auto',
    },
    {
      env: {},
      fetchImpl: async (url) => {
        calls += 1;
        if (calls === 1) {
          return mockJsonResponse({}, { ok: false, status: 429 });
        }
        assert.match(url, /api\.mymemory\.translated\.net\/get/);
        assert.match(url, /langpair=autodetect%7Cde/);
        return mockJsonResponse({
          responseStatus: 200,
          responseData: { translatedText: 'Hallo', detectedLanguage: 'en' },
        });
      },
    }
  );

  assert.equal(calls, 2);
  assert.equal(result.translatedText, 'Hallo');
  assert.equal(result.detectedSourceLang, 'en');
  assert.equal(result.provider, 'mymemory');
});

test('handles MyMemory autodetect same-language 403 gracefully and prefers MyMemory on Vercel', async () => {
  const sameLang = await translateText(
    {
      text: 'Hello world',
      sourceLang: 'auto',
      targetLang: 'en',
      provider: 'auto',
    },
    {
      env: { VERCEL: '1' },
      fetchImpl: async (url) => {
        assert.match(url, /api\.mymemory\.translated\.net\/get/);
        return mockJsonResponse({
          responseStatus: '403',
          responseDetails: 'PLEASE SELECT TWO DISTINCT LANGUAGES',
          responseData: { translatedText: 'PLEASE SELECT TWO DISTINCT LANGUAGES' },
        });
      },
    }
  );

  assert.equal(sameLang.translatedText, 'Hello world');
  assert.equal(sameLang.detectedSourceLang, 'en');
  assert.equal(sameLang.provider, 'mymemory');
});

test('HTTP server enforces security headers, content-type, path protection, and rate limits', async () => {
  const server = createServer({
    env: {},
    rateLimitMax: 2,
    fetchImpl: async () =>
      mockJsonResponse([
        [['Hola', 'Hello', null, null, 10]],
        null,
        'en',
      ]),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(htmlRes.headers.get('permissions-policy') || '', /microphone=\(self\)/);
    assert.match(htmlRes.headers.get('content-security-policy') || '', /default-src 'self'/);
    const html = await htmlRes.text();
    assert.match(html, /id="micBtn"/);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true });

    const traversalRes = await fetch(`${baseUrl}/..%2fserver.js`);
    assert.equal(traversalRes.status, 403);

    const wrongTypeRes = await fetch(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'hello',
    });
    assert.equal(wrongTypeRes.status, 415);

    const okRes = await fetch(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello', sourceLang: 'auto', targetLang: 'es' }),
    });
    assert.equal(okRes.status, 200);
    const translated = await okRes.json();
    assert.equal(translated.translatedText, 'Hola');

    const limitedRes = await fetch(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello', sourceLang: 'auto', targetLang: 'es' }),
    });
    assert.equal(limitedRes.status, 429);
    assert.ok(limitedRes.headers.get('retry-after'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
