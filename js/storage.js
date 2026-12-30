// Persistent state & Spaced Repetition (D+1, D+3, D+7, D+14, D+30, D+90)
const STORAGE_KEY = 'deutsch_studio_progress_v1';
export const SRS_INTERVALS = [1, 3, 7, 14, 30, 90];

export function todayStr(offsetDays = 0) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function defaultState() {
  return {
    version: 1,
    completedUnits: {},       // { "[A1-i01]": "2026-12-30" }
    inProgressUnits: {},      // { "[A1-i02]": "2026-12-30" }
    completedExercises: {},   // { "gram-a1-ej-01": "2026-12-30" }
    writingDrafts: {},        // { "red-t-01": { text: "", checked: [] } }
    srs: {},                  // { "fc-0001": { step: 0..5, nextDue: "YYYY-MM-DD", reviews: 1 } }
    streak: { current: 0, lastDate: null, days: [] },
    settings: {
      theme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      hideCompletedRuta: false,
      hideCompletedEx: false,
    },
  };
}

let state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    return {
      ...defaultState(),
      ...parsed,
      streak: { ...defaultState().streak, ...(parsed.streak || {}) },
      settings: { ...defaultState().settings, ...(parsed.settings || {}) },
    };
  } catch {
    return defaultState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function recordStudyDay() {
  const today = todayStr();
  if (state.streak.lastDate === today) return;
  const yesterday = todayStr(-1);
  if (state.streak.lastDate === yesterday) {
    state.streak.current += 1;
  } else {
    state.streak.current = 1;
  }
  state.streak.lastDate = today;
  if (!state.streak.days.includes(today)) {
    state.streak.days.push(today);
    if (state.streak.days.length > 365) state.streak.days.shift();
  }
}

export function getState() {
  return state;
}

export function toggleUnitCompleted(tag) {
  if (state.completedUnits[tag]) {
    delete state.completedUnits[tag];
  } else {
    state.completedUnits[tag] = todayStr();
    delete state.inProgressUnits[tag];
    recordStudyDay();
  }
  saveState();
  return Boolean(state.completedUnits[tag]);
}

export function markUnitVisited(tag) {
  if (!tag || state.completedUnits[tag]) return;
  state.inProgressUnits[tag] = todayStr();
  saveState();
}

export function toggleExerciseCompleted(exId) {
  if (state.completedExercises[exId]) {
    delete state.completedExercises[exId];
  } else {
    state.completedExercises[exId] = todayStr();
    recordStudyDay();
  }
  saveState();
  return Boolean(state.completedExercises[exId]);
}

export function saveWritingDraft(taskId, text, checked) {
  state.writingDrafts[taskId] = { text, checked: checked || [] };
  saveState();
}

export function getWritingDraft(taskId) {
  return state.writingDrafts[taskId] || { text: '', checked: [] };
}

/**
 * Rate a flashcard:
 * - 'again': reset step to 0, due today (re-queued in session)
 * - 'hard': keep/reset step to 0, next due in +1 day
 * - 'good': advance step (D+1 -> D+3 -> D+7 -> D+14 -> D+30 -> D+90)
 * - 'easy': jump +2 steps (fast-track words you already know so you don't repeat them!)
 */
export function rateFlashcard(cardId, quality) {
  const prev = state.srs[cardId] || { step: -1, nextDue: todayStr(), reviews: 0 };
  let nextStep = prev.step;
  let offset = 0;

  if (quality === 'again') {
    nextStep = 0;
    offset = 0;
  } else if (quality === 'hard') {
    nextStep = Math.max(0, prev.step);
    offset = 1;
  } else if (quality === 'good') {
    nextStep = Math.min(SRS_INTERVALS.length - 1, prev.step + 1);
    offset = SRS_INTERVALS[nextStep];
  } else if (quality === 'easy') {
    nextStep = Math.min(SRS_INTERVALS.length - 1, Math.max(2, prev.step + 2));
    offset = SRS_INTERVALS[nextStep];
  }

  state.srs[cardId] = {
    step: nextStep,
    nextDue: todayStr(offset),
    reviews: prev.reviews + 1,
    lastRated: todayStr(),
  };
  recordStudyDay();
  saveState();
  return state.srs[cardId];
}

export function isCardDue(cardId) {
  const rec = state.srs[cardId];
  if (!rec) return false; // unseen cards are "new", not overdue
  return rec.nextDue <= todayStr();
}

export function isCardMastered(cardId) {
  const rec = state.srs[cardId];
  return Boolean(rec && rec.step >= 3); // D+14 or higher
}

export function getDueCount(flashcards) {
  const today = todayStr();
  let due = 0;
  for (const fc of flashcards) {
    const rec = state.srs[fc.id];
    if (rec && rec.nextDue <= today) due++;
  }
  return due;
}

export function updateSetting(key, val) {
  state.settings[key] = val;
  saveState();
}

export function exportProgressJson() {
  return JSON.stringify(state, null, 2);
}

export function importProgressJson(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !parsed.completedUnits) {
    throw new Error('Archivo de respaldo inválido.');
  }
  state = {
    ...defaultState(),
    ...parsed,
    streak: { ...defaultState().streak, ...(parsed.streak || {}) },
    settings: { ...defaultState().settings, ...(parsed.settings || {}) },
  };
  saveState();
  return state;
}

export function resetAllProgress() {
  const theme = state.settings.theme;
  state = defaultState();
  state.settings.theme = theme;
  saveState();
}
