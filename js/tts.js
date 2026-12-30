// Native browser Web Speech API German TTS helper (0 external APIs)

let voicesCache = [];

function loadVoices() {
  if (!('speechSynthesis' in window)) return [];
  voicesCache = window.speechSynthesis.getVoices() || [];
  return voicesCache;
}

if ('speechSynthesis' in window) {
  loadVoices();
  window.speechSynthesis.onvoiceschanged = loadVoices;
}

export function isTtsAvailable() {
  return 'speechSynthesis' in window;
}

export function stopSpeaking() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

function pickGermanVoice() {
  const voices = voicesCache.length ? voicesCache : loadVoices();
  // Prefer high-quality de-DE voices
  return (
    voices.find(v => /de[-_]DE/i.test(v.lang) && /natural|google|anna|helena|katja|conrad/i.test(v.name)) ||
    voices.find(v => /de[-_]DE/i.test(v.lang)) ||
    voices.find(v => /^de/i.test(v.lang)) ||
    null
  );
}

/**
 * Clean German text for natural speech:
 * - Strip plural annotations like ", -en" / ", -¨e" on flashcards
 * - Strip speaker prefixes like "Frau Bauer: " if requested
 */
export function cleanForSpeech(text = '', { stripSpeaker = false } = {}) {
  let t = String(text)
    .replace(/,\s*[-–—¨äöüa-zA-Z]+(?=\s*\/|\s*$)/g, '')
    .replace(/\((?:pl\.|sg\.|Akk\.|Dat\.|Nom\.|Gen\.|m\.|f\.|n\.)[^)]*\)/gi, '')
    .replace(/\[[^\]]+\]/g, '')
    .trim();
  if (stripSpeaker) {
    t = t
      .split('\n')
      .map(line => line.replace(/^[A-ZÄÖÜ][a-zäöüßA-ZÄÖÜ\s.-]{1,24}:\s*/, ''))
      .join('. ');
  }
  return t;
}

export function speakGerman(text, { rate = 0.94, stripSpeaker = false, onEnd, onError } = {}) {
  if (!isTtsAvailable()) {
    if (onError) onError('Tu navegador no soporta lectura en voz alta.');
    return false;
  }
  stopSpeaking();
  const clean = cleanForSpeech(text, { stripSpeaker });
  if (!clean) return false;

  // Split long scripts into sentences so mobile Chrome/Safari don't cut off after ~15s
  const chunks = clean.length > 220
    ? clean.match(/[^.!?\n]+[.!?\n]*/g)?.map(s => s.trim()).filter(Boolean) || [clean]
    : [clean];

  const voice = pickGermanVoice();
  let idx = 0;

  function speakNext() {
    if (idx >= chunks.length) {
      if (onEnd) onEnd();
      return;
    }
    const u = new SpeechSynthesisUtterance(chunks[idx]);
    u.lang = voice?.lang || 'de-DE';
    if (voice) u.voice = voice;
    u.rate = rate;
    u.pitch = 1;
    u.onend = () => {
      idx++;
      speakNext();
    };
    u.onerror = () => {
      if (onEnd) onEnd();
    };
    window.speechSynthesis.speak(u);
  }

  speakNext();
  return true;
}
