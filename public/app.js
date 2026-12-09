const HISTORY_KEY = 'linguabridge_history_v1';
const MAX_HISTORY_ITEMS = 10;
const AUTO_TRANSLATE_DELAY_MS = 500;

const FALLBACK_LANGUAGES = [
  { code: 'en', name: 'English', speechLang: 'en-US' },
  { code: 'es', name: 'Spanish', speechLang: 'es-ES' },
  { code: 'fr', name: 'French', speechLang: 'fr-FR' },
  { code: 'de', name: 'German', speechLang: 'de-DE' },
  { code: 'hi', name: 'Hindi', speechLang: 'hi-IN' },
  { code: 'zh-CN', name: 'Chinese (Simplified)', speechLang: 'zh-CN' },
  { code: 'ja', name: 'Japanese', speechLang: 'ja-JP' },
  { code: 'ko', name: 'Korean', speechLang: 'ko-KR' },
  { code: 'ar', name: 'Arabic', speechLang: 'ar-SA' },
  { code: 'pt', name: 'Portuguese', speechLang: 'pt-BR' },
  { code: 'ru', name: 'Russian', speechLang: 'ru-RU' },
  { code: 'it', name: 'Italian', speechLang: 'it-IT' },
];

const els = {
  errorBanner: document.getElementById('errorBanner'),
  errorMessage: document.getElementById('errorMessage'),
  dismissErrorBtn: document.getElementById('dismissErrorBtn'),
  sourceLang: document.getElementById('sourceLang'),
  targetLang: document.getElementById('targetLang'),
  swapLangsBtn: document.getElementById('swapLangsBtn'),
  sourceText: document.getElementById('sourceText'),
  targetOutput: document.getElementById('targetOutput'),
  loadingIndicator: document.getElementById('loadingIndicator'),
  detectedBadge: document.getElementById('detectedBadge'),
  providerBadge: document.getElementById('providerBadge'),
  charCount: document.getElementById('charCount'),
  micBtn: document.getElementById('micBtn'),
  micBtnLabel: document.getElementById('micBtnLabel'),
  speakSourceBtn: document.getElementById('speakSourceBtn'),
  speakTargetBtn: document.getElementById('speakTargetBtn'),
  clearSourceBtn: document.getElementById('clearSourceBtn'),
  copyBtn: document.getElementById('copyBtn'),
  copyBtnLabel: document.getElementById('copyBtnLabel'),
  ttsHint: document.getElementById('ttsHint'),
  autoTranslateToggle: document.getElementById('autoTranslateToggle'),
  translateBtn: document.getElementById('translateBtn'),
  historyList: document.getElementById('historyList'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
};

const state = {
  languages: [...FALLBACK_LANGUAGES],
  translatedText: '',
  detectedSourceLang: '',
  debounceTimer: null,
  activeRequestId: 0,
  speakingSide: null,
  copyResetTimer: null,
  recognition: null,
  isRecording: false,
};

function getLanguageName(code) {
  if (code === 'auto') return 'Auto-detect';
  const match = state.languages.find((lang) => lang.code === code);
  return match ? match.name : code;
}

function getSpeechLocale(code) {
  const match = state.languages.find((lang) => lang.code === code);
  if (match?.speechLang) return match.speechLang;
  if (!code || code === 'auto') return navigator.language || 'en-US';
  return code;
}

function isAllowedLanguage(code, { allowAuto = false } = {}) {
  if (allowAuto && code === 'auto') return true;
  return state.languages.some((lang) => lang.code === code);
}

function populateLanguageSelects(languages) {
  state.languages = languages;

  const previousSource = els.sourceLang.value || 'auto';
  const previousTarget = els.targetLang.value || 'es';

  els.sourceLang.innerHTML = '';
  const autoOpt = document.createElement('option');
  autoOpt.value = 'auto';
  autoOpt.textContent = 'Auto-detect Language';
  els.sourceLang.appendChild(autoOpt);

  els.targetLang.innerHTML = '';

  for (const lang of languages) {
    const srcOpt = document.createElement('option');
    srcOpt.value = lang.code;
    srcOpt.textContent = `${lang.name} (${lang.code})`;
    els.sourceLang.appendChild(srcOpt);

    const tgtOpt = document.createElement('option');
    tgtOpt.value = lang.code;
    tgtOpt.textContent = `${lang.name} (${lang.code})`;
    els.targetLang.appendChild(tgtOpt);
  }

  els.sourceLang.value = isAllowedLanguage(previousSource, { allowAuto: true })
    ? previousSource
    : 'auto';
  els.targetLang.value = isAllowedLanguage(previousTarget)
    ? previousTarget
    : languages[0]?.code || 'es';

  updateSwapState();
}

function updateSwapState() {
  els.swapLangsBtn.disabled = els.sourceLang.value === 'auto';
  els.swapLangsBtn.title =
    els.sourceLang.value === 'auto'
      ? 'Select an explicit source language to swap'
      : 'Swap source and target languages';
}

function showError(message) {
  els.errorMessage.textContent = message;
  els.errorBanner.classList.remove('hidden');
}

function hideError() {
  els.errorBanner.classList.add('hidden');
  els.errorMessage.textContent = '';
}

function updateCharCount() {
  const len = els.sourceText.value.length;
  els.charCount.textContent = `${len} / 5000`;
}

function setOutput(text, { detectedSourceLang = '', providerLabel = '' } = {}) {
  state.translatedText = text;
  state.detectedSourceLang = detectedSourceLang;

  if (text) {
    els.targetOutput.textContent = text;
    els.targetOutput.classList.remove('placeholder');
    els.copyBtn.disabled = false;
    els.speakTargetBtn.disabled = !('speechSynthesis' in window);
  } else {
    els.targetOutput.textContent = 'Translation will appear here...';
    els.targetOutput.classList.add('placeholder');
    els.copyBtn.disabled = true;
    els.speakTargetBtn.disabled = true;
  }

  if (detectedSourceLang && els.sourceLang.value === 'auto') {
    els.detectedBadge.textContent = `Detected: ${getLanguageName(detectedSourceLang)}`;
    els.detectedBadge.classList.remove('hidden');
  } else {
    els.detectedBadge.classList.add('hidden');
  }

  if (providerLabel) {
    els.providerBadge.textContent = providerLabel;
    els.providerBadge.classList.remove('hidden');
  } else {
    els.providerBadge.classList.add('hidden');
  }
}

function setLoading(isLoading) {
  els.loadingIndicator.classList.toggle('hidden', !isLoading);
  els.translateBtn.disabled = isLoading;
}

function isValidHistoryEntry(item) {
  return (
    item &&
    typeof item === 'object' &&
    typeof item.sourceText === 'string' &&
    typeof item.translatedText === 'string' &&
    item.sourceText.length <= 5000 &&
    item.translatedText.length <= 10000 &&
    isAllowedLanguage(item.sourceLang, { allowAuto: true }) &&
    isAllowedLanguage(item.targetLang)
  );
}

function getHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidHistoryEntry);
  } catch {
    return [];
  }
}

function saveToHistory(entry) {
  const history = getHistory().filter(
    (item) =>
      !(
        item.sourceText === entry.sourceText &&
        item.sourceLang === entry.sourceLang &&
        item.targetLang === entry.targetLang
      )
  );
  history.unshift(entry);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, MAX_HISTORY_ITEMS)));
  renderHistory();
}

function renderHistory() {
  const history = getHistory();
  els.historyList.innerHTML = '';

  if (history.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = 'No translations yet. Your recent translations will appear here.';
    els.historyList.appendChild(empty);
    return;
  }

  for (const item of history) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'history-item';

    const meta = document.createElement('div');
    meta.className = 'history-meta';
    const langPair = document.createElement('span');
    langPair.textContent = `${getLanguageName(item.sourceLang)} → ${getLanguageName(item.targetLang)}`;
    const provider = document.createElement('span');
    provider.textContent = typeof item.providerLabel === 'string' ? item.providerLabel : '';
    meta.append(langPair, provider);

    const texts = document.createElement('div');
    texts.className = 'history-texts';
    const srcSpan = document.createElement('span');
    srcSpan.textContent = item.sourceText;
    const tgtSpan = document.createElement('span');
    tgtSpan.textContent = item.translatedText;
    texts.append(srcSpan, tgtSpan);

    btn.append(meta, texts);
    btn.addEventListener('click', () => {
      els.sourceLang.value = item.sourceLang;
      els.targetLang.value = item.targetLang;
      els.sourceText.value = item.sourceText;
      updateSwapState();
      updateCharCount();
      setOutput(item.translatedText, {
        detectedSourceLang:
          typeof item.detectedSourceLang === 'string' ? item.detectedSourceLang : '',
        providerLabel: typeof item.providerLabel === 'string' ? item.providerLabel : '',
      });
    });

    els.historyList.appendChild(btn);
  }
}

async function performTranslation({ recordHistory = true } = {}) {
  const text = els.sourceText.value;
  if (!text.trim()) {
    hideError();
    setOutput('');
    return;
  }

  const requestId = ++state.activeRequestId;
  hideError();
  setLoading(true);

  try {
    const response = await fetch('/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        sourceLang: els.sourceLang.value,
        targetLang: els.targetLang.value,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (requestId !== state.activeRequestId) return;

    if (!response.ok) {
      showError(data.error || 'Unable to translate text right now.');
      return;
    }

    setOutput(data.translatedText, {
      detectedSourceLang: data.detectedSourceLang,
      providerLabel: data.providerLabel,
    });

    if (recordHistory) {
      saveToHistory({
        sourceText: text,
        translatedText: data.translatedText,
        sourceLang: els.sourceLang.value,
        targetLang: els.targetLang.value,
        detectedSourceLang: data.detectedSourceLang,
        providerLabel: data.providerLabel,
      });
    }
  } catch {
    if (requestId === state.activeRequestId) {
      showError('Network error: please ensure you have internet access and try again.');
    }
  } finally {
    if (requestId === state.activeRequestId) {
      setLoading(false);
    }
  }
}

function scheduleAutoTranslate() {
  clearTimeout(state.debounceTimer);
  if (!els.autoTranslateToggle.checked) return;

  if (!els.sourceText.value.trim()) {
    setOutput('');
    hideError();
    return;
  }

  state.debounceTimer = setTimeout(() => {
    performTranslation({ recordHistory: false });
  }, AUTO_TRANSLATE_DELAY_MS);
}

async function copyTranslation() {
  if (!state.translatedText) return;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(state.translatedText);
    } else {
      const helper = document.createElement('textarea');
      helper.value = state.translatedText;
      helper.setAttribute('readonly', '');
      helper.style.position = 'absolute';
      helper.style.left = '-9999px';
      document.body.appendChild(helper);
      helper.select();
      document.execCommand('copy');
      document.body.removeChild(helper);
    }

    clearTimeout(state.copyResetTimer);
    els.copyBtn.classList.add('copied');
    els.copyBtnLabel.textContent = 'Copied!';
    state.copyResetTimer = setTimeout(() => {
      els.copyBtn.classList.remove('copied');
      els.copyBtnLabel.textContent = 'Copy';
    }, 1800);
  } catch {
    showError('Could not copy text to clipboard.');
  }
}

function stopSpeech() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  state.speakingSide = null;
  els.speakSourceBtn.classList.remove('active');
  els.speakTargetBtn.classList.remove('active');
}

function getSpeechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function setRecordingUI(isRecording) {
  state.isRecording = isRecording;
  els.micBtn.classList.toggle('recording', isRecording);
  els.micBtnLabel.textContent = isRecording ? 'Stop' : 'Speak';
  els.micBtn.title = isRecording ? 'Stop voice input' : 'Speak to enter text';
}

function stopVoiceInput() {
  if (state.recognition && state.isRecording) {
    try {
      state.recognition.stop();
    } catch {
      setRecordingUI(false);
    }
  } else {
    setRecordingUI(false);
  }
}

function toggleVoiceInput() {
  const SpeechRecognition = getSpeechRecognitionCtor();
  if (!SpeechRecognition) {
    showError('Speech-to-text is not supported in this browser. Try Chrome or Edge.');
    return;
  }

  if (state.isRecording) {
    stopVoiceInput();
    return;
  }

  stopSpeech();
  hideError();

  const recognition = new SpeechRecognition();
  recognition.lang = getSpeechLocale(els.sourceLang.value);
  recognition.interimResults = true;
  recognition.continuous = true;

  const existing = els.sourceText.value;
  const baseText = existing && !/\s$/.test(existing) ? `${existing} ` : existing;
  let capturedSpeech = false;

  recognition.onstart = () => {
    setRecordingUI(true);
  };

  recognition.onresult = (event) => {
    let finalPart = '';
    let interimPart = '';

    for (let i = 0; i < event.results.length; i += 1) {
      const result = event.results[i];
      const transcript = result[0]?.transcript || '';
      if (result.isFinal) {
        finalPart += transcript;
      } else {
        interimPart += transcript;
      }
    }

    const combined = (baseText + finalPart + interimPart).slice(0, 5000);
    els.sourceText.value = combined;
    updateCharCount();

    if (finalPart.trim()) {
      capturedSpeech = true;
      scheduleAutoTranslate();
    }
  };

  recognition.onerror = (event) => {
    const code = event?.error || '';
    if (code === 'aborted') return;
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      showError('Microphone access was denied. Please allow microphone permission and try again.');
    } else if (code === 'no-speech') {
      showError('No speech was detected. Please try speaking clearly.');
    } else if (code === 'audio-capture') {
      showError('No microphone was found on this device.');
    } else {
      showError('Voice input encountered an error. Please try again.');
    }
  };

  recognition.onend = () => {
    setRecordingUI(false);
    state.recognition = null;
    if (capturedSpeech && els.sourceText.value.trim()) {
      clearTimeout(state.debounceTimer);
      performTranslation({ recordHistory: true });
    }
  };

  state.recognition = recognition;
  try {
    recognition.start();
  } catch {
    setRecordingUI(false);
    state.recognition = null;
    showError('Could not start voice input. Please try again.');
  }
}

function speakText(side) {
  if (!('speechSynthesis' in window)) {
    showError('Text-to-speech is not supported in this browser.');
    return;
  }

  const text = side === 'source' ? els.sourceText.value.trim() : state.translatedText.trim();
  if (!text) return;

  if (state.speakingSide === side) {
    stopSpeech();
    return;
  }

  stopSpeech();

  const langCode =
    side === 'source'
      ? state.detectedSourceLang || els.sourceLang.value
      : els.targetLang.value;
  const locale = getSpeechLocale(langCode);

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = locale;

  const voices = window.speechSynthesis.getVoices();
  const baseLang = locale.split('-')[0].toLowerCase();
  const matchingVoice =
    voices.find((v) => v.lang.toLowerCase() === locale.toLowerCase()) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(baseLang));
  if (matchingVoice) {
    utterance.voice = matchingVoice;
  }

  state.speakingSide = side;
  const activeBtn = side === 'source' ? els.speakSourceBtn : els.speakTargetBtn;
  activeBtn.classList.add('active');

  utterance.onend = stopSpeech;
  utterance.onerror = stopSpeech;
  window.speechSynthesis.speak(utterance);
}

async function init() {
  populateLanguageSelects(FALLBACK_LANGUAGES);
  renderHistory();
  updateCharCount();

  if (!('speechSynthesis' in window)) {
    els.speakSourceBtn.disabled = true;
    els.speakTargetBtn.disabled = true;
    els.ttsHint.textContent = 'Text-to-speech unavailable in this browser';
  }

  if (!getSpeechRecognitionCtor()) {
    els.micBtn.disabled = true;
    els.micBtn.title = 'Speech-to-text unavailable in this browser';
  }

  try {
    const res = await fetch('/api/languages');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.languages) && data.languages.length > 0) {
        populateLanguageSelects(data.languages);
      }
    }
  } catch {
    // Keep fallback languages if server is temporarily unreachable
  }

  els.dismissErrorBtn.addEventListener('click', hideError);

  els.sourceText.addEventListener('input', () => {
    updateCharCount();
    scheduleAutoTranslate();
  });

  els.sourceText.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(state.debounceTimer);
      performTranslation({ recordHistory: true });
    }
  });

  els.sourceLang.addEventListener('change', () => {
    updateSwapState();
    if (els.sourceText.value.trim()) {
      performTranslation({ recordHistory: false });
    }
  });

  els.targetLang.addEventListener('change', () => {
    if (els.sourceText.value.trim()) {
      performTranslation({ recordHistory: false });
    }
  });

  els.swapLangsBtn.addEventListener('click', () => {
    if (els.sourceLang.value === 'auto') return;
    const prevSource = els.sourceLang.value;
    const prevTarget = els.targetLang.value;
    els.sourceLang.value = prevTarget;
    els.targetLang.value = prevSource;

    if (state.translatedText) {
      els.sourceText.value = state.translatedText;
      updateCharCount();
    }
    updateSwapState();
    performTranslation({ recordHistory: false });
  });

  els.clearSourceBtn.addEventListener('click', () => {
    clearTimeout(state.debounceTimer);
    stopVoiceInput();
    stopSpeech();
    els.sourceText.value = '';
    updateCharCount();
    setOutput('');
    hideError();
    els.sourceText.focus();
  });

  els.translateBtn.addEventListener('click', () => {
    clearTimeout(state.debounceTimer);
    performTranslation({ recordHistory: true });
  });

  els.micBtn.addEventListener('click', toggleVoiceInput);
  els.copyBtn.addEventListener('click', copyTranslation);
  els.speakSourceBtn.addEventListener('click', () => speakText('source'));
  els.speakTargetBtn.addEventListener('click', () => speakText('target'));

  document.querySelectorAll('.chip[data-sample]').forEach((chip) => {
    chip.addEventListener('click', () => {
      els.sourceText.value = chip.dataset.sample || '';
      updateCharCount();
      performTranslation({ recordHistory: true });
    });
  });

  els.clearHistoryBtn.addEventListener('click', () => {
    localStorage.removeItem(HISTORY_KEY);
    renderHistory();
  });
}

init();
