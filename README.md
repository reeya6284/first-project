# LinguaBridge — Language Translation Tool

A clean, zero-dependency Node.js web application for translating text between 25+ languages, supporting official **Google Cloud Translation API**, **Microsoft Translator API**, and keyless fallback (**Google Translate GTX** & **MyMemory**), along with **Copy to Clipboard**, **Text-to-Speech (TTS)**, and **Recent Translations History**.

## Features

- **Source & Target Language Selection**: 25 languages with `Auto-detect` source support and a one-click **Swap** button.
- **Multi-Provider Translation Backend**:
  - **Auto (Best Available)**: Automatically uses configured official Google or Microsoft keys, or falls back to keyless translation out of the box.
  - **Google Cloud Translation API v2** (`GOOGLE_TRANSLATE_API_KEY` or entered in UI session settings).
  - **Microsoft Translator Text API v3** (`MICROSOFT_TRANSLATOR_KEY` + `MICROSOFT_TRANSLATOR_REGION`).
  - **Google Translate (Keyless)** & **MyMemory API**.
- **Usability Enhancements**:
  - **Copy** button with instant visual confirmation.
  - **Text-to-Speech (Listen)** for both source and translated text via the browser Web Speech API.
  - **Auto-translate** toggle while typing + `Ctrl+Enter` shortcut.
  - **Recent Translations** saved in `localStorage` for quick recall.

## Getting Started

1. Start the server (Node.js 18+ required, zero external npm packages needed):

   ```bash
   npm start
   ```

2. Open `http://127.0.0.1:3000` in your browser.

3. *(Optional)* To use official Google Cloud Translate or Microsoft Translator APIs via environment variables, copy `.env.example` to `.env` and fill in your credentials, or enter them temporarily in the UI **API Keys** panel.

## Running Tests

```bash
npm test
```
