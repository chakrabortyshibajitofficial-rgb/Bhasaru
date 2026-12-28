/* =========================================================================
   Bhasaru · ভাষারু — Dynamic Modular Web App (Netlify Drop -> WebIntoApp)
   Founder: Shibajit Chakraborty (শিবাজীৎ চক্রবর্ত্তী)
   Architecture:
     - Network-first fetch of data/catalog.json + modules (?v=timestamp, no-store)
     - Offline fallback stored in localStorage ('bhasaru_cache_v1')
     - Progress & daily study timer stored safely in localStorage ('bhasaru_state_v1')
     - Updating JSON / adding chapters on Netlify updates existing APKs live!
   ========================================================================= */

(() => {
  const STATE_KEY = 'bhasaru_state_v1';
  const CACHE_KEY = 'bhasaru_cache_v1';
  const IDLE_LIMIT_MS = 120000; // 2-minute idle pause
  const HEARTBEAT_MS = 5000;    // Save every 5s
  const MAX_JUMP_SEC = 10;      // Cap sleep/wake jumps

  const todayKey = () => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const defaultState = () => ({
    profile: null, // { name, level, goalMin, createdAt }
    founderNotesSeen: false,
    streak: 1,
    lastActiveDate: todayKey(),
    xp: 0,
    hearts: 5,
    completedEpisodes: [], // ['mp_c1_e1', ...]
    learnedCompIds: [],    // ['ch01_ows::Biology', ...]
    usage: {}              // { '2026-12-28': { totalSec, storySec, quizSec, compSec } }
  });

  function loadState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return defaultState();
      const s = Object.assign(defaultState(), JSON.parse(raw));
      const today = todayKey();
      if (s.lastActiveDate !== today) {
        const prev = new Date(s.lastActiveDate + 'T00:00:00');
        const cur = new Date(today + 'T00:00:00');
        const diffDays = Math.round((cur - prev) / 86400000);
        if (diffDays === 1) s.streak = (s.streak || 0) + 1;
        else if (diffDays > 1) s.streak = 1;
        s.lastActiveDate = today;
        s.hearts = 5;
      }
      return s;
    } catch {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
    } catch {}
  }

  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      return raw ? JSON.parse(raw) : { files: {}, contentVersion: null, lastSynced: null };
    } catch {
      return { files: {}, contentVersion: null, lastSynced: null };
    }
  }

  function saveCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {}
  }

  let state = loadState();
  let cache = loadCache();
  let catalog = null;
  let founderNotes = null;
  let storyChapters = {};  // { 1: json, 2: json, ... }
  let compData = {};       // { ch01_ows: json, ch02_idioms: json }
  let syncStatus = 'offline'; // 'online' | 'offline'

  // UI view state
  let activeTab = 'story'; // story | comp | words | time | founder
  let storyView = 'path';  // path | read | quiz
  let currentEp = null;
  let readerMode = 'card'; // card | full
  let cardIdx = 0;
  let hideEnglish = false;
  let selectedVocab = null;

  // Quiz state (story & comp)
  let quizCtx = null;

  // Comp English UI state
  let compChapterId = 'ch01_ows';
  let compCat = 'All';
  let compFixedOnly = false;
  let compMode = 'cards'; // cards | list | quiz
  let compCardIdx = 0;
  let compFlipped = false;
  let compQuizSource = 'mcqs'; // mcqs | bank
  let compQuizSize = 10;

  // Words search state
  let wordQuery = '';
  let wordFilter = 'all';

  // Carousel state
  let carouselIdx = 0;

  // =========================================================================
  // ACCURATE DAILY USAGE TRACKER (visibilitychange + pagehide + blur/focus)
  // =========================================================================
  let lastActivityAt = Date.now();
  let lastTickAt = Date.now();
  let timerPaused = false;
  let isSpeaking = false;

  function markActive() {
    lastActivityAt = Date.now();
  }

  ['pointerdown', 'touchstart', 'keydown', 'scroll', 'input'].forEach(ev => {
    window.addEventListener(ev, markActive, { passive: true });
  });

  function ensureTodayUsage() {
    const k = todayKey();
    if (!state.usage[k]) {
      state.usage[k] = { totalSec: 0, storySec: 0, quizSec: 0, compSec: 0 };
    }
    // Prune older than 90 days
    const keys = Object.keys(state.usage).sort();
    while (keys.length > 90) {
      delete state.usage[keys.shift()];
    }
    return state.usage[k];
  }

  function currentTimerBucket() {
    if (activeTab === 'story') return storyView === 'quiz' ? 'quizSec' : 'storySec';
    if (activeTab === 'comp') return 'compSec';
    return null;
  }

  function commitTick() {
    const now = Date.now();
    if (timerPaused || document.visibilityState === 'hidden') {
      lastTickAt = now;
      return;
    }
    const idleMs = now - lastActivityAt;
    if (idleMs > IDLE_LIMIT_MS && !isSpeaking) {
      lastTickAt = now;
      return;
    }
    const deltaSec = Math.min(MAX_JUMP_SEC, Math.max(0, Math.floor((now - lastTickAt) / 1000)));
    if (deltaSec <= 0) return;
    lastTickAt = now;
    const u = ensureTodayUsage();
    u.totalSec += deltaSec;
    const bucket = currentTimerBucket();
    if (bucket) u[bucket] += deltaSec;
    saveState();
    updateHeaderStats();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      commitTick();
      timerPaused = true;
    } else {
      timerPaused = false;
      lastTickAt = Date.now();
      lastActivityAt = Date.now();
    }
  });
  // Mobile/WebView fallbacks (avoid unload/beforeunload)
  window.addEventListener('pagehide', () => { commitTick(); timerPaused = true; });
  window.addEventListener('blur', () => { commitTick(); timerPaused = true; });
  window.addEventListener('focus', () => { timerPaused = false; lastTickAt = Date.now(); lastActivityAt = Date.now(); });

  setInterval(commitTick, HEARTBEAT_MS);

  // =========================================================================
  // HELPERS
  // =========================================================================
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function fmtDur(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${r}s`;
    return `${r}s`;
  }

  function fmtShortMin(sec) {
    const m = Math.floor((sec || 0) / 60);
    return m >= 60 ? `${Math.floor(m / 60)}h${m % 60}m` : `${m}m`;
  }

  function showToast(msg, ms = 2600) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add('hidden'), ms);
  }

  function speakText(text, rate = 1) {
    try {
      if (!('speechSynthesis' in window)) {
        showToast('Audio voice unavailable on this device.');
        return;
      }
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-IN';
      u.rate = rate;
      u.onstart = () => { isSpeaking = true; markActive(); };
      u.onend = () => { isSpeaking = false; };
      u.onerror = () => { isSpeaking = false; };
      window.speechSynthesis.speak(u);
    } catch {
      isSpeaking = false;
      showToast('Could not play audio here.');
    }
  }

  function updateHeaderStats() {
    const u = ensureTodayUsage();
    const elTime = document.getElementById('stat-time');
    if (elTime) elTime.textContent = fmtShortMin(u.totalSec);
    const elStreak = document.getElementById('stat-streak');
    if (elStreak) elStreak.textContent = state.streak;
    const elXp = document.getElementById('stat-xp');
    if (elXp) elXp.textContent = state.xp;
    const elHearts = document.getElementById('stat-hearts');
    if (elHearts) elHearts.textContent = state.hearts;
    const elVer = document.getElementById('header-ver');
    if (elVer && catalog) elVer.textContent = catalog.contentVersion;
  }

  // =========================================================================
  // NETWORK-FIRST DYNAMIC JSON LOADER (for live Netlify -> APK updates!)
  // =========================================================================
  async function fetchJsonSmart(path, forceFresh = true) {
    const bust = forceFresh ? `?v=${Date.now()}` : '';
    try {
      const res = await fetch(path + bust, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      cache.files[path] = data;
      syncStatus = 'online';
      return { data, fromNetwork: true };
    } catch (e) {
      if (cache.files[path]) {
        syncStatus = 'offline';
        return { data: cache.files[path], fromNetwork: false };
      }
      throw e;
    }
  }

  async function syncAllContent(isManual = false) {
    const statusEl = document.getElementById('loading-status');
    const prevVer = cache.contentVersion;
    try {
      if (statusEl) statusEl.textContent = 'Checking latest lessons…';
      const catRes = await fetchJsonSmart('data/catalog.json', true);
      catalog = catRes.data;

      const fnRes = await fetchJsonSmart(catalog.founderNotesFile || 'data/founder_notes.json', true);
      founderNotes = fnRes.data;

      const storyObj = catalog.stories[0];
      const unlockedStoryChs = (storyObj.chapters || []).filter(c => c.unlocked && c.file);
      const loadedStories = await Promise.all(
        unlockedStoryChs.map(c => fetchJsonSmart(c.file, true).then(r => ({ num: c.chapter, data: r.data })))
      );
      storyChapters = {};
      loadedStories.forEach(x => { storyChapters[x.num] = x.data; });

      const unlockedComp = (catalog.compEnglish.chapters || []).filter(c => c.unlocked && c.file);
      const loadedComp = await Promise.all(
        unlockedComp.map(c => fetchJsonSmart(c.file, true).then(r => ({ id: c.id, data: r.data })))
      );
      compData = {};
      loadedComp.forEach(x => { compData[x.id] = x.data; });

      if (catRes.fromNetwork) {
        cache.contentVersion = catalog.contentVersion;
        cache.lastSynced = new Date().toLocaleString('en-IN');
        saveCache();
        if (prevVer && prevVer !== catalog.contentVersion) {
          showToast(`New lessons synced (v${catalog.contentVersion})!`, 3200);
        } else if (isManual) {
          showToast(`Up to date — v${catalog.contentVersion}`, 2400);
        }
      } else if (isManual) {
        showToast('Offline — showing saved lessons.', 2600);
      }
      updateHeaderStats();
      return true;
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Could not load lessons. Connect once & retry.';
      if (isManual) showToast('Sync failed — check internet.', 2600);
      return false;
    }
  }

  // =========================================================================
  // FOUNDER NOTES (MANDATORY POST-SIGNUP CAROUSEL + RANDOM LOAD BANNER)
  // =========================================================================
  function getPopulatedNotes() {
    if (!founderNotes || !Array.isArray(founderNotes.notes)) return [];
    if (founderNotes.skipEmptySlots) {
      return founderNotes.notes.filter(n => (n.en && n.en.trim()) || (n.bn && n.bn.trim()));
    }
    return founderNotes.notes;
  }

  function startFounderCarousel() {
    const list = getPopulatedNotes();
    if (!list.length) {
      state.founderNotesSeen = true;
      saveState();
      enterMainApp();
      return;
    }
    carouselIdx = 0;
    document.getElementById('founder-carousel').classList.remove('hidden');
    renderCarouselSlide();
  }

  function renderCarouselSlide() {
    const list = getPopulatedNotes();
    const n = list[carouselIdx];
    const dots = document.getElementById('carousel-dots');
    dots.innerHTML = list.map((_, i) => `<div class="carousel-dot ${i <= carouselIdx ? 'active' : ''}"></div>`).join('');
    document.getElementById('carousel-counter').textContent = `${carouselIdx + 1} / ${list.length}`;
    document.getElementById('carousel-en').textContent = n.en;
    document.getElementById('carousel-bn').textContent = n.bn;
    document.getElementById('carousel-author-en').textContent = '— ' + founderNotes.author.en;
    document.getElementById('carousel-author-bn').textContent = '— ' + founderNotes.author.bn;
    const btn = document.getElementById('carousel-next-btn');
    btn.textContent = carouselIdx < list.length - 1 ? 'I Read This — Next Note →' : 'Enter Bhasaru · শুরু করো →';
  }

  document.getElementById('carousel-next-btn').addEventListener('click', () => {
    const list = getPopulatedNotes();
    if (carouselIdx < list.length - 1) {
      carouselIdx++;
      renderCarouselSlide();
    } else {
      state.founderNotesSeen = true;
      saveState();
      document.getElementById('founder-carousel').classList.add('hidden');
      enterMainApp();
    }
  });

  function showRandomQuoteBanner(forceIdx = null) {
    const list = getPopulatedNotes();
    if (!list.length) return;
    const pick = forceIdx !== null ? list[forceIdx % list.length] : list[Math.floor(Math.random() * list.length)];
    document.getElementById('banner-en').textContent = `“${pick.en}”`;
    document.getElementById('banner-bn').textContent = pick.bn;
    document.getElementById('banner-author-en').textContent = founderNotes.author.en;
    document.getElementById('banner-author-bn').textContent = founderNotes.author.bn;
    const b = document.getElementById('random-quote-banner');
    b.classList.remove('hidden');
    b.dataset.idx = list.indexOf(pick);
  }

  document.getElementById('banner-shuffle').addEventListener('click', () => {
    const cur = parseInt(document.getElementById('random-quote-banner').dataset.idx || '0', 10);
    showRandomQuoteBanner(cur + 1);
  });
  document.getElementById('banner-close').addEventListener('click', () => {
    document.getElementById('random-quote-banner').classList.add('hidden');
  });

  // =========================================================================
  // SIGNUP & INIT
  // =========================================================================
  document.getElementById('signup-form').addEventListener('submit', e => {
    e.preventDefault();
    const name = document.getElementById('input-name').value.trim();
    if (!name) return;
    state.profile = {
      name,
      level: document.getElementById('input-level').value,
      goalMin: parseInt(document.getElementById('input-goal').value, 10) || 15,
      createdAt: todayKey()
    };
    state.founderNotesSeen = false;
    saveState();
    document.getElementById('signup-screen').classList.add('hidden');
    startFounderCarousel();
  });

  function enterMainApp() {
    updateHeaderStats();
    showRandomQuoteBanner();
    render();
  }

  document.getElementById('pill-time').addEventListener('click', () => switchTab('time'));
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  function switchTab(tab) {
    commitTick();
    activeTab = tab;
    if (tab === 'story' && storyView !== 'path') storyView = 'path';
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // =========================================================================
  // RENDER DISPATCH
  // =========================================================================
  function render() {
    const main = document.getElementById('main-content');
    if (activeTab === 'story') renderStory(main);
    else if (activeTab === 'comp') renderComp(main);
    else if (activeTab === 'words') renderWords(main);
    else if (activeTab === 'time') renderTime(main);
    else if (activeTab === 'founder') renderFounder(main);
  }

  // =========================================================================
  // TAB 1: STORY MODULE (মানুষ পিশাচ | The Human Ghoul)
  // =========================================================================
  function renderStory(main) {
    if (storyView === 'read' && currentEp) return renderReader(main);
    if (storyView === 'quiz' && quizCtx && quizCtx.mode === 'story') return renderQuiz(main);

    const storyMeta = catalog.stories[0];
    const doneCount = state.completedEpisodes.length;
    const totalEps = storyMeta.chapters.reduce((s, c) => s + (c.episodesCount || 0), 0);

    let html = `
      <div class="section-banner">
        <span class="badge-chip">SPOKEN ENGLISH · STORY PATH</span>
        <h2>${esc(storyMeta.title)} <span class="bn">| ${esc(storyMeta.titleBn)}</span></h2>
        <p>${esc(storyMeta.author)} · ${doneCount}/${totalEps} episodes done</p>
      </div>
    `;

    storyMeta.chapters.forEach(ch => {
      html += `<div class="chapter-header">
        <h3>Ch ${ch.chapter}: ${esc(ch.title)}</h3>
        <span class="bn tiny muted">${esc(ch.titleBn)}</span>
      </div>`;
      if (!ch.unlocked || !storyChapters[ch.chapter]) {
        html += `<div class="ep-card" style="opacity:.62;cursor:default;">
          <div class="ep-num" style="background:#9E9289;box-shadow:none;">🔒</div>
          <div class="ep-info">
            <p class="ep-title">${esc(ch.title)}</p>
            <p class="ep-sub bn">${esc(ch.titleBn)} · Drops live without APK reinstall</p>
          </div>
          <span class="badge-lock">SOON</span>
        </div>`;
        return;
      }
      storyChapters[ch.chapter].episodes.forEach(ep => {
        const isDone = state.completedEpisodes.includes(ep.id);
        html += `<div class="ep-card ${isDone ? 'done' : ''}" data-ep="${ep.chapter}:${ep.id}">
          <div class="ep-num">${isDone ? '✓' : ep.num}</div>
          <div class="ep-info">
            <p class="ep-title">Ep ${ep.num}: ${esc(ep.title)}</p>
            <p class="ep-sub bn">${esc(ep.titleBn)} · +${ep.xp} XP · ${ep.quiz.length} drills</p>
          </div>
          <span class="${isDone ? 'badge-live' : 'badge-fix'}">${isDone ? 'DONE' : 'PLAY'}</span>
        </div>`;
      });
    });

    main.innerHTML = html;
    main.querySelectorAll('.ep-card[data-ep]').forEach(el => {
      el.addEventListener('click', () => {
        const [chNum, epId] = el.dataset.ep.split(':');
        currentEp = storyChapters[chNum].episodes.find(e => e.id === epId);
        storyView = 'read';
        readerMode = 'card';
        cardIdx = 0;
        selectedVocab = null;
        render();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
    });
  }

  function renderReader(main) {
    const ep = currentEp;
    const paras = readerMode === 'full' ? ep.paragraphs : [ep.paragraphs[cardIdx]];

    let html = `
      <div class="reader-toolbar">
        <button id="btn-back-path" class="btn btn-ghost btn-sm">← Path</button>
        <button id="btn-toggle-mode" class="btn btn-ghost btn-sm">${readerMode === 'card' ? 'Full Story' : 'Card View'}</button>
        <button id="btn-toggle-en" class="btn btn-ghost btn-sm">${hideEnglish ? 'Show EN' : 'Hide EN'}</button>
      </div>
      <div class="card" style="padding:12px 14px;background:#FFF7EB;border-color:#EAD3AA;">
        <div class="tiny muted" style="font-weight:800;">CHAPTER ${ep.chapter} · EPISODE ${ep.num}</div>
        <div style="font-size:1.08rem;font-weight:900;">${esc(ep.title)} <span class="bn muted">(${esc(ep.titleBn)})</span></div>
      </div>
    `;

    paras.forEach((p, idx) => {
      const displayIdx = readerMode === 'full' ? idx + 1 : cardIdx + 1;
      html += `
        <div class="para-card">
          <div class="tiny muted" style="font-weight:800;margin-bottom:5px;">PART ${displayIdx} OF ${ep.paragraphs.length}</div>
          <p class="para-bn bn">${esc(p.bn)}</p>
          <p class="para-en ${hideEnglish ? 'blur' : ''}" data-unblur="1">${esc(p.en)}</p>
          <div class="audio-row">
            <button class="btn btn-ghost btn-sm" data-say="${idx}" data-rate="1">🔊 Listen</button>
            <button class="btn btn-ghost btn-sm" data-say="${idx}" data-rate="0.75">🐢 Slow</button>
          </div>
        </div>
      `;
    });

    if (readerMode === 'card') {
      html += `<div style="display:flex;gap:8px;margin-bottom:12px;">
        <button id="btn-prev-card" class="btn btn-ghost" style="flex:1;" ${cardIdx === 0 ? 'disabled' : ''}>← Prev</button>
        ${cardIdx < ep.paragraphs.length - 1
          ? `<button id="btn-next-card" class="btn btn-primary" style="flex:1;">Next Part →</button>`
          : `<button id="btn-start-quiz" class="btn btn-emerald" style="flex:1;">Start Quiz →</button>`}
      </div>`;
    }

    // Vocab Chips + Pronunciation hints
    html += `<div class="card">
      <div style="font-weight:900;font-size:.9rem;margin-bottom:4px;">Tap words for meaning & pronunciation · শব্দার্থ</div>
      <div class="vocab-chips">
        ${ep.vocab.map((v, i) => `<button class="vocab-chip" data-vi="${i}">${esc(v.word)}</button>`).join('')}
      </div>
      ${selectedVocab ? `<div class="vocab-pop">
        <strong>${esc(selectedVocab.word)}</strong> <span class="tiny muted">(${esc(selectedVocab.pos)})</span><br>
        <span class="bn"><strong>অর্থ:</strong> ${esc(selectedVocab.bn)}</span><br>
        <span class="bn"><strong>উচ্চারণ:</strong> ${esc(selectedVocab.pron)}</span>
        <button class="btn btn-ghost btn-sm" style="margin-left:8px;padding:3px 8px;" id="btn-say-vocab">🔊</button>
      </div>` : ''}
    </div>`;

    // Spoken / Cultural Tips
    ep.tips.forEach(t => {
      html += `<div class="tip-box"><strong>${esc(t.type)}:</strong> ${esc(t.text)}</div>`;
    });

    html += `<button id="btn-launch-quiz-bottom" class="btn btn-emerald btn-block" style="margin-top:6px;">Ready! Take Episode ${ep.num} Quiz (+${ep.xp} XP) →</button>`;

    main.innerHTML = html;

    main.querySelector('#btn-back-path').addEventListener('click', () => { storyView = 'path'; render(); });
    main.querySelector('#btn-toggle-mode').addEventListener('click', () => { readerMode = readerMode === 'card' ? 'full' : 'card'; render(); });
    main.querySelector('#btn-toggle-en').addEventListener('click', () => { hideEnglish = !hideEnglish; render(); });
    main.querySelectorAll('[data-unblur]').forEach(el => el.addEventListener('click', () => el.classList.toggle('blur')));
    main.querySelectorAll('[data-say]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.say, 10);
        const target = paras[idx];
        speakText(target.en, parseFloat(btn.dataset.rate));
      });
    });
    main.querySelectorAll('[data-vi]').forEach(btn => {
      btn.addEventListener('click', () => {
        selectedVocab = ep.vocab[parseInt(btn.dataset.vi, 10)];
        speakText(selectedVocab.word, 0.9);
        render();
      });
    });
    const sayV = main.querySelector('#btn-say-vocab');
    if (sayV) sayV.addEventListener('click', () => speakText(selectedVocab.word, 0.85));

    const prevC = main.querySelector('#btn-prev-card');
    if (prevC) prevC.addEventListener('click', () => { if (cardIdx > 0) { cardIdx--; render(); } });
    const nextC = main.querySelector('#btn-next-card');
    if (nextC) nextC.addEventListener('click', () => { if (cardIdx < ep.paragraphs.length - 1) { cardIdx++; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); } });

    const startQ = () => {
      const questions = ep.quiz.map(q => {
        const copy = JSON.parse(JSON.stringify(q));
        if (copy.options) copy.options = shuffle(copy.options);
        if (copy.words) copy.words = shuffle(copy.words);
        return copy;
      });
      quizCtx = {
        mode: 'story',
        title: `Ep ${ep.num}: ${ep.title}`,
        epId: ep.id,
        xpReward: ep.xp,
        questions,
        idx: 0,
        score: 0,
        missed: [],
        answered: false,
        lastCorrect: false,
        picked: null,
        arranged: [],
        matchLeftSel: null,
        matchRightOrder: null,
        matchedCount: 0,
        donePairs: [],
        finished: false
      };
      storyView = 'quiz';
      render();
      window.scrollTo({ top: 0, behavior: 'instant' });
    };
    const sq1 = main.querySelector('#btn-start-quiz');
    if (sq1) sq1.addEventListener('click', startQ);
    main.querySelector('#btn-launch-quiz-bottom').addEventListener('click', startQ);
  }

  // =========================================================================
  // SHARED QUIZ ENGINE (Story 6-types + Comp. English Shuffled MCQs)
  // =========================================================================
  function renderQuiz(main) {
    const qx = quizCtx;
    if (qx.finished) {
      const pct = Math.round((qx.score / qx.questions.length) * 100);
      main.innerHTML = `
        <div class="card center" style="padding:26px 18px;">
          <div style="font-size:2.8rem;margin-bottom:6px;">${pct >= 80 ? '🏆' : pct >= 50 ? '👏' : '💪'}</div>
          <h2 style="margin:0 0 6px;">Quiz Complete!</h2>
          <p class="muted small" style="margin:0 0 14px;">${esc(qx.title)}</p>
          <div class="mode-grid" style="margin-bottom:16px;">
            <div class="mode-box"><strong>${qx.score}/${qx.questions.length}</strong><span class="tiny muted">Score</span></div>
            <div class="mode-box"><strong>${pct}%</strong><span class="tiny muted">Accuracy</span></div>
            <div class="mode-box"><strong>+${qx.xpEarned}</strong><span class="tiny muted">XP</span></div>
          </div>
          ${qx.missed.length ? `<button id="btn-retry-missed" class="btn btn-amber btn-block" style="margin-bottom:8px;">Retry ${qx.missed.length} Missed Questions ↻</button>` : ''}
          <button id="btn-quiz-exit" class="btn btn-primary btn-block">${qx.mode === 'story' ? 'Back to Story Path' : 'Back to Comp. English'}</button>
        </div>
      `;
      const rm = main.querySelector('#btn-retry-missed');
      if (rm) rm.addEventListener('click', () => {
        qx.questions = shuffle(qx.missed).map(q => {
          const c = JSON.parse(JSON.stringify(q));
          if (c.options) c.options = shuffle(c.options);
          if (c.words) c.words = shuffle(c.words);
          return c;
        });
        qx.idx = 0; qx.score = 0; qx.missed = []; qx.answered = false; qx.finished = false;
        qx.picked = null; qx.arranged = []; qx.donePairs = []; qx.matchRightOrder = null; qx.matchLeftSel = null;
        render();
      });
      main.querySelector('#btn-quiz-exit').addEventListener('click', () => {
        quizCtx = null;
        if (qx.mode === 'story') storyView = 'path';
        else compMode = 'cards';
        render();
      });
      return;
    }

    const q = qx.questions[qx.idx];
    const progress = Math.round(((qx.idx) / qx.questions.length) * 100);
    let html = `
      <div class="quiz-top">
        <button id="btn-quiz-quit" class="btn btn-ghost btn-sm">✕</button>
        <div class="quiz-progress"><div style="width:${progress}%"></div></div>
        <span class="tiny muted" style="font-weight:800;">${qx.idx + 1}/${qx.questions.length}</span>
      </div>
      <div class="card">
        <div class="tiny" style="font-weight:900;color:var(--terracotta);text-transform:uppercase;margin-bottom:4px;">${esc(q.type || 'MCQ')}</div>
        <h3 style="margin:0 0 12px;font-size:1.05rem;">${esc(q.prompt)}</h3>
    `;

    if (q.type === 'arrange') {
      html += `<div class="tile-area" id="arrange-target">
        ${qx.arranged.map((wi, pos) => `<button class="word-tile" data-rm="${pos}">${esc(q.words[wi])}</button>`).join('')}
      </div>
      <div class="tile-bank">
        ${q.words.map((w, wi) => `<button class="word-tile ${qx.arranged.includes(wi) ? 'used' : ''}" data-add="${wi}">${esc(w)}</button>`).join('')}
      </div>`;
    } else if (q.type === 'match') {
      if (!qx.matchRightOrder) {
        qx.matchRightOrder = shuffle(q.pairs.map((_, i) => i));
      }
      html += `<div class="match-grid">
        <div>${q.pairs.map((p, i) => `<button class="match-btn ${qx.donePairs.includes(i) ? 'done' : qx.matchLeftSel === i ? 'sel' : ''}" style="width:100%;margin-bottom:7px;" data-ml="${i}">${esc(p[0])}</button>`).join('')}</div>
        <div>${qx.matchRightOrder.map(i => `<button class="match-btn bn ${qx.donePairs.includes(i) ? 'done' : ''}" style="width:100%;margin-bottom:7px;" data-mr="${i}">${esc(q.pairs[i][1])}</button>`).join('')}</div>
      </div>`;
    } else if (q.type === 'speak') {
      html += `<div style="background:#FFF8EB;border:1.5px solid #ECD084;border-radius:14px;padding:14px;font-size:1.05rem;font-weight:800;margin-bottom:10px;">
        “${esc(q.text)}”
      </div>
      <div style="display:flex;gap:8px;margin-bottom:8px;">
        <button id="btn-speak-demo" class="btn btn-ghost" style="flex:1;">🔊 Listen</button>
        <button id="btn-speak-slow" class="btn btn-ghost" style="flex:1;">🐢 Slow</button>
      </div>
      <p class="tiny muted">Read this aloud twice clearly, then tap Check / I Spoke It below.</p>`;
    } else {
      // meaning | fill | banglish | comp mcq
      html += q.options.map((opt, oi) => {
        let cls = 'quiz-opt';
        if (qx.answered) {
          if (opt === q.answer) cls += ' correct';
          else if (qx.picked === opt) cls += ' wrong';
        } else if (qx.picked === opt) cls += ' selected';
        return `<button class="${cls}" data-opt="${oi}" ${qx.answered ? 'disabled' : ''}>${esc(opt)}</button>`;
      }).join('');
    }

    if (qx.answered) {
      html += `<div class="feedback-box ${qx.lastCorrect ? 'ok' : 'bad'}">
        ${qx.lastCorrect ? '✓ Exact match!' : `✕ Correct answer: ${esc(q.answer ? (Array.isArray(q.answer) ? q.answer.join(' ') : q.answer) : 'Matched!')}`}
        ${q.explain || q.explainBn ? `<div class="bn" style="margin-top:4px;font-weight:600;">${esc(q.explain || q.explainBn)}</div>` : ''}
      </div>`;
    }

    if (!qx.answered) {
      if (q.type === 'match') {
        html += `<p class="tiny muted center">Tap matching English and Bengali pairs to continue.</p>`;
      } else if (q.type === 'speak') {
        html += `<button id="btn-check-q" class="btn btn-emerald btn-block">I Read It Aloud · সম্পন্ন ✓</button>`;
      } else {
        html += `<button id="btn-check-q" class="btn btn-primary btn-block">Check Answer</button>`;
      }
    } else {
      html += `<button id="btn-next-q" class="btn btn-emerald btn-block">${qx.idx < qx.questions.length - 1 ? 'Next Question →' : 'See Results →'}</button>`;
    }

    html += `</div>`;
    main.innerHTML = html;

    main.querySelector('#btn-quiz-quit').addEventListener('click', () => {
      quizCtx = null;
      if (qx.mode === 'story') storyView = 'path';
      else compMode = 'cards';
      render();
    });

    if (q.type === 'arrange') {
      main.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => {
        if (qx.answered) return;
        qx.arranged.push(parseInt(b.dataset.add, 10));
        render();
      }));
      main.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => {
        if (qx.answered) return;
        qx.arranged.splice(parseInt(b.dataset.rm, 10), 1);
        render();
      }));
    } else if (q.type === 'match') {
      main.querySelectorAll('[data-ml]').forEach(b => b.addEventListener('click', () => {
        qx.matchLeftSel = parseInt(b.dataset.ml, 10);
        render();
      }));
      main.querySelectorAll('[data-mr]').forEach(b => b.addEventListener('click', () => {
        const rightIdx = parseInt(b.dataset.mr, 10);
        if (qx.matchLeftSel === null) return;
        if (qx.matchLeftSel === rightIdx) {
          qx.donePairs.push(rightIdx);
          qx.matchLeftSel = null;
          if (qx.donePairs.length === q.pairs.length) {
            qx.answered = true;
            qx.lastCorrect = true;
            qx.score++;
          }
          render();
        } else {
          qx.matchLeftSel = null;
          state.hearts = Math.max(1, state.hearts - 1);
          saveState();
          updateHeaderStats();
          showToast('Not a match — try again!');
          render();
        }
      }));
    } else if (q.type === 'speak') {
      main.querySelector('#btn-speak-demo').addEventListener('click', () => speakText(q.text, 1));
      main.querySelector('#btn-speak-slow').addEventListener('click', () => speakText(q.text, 0.72));
    } else {
      main.querySelectorAll('[data-opt]').forEach(b => b.addEventListener('click', () => {
        qx.picked = q.options[parseInt(b.dataset.opt, 10)];
        render();
      }));
    }

    const chk = main.querySelector('#btn-check-q');
    if (chk) chk.addEventListener('click', () => {
      let ok = false;
      if (q.type === 'speak') {
        ok = true;
      } else if (q.type === 'arrange') {
        if (qx.arranged.length < q.words.length) return showToast('Tap all word tiles first.');
        const built = qx.arranged.map(i => q.words[i]).join(' ');
        ok = built === q.answer.join(' ');
      } else {
        if (qx.picked === null) return showToast('Pick an option first.');
        ok = qx.picked === q.answer;
      }
      qx.answered = true;
      qx.lastCorrect = ok;
      if (ok) qx.score++;
      else {
        qx.missed.push(q);
        state.hearts = Math.max(1, state.hearts - 1);
        saveState();
        updateHeaderStats();
      }
      render();
    });

    const nxt = main.querySelector('#btn-next-q');
    if (nxt) nxt.addEventListener('click', () => {
      if (qx.idx < qx.questions.length - 1) {
        qx.idx++;
        qx.answered = false;
        qx.picked = null;
        qx.arranged = [];
        qx.donePairs = [];
        qx.matchRightOrder = null;
        qx.matchLeftSel = null;
        render();
      } else {
        qx.finished = true;
        const bonus = qx.mode === 'story' ? (qx.xpReward || 25) : qx.score * 4;
        qx.xpEarned = bonus;
        state.xp += bonus;
        if (qx.mode === 'story' && qx.epId && !state.completedEpisodes.includes(qx.epId)) {
          state.completedEpisodes.push(qx.epId);
        }
        saveState();
        updateHeaderStats();
        render();
      }
    });
  }

  // =========================================================================
  // TAB 2: COMP. ENGLISH (ENGLISH SUBJECT ONLY — 450 Unique Entries + 100 MCQs)
  // =========================================================================
  function renderComp(main) {
    if (compMode === 'quiz' && quizCtx && quizCtx.mode === 'comp') return renderQuiz(main);

    const chapters = catalog.compEnglish.chapters;
    const ch = compData[compChapterId];
    if (!ch) return;

    const allItems = ch.items || [];
    const filtered = allItems.filter(it => {
      if (compCat !== 'All' && it.category !== compCat) return false;
      if (compFixedOnly && !it.fixed) return false;
      return true;
    });
    if (compCardIdx >= filtered.length) compCardIdx = 0;

    let html = `
      <div class="section-banner emerald">
        <span class="badge-chip">ENGLISH SUBJECT ONLY · WBCS / PANCHAYAT</span>
        <h2>Competitive English <span class="bn">| ইংরেজি</span></h2>
        <p>${esc(ch.title)} · ${ch.totalUnique} verified entries + ${ch.mcqs.length} MCQs</p>
      </div>
      <div class="shelf">
        ${chapters.map(c => `
          <button class="shelf-pill ${c.id === compChapterId ? 'active' : ''} ${c.unlocked ? '' : 'locked'}" data-ch="${c.id}" ${c.unlocked ? '' : 'disabled'}>
            <div class="tiny" style="font-weight:900;">CH ${c.chapter} ${c.unlocked ? '· LIVE' : '· 🔒'}</div>
            <div style="font-size:.86rem;font-weight:800;">${esc(c.title)}</div>
            <div class="bn tiny muted">${c.unlocked ? `${c.totalTerms} items · ${c.mcqCount} MCQs` : esc(c.titleBn)}</div>
          </button>
        `).join('')}
      </div>
      <div class="seg-toggle">
        <button class="seg-btn ${compMode === 'cards' ? 'active' : ''}" data-cm="cards">🃏 Flashcards</button>
        <button class="seg-btn ${compMode === 'list' ? 'active' : ''}" data-cm="list">📋 List (${filtered.length})</button>
        <button class="seg-btn ${compMode === 'quiz' ? 'active' : ''}" data-cm="quiz">⚡ Quiz</button>
      </div>
      <div class="chip-row">
        <button class="filter-chip ${compCat === 'All' && !compFixedOnly ? 'active' : ''}" data-cat="All">All (${allItems.length})</button>
        <button class="filter-chip ${compFixedOnly ? 'active' : ''}" id="chip-fixed">🛠 Book Fixes (${allItems.filter(x => x.fixed).length})</button>
        ${ch.categories.map(cat => `<button class="filter-chip ${compCat === cat ? 'active' : ''}" data-cat="${esc(cat)}">${esc(cat)}</button>`).join('')}
      </div>
    `;

    if (compMode === 'cards') {
      if (!filtered.length) {
        html += `<div class="card center muted">No items match this filter.</div>`;
      } else {
        const it = filtered[compCardIdx];
        const termKey = `${ch.id}::${it.word || it.idiom}`;
        const learned = state.learnedCompIds.includes(termKey);
        const titleWord = it.word || it.idiom;
        html += `
          <div class="tiny muted center" style="font-weight:800;">Card ${compCardIdx + 1} of ${filtered.length} · Tap card to flip</div>
          <div class="flip-wrap">
            <div class="flip-card ${compFlipped ? 'flipped' : ''}" id="flash-flip">
              <div class="flip-face flip-front">
                <span class="badge-chip" style="background:var(--surface-alt);color:var(--muted);">${esc(it.category)}</span>
                <div class="flash-word">${esc(titleWord)}</div>
                ${it.alt ? `<div class="tiny muted">Also: ${esc(it.alt)}</div>` : ''}
                ${it.fixed ? `<span class="badge-fix" style="margin-top:6px;">🛠 Book Corrected</span>` : ''}
                <div class="tiny muted" style="margin-top:10px;">Tap to reveal meaning →</div>
              </div>
              <div class="flip-face flip-back">
                <div style="font-size:.98rem;font-weight:800;color:#114B33;margin-bottom:6px;">${esc(it.meaningEn)}</div>
                <div class="bn" style="font-size:1.08rem;font-weight:700;color:var(--terracotta-dark);">${esc(it.meaningBn)}</div>
                ${it.note ? `<div class="tiny muted" style="margin-top:8px;">${esc(it.note)}</div>` : ''}
              </div>
            </div>
          </div>
          <div style="display:flex;gap:8px;margin-bottom:10px;">
            <button id="btn-fc-prev" class="btn btn-ghost" style="flex:1;">← Prev</button>
            <button id="btn-fc-say" class="btn btn-ghost">🔊</button>
            <button id="btn-fc-know" class="btn ${learned ? 'btn-emerald' : 'btn-amber'}" style="flex:1;">${learned ? 'Learned ✓' : 'Got It (+2 XP)'}</button>
            <button id="btn-fc-next" class="btn btn-primary" style="flex:1;">Next →</button>
          </div>
        `;
      }
    } else if (compMode === 'list') {
      html += filtered.map(it => {
        const titleWord = it.word || it.idiom;
        return `<div class="list-row">
          <div class="list-row-top">
            <strong style="color:var(--terracotta-dark);">${esc(titleWord)}</strong>
            ${it.fixed ? `<span class="badge-fix">FIXED</span>` : `<span class="tiny muted">${esc(it.category)}</span>`}
          </div>
          <div class="small" style="font-weight:700;">${esc(it.meaningEn)}</div>
          <div class="bn small muted">${esc(it.meaningBn)}</div>
          ${it.note ? `<div class="tiny" style="color:#8A5200;margin-top:3px;">ℹ ${esc(it.note)}</div>` : ''}
        </div>`;
      }).join('');
    } else {
      // Quiz setup
      html += `<div class="card">
        <h3 style="margin:0 0 8px;">Start Shuffled Practice Quiz</h3>
        <p class="tiny muted" style="margin:0 0 12px;">All 4 options are Fisher-Yates shuffled every round (eliminating the book's (a)/(b) & repeating letter-pattern biases!).</p>
        <label class="tiny" style="font-weight:800;">Question Source</label>
        <div style="display:flex;gap:6px;margin:6px 0 12px;">
          <button class="filter-chip ${compQuizSource === 'mcqs' ? 'active' : ''}" data-qs="mcqs">Official ${ch.mcqs.length} MCQs</button>
          <button class="filter-chip ${compQuizSource === 'bank' ? 'active' : ''}" data-qs="bank">Generate from ${filtered.length} Cards</button>
        </div>
        <label class="tiny" style="font-weight:800;">Round Length</label>
        <div style="display:flex;gap:6px;margin:6px 0 14px;">
          ${[5, 10, 20, 50].map(sz => `<button class="filter-chip ${compQuizSize === sz ? 'active' : ''}" data-sz="${sz}">${sz} Qs</button>`).join('')}
        </div>
        <button id="btn-start-comp-quiz" class="btn btn-emerald btn-block">Launch Shuffled Quiz ⚡</button>
      </div>`;
    }

    main.innerHTML = html;

    main.querySelectorAll('[data-ch]').forEach(b => b.addEventListener('click', () => {
      compChapterId = b.dataset.ch; compCat = 'All'; compFixedOnly = false; compCardIdx = 0; compFlipped = false; render();
    }));
    main.querySelectorAll('[data-cm]').forEach(b => b.addEventListener('click', () => {
      compMode = b.dataset.cm; render();
    }));
    main.querySelectorAll('[data-cat]').forEach(b => b.addEventListener('click', () => {
      compCat = b.dataset.cat; compFixedOnly = false; compCardIdx = 0; compFlipped = false; render();
    }));
    main.querySelector('#chip-fixed').addEventListener('click', () => {
      compFixedOnly = !compFixedOnly; compCardIdx = 0; compFlipped = false; render();
    });

    const fl = main.querySelector('#flash-flip');
    if (fl) fl.addEventListener('click', () => { compFlipped = !compFlipped; fl.classList.toggle('flipped'); });
    const fp = main.querySelector('#btn-fc-prev');
    if (fp) fp.addEventListener('click', () => { compCardIdx = (compCardIdx - 1 + filtered.length) % filtered.length; compFlipped = false; render(); });
    const fn = main.querySelector('#btn-fc-next');
    if (fn) fn.addEventListener('click', () => { compCardIdx = (compCardIdx + 1) % filtered.length; compFlipped = false; render(); });
    const fs = main.querySelector('#btn-fc-say');
    if (fs) fs.addEventListener('click', () => speakText(filtered[compCardIdx].word || filtered[compCardIdx].idiom, 0.9));
    const fk = main.querySelector('#btn-fc-know');
    if (fk) fk.addEventListener('click', () => {
      const it = filtered[compCardIdx];
      const k = `${ch.id}::${it.word || it.idiom}`;
      if (!state.learnedCompIds.includes(k)) {
        state.learnedCompIds.push(k);
        state.xp += 2;
        saveState();
        updateHeaderStats();
        showToast('+2 XP! Marked learned.');
      }
      compCardIdx = (compCardIdx + 1) % filtered.length;
      compFlipped = false;
      render();
    });

    main.querySelectorAll('[data-qs]').forEach(b => b.addEventListener('click', () => { compQuizSource = b.dataset.qs; render(); }));
    main.querySelectorAll('[data-sz]').forEach(b => b.addEventListener('click', () => { compQuizSize = parseInt(b.dataset.sz, 10); render(); }));

    const sq = main.querySelector('#btn-start-comp-quiz');
    if (sq) sq.addEventListener('click', () => {
      let questions = [];
      if (compQuizSource === 'mcqs') {
        questions = shuffle(ch.mcqs).slice(0, Math.min(compQuizSize, ch.mcqs.length)).map(m => ({
          type: 'MCQ',
          prompt: m.prompt,
          options: shuffle(m.options),
          answer: m.answer,
          explainBn: m.explainBn
        }));
      } else {
        const pool = filtered.length >= 4 ? filtered : allItems;
        const chosen = shuffle(pool).slice(0, Math.min(compQuizSize, pool.length));
        questions = chosen.map(it => {
          const term = it.word || it.idiom;
          const sameCat = pool.filter(x => x.category === it.category && (x.word || x.idiom) !== term);
          const fallbackPool = pool.filter(x => (x.word || x.idiom) !== term);
          const distractors = shuffle(sameCat.length >= 3 ? sameCat : fallbackPool).slice(0, 3).map(x => x.word || x.idiom);
          return {
            type: 'MCQ',
            prompt: `${it.meaningEn} (${it.meaningBn})`,
            options: shuffle([term, ...distractors]),
            answer: term,
            explainBn: `${term}: ${it.meaningBn}${it.note ? ' — ' + it.note : ''}`
          };
        });
      }
      quizCtx = {
        mode: 'comp',
        title: `${ch.title} (${questions.length} Qs)`,
        questions,
        idx: 0, score: 0, missed: [], answered: false, lastCorrect: false,
        picked: null, arranged: [], donePairs: [], matchRightOrder: null, matchLeftSel: null, finished: false
      };
      render();
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
  }

  // =========================================================================
  // TAB 3: UNIFIED WORD BANK (Story + OWS + Idioms)
  // =========================================================================
  function renderWords(main) {
    const entries = [];
    Object.values(storyChapters).forEach(ch => {
      ch.episodes.forEach(ep => {
        ep.vocab.forEach(v => entries.push({
          term: v.word, en: `${v.pos} · Ep ${ep.num} (${v.pron})`, bn: v.bn, src: 'story', fixed: false
        }));
      });
    });
    if (compData.ch01_ows) {
      compData.ch01_ows.items.forEach(x => entries.push({
        term: x.word, en: x.meaningEn, bn: x.meaningBn, src: 'ows', fixed: !!x.fixed, note: x.note
      }));
    }
    if (compData.ch02_idioms) {
      compData.ch02_idioms.items.forEach(x => entries.push({
        term: x.idiom, en: x.meaningEn, bn: x.meaningBn, src: 'idioms', fixed: !!x.fixed, note: x.note
      }));
    }

    const q = wordQuery.trim().toLowerCase();
    const shown = entries.filter(e => {
      if (wordFilter === 'fixed' && !e.fixed) return false;
      if (wordFilter !== 'all' && wordFilter !== 'fixed' && e.src !== wordFilter) return false;
      if (!q) return true;
      return e.term.toLowerCase().includes(q) || e.en.toLowerCase().includes(q) || e.bn.toLowerCase().includes(q);
    });

    main.innerHTML = `
      <div class="section-banner">
        <span class="badge-chip">UNIFIED DICTIONARY</span>
        <h2>Word Bank <span class="bn">| শব্দভাণ্ডার</span></h2>
        <p>Search across ${entries.length} story words, OWS terms & idioms</p>
      </div>
      <input class="search-input" id="word-search" type="search" placeholder="Search English or Bengali…" value="${esc(wordQuery)}" />
      <div class="chip-row">
        ${[['all', `All (${entries.length})`], ['story', 'Story'], ['ows', 'OWS'], ['idioms', 'Idioms'], ['fixed', 'Book Fixes']].map(([k, label]) =>
          `<button class="filter-chip ${wordFilter === k ? 'active' : ''}" data-wf="${k}">${label}</button>`
        ).join('')}
      </div>
      <div id="word-results"></div>
    `;

    function paintWordResults() {
      const qq = wordQuery.trim().toLowerCase();
      const hits = entries.filter(e => {
        if (wordFilter === 'fixed' && !e.fixed) return false;
        if (wordFilter !== 'all' && wordFilter !== 'fixed' && e.src !== wordFilter) return false;
        if (!qq) return true;
        return e.term.toLowerCase().includes(qq) || e.en.toLowerCase().includes(qq) || e.bn.toLowerCase().includes(qq);
      });
      const box = main.querySelector('#word-results');
      if (!box) return;
      box.innerHTML = `<div class="tiny muted" style="margin-bottom:8px;font-weight:800;">Showing ${Math.min(hits.length, 80)} of ${hits.length} matches</div>` +
        hits.slice(0, 80).map(e => `<div class="list-row">
          <div class="list-row-top">
            <strong style="color:var(--terracotta-dark);">${esc(e.term)}</strong>
            ${e.fixed ? '<span class="badge-fix">FIXED</span>' : `<span class="tiny muted">${e.src.toUpperCase()}</span>`}
          </div>
          <div class="small">${esc(e.en)}</div>
          <div class="bn small muted">${esc(e.bn)}</div>
        </div>`).join('');
    }
    paintWordResults();

    const si = main.querySelector('#word-search');
    si.addEventListener('input', () => {
      wordQuery = si.value;
      paintWordResults();
    });
    main.querySelectorAll('[data-wf]').forEach(b => b.addEventListener('click', () => {
      wordFilter = b.dataset.wf;
      main.querySelectorAll('[data-wf]').forEach(x => x.classList.toggle('active', x.dataset.wf === wordFilter));
      paintWordResults();
    }));
  }

  // =========================================================================
  // TAB 4: DAILY USAGE TRACKER (7-Day Chart + Mode Breakdown)
  // =========================================================================
  function renderTime(main) {
    commitTick();
    const u = ensureTodayUsage();
    const goalMin = (state.profile && state.profile.goalMin) || 15;
    const goalSec = goalMin * 60;
    const pct = Math.min(100, Math.round((u.totalSec / goalSec) * 100));

    // Last 7 days
    const days = [];
    const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      days.push({ key: k, label: labels[d.getDay()], sec: (state.usage[k] && state.usage[k].totalSec) || 0, isToday: i === 0 });
    }
    const maxSec = Math.max(goalSec, ...days.map(x => x.sec), 60);
    const weekTotal = days.reduce((s, x) => s + x.sec, 0);

    main.innerHTML = `
      <div class="section-banner emerald">
        <span class="badge-chip">AUTO-PAUSES WHEN IDLE OR IN BACKGROUND</span>
        <h2>Daily Study Time <span class="bn">| পড়ার সময়</span></h2>
        <p>Accurate device timer using Page Visibility, pagehide & 2-min idle pause</p>
      </div>
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:baseline;">
          <span style="font-size:1.85rem;font-weight:900;color:var(--emerald);">${fmtDur(u.totalSec)}</span>
          <span class="small muted" style="font-weight:800;">Goal: ${goalMin}m (${pct}%)</span>
        </div>
        <div class="goal-bar"><div class="goal-fill" style="width:${pct}%"></div></div>
        <div class="mode-grid">
          <div class="mode-box"><strong>${fmtShortMin(u.storySec)}</strong><span class="tiny muted">Story</span></div>
          <div class="mode-box"><strong>${fmtShortMin(u.quizSec)}</strong><span class="tiny muted">Quizzes</span></div>
          <div class="mode-box"><strong>${fmtShortMin(u.compSec)}</strong><span class="tiny muted">Comp. Eng</span></div>
        </div>
      </div>
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>Last 7 Days</strong>
          <span class="tiny muted">Total: ${fmtShortMin(weekTotal)} · Avg: ${fmtShortMin(weekTotal / 7)}/day</span>
        </div>
        <div class="week-chart">
          ${days.map(d => `<div class="bar-col">
            <span class="tiny muted">${Math.floor(d.sec / 60)}m</span>
            <div class="bar-fill ${d.isToday ? 'today' : ''}" style="height:${Math.max(4, Math.round((d.sec / maxSec) * 84))}px;"></div>
            <span class="tiny" style="font-weight:${d.isToday ? '900' : '700'};">${d.label}</span>
          </div>`).join('')}
        </div>
      </div>
      <div class="card">
        <strong style="display:block;margin-bottom:8px;">Adjust Daily Goal</strong>
        <div style="display:flex;gap:8px;">
          ${[10, 15, 20, 30].map(m => `<button class="filter-chip ${goalMin === m ? 'active' : ''}" data-goal="${m}">${m} min</button>`).join('')}
        </div>
      </div>
    `;

    main.querySelectorAll('[data-goal]').forEach(b => b.addEventListener('click', () => {
      if (!state.profile) state.profile = { name: 'Learner', level: 'HS / College', goalMin: 15 };
      state.profile.goalMin = parseInt(b.dataset.goal, 10);
      saveState();
      renderTime(main);
    }));
  }

  // =========================================================================
  // TAB 5: FOUNDER NOTES, PROFILE & LIVE UPDATE CONTROLS
  // =========================================================================
  function renderFounder(main) {
    const p = state.profile || { name: 'Learner', level: 'HS / College', goalMin: 15 };
    const populated = getPopulatedNotes();
    main.innerHTML = `
      <div class="section-banner">
        <span class="badge-chip">PROFILE & FOUNDER</span>
        <h2>${esc(p.name)}</h2>
        <p>${esc(p.level)} · ${state.xp} XP · ${state.learnedCompIds.length} Comp. Eng cards mastered</p>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <strong>Live Content Sync</strong>
          <span class="${syncStatus === 'online' ? 'badge-live' : 'badge-fix'}">${syncStatus.toUpperCase()}</span>
        </div>
        <div class="tiny muted" style="margin-bottom:10px;">
          Content Version: <strong>v${esc(catalog.contentVersion)}</strong><br>
          Last Synced: ${esc(cache.lastSynced || 'Current bundle')}
        </div>
        <button id="btn-check-updates" class="btn btn-primary btn-block btn-sm">Check for New Stories & Topics ↻</button>
        <p class="tiny muted" style="margin:8px 0 0;">New stories, edits, and English-only topics pushed to Netlify show up automatically on reopening — no APK reinstall needed.</p>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong>Notes from the Founder · প্রতিষ্ঠাতার বার্তা</strong>
          <button id="btn-replay-carousel" class="btn btn-ghost btn-sm">Replay</button>
        </div>
        ${founderNotes.notes.map(n => {
          const empty = !n.en.trim() && !n.bn.trim();
          return `<div class="tip-box" style="${empty ? 'opacity:.55;border-left-color:#B5A79B;' : ''}">
            <div class="tiny muted" style="font-weight:900;">NOTE ${n.id} ${empty ? '· BLANK SLOT (RESERVED)' : ''}</div>
            ${empty ? `<div class="tiny muted">Hidden from carousel & random refresh banner until filled in data/founder_notes.json.</div>` : `
              <div style="font-weight:800;margin:3px 0;">“${esc(n.en)}”</div>
              <div class="bn small" style="margin-bottom:4px;">${esc(n.bn)}</div>
              <div class="tiny" style="font-weight:800;color:var(--terracotta-dark);">— ${esc(founderNotes.author.en)} · ${esc(founderNotes.author.bn)}</div>
            `}
          </div>`;
        }).join('')}
      </div>

      <div class="card">
        <strong style="display:block;margin-bottom:6px;">APK Update Guide</strong>
        <div class="tiny muted">
          • <strong>Instant via Netlify Drop (no reinstall):</strong> New story chapters, new English topics, typo fixes, Founder Notes 4 & 5, CSS/JS tweaks.<br>
          • <strong>Rebuild APK in WebIntoApp only for:</strong> App icon, app name, splash screen, package ID (<code>com.sjc.bhasaru</code>), or native permissions.
        </div>
        <button id="btn-reset-profile" class="btn btn-ghost btn-block btn-sm" style="margin-top:10px;color:var(--danger);">Reset Local Profile & Replay Onboarding</button>
      </div>
    `;

    main.querySelector('#btn-check-updates').addEventListener('click', async () => {
      const btn = main.querySelector('#btn-check-updates');
      btn.textContent = 'Syncing…';
      await syncAllContent(true);
      renderFounder(main);
    });
    main.querySelector('#btn-replay-carousel').addEventListener('click', () => startFounderCarousel());
    main.querySelector('#btn-reset-profile').addEventListener('click', () => {
      if (confirm('Reset your profile, streak, XP, and daily study time on this device?')) {
        localStorage.removeItem(STATE_KEY);
        state = defaultState();
        document.getElementById('signup-screen').classList.remove('hidden');
        document.getElementById('random-quote-banner').classList.add('hidden');
      }
    });
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================
  async function init() {
    const ok = await syncAllContent(false);
    const loader = document.getElementById('loading-screen');
    if (!ok) return;
    loader.classList.add('hidden');
    updateHeaderStats();
    if (!state.profile) {
      document.getElementById('signup-screen').classList.remove('hidden');
    } else if (!state.founderNotesSeen) {
      startFounderCarousel();
    } else {
      enterMainApp();
    }
  }

  init();
})();
