import {
  getState,
  toggleUnitCompleted,
  markUnitVisited,
  toggleExerciseCompleted,
  saveWritingDraft,
  getWritingDraft,
  rateFlashcard,
  getDueCount,
  isCardDue,
  isCardMastered,
  updateSetting,
  exportProgressJson,
  importProgressJson,
  resetAllProgress,
  todayStr,
  SRS_INTERVALS,
} from './storage.js';
import { renderMarkdown, renderInline, escapeHtml } from './markdown.js';
import { speakGerman, stopSpeaking } from './tts.js';
import { ico } from './icons.js';

// ============================================================================
// Lazy Data Cache & Navigation State
// ============================================================================
const cache = {
  index: null,
  guides: null,
  flashcards: null,
  exercises: null,
  prompts: null,
};

const ui = {
  tab: 'hoy', // hoy | categorias | flashcards | ejercicios | prompts
  navStack: [], // drill-down stack for Back button
  // Hoy
  hoyFilter: 'pending', // pending | all | A1 | A2 | done
  // Categorías / Reader
  catView: 'root', // root | guideList | unitReader
  catLevelFilter: 'A1',
  guideId: 'a1-01',
  sectionId: 'A1-i01',
  // Flashcards
  fcMode: 'smart', // smart | due | new | list
  fcBlock: 'all',
  fcTag: 'all',
  fcGender: 'all',
  fcQueue: [],
  fcIndex: 0,
  fcFlipped: false,
  fcShowFilters: false,
  fcSearch: '',
  // Ejercicios
  exSubTab: 'gramatica', // gramatica | redaccion | conversacion | listening
  gramModuleId: 'gram-a1',
  gramActiveId: null,
  gramRevealed: {},
  redSubMode: 'tareas', // tareas | talleres
  redActiveId: null,
  convSubMode: 'tarjetas', // tarjetas | roleplays
  listenSubMode: 'guiones', // guiones | dictados | recursos
  listenActiveId: null,
  // Prompts
  promptMode: 'all',
  promptTag: '[A1-i01]',
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

async function loadJson(name) {
  if (cache[name]) return cache[name];
  const res = await fetch(`./data/${name}.json`);
  if (!res.ok) throw new Error(`No se pudo cargar data/${name}.json`);
  cache[name] = await res.json();
  return cache[name];
}

function haptic(ms = 12) {
  try { navigator.vibrate?.(ms); } catch {}
}

let toastTimer = null;
function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

async function copyText(text, label = 'Copiado') {
  haptic(10);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  showToast(label);
}

function applyTheme() {
  const theme = getState().settings.theme;
  document.documentElement.setAttribute('data-theme', theme);
  const btn = $('#btnTheme');
  if (btn) btn.innerHTML = ico(theme === 'dark' ? 'sun' : 'moon', 20);
}

function hydrateStaticIcons() {
  $$('[data-ico]').forEach(el => {
    el.innerHTML = ico(el.dataset.ico, el.closest('.ios-tabbar') ? 22 : 20);
  });
}

function getNextUnit() {
  const st = getState();
  const units = cache.index?.units || [];
  return units.find(u => !st.completedUnits[u.tag]) || units[units.length - 1];
}

// ============================================================================
// Tactile Gesture Utilities: Hold-to-Confirm, Hold-to-Peek & Long-Press Menu
// ============================================================================
function attachHoldConfirm(btn, { duration = 800, onComplete }) {
  if (!btn) return;
  btn.style.setProperty('--hold-ms', `${duration}ms`);
  let timer = null;
  let completed = false;

  const start = (e) => {
    if (e.button && e.button !== 0) return;
    completed = false;
    btn.classList.add('holding');
    timer = setTimeout(() => {
      completed = true;
      btn.classList.remove('holding');
      haptic(22);
      onComplete?.();
    }, duration);
  };

  const cancel = () => {
    clearTimeout(timer);
    btn.classList.remove('holding');
    if (!completed) {
      // subtle hint if user tapped quickly instead of holding
    }
  };

  btn.addEventListener('pointerdown', start);
  btn.addEventListener('pointerup', (e) => {
    if (!completed) showToast('Mantén pulsado para confirmar');
    cancel(e);
  });
  btn.addEventListener('pointerleave', cancel);
  btn.addEventListener('pointercancel', cancel);
  btn.addEventListener('contextmenu', e => e.preventDefault());
}

function attachHoldPeek(btn, targetEl, { onTogglePin } = {}) {
  if (!btn || !targetEl) return;
  let holdTimer = null;
  let isPeeking = false;

  const start = () => {
    holdTimer = setTimeout(() => {
      isPeeking = true;
      haptic(10);
      targetEl.classList.remove('blurred');
    }, 120);
  };

  const end = () => {
    clearTimeout(holdTimer);
    if (isPeeking) {
      isPeeking = false;
      if (targetEl.dataset.pinned !== '1') {
        targetEl.classList.add('blurred');
      }
    } else if (onTogglePin) {
      onTogglePin();
    }
  };

  btn.addEventListener('pointerdown', start);
  btn.addEventListener('pointerup', end);
  btn.addEventListener('pointerleave', () => {
    clearTimeout(holdTimer);
    if (isPeeking && targetEl.dataset.pinned !== '1') {
      isPeeking = false;
      targetEl.classList.add('blurred');
    }
  });
  btn.addEventListener('pointercancel', () => {
    clearTimeout(holdTimer);
    if (isPeeking && targetEl.dataset.pinned !== '1') {
      isPeeking = false;
      targetEl.classList.add('blurred');
    }
  });
  btn.addEventListener('contextmenu', e => e.preventDefault());
}

function attachLongPress(el, onLongPress) {
  let timer = null;
  let startX = 0;
  let startY = 0;
  let fired = false;

  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button.ios-check')) return;
    fired = false;
    startX = e.clientX;
    startY = e.clientY;
    timer = setTimeout(() => {
      fired = true;
      haptic(18);
      onLongPress(e);
    }, 460);
  });
  el.addEventListener('pointermove', (e) => {
    if (!timer) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
      clearTimeout(timer);
      timer = null;
    }
  });
  const clear = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerup', clear);
  el.addEventListener('pointercancel', clear);
  el.addEventListener('click', (e) => {
    if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; }
  }, true);
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    onLongPress(e);
  });
}

function openContextMenu({ title, subtitle, tag, actions }) {
  const bd = $('#ctxBackdrop');
  const box = $('#ctxContainer');
  box.innerHTML = `
    <div class="ctx-preview">
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
        ${tag ? `<span class="ios-tag ${tag.startsWith('[A2') ? 'ios-tag-a2' : ''}">${escapeHtml(tag)}</span>` : ''}
      </div>
      <div style="font-weight:700;font-size:1.02rem;">${escapeHtml(title)}</div>
      ${subtitle ? `<div class="muted mt-8" style="font-size:0.82rem;">${escapeHtml(subtitle)}</div>` : ''}
    </div>
    <div class="ctx-menu">
      ${actions.map((a, idx) => `
        <button class="ctx-action ${a.destructive ? 'destructive' : ''}" data-ctx-idx="${idx}">
          <span>${escapeHtml(a.label)}</span>
          <span>${ico(a.icon || 'chevronRight', 18)}</span>
        </button>
      `).join('')}
    </div>
  `;
  bd.classList.remove('hidden');
  $$('[data-ctx-idx]', box).forEach(btn => {
    btn.addEventListener('click', () => {
      const act = actions[Number(btn.dataset.ctxIdx)];
      bd.classList.add('hidden');
      act?.onClick?.();
    });
  });
}

function openUnitContextMenu(u) {
  const st = getState();
  const isDone = Boolean(st.completedUnits[u.tag]);
  const gramCount = u.links?.grammarIds?.length || 0;
  openContextMenu({
    tag: u.tag,
    title: u.title,
    subtitle: u.summary,
    actions: [
      {
        label: 'Abrir guía de estudio',
        icon: 'book',
        onClick: () => openUnitReader(u.tag),
      },
      ...(u.flashcardCount > 0 ? [{
        label: `Practicar flashcards (${u.flashcardCount})`,
        icon: 'cards',
        onClick: () => switchTab('flashcards', { fcTag: u.tag, fcMode: 'all' }),
      }] : []),
      ...(gramCount > 0 ? [{
        label: `Ejercicios de gramática (${gramCount})`,
        icon: 'checklist',
        onClick: () => openLinkedGrammar(u.links.grammarIds[0]),
      }] : []),
      {
        label: 'Ir a Prompt IA con esta unidad',
        icon: 'waveform',
        onClick: () => switchTab('prompts', { promptTag: u.tag }),
      },
      {
        label: isDone ? 'Marcar como pendiente' : 'Marcar como dominada',
        icon: 'check',
        onClick: () => {
          const nowDone = toggleUnitCompleted(u.tag);
          haptic(14);
          showToast(nowDone ? `${u.tag} dominada` : `${u.tag} pendiente`);
          renderCurrentTab();
        },
      },
    ],
  });
}

// ============================================================================
// Navigation & Header Helpers
// ============================================================================
const TAB_TITLES = {
  hoy: 'Hoy',
  categorias: 'Categorías',
  flashcards: 'Tarjetas',
  ejercicios: 'Práctica',
  prompts: 'Voz e IA',
};

function updateNavbarChrome(compactTitle, { showBack = false, backLabel = 'Atrás', forceCompact = false } = {}) {
  const navbar = $('#iosNavbar');
  const backBtn = $('#btnBack');
  $('#navbarCompactTitle').textContent = compactTitle;
  $('#btnBackLabel').textContent = backLabel;
  backBtn.classList.toggle('hidden', !showBack);
  navbar.classList.toggle('force-title', forceCompact);
}

function updateBadges() {
  const st = getState();
  const units = cache.index?.units || [];
  const doneUnits = units.filter(u => st.completedUnits[u.tag]).length;
  const pct = units.length ? Math.round((doneUnits / units.length) * 100) : 0;
  const due = cache.flashcards ? getDueCount(cache.flashcards.flashcards) : 0;
  const dueStr = due > 0 ? (due > 99 ? '99+' : String(due)) : '';

  $('#sideDueBadge').textContent = dueStr;
  $('#mobileDueBadge').textContent = dueStr;

  const sf = $('#sideProgressCard');
  if (sf && cache.index) {
    sf.innerHTML = `
      <div class="row-between mb-8">
        <span style="font-size:0.82rem;font-weight:600;">Curso A1–A2</span>
        <span class="tnum" style="font-size:0.82rem;font-weight:700;color:var(--blue);">${pct}%</span>
      </div>
      <div class="ios-progress"><div class="ios-progress-fill green" style="width:${pct}%"></div></div>
      <div class="muted mt-8" style="font-size:0.75rem;">${doneUnits} de ${units.length} unidades · Racha ${st.streak.current}d</div>
    `;
  }
}

async function switchTab(tab, opts = {}) {
  stopSpeaking();
  ui.tab = tab;
  if (!opts.keepStack) ui.navStack = [];

  if (tab === 'categorias' && !opts.preserveCatView) {
    ui.catView = opts.catView || 'root';
  }
  if (opts.guideId) ui.guideId = opts.guideId;
  if (opts.sectionId) ui.sectionId = opts.sectionId;
  if (opts.fcTag !== undefined) {
    ui.fcTag = opts.fcTag;
    ui.fcMode = opts.fcMode || 'smart';
    ui.fcBlock = 'all';
    ui.fcGender = 'all';
    ui.fcQueue = [];
  }
  if (opts.exSubTab) ui.exSubTab = opts.exSubTab;
  if (opts.gramModuleId) ui.gramModuleId = opts.gramModuleId;
  if (opts.gramActiveId !== undefined) ui.gramActiveId = opts.gramActiveId;
  if (opts.redSubMode) ui.redSubMode = opts.redSubMode;
  if (opts.redActiveId !== undefined) ui.redActiveId = opts.redActiveId;
  if (opts.convSubMode) ui.convSubMode = opts.convSubMode;
  if (opts.listenSubMode) ui.listenSubMode = opts.listenSubMode;
  if (opts.listenActiveId !== undefined) ui.listenActiveId = opts.listenActiveId;
  if (opts.promptTag) ui.promptTag = opts.promptTag;

  $$('[data-tab]').forEach(el => el.classList.toggle('active', el.dataset.tab === tab));
  window.scrollTo({ top: 0, behavior: 'instant' });
  await renderCurrentTab();
}

async function openUnitReader(tag, fromLabel) {
  await loadJson('index');
  const u = cache.index.units.find(x => x.tag === tag);
  if (!u) return;
  markUnitVisited(u.tag);
  ui.navStack.push({
    tab: ui.tab,
    catView: ui.catView,
    label: fromLabel || TAB_TITLES[ui.tab],
  });
  ui.catView = 'unitReader';
  ui.guideId = u.guideId;
  ui.sectionId = u.sectionId;
  await switchTab('categorias', { keepStack: true, preserveCatView: true });
}

async function openLinkedGrammar(exId) {
  const exData = await loadJson('exercises');
  let modId = 'gram-a1';
  for (const m of exData.grammar) {
    if (m.exercises.some(e => e.id === exId)) {
      modId = m.id;
      break;
    }
  }
  ui.navStack.push({ tab: ui.tab, catView: ui.catView, label: TAB_TITLES[ui.tab] });
  await switchTab('ejercicios', { keepStack: true, exSubTab: 'gramatica', gramModuleId: modId, gramActiveId: exId });
}

async function goBack() {
  stopSpeaking();
  const prev = ui.navStack.pop();
  if (!prev) {
    if (ui.tab === 'categorias' && ui.catView !== 'root') {
      ui.catView = 'root';
      await renderCurrentTab();
    }
    return;
  }
  ui.tab = prev.tab;
  ui.catView = prev.catView || 'root';
  $$('[data-tab]').forEach(el => el.classList.toggle('active', el.dataset.tab === ui.tab));
  window.scrollTo({ top: 0, behavior: 'instant' });
  await renderCurrentTab();
}

async function renderCurrentTab() {
  const main = $('#appMain');
  try {
    if (ui.tab === 'hoy') await renderHoy(main);
    else if (ui.tab === 'categorias') await renderCategorias(main);
    else if (ui.tab === 'flashcards') await renderFlashcards(main);
    else if (ui.tab === 'ejercicios') await renderEjercicios(main);
    else if (ui.tab === 'prompts') await renderPrompts(main);
    updateBadges();
  } catch (err) {
    main.innerHTML = `<div class="ios-card"><strong>Error al cargar</strong><p class="muted">${escapeHtml(err.message)}</p></div>`;
  }
}

// ============================================================================
// TAB 1: HOY (Apple Editorial Focus + Activity Ring + Concatenation + Path)
// ============================================================================
function renderActivityRing(unitPct, exPct) {
  const r1 = 28;
  const c1 = 2 * Math.PI * r1;
  const off1 = c1 * (1 - unitPct / 100);
  const r2 = 20;
  const c2 = 2 * Math.PI * r2;
  const off2 = c2 * (1 - exPct / 100);
  return `
    <div class="ring-wrap" aria-label="Progreso ${unitPct}%">
      <svg class="ring-svg" viewBox="0 0 68 68">
        <circle class="ring-track" cx="34" cy="34" r="${r1}" />
        <circle class="ring-progress" cx="34" cy="34" r="${r1}" stroke-dasharray="${c1.toFixed(1)}" stroke-dashoffset="${off1.toFixed(1)}" />
        <circle class="ring-inner-track" cx="34" cy="34" r="${r2}" />
        <circle class="ring-inner-progress" cx="34" cy="34" r="${r2}" stroke-dasharray="${c2.toFixed(1)}" stroke-dashoffset="${off2.toFixed(1)}" />
      </svg>
      <div class="ring-pct">${unitPct}%</div>
    </div>
  `;
}

async function renderHoy(main) {
  await loadJson('index');
  if (!cache.flashcards) loadJson('flashcards').then(updateBadges).catch(() => {});

  const st = getState();
  const { blocks, units, stats } = cache.index;
  const next = getNextUnit();
  const doneUnits = units.filter(u => st.completedUnits[u.tag]).length;
  const unitPct = Math.round((doneUnits / units.length) * 100);
  const totalEx = stats.grammarExercises + stats.writingTasks + stats.writingWorkshops + stats.speakingCards + stats.listeningScripts + stats.dictations;
  const doneEx = Object.keys(st.completedExercises).length;
  const exPct = Math.round((doneEx / totalEx) * 100);
  const due = cache.flashcards ? getDueCount(cache.flashcards.flashcards) : 0;

  updateNavbarChrome('Hoy', { showBack: false });

  const nextLinks = next.links || {};
  const nextGramCount = nextLinks.grammarIds?.length || 0;
  const nextExCount = nextGramCount + (nextLinks.writingIds?.length || 0) + (nextLinks.speakingCardIds?.length || 0) + (nextLinks.listeningIds?.length || 0);

  let html = `
    <div class="large-title-wrap">
      <div>
        <h1 class="large-title">Hoy</h1>
        <p class="large-subtitle">Ruta ordenada A1 → A2 sin repeticiones</p>
      </div>
    </div>

    <section class="today-card">
      <div class="today-top">
        <div style="min-width:0;">
          <div class="today-eyebrow">Siguiente paso · Unidad ${next.order} de ${units.length}</div>
          <h2 class="today-title">${escapeHtml(next.title)}</h2>
          <p class="today-sub">${escapeHtml(next.tag)} · ${escapeHtml(next.summary)}</p>
        </div>
        ${renderActivityRing(unitPct, exPct)}
      </div>

      <!-- Flujo encadenado (Concatenación directa de la unidad) -->
      <div class="chain-strip" aria-label="Flujo encadenado de la unidad">
        <button class="chain-step is-current" id="chainGuide">
          <span class="chain-num">Paso 1</span>
          <span class="chain-lbl">Guía ${escapeHtml(next.level)}</span>
        </button>
        <span class="chain-arrow">${ico('chevronRight', 15)}</span>
        <button class="chain-step" id="chainFc">
          <span class="chain-num">Paso 2</span>
          <span class="chain-lbl">${next.flashcardCount || due} Tarjetas</span>
        </button>
        <span class="chain-arrow">${ico('chevronRight', 15)}</span>
        <button class="chain-step" id="chainEx">
          <span class="chain-num">Paso 3</span>
          <span class="chain-lbl">${nextExCount || 1} Prácticas</span>
        </button>
        <span class="chain-arrow">${ico('chevronRight', 15)}</span>
        <button class="chain-step" id="chainVoice">
          <span class="chain-num">Paso 4</span>
          <span class="chain-lbl">Voz / IA</span>
        </button>
      </div>

      <div class="btn-row mt-12">
        <button class="ios-btn ios-btn-primary" style="flex:1;" id="heroStudy">
          ${ico('book', 18)}<span>Estudiar ahora</span>
        </button>
        <button class="ios-btn ios-btn-green hold-btn" id="heroHoldDone">
          <span class="hold-fill"></span>
          ${ico('check', 18)}<span>Mantener para dominar</span>
        </button>
      </div>
    </section>

    <div class="metrics-row">
      <div class="metric-tile">
        <div class="metric-top">
          <span style="color:var(--green);">${ico('check', 17)}</span>
          <span class="muted tnum" style="font-size:0.72rem;">${unitPct}%</span>
        </div>
        <div class="metric-val">${doneUnits}/${units.length}</div>
        <div class="metric-lbl">Unidades</div>
      </div>
      <div class="metric-tile" id="tileFlashcards" style="cursor:pointer;">
        <div class="metric-top">
          <span style="color:var(--blue);">${ico('cards', 17)}</span>
          <span class="muted tnum" style="font-size:0.72rem;">SRS</span>
        </div>
        <div class="metric-val">${due > 0 ? due : Object.keys(st.srs).length}</div>
        <div class="metric-lbl">${due > 0 ? 'Repaso hoy' : 'Tarjetas vistas'}</div>
      </div>
      <div class="metric-tile">
        <div class="metric-top">
          <span style="color:var(--orange);">${ico('flame', 17)}</span>
          <span class="muted tnum" style="font-size:0.72rem;">${doneEx}/${totalEx}</span>
        </div>
        <div class="metric-val">${st.streak.current}d</div>
        <div class="metric-lbl">Racha</div>
      </div>
    </div>

    <div class="ios-segmented" role="tablist">
      ${[
        ['pending', `Pendientes (${units.length - doneUnits})`],
        ['all', 'Todas'],
        ['A1', 'A1'],
        ['A2', 'A2'],
        ['done', `Listas (${doneUnits})`],
      ].map(([k, lbl]) => `<button class="ios-seg-btn ${ui.hoyFilter === k ? 'active' : ''}" data-hfilter="${k}">${lbl}</button>`).join('')}
    </div>
  `;

  for (const b of blocks) {
    const bUnits = units.filter(u => u.block === b.id);
    const bDone = bUnits.filter(u => st.completedUnits[u.tag]).length;
    const visible = bUnits.filter(u => {
      const done = Boolean(st.completedUnits[u.tag]);
      if (ui.hoyFilter === 'pending') return !done;
      if (ui.hoyFilter === 'done') return done;
      if (ui.hoyFilter === 'A1') return u.level === 'A1';
      if (ui.hoyFilter === 'A2') return u.level === 'A2';
      return true;
    });
    if (!visible.length) continue;

    html += `
      <div class="ios-section-header">
        <span>${escapeHtml(b.title)}</span>
        <span class="tnum">${bDone}/${bUnits.length}</span>
      </div>
      <div class="ios-group">
        ${visible.map(u => {
          const done = Boolean(st.completedUnits[u.tag]);
          const isNext = next.tag === u.tag && !done;
          const totalLinked = (u.links?.grammarIds?.length || 0) + (u.links?.writingIds?.length || 0) + (u.links?.speakingCardIds?.length || 0) + (u.links?.listeningIds?.length || 0);
          return `
            <div class="ios-row clickable" data-unit-row="${escapeHtml(u.tag)}">
              <button class="ios-check ${done ? 'checked' : ''}" data-unit-chk="${escapeHtml(u.tag)}" aria-label="Marcar ${escapeHtml(u.tag)} como dominada">
                ${ico('check', 14)}
              </button>
              <div class="ios-row-main">
                <div class="ios-row-title">
                  <span class="tnum muted" style="font-size:0.78rem;">#${String(u.order).padStart(2, '0')}</span>
                  <span>${escapeHtml(u.title)}</span>
                  ${isNext ? '<span class="ios-tag ios-tag-warn">Siguiente</span>' : ''}
                </div>
                <div class="ios-row-sub">${escapeHtml(u.tag)} · ${u.flashcardCount} tarjetas · ${totalLinked} ejercicios encadenados</div>
              </div>
              <div class="ios-row-trail">
                <span class="ios-chevron">${ico('chevronRight', 18)}</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  html += `<div class="ios-section-footer">Mantén pulsada cualquier unidad para abrir acciones rápidas (guía, tarjetas, ejercicios o prompt IA).</div>`;
  main.innerHTML = html;

  // Wire today card & chain
  $('#heroStudy')?.addEventListener('click', () => openUnitReader(next.tag, 'Hoy'));
  $('#chainGuide')?.addEventListener('click', () => openUnitReader(next.tag, 'Hoy'));
  $('#chainFc')?.addEventListener('click', () => switchTab('flashcards', { fcTag: next.flashcardCount ? next.tag : 'all', fcMode: next.flashcardCount ? 'all' : 'smart' }));
  $('#chainEx')?.addEventListener('click', () => {
    if (nextLinks.grammarIds?.length) openLinkedGrammar(nextLinks.grammarIds[0]);
    else switchTab('ejercicios');
  });
  $('#chainVoice')?.addEventListener('click', () => switchTab('prompts', { promptTag: next.tag }));
  $('#tileFlashcards')?.addEventListener('click', () => switchTab('flashcards', { fcTag: 'all', fcMode: due > 0 ? 'due' : 'smart' }));

  attachHoldConfirm($('#heroHoldDone'), {
    duration: 750,
    onComplete: () => {
      if (!st.completedUnits[next.tag]) toggleUnitCompleted(next.tag);
      showToast(`✓ ${next.tag} dominada — avanzando a la siguiente`);
      renderHoy(main);
      updateBadges();
    },
  });

  $$('[data-hfilter]', main).forEach(btn => btn.addEventListener('click', () => {
    ui.hoyFilter = btn.dataset.hfilter;
    renderHoy(main);
  }));

  $$('[data-unit-chk]', main).forEach(btn => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const tag = btn.dataset.unitChk;
    const nowDone = toggleUnitCompleted(tag);
    haptic(12);
    showToast(nowDone ? `${tag} dominada` : `${tag} pendiente`);
    renderHoy(main);
    updateBadges();
  }));

  $$('[data-unit-row]', main).forEach(row => {
    const tag = row.dataset.unitRow;
    const u = units.find(x => x.tag === tag);
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-unit-chk]')) return;
      openUnitReader(tag, 'Hoy');
    });
    attachLongPress(row, () => openUnitContextMenu(u));
  });
}

// ============================================================================
// TAB 2: CATEGORÍAS (Apple Settings-Style Lists + Unit Reader + Chaining)
// ============================================================================
async function renderCategorias(main) {
  await loadJson('index');
  if (ui.catView === 'unitReader') {
    await renderUnitReader(main);
    return;
  }
  if (ui.catView === 'guideList') {
    await renderGuideList(main);
    return;
  }

  const st = getState();
  const { stats, units, metaDocs } = cache.index;
  const due = cache.flashcards ? getDueCount(cache.flashcards.flashcards) : 0;
  const a1Units = units.filter(u => u.level === 'A1');
  const a2Units = units.filter(u => u.level === 'A2');
  const a1Done = a1Units.filter(u => st.completedUnits[u.tag]).length;
  const a2Done = a2Units.filter(u => st.completedUnits[u.tag]).length;

  updateNavbarChrome('Categorías', { showBack: false });

  main.innerHTML = `
    <div class="large-title-wrap">
      <div>
        <h1 class="large-title">Categorías</h1>
        <p class="large-subtitle">56 archivos locales · 27 mazos Canva A2</p>
      </div>
    </div>

    <div class="ios-section-header"><span>Guías y Gramática</span></div>
    <div class="ios-group">
      <button class="ios-row clickable" data-cat="guides-a1">
        <span class="ios-row-icon ico-blue">${ico('book', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Fundamentos A1 y CENLEX</div>
          <div class="ios-row-sub">5 guías · 33 unidades · Exámenes y reglas Udemy</div>
        </div>
        <div class="ios-row-trail tnum">${a1Done}/${a1Units.length} <span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
      <button class="ios-row clickable" data-cat="guides-a2">
        <span class="ios-row-icon ico-indigo">${ico('book', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Curso Completo A2 (Canva)</div>
          <div class="ios-row-sub">5 guías · 27 unidades · 1,043 diapositivas</div>
        </div>
        <div class="ios-row-trail tnum">${a2Done}/${a2Units.length} <span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
    </div>

    <div class="ios-section-header"><span>Entrenamiento por Habilidad</span></div>
    <div class="ios-group">
      <button class="ios-row clickable" data-cat="fc">
        <span class="ios-row-icon ico-orange">${ico('cards', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Flashcards SRS</div>
          <div class="ios-row-sub">${stats.flashcards} tarjetas con género, audio y repaso D+1/3/7/14/30</div>
        </div>
        <div class="ios-row-trail tnum">${due > 0 ? `${due} hoy` : stats.flashcards} <span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
      <button class="ios-row clickable" data-cat="gram">
        <span class="ios-row-icon ico-green">${ico('checklist', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Ejercicios de Gramática</div>
          <div class="ios-row-sub">${stats.grammarExercises} ejercicios · ${stats.grammarItems} ítems con pistas anti-spoiler</div>
        </div>
        <div class="ios-row-trail tnum">72 <span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
      <button class="ios-row clickable" data-cat="red">
        <span class="ios-row-icon ico-purple">${ico('pen', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Redacción y Talleres de Errores</div>
          <div class="ios-row-sub">${stats.writingTasks} tareas guiadas + ${stats.writingWorkshops} talleres del corpus real</div>
        </div>
        <div class="ios-row-trail tnum">30 <span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
      <button class="ios-row clickable" data-cat="conv">
        <span class="ios-row-icon ico-teal">${ico('chat', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Conversación y Roleplays</div>
          <div class="ios-row-sub">${stats.speakingCards} tarjetas orales A2 + 7 roleplays y preguntas</div>
        </div>
        <div class="ios-row-trail tnum">34 <span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
      <button class="ios-row clickable" data-cat="listen">
        <span class="ios-row-icon ico-pink">${ico('headphones', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Listening y Dictado (Audio DE)</div>
          <div class="ios-row-sub">${stats.listeningScripts} guiones en 2 velocidades + ${stats.dictations} dictados en vivo</div>
        </div>
        <div class="ios-row-trail tnum">18 <span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
    </div>

    <div class="ios-section-header"><span>Asistente IA y Referencia</span></div>
    <div class="ios-group">
      <button class="ios-row clickable" data-cat="prompts">
        <span class="ios-row-icon ico-blue">${ico('waveform', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Prompts Profesor IA y Voice Mode</div>
          <div class="ios-row-sub">7 prompts pre-rellenados + 5 comandos verbales</div>
        </div>
        <div class="ios-row-trail tnum">7 <span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
      <button class="ios-row clickable" data-cat="inicio">
        <span class="ios-row-icon ico-gray">${ico('doc', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Guía de Inicio Rápido</div>
          <div class="ios-row-sub">Rutinas diaria y semanal Pantalla ↔ Voice Mode</div>
        </div>
        <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
      <button class="ios-row clickable" data-cat="mapa">
        <span class="ios-row-icon ico-gray">${ico('link', 18)}</span>
        <div class="ios-row-main">
          <div class="ios-row-title">Mapa de Cobertura</div>
          <div class="ios-row-sub">Trazabilidad de tus 56 archivos locales y 27 Canva A2</div>
        </div>
        <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
      </button>
    </div>
  `;

  $$('[data-cat]', main).forEach(btn => btn.addEventListener('click', () => {
    const c = btn.dataset.cat;
    if (c === 'guides-a1' || c === 'guides-a2') {
      ui.catLevelFilter = c === 'guides-a1' ? 'A1' : 'A2';
      ui.navStack.push({ tab: 'categorias', catView: 'root', label: 'Categorías' });
      ui.catView = 'guideList';
      renderCategorias(main);
    } else if (c === 'fc') switchTab('flashcards');
    else if (c === 'gram') switchTab('ejercicios', { exSubTab: 'gramatica' });
    else if (c === 'red') switchTab('ejercicios', { exSubTab: 'redaccion' });
    else if (c === 'conv') switchTab('ejercicios', { exSubTab: 'conversacion' });
    else if (c === 'listen') switchTab('ejercicios', { exSubTab: 'listening' });
    else if (c === 'prompts') switchTab('prompts');
    else if (c === 'inicio') openModal('Inicio Rápido', `<div class="md-body">${renderMarkdown(metaDocs.inicioRapido)}</div>`);
    else if (c === 'mapa') openModal('Mapa de Cobertura', `<div class="md-body">${renderMarkdown(metaDocs.mapaCobertura)}</div>`);
  }));
}

async function renderGuideList(main) {
  const [{ guides }, { units }] = await Promise.all([loadJson('guides'), loadJson('index')]);
  const st = getState();
  const lvl = ui.catLevelFilter;
  const filtered = guides.filter(g => g.level === lvl);

  updateNavbarChrome(lvl === 'A1' ? 'Guías A1' : 'Guías A2', { showBack: true, backLabel: 'Categorías' });

  let html = `
    <div class="large-title-wrap">
      <div>
        <h1 class="large-title">${lvl === 'A1' ? 'Fundamentos A1' : 'Curso A2'}</h1>
        <p class="large-subtitle">Selecciona una guía o mantén pulsada una unidad</p>
      </div>
    </div>
  `;

  for (const g of filtered) {
    const unitSecs = g.sections.filter(s => s.tag);
    const done = unitSecs.filter(s => st.completedUnits[s.tag]).length;
    html += `
      <div class="ios-section-header">
        <span>${escapeHtml(g.title)}</span>
        <span class="tnum">${done}/${unitSecs.length}</span>
      </div>
      <div class="ios-group">
        ${g.sections.map(s => {
          const isDone = s.tag && Boolean(st.completedUnits[s.tag]);
          const uMeta = s.tag ? units.find(x => x.tag === s.tag) : null;
          return `
            <div class="ios-row clickable ${s.tag ? '' : 'no-icon'}" data-gopen="${g.id}" data-sopen="${escapeHtml(s.id)}" data-utag="${escapeHtml(s.tag || '')}">
              ${s.tag ? `
                <button class="ios-check ${isDone ? 'checked' : ''}" data-gchk="${escapeHtml(s.tag)}" aria-label="Marcar unidad">
                  ${ico('check', 14)}
                </button>
              ` : ''}
              <div class="ios-row-main">
                <div class="ios-row-title">${escapeHtml(s.title)}</div>
                ${uMeta ? `<div class="ios-row-sub">${uMeta.flashcardCount} tarjetas · ${uMeta.links?.grammarIds?.length || 0} gramática</div>` : ''}
              </div>
              <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  main.innerHTML = html;

  $$('[data-gchk]', main).forEach(btn => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const tag = btn.dataset.gchk;
    const nowDone = toggleUnitCompleted(tag);
    haptic(12);
    showToast(nowDone ? `${tag} dominada` : `${tag} pendiente`);
    renderGuideList(main);
    updateBadges();
  }));

  $$('[data-gopen]', main).forEach(row => {
    const tag = row.dataset.utag;
    const u = tag ? units.find(x => x.tag === tag) : null;
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-gchk]')) return;
      ui.navStack.push({ tab: 'categorias', catView: 'guideList', label: lvl === 'A1' ? 'Guías A1' : 'Guías A2' });
      ui.guideId = row.dataset.gopen;
      ui.sectionId = row.dataset.sopen;
      ui.catView = 'unitReader';
      renderUnitReader(main);
    });
    if (u) attachLongPress(row, () => openUnitContextMenu(u));
  });
}

async function renderUnitReader(main) {
  const [{ guides }, { units }] = await Promise.all([loadJson('guides'), loadJson('index')]);
  const st = getState();
  const guide = guides.find(g => g.id === ui.guideId) || guides[0];
  const sec = guide.sections.find(s => s.id === ui.sectionId) || guide.sections[0];
  const u = sec.tag ? units.find(x => x.tag === sec.tag) : null;
  const isDone = sec.tag ? Boolean(st.completedUnits[sec.tag]) : false;
  if (sec.tag) markUnitVisited(sec.tag);

  const backMeta = ui.navStack[ui.navStack.length - 1];
  updateNavbarChrome(sec.tag || guide.level, {
    showBack: true,
    backLabel: backMeta?.label || 'Atrás',
    forceCompact: true,
  });

  const nextOrderedUnit = u ? units.find(x => x.order === u.order + 1) : null;
  const links = u?.links || {};

  let html = `
    <div class="ios-card" style="padding:12px 14px;">
      <select class="ios-select" id="readerSecSel" aria-label="Cambiar sección de la guía">
        ${guide.sections.map(s => `<option value="${escapeHtml(s.id)}" ${s.id === sec.id ? 'selected' : ''}>${s.tag && st.completedUnits[s.tag] ? '✓ ' : ''}${escapeHtml(s.title)}</option>`).join('')}
      </select>
    </div>

    ${u ? `
      <div class="ios-section-header" style="padding-top:4px;"><span>Concatenación de esta unidad</span></div>
      <div class="ios-group">
        ${u.flashcardCount > 0 ? `
          <button class="ios-row clickable" id="uLinkFc">
            <span class="ios-row-icon ico-orange">${ico('cards', 18)}</span>
            <div class="ios-row-main">
              <div class="ios-row-title">Memorizar vocabulario</div>
              <div class="ios-row-sub">${u.flashcardCount} flashcards filtradas para ${escapeHtml(u.tag)}</div>
            </div>
            <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
          </button>
        ` : ''}
        ${links.grammarIds?.length ? `
          <button class="ios-row clickable" id="uLinkGram">
            <span class="ios-row-icon ico-green">${ico('checklist', 18)}</span>
            <div class="ios-row-main">
              <div class="ios-row-title">Ejercicios de gramática</div>
              <div class="ios-row-sub">${links.grammarIds.length} ejercicio(s) encadenados con ${escapeHtml(u.tag)}</div>
            </div>
            <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
          </button>
        ` : ''}
        ${links.writingIds?.length ? `
          <button class="ios-row clickable" id="uLinkWrit">
            <span class="ios-row-icon ico-purple">${ico('pen', 18)}</span>
            <div class="ios-row-main">
              <div class="ios-row-title">Redacción guiada</div>
              <div class="ios-row-sub">${links.writingIds.length} tarea(s) de escritura para practicar</div>
            </div>
            <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
          </button>
        ` : ''}
        ${links.speakingCardIds?.length ? `
          <button class="ios-row clickable" id="uLinkSpeak">
            <span class="ios-row-icon ico-teal">${ico('chat', 18)}</span>
            <div class="ios-row-main">
              <div class="ios-row-title">Tarjeta oral A2</div>
              <div class="ios-row-sub">Pregunta disparadora y Redemittel de ${escapeHtml(u.tag)}</div>
            </div>
            <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
          </button>
        ` : ''}
        ${links.listeningIds?.length ? `
          <button class="ios-row clickable" id="uLinkListen">
            <span class="ios-row-icon ico-pink">${ico('headphones', 18)}</span>
            <div class="ios-row-main">
              <div class="ios-row-title">Listening con audio alemán</div>
              <div class="ios-row-sub">${links.listeningIds.length} guion(es) relacionados</div>
            </div>
            <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
          </button>
        ` : ''}
        <button class="ios-row clickable" id="uLinkPrompt">
          <span class="ios-row-icon ico-blue">${ico('waveform', 18)}</span>
          <div class="ios-row-main">
            <div class="ios-row-title">Practicar con Profesor IA</div>
            <div class="ios-row-sub">Pre-rellenar prompts con ${escapeHtml(u.tag)}</div>
          </div>
          <div class="ios-row-trail"><span class="ios-chevron">${ico('chevronRight', 18)}</span></div>
        </button>
      </div>
    ` : ''}

    <article class="ios-card md-body">
      ${renderMarkdown(sec.markdown)}
    </article>

    ${u ? `
      <div class="ios-card">
        <div class="btn-row">
          <button class="ios-btn ${isDone ? 'ios-btn-green' : 'ios-btn-primary'} hold-btn ios-btn-full" id="readerHoldComplete">
            <span class="hold-fill"></span>
            ${ico('check', 18)}
            <span>${isDone ? 'Unidad dominada (mantener para desmarcar)' : nextOrderedUnit ? `Mantener pulsado: dominar y pasar a ${nextOrderedUnit.tag}` : 'Mantener pulsado para dominar'}</span>
          </button>
        </div>
      </div>
    ` : ''}
  `;

  main.innerHTML = html;

  $('#readerSecSel')?.addEventListener('change', (e) => {
    ui.sectionId = e.target.value;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderUnitReader(main);
  });

  if (u) {
    $('#uLinkFc')?.addEventListener('click', () => switchTab('flashcards', { fcTag: u.tag, fcMode: 'all' }));
    $('#uLinkGram')?.addEventListener('click', () => openLinkedGrammar(links.grammarIds[0]));
    $('#uLinkWrit')?.addEventListener('click', () => {
      ui.navStack.push({ tab: 'categorias', catView: 'unitReader', label: u.tag });
      switchTab('ejercicios', { keepStack: true, exSubTab: 'redaccion', redSubMode: 'tareas', redActiveId: links.writingIds[0] });
    });
    $('#uLinkSpeak')?.addEventListener('click', () => {
      ui.navStack.push({ tab: 'categorias', catView: 'unitReader', label: u.tag });
      switchTab('ejercicios', { keepStack: true, exSubTab: 'conversacion', convSubMode: 'tarjetas' });
    });
    $('#uLinkListen')?.addEventListener('click', () => {
      ui.navStack.push({ tab: 'categorias', catView: 'unitReader', label: u.tag });
      switchTab('ejercicios', { keepStack: true, exSubTab: 'listening', listenSubMode: 'guiones', listenActiveId: links.listeningIds[0] });
    });
    $('#uLinkPrompt')?.addEventListener('click', () => switchTab('prompts', { promptTag: u.tag }));

    attachHoldConfirm($('#readerHoldComplete'), {
      duration: 750,
      onComplete: () => {
        const nowDone = toggleUnitCompleted(u.tag);
        updateBadges();
        if (nowDone && nextOrderedUnit) {
          showToast(`✓ ${u.tag} dominada → ${nextOrderedUnit.tag}`);
          ui.guideId = nextOrderedUnit.guideId;
          ui.sectionId = nextOrderedUnit.sectionId;
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          showToast(nowDone ? `✓ ${u.tag} dominada` : `${u.tag} marcada pendiente`);
        }
        renderUnitReader(main);
      },
    });
  }
}

// ============================================================================
// TAB 3: FLASHCARDS SRS (Touch Swipe + 3D Flip + Hold-for-Slow Audio)
// ============================================================================
function buildFlashcardQueue(allCards) {
  const st = getState();
  const today = todayStr();
  let filtered = allCards.filter(fc => {
    if (ui.fcBlock !== 'all' && String(fc.block) !== String(ui.fcBlock)) return false;
    if (ui.fcTag !== 'all' && fc.tag !== ui.fcTag) return false;
    if (ui.fcGender !== 'all' && fc.gender !== ui.fcGender) return false;
    return true;
  });

  if (ui.fcMode === 'due') {
    return filtered.filter(fc => st.srs[fc.id] && st.srs[fc.id].nextDue <= today);
  }
  if (ui.fcMode === 'new') {
    return filtered.filter(fc => !st.srs[fc.id]);
  }
  if (ui.fcMode === 'smart') {
    const due = filtered.filter(fc => st.srs[fc.id] && st.srs[fc.id].nextDue <= today);
    const unseenActive = filtered.filter(fc => !st.srs[fc.id] && !st.completedUnits[fc.tag]);
    const unseenRest = filtered.filter(fc => !st.srs[fc.id] && st.completedUnits[fc.tag]);
    return [...due, ...unseenActive.slice(0, 30), ...unseenRest.slice(0, 15)];
  }
  return filtered;
}

function genderLabel(g) {
  return { der: 'der · masc.', die: 'die · fem.', das: 'das · neut.', pl: 'die · pl.', verb: 'Verbo', phrase: 'Expresión' }[g] || g;
}

async function renderFlashcards(main) {
  const [{ flashcards }, { blocks, units }] = await Promise.all([loadJson('flashcards'), loadJson('index')]);
  const st = getState();
  const dueTotal = getDueCount(flashcards);

  if (!ui.fcQueue.length) {
    ui.fcQueue = buildFlashcardQueue(flashcards);
    ui.fcIndex = 0;
    ui.fcFlipped = false;
  }

  const current = ui.fcQueue[ui.fcIndex] || null;
  const unitsWithCards = units.filter(u => u.flashcardCount > 0);
  const hasFilter = ui.fcBlock !== 'all' || ui.fcTag !== 'all' || ui.fcGender !== 'all';

  updateNavbarChrome('Tarjetas', { showBack: false });

  let html = `
    <div class="large-title-wrap">
      <div>
        <h1 class="large-title">Tarjetas</h1>
        <p class="large-subtitle">${dueTotal} para hoy · ${flashcards.length} en el curso</p>
      </div>
      <button class="ios-btn ios-btn-sm ${hasFilter ? 'ios-btn-tinted' : ''}" id="fcToggleFilter">
        ${ico('list', 16)}<span>${hasFilter ? 'Filtros activos' : 'Filtrar'}</span>
      </button>
    </div>

    <div class="ios-segmented">
      ${[
        ['smart', 'Inteligente'],
        ['due', `Hoy (${dueTotal})`],
        ['new', 'Nuevas'],
        ['list', 'Lista'],
      ].map(([k, lbl]) => `<button class="ios-seg-btn ${ui.fcMode === k ? 'active' : ''}" data-fcmode="${k}">${lbl}</button>`).join('')}
    </div>

    ${ui.fcShowFilters || hasFilter ? `
      <div class="ios-card">
        <div class="fc-filters">
          <select class="ios-select" id="fcBlockSel">
            <option value="all">Todos los bloques</option>
            ${blocks.map(b => `<option value="${b.id}" ${String(ui.fcBlock) === String(b.id) ? 'selected' : ''}>${b.code} · ${b.level}</option>`).join('')}
          </select>
          <select class="ios-select" id="fcGenderSel">
            <option value="all">Todos los tipos</option>
            <option value="der" ${ui.fcGender === 'der' ? 'selected' : ''}>der (masculino)</option>
            <option value="die" ${ui.fcGender === 'die' ? 'selected' : ''}>die (femenino)</option>
            <option value="das" ${ui.fcGender === 'das' ? 'selected' : ''}>das (neutro)</option>
            <option value="verb" ${ui.fcGender === 'verb' ? 'selected' : ''}>Verbos</option>
            <option value="phrase" ${ui.fcGender === 'phrase' ? 'selected' : ''}>Expresiones</option>
          </select>
          <select class="ios-select" id="fcTagSel" style="grid-column:1/-1;">
            <option value="all">Todas las unidades (${unitsWithCards.length})</option>
            ${unitsWithCards.map(u => `<option value="${escapeHtml(u.tag)}" ${ui.fcTag === u.tag ? 'selected' : ''}>${escapeHtml(u.tag)} ${escapeHtml(u.title.slice(0, 30))} (${u.flashcardCount})</option>`).join('')}
          </select>
        </div>
        ${hasFilter ? `<button class="ios-btn ios-btn-sm mt-8" id="fcClearFilters">Limpiar filtros</button>` : ''}
      </div>
    ` : ''}
  `;

  if (ui.fcMode === 'list') {
    const q = ui.fcSearch.trim().toLowerCase();
    const listItems = ui.fcQueue.filter(fc => !q || fc.front.toLowerCase().includes(q) || fc.back.toLowerCase().includes(q)).slice(0, 120);
    html += `
      <div class="ios-card" style="padding:12px;">
        <input class="ios-input" id="fcSearchInp" placeholder="Buscar en alemán o español…" value="${escapeHtml(ui.fcSearch)}" />
      </div>
      <div class="ios-group">
        ${listItems.map(fc => `
          <div class="ios-row full-sep">
            <div class="ios-row-main">
              <div class="ios-row-title">
                <span class="ios-tag gender-${fc.gender}">${escapeHtml(fc.front)}</span>
              </div>
              <div class="ios-row-sub">${escapeHtml(fc.back)} · ${escapeHtml(fc.tag)}</div>
            </div>
            <button class="ios-btn ios-btn-sm" data-say="${escapeHtml(fc.front)}" aria-label="Escuchar">${ico('volume', 16)}</button>
          </div>
        `).join('')}
      </div>
    `;
  } else if (!current) {
    html += `
      <div class="ios-card empty-ios">
        <div style="color:var(--green);margin-bottom:8px;">${ico('check', 36)}</div>
        <h3 style="margin:0 0 6px;color:var(--label);">Al día en este filtro</h3>
        <p class="muted">No hay tarjetas pendientes aquí. Cambia a Inteligente o Nuevas para avanzar.</p>
        <button class="ios-btn ios-btn-primary mt-12" id="fcGoNew">Estudiar nuevas tarjetas</button>
      </div>
    `;
  } else {
    const rec = st.srs[current.id];
    const goodDays = SRS_INTERVALS[Math.min(SRS_INTERVALS.length - 1, (rec?.step ?? -1) + 1)];
    const easyDays = SRS_INTERVALS[Math.min(SRS_INTERVALS.length - 1, Math.max(2, (rec?.step ?? -1) + 2))];
    const statusText = !rec ? 'Nueva' : isCardDue(current.id) ? 'Repaso hoy' : `Próx: ${rec.nextDue}`;

    html += `
      <div class="row-between" style="max-width:480px;margin:0 auto 4px;">
        <span class="muted tnum">${ui.fcIndex + 1} de ${ui.fcQueue.length} · ${statusText}</span>
        <button class="ios-btn ios-btn-sm" id="fcOpenUnitLink">${ico('book', 15)}<span>Ver ${escapeHtml(current.tag)}</span></button>
      </div>

      <div class="fc-stage">
        <div class="fc-swipe-hint fc-swipe-left" id="swipeLeftBadge">OTRA VEZ</div>
        <div class="fc-swipe-hint fc-swipe-right" id="swipeRightBadge">BIEN</div>

        <div class="fc-card ${ui.fcFlipped ? 'flipped' : ''}" id="fcCard">
          <div class="fc-face fc-front">
            <div class="row-between">
              <span class="ios-tag gender-${current.gender}">${genderLabel(current.gender)}</span>
              <span class="ios-tag ${current.level === 'A2' ? 'ios-tag-a2' : ''}">${escapeHtml(current.tag)}</span>
            </div>
            <div class="fc-word">${escapeHtml(current.front)}</div>
            <div class="row-between">
              <button class="ios-btn ios-btn-sm ios-btn-tinted hold-btn hold-blue" id="fcAudioBtn" title="Toca: normal · Mantén: lento">
                <span class="hold-fill"></span>
                ${ico('volume', 16)}<span>Escuchar</span>
              </button>
              <span class="muted" style="font-size:0.75rem;">Toca para girar · Mantén audio = lento</span>
            </div>
          </div>

          <div class="fc-face fc-back">
            <div class="row-between">
              <span class="ios-tag gender-${current.gender}">${escapeHtml(current.front)}</span>
              <span class="ios-tag ${current.level === 'A2' ? 'ios-tag-a2' : ''}">${escapeHtml(current.tag)}</span>
            </div>
            <div>
              <div class="fc-translation">${escapeHtml(current.back)}</div>
              ${current.example ? `
                <div class="fc-example">
                  <div>${escapeHtml(current.example)}</div>
                  <button class="ios-btn ios-btn-sm mt-8" id="fcSpeakEx">${ico('volume', 15)}<span>Oír ejemplo</span></button>
                </div>
              ` : ''}
            </div>
            <div class="muted" style="text-align:center;font-size:0.75rem;">Desliza izquierda (otra vez) o derecha (bien)</div>
          </div>
        </div>
      </div>

      ${ui.fcFlipped ? `
        <div class="srs-dock">
          <button class="srs-pill srs-again" data-rate="again">Otra vez<small>Hoy</small></button>
          <button class="srs-pill srs-hard" data-rate="hard">Difícil<small>+1d</small></button>
          <button class="srs-pill srs-good" data-rate="good">Bien<small>+${goodDays}d</small></button>
          <button class="srs-pill srs-easy" data-rate="easy">Fácil<small>+${easyDays}d</small></button>
        </div>
      ` : `
        <div style="max-width:480px;margin:12px auto 0;">
          <button class="ios-btn ios-btn-primary ios-btn-full" id="fcFlipBtn">Mostrar respuesta</button>
        </div>
      `}
    `;
  }

  main.innerHTML = html;

  const rebuild = () => {
    ui.fcQueue = buildFlashcardQueue(flashcards);
    ui.fcIndex = 0;
    ui.fcFlipped = false;
    renderFlashcards(main);
  };

  const applyRate = (quality) => {
    if (!current) return;
    haptic(quality === 'again' ? 18 : 10);
    const res = rateFlashcard(current.id, quality);
    if (quality === 'again') {
      const item = ui.fcQueue.splice(ui.fcIndex, 1)[0];
      ui.fcQueue.splice(Math.min(ui.fcIndex + 3, ui.fcQueue.length), 0, item);
      showToast('Reprogramada en esta sesión');
    } else {
      ui.fcQueue.splice(ui.fcIndex, 1);
      showToast(`Próximo repaso: ${res.nextDue}`);
    }
    if (ui.fcIndex >= ui.fcQueue.length) ui.fcIndex = Math.max(0, ui.fcQueue.length - 1);
    ui.fcFlipped = false;
    updateBadges();
    renderFlashcards(main);
  };

  $('#fcToggleFilter')?.addEventListener('click', () => {
    ui.fcShowFilters = !ui.fcShowFilters;
    renderFlashcards(main);
  });
  $$('[data-fcmode]', main).forEach(b => b.addEventListener('click', () => {
    ui.fcMode = b.dataset.fcmode;
    rebuild();
  }));
  $('#fcBlockSel')?.addEventListener('change', (e) => { ui.fcBlock = e.target.value; ui.fcTag = 'all'; rebuild(); });
  $('#fcTagSel')?.addEventListener('change', (e) => { ui.fcTag = e.target.value; rebuild(); });
  $('#fcGenderSel')?.addEventListener('change', (e) => { ui.fcGender = e.target.value; rebuild(); });
  $('#fcClearFilters')?.addEventListener('click', () => {
    ui.fcBlock = 'all'; ui.fcTag = 'all'; ui.fcGender = 'all';
    ui.fcShowFilters = false;
    rebuild();
  });
  $('#fcGoNew')?.addEventListener('click', () => {
    ui.fcMode = 'new'; ui.fcBlock = 'all'; ui.fcTag = 'all'; ui.fcGender = 'all';
    rebuild();
  });
  $('#fcSearchInp')?.addEventListener('input', (e) => {
    ui.fcSearch = e.target.value;
    renderFlashcards(main);
    const inp = $('#fcSearchInp');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  $$('[data-say]', main).forEach(b => b.addEventListener('click', () => speakGerman(b.dataset.say, { rate: 0.92 })));

  $('#fcOpenUnitLink')?.addEventListener('click', () => openUnitReader(current.tag, 'Tarjetas'));
  $('#fcFlipBtn')?.addEventListener('click', () => { ui.fcFlipped = true; renderFlashcards(main); });
  $('#fcSpeakEx')?.addEventListener('click', (e) => { e.stopPropagation(); speakGerman(current.example, { rate: 0.9 }); });

  // Hold-for-Slow / Tap-for-Normal Audio button
  const audioBtn = $('#fcAudioBtn');
  if (audioBtn && current) {
    let slowTimer = null;
    let spokeSlow = false;
    audioBtn.style.setProperty('--hold-ms', '450ms');
    audioBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      spokeSlow = false;
      audioBtn.classList.add('holding');
      slowTimer = setTimeout(() => {
        spokeSlow = true;
        audioBtn.classList.remove('holding');
        haptic(14);
        showToast('Reproduciendo lento (0.68x)');
        speakGerman(current.front, { rate: 0.68, onError: showToast });
      }, 450);
    });
    const endAudio = (e) => {
      e.stopPropagation();
      clearTimeout(slowTimer);
      audioBtn.classList.remove('holding');
      if (!spokeSlow) {
        speakGerman(current.front, { rate: 0.95, onError: showToast });
      }
    };
    audioBtn.addEventListener('pointerup', endAudio);
    audioBtn.addEventListener('pointercancel', () => { clearTimeout(slowTimer); audioBtn.classList.remove('holding'); });
    audioBtn.addEventListener('click', e => e.stopPropagation());
  }

  // 3D Flip + Touch Swipe Gestures on Flashcard
  const cardEl = $('#fcCard');
  if (cardEl && current) {
    let sx = 0, sy = 0, dx = 0, dragging = false;
    const leftBadge = $('#swipeLeftBadge');
    const rightBadge = $('#swipeRightBadge');

    cardEl.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      sx = e.clientX; sy = e.clientY; dx = 0; dragging = true;
      cardEl.setPointerCapture(e.pointerId);
    });
    cardEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const mx = e.clientX - sx;
      const my = e.clientY - sy;
      if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my)) {
        dx = mx;
        cardEl.classList.add('dragging');
        const rotY = ui.fcFlipped ? 180 : 0;
        cardEl.style.transform = `translateX(${dx}px) rotate(${dx * 0.04}deg) rotateY(${rotY}deg)`;
        const ratio = Math.min(1, Math.abs(dx) / 95);
        if (dx < 0) { leftBadge.style.opacity = ratio; rightBadge.style.opacity = 0; }
        else { rightBadge.style.opacity = ratio; leftBadge.style.opacity = 0; }
      }
    });
    const endSwipe = () => {
      if (!dragging) return;
      dragging = false;
      cardEl.classList.remove('dragging');
      leftBadge.style.opacity = 0;
      rightBadge.style.opacity = 0;
      if (Math.abs(dx) > 95) {
        applyRate(dx > 0 ? 'good' : 'again');
      } else {
        cardEl.style.transform = '';
        if (Math.abs(dx) < 8) {
          ui.fcFlipped = !ui.fcFlipped;
          renderFlashcards(main);
        }
      }
    };
    cardEl.addEventListener('pointerup', endSwipe);
    cardEl.addEventListener('pointercancel', endSwipe);
  }

  $$('[data-rate]', main).forEach(b => b.addEventListener('click', () => applyRate(b.dataset.rate)));
}

// ============================================================================
// TAB 4: PRÁCTICA (4 Skills + Hold-to-Peek Anti-Spoiler + Animated Checks)
// ============================================================================
async function renderEjercicios(main) {
  const exData = await loadJson('exercises');
  const st = getState();
  const hideDone = st.settings.hideCompletedEx;
  const hasBack = ui.navStack.length > 0;

  updateNavbarChrome('Práctica', {
    showBack: hasBack,
    backLabel: ui.navStack[ui.navStack.length - 1]?.label || 'Atrás',
  });

  main.innerHTML = `
    <div class="large-title-wrap">
      <div>
        <h1 class="large-title">Práctica</h1>
        <p class="large-subtitle">Gramática, redacción, conversación y audio</p>
      </div>
    </div>

    <div class="ios-segmented">
      ${[
        ['gramatica', 'Gramática'],
        ['redaccion', 'Redacción'],
        ['conversacion', 'Oral'],
        ['listening', 'Audio'],
      ].map(([k, lbl]) => `<button class="ios-seg-btn ${ui.exSubTab === k ? 'active' : ''}" data-exsub="${k}">${lbl}</button>`).join('')}
    </div>

    <div class="ios-group" style="margin-bottom:14px;">
      <div class="ios-row no-icon" style="min-height:46px;padding:8px 14px;">
        <div class="ios-row-main"><div class="ios-row-title" style="font-size:0.9rem;">Ocultar ejercicios completados</div></div>
        <label class="ios-switch">
          <input type="checkbox" id="swHideDone" ${hideDone ? 'checked' : ''} />
          <span class="ios-switch-slider"></span>
        </label>
      </div>
    </div>

    <div id="exSubView"></div>
  `;

  $$('[data-exsub]', main).forEach(b => b.addEventListener('click', () => {
    stopSpeaking();
    ui.exSubTab = b.dataset.exsub;
    renderEjercicios(main);
  }));
  $('#swHideDone')?.addEventListener('change', (e) => {
    updateSetting('hideCompletedEx', e.target.checked);
    renderEjercicios(main);
  });

  const sub = $('#exSubView');
  if (ui.exSubTab === 'gramatica') renderGrammarView(sub, exData.grammar, hideDone);
  else if (ui.exSubTab === 'redaccion') renderWritingView(sub, exData.writing, hideDone);
  else if (ui.exSubTab === 'conversacion') renderSpeakingView(sub, exData.speaking, hideDone);
  else if (ui.exSubTab === 'listening') renderListeningView(sub, exData.listening, hideDone);
}

function renderGrammarView(container, modules, hideDone) {
  const st = getState();
  const mod = modules.find(m => m.id === ui.gramModuleId) || modules[0];
  const visible = mod.exercises.filter(e => !hideDone || !st.completedExercises[e.id]);
  const active = visible.find(e => e.id === ui.gramActiveId) || visible[0] || null;
  if (active) ui.gramActiveId = active.id;

  let html = `
    <div class="ios-card" style="padding:12px;">
      <div class="fc-filters" style="grid-template-columns:1fr;">
        <select class="ios-select" id="gModSel">
          ${modules.map(m => {
            const d = m.exercises.filter(e => st.completedExercises[e.id]).length;
            return `<option value="${m.id}" ${m.id === mod.id ? 'selected' : ''}>${escapeHtml(m.title)} (${d}/${m.exercises.length})</option>`;
          }).join('')}
        </select>
        ${visible.length ? `
          <select class="ios-select" id="gExSel">
            ${visible.map(e => `<option value="${e.id}" ${active && e.id === active.id ? 'selected' : ''}>${st.completedExercises[e.id] ? '✓ ' : ''}Ej. ${e.number} — ${escapeHtml(e.title)}</option>`).join('')}
          </select>
        ` : ''}
      </div>
    </div>
  `;

  if (!active) {
    html += `<div class="ios-card empty-ios"><p>Completaste todos los ejercicios de este módulo.</p></div>`;
    container.innerHTML = html;
  } else {
    const done = Boolean(st.completedExercises[active.id]);
    html += `
      <div class="ios-card">
        <div class="row-between mb-8">
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            ${active.tags.map(t => `<button class="ios-tag ${t.startsWith('[A2') ? 'ios-tag-a2' : ''}" style="border:none;" data-jump-unit="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')}
          </div>
          <button class="ios-check ${done ? 'checked' : ''}" id="gChkDone" aria-label="Marcar completado">${ico('check', 14)}</button>
        </div>
        <h3 style="margin:0 0 6px;font-size:1.06rem;">Ej. ${active.number} — ${escapeHtml(active.title)}</h3>
        ${active.instructions ? `<div class="md-body muted mb-12">${renderMarkdown(active.instructions)}</div>` : ''}
        <div class="row-between">
          <span class="muted" style="font-size:0.78rem;">Mantén pulsado "Espiar" para ver sin fijar</span>
          <button class="ios-btn ios-btn-sm" id="gToggleAll">${ico('eye', 15)}<span>Fijar todas</span></button>
        </div>
      </div>

      <div class="ios-group">
        ${active.items.map(it => {
          const key = `${active.id}-${it.num}`;
          const pinned = Boolean(ui.gramRevealed[key]);
          return `
            <div class="ex-cell">
              <div class="ex-prompt"><strong>${it.num}.</strong> ${renderInline(it.prompt)}</div>
              <div class="ex-controls">
                <input class="ios-input" type="text" placeholder="Tu respuesta…" />
                <button class="ios-btn ios-btn-sm ios-btn-tinted" data-peek-btn="${key}" title="Mantén para espiar · Toca para fijar">
                  ${ico(pinned ? 'eyeOff' : 'eye', 15)}<span>${pinned ? 'Ocultar' : 'Espiar'}</span>
                </button>
              </div>
              <div class="peek-answer ${pinned ? '' : 'blurred'}" id="ans-${key}" data-pinned="${pinned ? '1' : '0'}">
                <strong>${escapeHtml(it.answer)}</strong>
                ${it.explanation ? `<div class="peek-expl">${renderInline(it.explanation)}</div>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>

      <div class="mt-12">
        <button class="ios-btn ${done ? 'ios-btn-green' : 'ios-btn-primary'} hold-btn ios-btn-full" id="gHoldComplete">
          <span class="hold-fill"></span>
          ${ico('check', 18)}
          <span>${done ? 'Ejercicio completado (mantener para desmarcar)' : 'Mantener pulsado para completar ejercicio'}</span>
        </button>
      </div>
    `;
    container.innerHTML = html;

    $('#gChkDone')?.addEventListener('click', () => {
      const now = toggleExerciseCompleted(active.id);
      haptic(12);
      showToast(now ? `Ej. ${active.number} completado` : 'Marcado pendiente');
      renderGrammarView(container, modules, hideDone);
    });
    attachHoldConfirm($('#gHoldComplete'), {
      duration: 700,
      onComplete: () => {
        const now = toggleExerciseCompleted(active.id);
        showToast(now ? `✓ Ej. ${active.number} completado` : 'Marcado pendiente');
        renderGrammarView(container, modules, hideDone);
      },
    });
    $('#gToggleAll')?.addEventListener('click', () => {
      const allOpen = active.items.every(it => ui.gramRevealed[`${active.id}-${it.num}`]);
      active.items.forEach(it => {
        const k = `${active.id}-${it.num}`;
        if (allOpen) delete ui.gramRevealed[k];
        else ui.gramRevealed[k] = true;
      });
      renderGrammarView(container, modules, hideDone);
    });
    $$('[data-peek-btn]', container).forEach(btn => {
      const k = btn.dataset.peekBtn;
      const target = $(`#ans-${k}`, container);
      attachHoldPeek(btn, target, {
        onTogglePin: () => {
          ui.gramRevealed[k] = !ui.gramRevealed[k];
          renderGrammarView(container, modules, hideDone);
        },
      });
    });
    $$('[data-jump-unit]', container).forEach(b => b.addEventListener('click', () => openUnitReader(b.dataset.jumpUnit, 'Gramática')));
  }

  $('#gModSel')?.addEventListener('change', (e) => { ui.gramModuleId = e.target.value; ui.gramActiveId = null; renderGrammarView(container, modules, hideDone); });
  $('#gExSel')?.addEventListener('change', (e) => { ui.gramActiveId = e.target.value; renderGrammarView(container, modules, hideDone); });
}

function renderWritingView(container, writing, hideDone) {
  const st = getState();
  let html = `
    <div class="ios-segmented">
      <button class="ios-seg-btn ${ui.redSubMode === 'tareas' ? 'active' : ''}" data-rsub="tareas">20 Tareas Guiadas</button>
      <button class="ios-seg-btn ${ui.redSubMode === 'talleres' ? 'active' : ''}" data-rsub="talleres">10 Talleres</button>
      <button class="ios-seg-btn" id="rOpenRubric">Rúbrica /20</button>
    </div>
  `;

  if (ui.redSubMode === 'tareas') {
    const visible = writing.tasks.filter(t => !hideDone || !st.completedExercises[t.id]);
    const active = visible.find(t => t.id === ui.redActiveId) || visible[0] || null;
    if (active) ui.redActiveId = active.id;

    html += visible.length ? `
      <div class="ios-card" style="padding:12px;">
        <select class="ios-select" id="rTaskSel">
          ${visible.map(t => `<option value="${t.id}" ${active && t.id === active.id ? 'selected' : ''}>${st.completedExercises[t.id] ? '✓ ' : ''}Tarea ${t.number} (${t.level}) — ${escapeHtml(t.title)}</option>`).join('')}
        </select>
      </div>
    ` : `<div class="ios-card empty-ios"><p>Completaste todas las tareas de redacción.</p></div>`;

    if (active) {
      const done = Boolean(st.completedExercises[active.id]);
      const draft = getWritingDraft(active.id);
      const wc = draft.text.trim() ? draft.text.trim().split(/\s+/).length : 0;

      html += `
        <div class="ios-card">
          <div class="row-between mb-8">
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              ${active.tags.map(t => `<span class="ios-tag ${t.startsWith('[A2') ? 'ios-tag-a2' : ''}">${escapeHtml(t)}</span>`).join('')}
              ${active.wordTarget ? `<span class="ios-tag ios-tag-warn">${escapeHtml(active.wordTarget)}</span>` : ''}
            </div>
            <button class="ios-check ${done ? 'checked' : ''}" id="rChkDone">${ico('check', 14)}</button>
          </div>
          <h3 style="margin:0 0 8px;">Tarea ${active.number} — ${escapeHtml(active.title)}</h3>
          <div class="md-body">${renderMarkdown(active.consignaMd)}</div>
        </div>

        ${active.checklist.length ? `
          <div class="ios-section-header"><span>Checklist Denk daran</span></div>
          <div class="ios-group">
            ${active.checklist.map((item, idx) => {
              const checked = draft.checked.includes(idx);
              return `
                <div class="ios-row clickable" data-wchk-row="${idx}">
                  <button class="ios-check ${checked ? 'checked' : ''}" data-wchk="${idx}">${ico('check', 14)}</button>
                  <div class="ios-row-main"><div style="font-size:0.88rem;">${renderInline(item)}</div></div>
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}

        <div class="ios-card">
          <div class="row-between mb-8">
            <strong>Tu borrador en alemán</strong>
            <span class="muted tnum" id="rWordCount">${wc} palabras</span>
          </div>
          <textarea class="ios-textarea" id="rDraftArea" placeholder="Schreibe deinen Text auf Deutsch hier…">${escapeHtml(draft.text)}</textarea>
          <div class="btn-row mt-12">
            <button class="ios-btn ios-btn-primary ios-btn-sm" id="rCopyAi">${ico('copy', 15)}<span>Copiar + pedir corrección IA</span></button>
            <button class="ios-btn ios-btn-sm" id="rPeekModel">${ico('eye', 15)}<span>Mantener / tocar modelo</span></button>
          </div>
          <div class="peek-answer blurred mt-12 md-body" id="rModelBox" data-pinned="0">
            ${renderMarkdown(active.modelMd || 'Sin modelo.')}
          </div>
        </div>
      `;
    }
  } else {
    const visible = writing.workshops.filter(w => !hideDone || !st.completedExercises[w.id]);
    const active = visible.find(w => w.id === ui.redActiveId) || visible[0] || null;
    if (active) ui.redActiveId = active.id;

    html += visible.length ? `
      <div class="ios-card" style="padding:12px;">
        <select class="ios-select" id="rWorkSel">
          ${visible.map(w => `<option value="${w.id}" ${active && w.id === active.id ? 'selected' : ''}>${st.completedExercises[w.id] ? '✓ ' : ''}Taller ${w.number} — ${escapeHtml(w.title)}</option>`).join('')}
        </select>
      </div>
    ` : `<div class="ios-card empty-ios"><p>Completaste los 10 talleres.</p></div>`;

    if (active) {
      const done = Boolean(st.completedExercises[active.id]);
      html += `
        <div class="ios-card">
          <div class="row-between mb-8">
            <h3 style="margin:0;">Taller ${active.number} — ${escapeHtml(active.title)}</h3>
            <button class="ios-check ${done ? 'checked' : ''}" id="wChkDone">${ico('check', 14)}</button>
          </div>
          <div class="md-body">${renderMarkdown(active.bodyMd)}</div>
          <button class="ios-btn ios-btn-sm ios-btn-tinted mt-12" id="wPeekKeys">${ico('eye', 15)}<span>Espiar / fijar claves</span></button>
          <div class="peek-answer blurred mt-12 md-body" id="wKeysBox" data-pinned="0">
            ${renderMarkdown(active.keysMd)}
          </div>
        </div>
      `;
    }
  }

  container.innerHTML = html;

  $$('[data-rsub]', container).forEach(b => b.addEventListener('click', () => {
    ui.redSubMode = b.dataset.rsub;
    ui.redActiveId = null;
    renderWritingView(container, writing, hideDone);
  }));
  $('#rOpenRubric')?.addEventListener('click', () => openModal('Rúbrica de Redacción (/20)', `<div class="md-body">${renderMarkdown(writing.rubricMd)}</div>`));

  if (ui.redSubMode === 'tareas') {
    const active = writing.tasks.find(t => t.id === ui.redActiveId);
    $('#rTaskSel')?.addEventListener('change', (e) => { ui.redActiveId = e.target.value; renderWritingView(container, writing, hideDone); });
    if (active) {
      $('#rChkDone')?.addEventListener('click', () => {
        const now = toggleExerciseCompleted(active.id);
        haptic(12);
        showToast(now ? `Tarea ${active.number} completada` : 'Marcada pendiente');
        renderWritingView(container, writing, hideDone);
      });
      const persist = (nextChecked) => {
        const text = $('#rDraftArea')?.value || '';
        const prev = getWritingDraft(active.id);
        saveWritingDraft(active.id, text, nextChecked ?? prev.checked);
        const el = $('#rWordCount');
        if (el) el.textContent = `${text.trim() ? text.trim().split(/\s+/).length : 0} palabras`;
      };
      $('#rDraftArea')?.addEventListener('input', () => persist());
      $$('[data-wchk-row]', container).forEach(row => row.addEventListener('click', () => {
        const idx = Number(row.dataset.wchkRow);
        const cur = new Set(getWritingDraft(active.id).checked);
        if (cur.has(idx)) cur.delete(idx); else cur.add(idx);
        haptic(8);
        persist([...cur]);
        renderWritingView(container, writing, hideDone);
      }));
      $('#rCopyAi')?.addEventListener('click', () => {
        const text = $('#rDraftArea')?.value.trim() || '(Escribe aquí tu borrador)';
        copyText(`Evalúa mi redacción de alemán con la rúbrica oficial /20 (5 criterios × 0–4 pts), tabla línea por línea, versión natural y pistas para v2.\n\n- Tarea: Tarea ${active.number} — ${active.title}\n- Etiquetas: ${active.tags.join(' ')}\n\nMi borrador:\n${text}`, 'Borrador + prompt copiado');
      });
      const mBox = $('#rModelBox');
      attachHoldPeek($('#rPeekModel'), mBox, {
        onTogglePin: () => {
          const pin = mBox.dataset.pinned === '1' ? '0' : '1';
          mBox.dataset.pinned = pin;
          mBox.classList.toggle('blurred', pin === '0');
        },
      });
    }
  } else {
    const active = writing.workshops.find(w => w.id === ui.redActiveId);
    $('#rWorkSel')?.addEventListener('change', (e) => { ui.redActiveId = e.target.value; renderWritingView(container, writing, hideDone); });
    if (active) {
      $('#wChkDone')?.addEventListener('click', () => {
        const now = toggleExerciseCompleted(active.id);
        haptic(12);
        showToast(now ? `Taller ${active.number} completado` : 'Marcado pendiente');
        renderWritingView(container, writing, hideDone);
      });
      const kBox = $('#wKeysBox');
      attachHoldPeek($('#wPeekKeys'), kBox, {
        onTogglePin: () => {
          const pin = kBox.dataset.pinned === '1' ? '0' : '1';
          kBox.dataset.pinned = pin;
          kBox.classList.toggle('blurred', pin === '0');
        },
      });
    }
  }
}

function renderSpeakingView(container, speaking, hideDone) {
  const st = getState();
  let html = `
    <div class="ios-segmented">
      <button class="ios-seg-btn ${ui.convSubMode === 'tarjetas' ? 'active' : ''}" data-csub="tarjetas">27 Tarjetas A2</button>
      <button class="ios-seg-btn ${ui.convSubMode === 'roleplays' ? 'active' : ''}" data-csub="roleplays">Preguntas y 7 Roleplays</button>
    </div>
  `;

  if (ui.convSubMode === 'tarjetas') {
    const cards = speaking.cards.filter(c => !hideDone || !st.completedExercises[c.id]);
    html += cards.length ? cards.map(c => {
      const done = Boolean(st.completedExercises[c.id]);
      return `
        <article class="ios-card">
          <div class="row-between mb-8">
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="ios-tag ios-tag-a2">${escapeHtml(c.tag)}</span>
              <strong style="font-size:0.94rem;">${escapeHtml(c.title)}</strong>
            </div>
            <button class="ios-check ${done ? 'checked' : ''}" data-cdone="${c.id}">${ico('check', 14)}</button>
          </div>
          <div style="font-size:1.02rem;font-weight:600;margin:6px 0 8px;">${escapeHtml(c.question)}</div>
          <div class="muted mb-8" style="font-size:0.82rem;"><strong>Meta:</strong> ${renderInline(c.grammarGoal)}</div>
          ${c.redemittel.length ? `
            <div class="ios-group" style="background:var(--bg-tertiary-fill);margin:10px 0;">
              ${c.redemittel.map(r => `
                <div class="ios-row no-icon" style="min-height:42px;padding:8px 12px;">
                  <div class="ios-row-main" style="font-size:0.86rem;">${escapeHtml(r)}</div>
                  <button class="ios-btn ios-btn-sm" style="min-height:28px;padding:0 8px;" data-csay="${escapeHtml(r)}">${ico('volume', 14)}</button>
                </div>
              `).join('')}
            </div>
          ` : ''}
          ${c.followUp ? `<div class="muted" style="font-size:0.82rem;"><strong>Turno 2:</strong> <em>${escapeHtml(c.followUp)}</em></div>` : ''}
          <div class="btn-row mt-12">
            <button class="ios-btn ios-btn-sm" data-csay="${escapeHtml(c.question)}">${ico('volume', 15)}<span>Escuchar</span></button>
            <button class="ios-btn ios-btn-sm ios-btn-tinted" data-ccopy="${c.id}">${ico('waveform', 15)}<span>Copiar a Voice Mode</span></button>
          </div>
        </article>
      `;
    }).join('') : `<div class="ios-card empty-ios"><p>Completaste las 27 tarjetas orales A2.</p></div>`;
  } else {
    html += speaking.bankSections.map(sec => `
      <div class="ios-section-header"><span>${escapeHtml(sec.title)}</span></div>
      <div class="ios-group">
        ${sec.items.map(it => {
          const done = Boolean(st.completedExercises[it.id]);
          if (hideDone && done) return '';
          return `
            <div class="ex-cell">
              <div class="row-between">
                <strong style="font-size:0.95rem;">${escapeHtml(it.title)}</strong>
                <button class="ios-check ${done ? 'checked' : ''}" data-cdone="${it.id}">${ico('check', 14)}</button>
              </div>
              <details class="mt-8">
                <summary class="muted" style="cursor:pointer;font-weight:500;">Abrir consigna y diálogo</summary>
                <div class="md-body mt-8">${renderMarkdown(it.markdown)}</div>
              </details>
            </div>
          `;
        }).join('')}
      </div>
    `).join('');
  }

  container.innerHTML = html;
  $$('[data-csub]', container).forEach(b => b.addEventListener('click', () => { ui.convSubMode = b.dataset.csub; renderSpeakingView(container, speaking, hideDone); }));
  $$('[data-csay]', container).forEach(b => b.addEventListener('click', () => speakGerman(b.dataset.csay, { rate: 0.9, onError: showToast })));
  $$('[data-cdone]', container).forEach(b => b.addEventListener('click', () => {
    const now = toggleExerciseCompleted(b.dataset.cdone);
    haptic(12);
    showToast(now ? 'Práctica oral completada' : 'Marcada pendiente');
    renderSpeakingView(container, speaking, hideDone);
  }));
  $$('[data-ccopy]', container).forEach(b => b.addEventListener('click', () => {
    const c = speaking.cards.find(x => x.id === b.dataset.ccopy);
    if (!c) return;
    copyText(`Practiquemos conversación en alemán en Voice Mode (turnos cortos de 2–4 oraciones, máximo 1 pregunta por turno, corrección oral suave).\n\nUnidad: ${c.tag} — ${c.title}\nPregunta inicial: ${c.question}\nTurno 2: ${c.followUp}\nInicia saludando y haciéndome la pregunta en alemán.`, 'Tarjeta copiada para Voice Mode');
  }));
}

function renderListeningView(container, listening, hideDone) {
  const st = getState();
  let html = `
    <div class="ios-segmented">
      <button class="ios-seg-btn ${ui.listenSubMode === 'guiones' ? 'active' : ''}" data-lsub="guiones">13 Audios</button>
      <button class="ios-seg-btn ${ui.listenSubMode === 'dictados' ? 'active' : ''}" data-lsub="dictados">5 Dictados</button>
      <button class="ios-seg-btn ${ui.listenSubMode === 'recursos' ? 'active' : ''}" data-lsub="recursos">Opcional</button>
    </div>
  `;

  if (ui.listenSubMode === 'guiones') {
    const visible = listening.scripts.filter(s => !hideDone || !st.completedExercises[s.id]);
    const active = visible.find(s => s.id === ui.listenActiveId) || visible[0] || null;
    if (active) ui.listenActiveId = active.id;

    html += visible.length ? `
      <div class="ios-card" style="padding:12px;">
        <select class="ios-select" id="lSel">
          ${visible.map(s => `<option value="${s.id}" ${active && s.id === active.id ? 'selected' : ''}>${st.completedExercises[s.id] ? '✓ ' : ''}Guion ${s.code} (${s.level}) — ${escapeHtml(s.title)}</option>`).join('')}
        </select>
      </div>
    ` : `<div class="ios-card empty-ios"><p>Completaste los 13 guiones de listening.</p></div>`;

    if (active) {
      const done = Boolean(st.completedExercises[active.id]);
      const fullText = active.texts.map(t => t.script).join('\n\n');
      html += `
        <div class="ios-card">
          <div class="row-between mb-8">
            <div>
              <h3 style="margin:0 0 2px;">Guion ${active.code} — ${escapeHtml(active.title)}</h3>
              <div class="muted">Escenario ${active.scenarioNum}: ${escapeHtml(active.scenarioTitle)}</div>
            </div>
            <button class="ios-check ${done ? 'checked' : ''}" id="lChkDone">${ico('check', 14)}</button>
          </div>

          <div class="audio-dock">
            <button class="ios-btn ios-btn-primary ios-btn-sm" id="lPlaySlow">${ico('slow', 15)}<span>1.ª Lento</span></button>
            <button class="ios-btn ios-btn-tinted ios-btn-sm" id="lPlayNorm">${ico('volume', 15)}<span>2.ª Normal</span></button>
            <button class="ios-btn ios-btn-red ios-btn-sm" id="lStop">${ico('stop', 15)}<span>Detener</span></button>
          </div>

          <div class="btn-row mt-8">
            <button class="ios-btn ios-btn-sm" id="lPeekScript">${ico('eye', 15)}<span>Espiar / fijar transcripción</span></button>
            <button class="ios-btn ios-btn-sm" id="lCopyScript">${ico('copy', 15)}<span>Copiar a Voice Mode</span></button>
          </div>

          <div class="peek-answer blurred mt-12" id="lScriptBox" data-pinned="0">
            ${active.texts.map(t => `<strong style="display:block;margin-bottom:4px;">${escapeHtml(t.label)}</strong><pre class="prompt-code">${escapeHtml(t.script)}</pre>`).join('')}
          </div>
        </div>

        <div class="ios-section-header"><span>Preguntas de comprensión</span></div>
        <div class="ios-group">
          ${active.questions.map(q => `
            <div class="ex-cell">
              <div class="ex-prompt"><strong>${q.num}.</strong> ${escapeHtml(q.question)}</div>
              <div class="ex-controls">
                <input class="ios-input" type="text" placeholder="Tus notas…" />
                <button class="ios-btn ios-btn-sm ios-btn-tinted" data-lqpeek="${q.num}">${ico('eye', 15)}<span>Espiar</span></button>
              </div>
              <div class="peek-answer blurred" id="lqans-${q.num}" data-pinned="0"><strong>${escapeHtml(q.answer)}</strong></div>
            </div>
          `).join('')}
        </div>
      `;
      container.innerHTML = html;

      $('#lPlaySlow')?.addEventListener('click', () => { showToast('Reproduciendo lento (0.72x)'); speakGerman(fullText, { rate: 0.72, stripSpeaker: true, onError: showToast }); });
      $('#lPlayNorm')?.addEventListener('click', () => { showToast('Reproduciendo normal'); speakGerman(fullText, { rate: 0.96, stripSpeaker: true, onError: showToast }); });
      $('#lStop')?.addEventListener('click', () => { stopSpeaking(); showToast('Audio detenido'); });
      $('#lChkDone')?.addEventListener('click', () => {
        const now = toggleExerciseCompleted(active.id);
        haptic(12);
        showToast(now ? `Guion ${active.code} completado` : 'Marcado pendiente');
        renderListeningView(container, listening, hideDone);
      });
      $('#lCopyScript')?.addEventListener('click', () => {
        copyText(`Lee este guion en alemán en 2 velocidades (lento y normal) sin mostrar el texto y hazme las preguntas una por una:\n\n${fullText}\n\nPreguntas:\n${active.questions.map(q => `${q.num}. ${q.question}`).join('\n')}`, 'Guion copiado para Voice Mode');
      });
      const sBox = $('#lScriptBox');
      attachHoldPeek($('#lPeekScript'), sBox, {
        onTogglePin: () => {
          const pin = sBox.dataset.pinned === '1' ? '0' : '1';
          sBox.dataset.pinned = pin;
          sBox.classList.toggle('blurred', pin === '0');
        },
      });
      $$('[data-lqpeek]', container).forEach(b => {
        const box = $(`#lqans-${b.dataset.lqpeek}`, container);
        attachHoldPeek(b, box, {
          onTogglePin: () => {
            const pin = box.dataset.pinned === '1' ? '0' : '1';
            box.dataset.pinned = pin;
            box.classList.toggle('blurred', pin === '0');
          },
        });
      });
    } else {
      container.innerHTML = html;
    }
    $('#lSel')?.addEventListener('change', (e) => { stopSpeaking(); ui.listenActiveId = e.target.value; renderListeningView(container, listening, hideDone); });
  } else if (ui.listenSubMode === 'dictados') {
    const visible = listening.dictations.filter(d => !hideDone || !st.completedExercises[d.id]);
    const active = visible.find(d => d.id === ui.listenActiveId) || visible[0] || null;
    if (active) ui.listenActiveId = active.id;

    html += visible.length ? `
      <div class="ios-card" style="padding:12px;">
        <select class="ios-select" id="dSel">
          ${visible.map(d => `<option value="${d.id}" ${active && d.id === active.id ? 'selected' : ''}>${st.completedExercises[d.id] ? '✓ ' : ''}Diktat ${d.number} (${d.level}) — ${escapeHtml(d.title)}</option>`).join('')}
        </select>
      </div>
    ` : `<div class="ios-card empty-ios"><p>Completaste los 5 dictados.</p></div>`;

    if (active) {
      const done = Boolean(st.completedExercises[active.id]);
      html += `
        <div class="ios-card">
          <div class="row-between mb-8">
            <div>
              <h3 style="margin:0 0 4px;">Diktat ${active.number} — ${escapeHtml(active.title)}</h3>
              <div class="muted">${escapeHtml(active.orthoFocus)}</div>
            </div>
            <button class="ios-check ${done ? 'checked' : ''}" id="dChkDone">${ico('check', 14)}</button>
          </div>
        </div>
        <div class="ios-group">
          ${active.sentences.map(s => `
            <div class="ex-cell">
              <div class="row-between mb-8">
                <strong>Oración ${s.num}</strong>
                <div class="btn-row">
                  <button class="ios-btn ios-btn-sm ios-btn-primary" data-dslow="${s.num}">${ico('slow', 14)}<span>Lento</span></button>
                  <button class="ios-btn ios-btn-sm ios-btn-tinted" data-dnorm="${s.num}">${ico('volume', 14)}<span>Normal</span></button>
                </div>
              </div>
              <div class="ex-controls">
                <input class="ios-input" id="dinp-${s.num}" type="text" placeholder="Escribe exactamente lo que escuches…" />
                <button class="ios-btn ios-btn-sm" data-dchk="${s.num}">Revisar</button>
              </div>
              <div class="peek-answer hidden" id="dres-${s.num}"></div>
            </div>
          `).join('')}
        </div>
      `;
      container.innerHTML = html;
      $('#dSel')?.addEventListener('change', (e) => { stopSpeaking(); ui.listenActiveId = e.target.value; renderListeningView(container, listening, hideDone); });
      $('#dChkDone')?.addEventListener('click', () => {
        const now = toggleExerciseCompleted(active.id);
        haptic(12);
        showToast(now ? `Diktat ${active.number} completado` : 'Marcado pendiente');
        renderListeningView(container, listening, hideDone);
      });
      $$('[data-dslow]', container).forEach(b => b.addEventListener('click', () => {
        const s = active.sentences.find(x => x.num === Number(b.dataset.dslow));
        if (s) speakGerman(s.text, { rate: 0.68, onError: showToast });
      }));
      $$('[data-dnorm]', container).forEach(b => b.addEventListener('click', () => {
        const s = active.sentences.find(x => x.num === Number(b.dataset.dnorm));
        if (s) speakGerman(s.text, { rate: 0.94, onError: showToast });
      }));
      $$('[data-dchk]', container).forEach(b => b.addEventListener('click', () => {
        const num = Number(b.dataset.dchk);
        const s = active.sentences.find(x => x.num === num);
        const userVal = ($(`#dinp-${num}`)?.value || '').trim();
        const box = $(`#dres-${num}`);
        const exact = userVal.toLowerCase().replace(/[.,!?]/g, '') === s.text.toLowerCase().replace(/[.,!?]/g, '');
        haptic(exact ? 10 : 18);
        box.innerHTML = `<strong>${exact ? 'Coincidencia exacta' : 'Texto oficial'}</strong><div>${escapeHtml(s.text)}</div>`;
        box.classList.remove('hidden');
      }));
    } else {
      container.innerHTML = html;
    }
  } else {
    container.innerHTML = html + `<div class="ios-card md-body">${renderMarkdown(listening.optionalResourcesMd)}</div>`;
  }

  $$('[data-lsub]', container).forEach(b => b.addEventListener('click', () => {
    stopSpeaking();
    ui.listenSubMode = b.dataset.lsub;
    ui.listenActiveId = null;
    renderListeningView(container, listening, hideDone);
  }));
}

// ============================================================================
// TAB 5: VOZ E IA (Prompts + Voice Commands)
// ============================================================================
async function renderPrompts(main) {
  const [{ prompts }, { units, voiceCommands }] = await Promise.all([loadJson('prompts'), loadJson('index')]);
  const selUnit = units.find(u => u.tag === ui.promptTag) || units[0];
  const filtered = prompts.filter(p => ui.promptMode === 'all' || p.mode === ui.promptMode);

  updateNavbarChrome('Voz e IA', { showBack: false });

  main.innerHTML = `
    <div class="large-title-wrap">
      <div>
        <h1 class="large-title">Voz e IA</h1>
        <p class="large-subtitle">Prompts pre-rellenados y comandos de Voice Mode</p>
      </div>
    </div>

    <div class="ios-card" style="padding:12px;">
      <div class="muted mb-8" style="font-size:0.78rem;font-weight:600;text-transform:uppercase;">Unidad activa para pre-rellenar</div>
      <select class="ios-select" id="pUnitSel">
        ${units.map(u => `<option value="${escapeHtml(u.tag)}" ${u.tag === selUnit.tag ? 'selected' : ''}>${escapeHtml(u.tag)} — ${escapeHtml(u.title)} (${u.level})</option>`).join('')}
      </select>
    </div>

    <div class="ios-segmented">
      <button class="ios-seg-btn ${ui.promptMode === 'all' ? 'active' : ''}" data-pmode="all">Todos (7)</button>
      <button class="ios-seg-btn ${ui.promptMode === 'Pantalla' ? 'active' : ''}" data-pmode="Pantalla">Pantalla</button>
      <button class="ios-seg-btn ${ui.promptMode === 'Voice Mode' ? 'active' : ''}" data-pmode="Voice Mode">Voice Mode</button>
    </div>

    <div class="ios-group">
      ${filtered.map(p => {
        const filled = p.copyPrompt
          .replace(/\[ETIQUETA_UNIDAD[^\]]*\]/g, `${selUnit.tag} ${selUnit.title}`)
          .replace(/\[NIVEL[^\]]*\]/g, selUnit.level);
        return `
          <div class="ex-cell">
            <div class="row-between mb-8">
              <div>
                <span class="ios-tag ${p.mode === 'Voice Mode' ? 'ios-tag-a2' : ''}">${escapeHtml(p.mode)}</span>
                <div style="font-weight:600;font-size:0.98rem;margin-top:4px;">${escapeHtml(p.title)}</div>
              </div>
              ${filled ? `<button class="ios-btn ios-btn-primary ios-btn-sm" data-pcopy="${p.id}">${ico('copy', 15)}<span>Copiar</span></button>` : ''}
            </div>
            <div class="md-body muted">${renderMarkdown(p.purposeMd)}</div>
            ${filled ? `
              <details class="mt-8">
                <summary class="muted" style="cursor:pointer;font-weight:500;">Ver prompt pre-rellenado (${escapeHtml(selUnit.tag)})</summary>
                <pre class="prompt-code">${escapeHtml(filled)}</pre>
              </details>
            ` : ''}
          </div>
        `;
      }).join('')}
    </div>

    <div class="ios-section-header"><span>5 Comandos Verbales en Vivo</span></div>
    <div class="ios-group">
      ${voiceCommands.map(vc => `
        <div class="ios-row no-icon">
          <div class="ios-row-main">
            <div class="ios-row-title" style="color:var(--blue);">"${escapeHtml(vc.cmd)}"</div>
            <div class="ios-row-sub">${escapeHtml(vc.desc)}</div>
          </div>
          <button class="ios-btn ios-btn-sm" data-vsay="${escapeHtml(vc.cmd)}" aria-label="Pronunciar">${ico('volume', 15)}</button>
        </div>
      `).join('')}
    </div>
  `;

  $('#pUnitSel')?.addEventListener('change', (e) => { ui.promptTag = e.target.value; renderPrompts(main); });
  $$('[data-pmode]', main).forEach(b => b.addEventListener('click', () => { ui.promptMode = b.dataset.pmode; renderPrompts(main); }));
  $$('[data-vsay]', main).forEach(b => b.addEventListener('click', () => speakGerman(b.dataset.vsay, { rate: 0.9 })));
  $$('[data-pcopy]', main).forEach(b => b.addEventListener('click', () => {
    const p = prompts.find(x => x.id === b.dataset.pcopy);
    if (!p) return;
    const filled = p.copyPrompt
      .replace(/\[ETIQUETA_UNIDAD[^\]]*\]/g, `${selUnit.tag} ${selUnit.title}`)
      .replace(/\[NIVEL[^\]]*\]/g, selUnit.level);
    copyText(filled, `Prompt copiado (${selUnit.tag})`);
  }));
}

// ============================================================================
// iOS Bottom Sheets: Search & Progress / Settings (with Hold-to-Reset)
// ============================================================================
function openModal(title, bodyHtml) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modalBackdrop').classList.remove('hidden');
}

function closeModal() {
  $('#modalBackdrop').classList.add('hidden');
}

async function openSearchSheet() {
  const [idx, fcData] = await Promise.all([loadJson('index'), loadJson('flashcards')]);
  openModal('Buscar en el curso', `
    <input class="ios-input mb-12" id="gSearchInp" placeholder="Perfekt, Flughafen, Konjunktiv, der Arzt…" autofocus />
    <div id="gSearchOut" class="muted">Escribe 2 o más letras para buscar en 60 unidades y ${fcData.flashcards.length} tarjetas.</div>
  `);
  const inp = $('#gSearchInp');
  inp?.focus();
  inp?.addEventListener('input', () => {
    const q = inp.value.trim().toLowerCase();
    const out = $('#gSearchOut');
    if (q.length < 2) { out.innerHTML = 'Escribe al menos 2 letras…'; return; }

    const uHits = idx.units.filter(u => u.tag.toLowerCase().includes(q) || u.title.toLowerCase().includes(q) || u.summary.toLowerCase().includes(q)).slice(0, 10);
    const fHits = fcData.flashcards.filter(fc => fc.front.toLowerCase().includes(q) || fc.back.toLowerCase().includes(q)).slice(0, 15);

    let html = '';
    if (uHits.length) {
      html += `<div class="ios-section-header" style="padding-top:4px;"><span>Unidades (${uHits.length})</span></div><div class="ios-group">`;
      html += uHits.map(u => `
        <button class="ios-row clickable no-icon" data-su="${escapeHtml(u.tag)}">
          <div class="ios-row-main">
            <div class="ios-row-title"><span class="ios-tag ${u.level === 'A2' ? 'ios-tag-a2' : ''}">${escapeHtml(u.tag)}</span> ${escapeHtml(u.title)}</div>
            <div class="ios-row-sub">${escapeHtml(u.summary)}</div>
          </div>
          <span class="ios-chevron">${ico('chevronRight', 18)}</span>
        </button>
      `).join('') + `</div>`;
    }
    if (fHits.length) {
      html += `<div class="ios-section-header"><span>Vocabulario (${fHits.length})</span></div><div class="ios-group">`;
      html += fHits.map(fc => `
        <div class="ios-row no-icon">
          <div class="ios-row-main">
            <div class="ios-row-title"><span class="ios-tag gender-${fc.gender}">${escapeHtml(fc.front)}</span></div>
            <div class="ios-row-sub">${escapeHtml(fc.back)} · ${escapeHtml(fc.tag)}</div>
          </div>
          <button class="ios-btn ios-btn-sm" data-sf="${escapeHtml(fc.front)}">${ico('volume', 15)}</button>
        </div>
      `).join('') + `</div>`;
    }
    out.innerHTML = html || '<p class="empty-ios">Sin resultados.</p>';

    $$('[data-su]', out).forEach(b => b.addEventListener('click', () => { closeModal(); openUnitReader(b.dataset.su, 'Buscar'); }));
    $$('[data-sf]', out).forEach(b => b.addEventListener('click', () => speakGerman(b.dataset.sf, { rate: 0.92 })));
  });
}

async function openProgressSheet() {
  const [idx, fcData] = await Promise.all([loadJson('index'), loadJson('flashcards')]);
  const st = getState();
  const a1 = idx.units.filter(u => u.level === 'A1');
  const a2 = idx.units.filter(u => u.level === 'A2');
  const a1Done = a1.filter(u => st.completedUnits[u.tag]).length;
  const a2Done = a2.filter(u => st.completedUnits[u.tag]).length;
  const fcMastered = fcData.flashcards.filter(fc => isCardMastered(fc.id)).length;
  const due = getDueCount(fcData.flashcards);

  openModal('Progreso y Ajustes', `
    <div class="ios-group">
      <div class="ios-row no-icon">
        <div class="ios-row-main">
          <div class="ios-row-title">Nivel A1 y CENLEX</div>
          <div class="ios-progress mt-8"><div class="ios-progress-fill" style="width:${Math.round(a1Done / a1.length * 100)}%"></div></div>
        </div>
        <div class="ios-row-trail tnum">${a1Done}/${a1.length}</div>
      </div>
      <div class="ios-row no-icon">
        <div class="ios-row-main">
          <div class="ios-row-title">Nivel A2 (Canva)</div>
          <div class="ios-progress mt-8"><div class="ios-progress-fill green" style="width:${Math.round(a2Done / a2.length * 100)}%"></div></div>
        </div>
        <div class="ios-row-trail tnum">${a2Done}/${a2.length}</div>
      </div>
      <div class="ios-row no-icon">
        <div class="ios-row-main">
          <div class="ios-row-title">Flashcards dominadas</div>
          <div class="ios-row-sub">${Object.keys(st.srs).length} vistas · ${due} pendientes hoy</div>
        </div>
        <div class="ios-row-trail tnum">${fcMastered}/${fcData.flashcards.length}</div>
      </div>
      <div class="ios-row no-icon">
        <div class="ios-row-main">
          <div class="ios-row-title">Ejercicios completados</div>
          <div class="ios-row-sub">Racha actual: ${st.streak.current} día(s)</div>
        </div>
        <div class="ios-row-trail tnum">${Object.keys(st.completedExercises).length}</div>
      </div>
    </div>

    <div class="ios-section-header"><span>Aspecto y Respaldo</span></div>
    <div class="ios-group">
      <div class="ios-row no-icon">
        <div class="ios-row-main"><div class="ios-row-title">Modo oscuro OLED</div></div>
        <label class="ios-switch">
          <input type="checkbox" id="swDarkMode" ${st.settings.theme === 'dark' ? 'checked' : ''} />
          <span class="ios-switch-slider"></span>
        </label>
      </div>
      <button class="ios-row clickable no-icon" id="btnExportJson">
        <div class="ios-row-main"><div class="ios-row-title" style="color:var(--blue);">Exportar respaldo (.json)</div></div>
        <div class="ios-row-trail" style="color:var(--blue);">${ico('download', 18)}</div>
      </button>
      <label class="ios-row clickable no-icon" style="cursor:pointer;">
        <div class="ios-row-main"><div class="ios-row-title" style="color:var(--blue);">Importar respaldo (.json)</div></div>
        <div class="ios-row-trail" style="color:var(--blue);">${ico('upload', 18)}</div>
        <input type="file" id="inpImportJson" accept="application/json" style="display:none;" />
      </label>
    </div>

    <div class="mt-12">
      <button class="ios-btn ios-btn-red hold-btn hold-danger ios-btn-full" id="btnHoldReset">
        <span class="hold-fill"></span>
        ${ico('trash', 17)}
        <span>Mantener 1.5s para reiniciar progreso</span>
      </button>
    </div>
  `);

  $('#swDarkMode')?.addEventListener('change', (e) => {
    updateSetting('theme', e.target.checked ? 'dark' : 'light');
    applyTheme();
  });
  $('#btnExportJson')?.addEventListener('click', () => {
    const blob = new Blob([exportProgressJson()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `deutsch-progreso-${todayStr()}.json`;
    a.click();
    showToast('Respaldo descargado');
  });
  $('#inpImportJson')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      importProgressJson(await file.text());
      showToast('Progreso restaurado');
      closeModal();
      renderCurrentTab();
    } catch (err) {
      showToast(`Error: ${err.message}`);
    }
  });
  attachHoldConfirm($('#btnHoldReset'), {
    duration: 1500,
    onComplete: () => {
      resetAllProgress();
      ui.fcQueue = [];
      showToast('Progreso reiniciado');
      closeModal();
      renderCurrentTab();
    },
  });
}

// ============================================================================
// Bootstrap
// ============================================================================
async function init() {
  hydrateStaticIcons();
  applyTheme();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Collapse iOS Large Title cleanly on scroll
  window.addEventListener('scroll', () => {
    $('#iosNavbar')?.classList.toggle('scrolled', window.scrollY > 36);
  }, { passive: true });

  $$('[data-tab]').forEach(btn => btn.addEventListener('click', () => {
    haptic(6);
    switchTab(btn.dataset.tab);
  }));
  $('#btnBack')?.addEventListener('click', goBack);
  $('#btnTheme')?.addEventListener('click', () => {
    const next = getState().settings.theme === 'dark' ? 'light' : 'dark';
    updateSetting('theme', next);
    applyTheme();
    haptic(8);
  });
  $('#btnSearch')?.addEventListener('click', openSearchSheet);
  $('#btnProgress')?.addEventListener('click', openProgressSheet);
  $('#modalClose')?.addEventListener('click', closeModal);
  $('#modalBackdrop')?.addEventListener('click', (e) => { if (e.target === $('#modalBackdrop')) closeModal(); });
  $('#ctxBackdrop')?.addEventListener('click', (e) => { if (e.target === $('#ctxBackdrop')) $('#ctxBackdrop').classList.add('hidden'); });

  await loadJson('index');
  const next = getNextUnit();
  if (next) {
    ui.guideId = next.guideId || 'a1-01';
    ui.sectionId = next.sectionId || 'A1-i01';
    ui.promptTag = next.tag;
  }
  await renderCurrentTab();
}

init();
