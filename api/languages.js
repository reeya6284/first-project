const { LANGUAGES, SECURITY_HEADERS } = require('../server');

module.exports = (req, res) => {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(key, value);
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.status(200).json({ languages: LANGUAGES });
};
