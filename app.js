(() => {
  const STORAGE_KEY = 'daily_quran_tadabbur_state_v2';
  const LEGACY_KEY = 'daily_quran_tadabbur_state_v1';
  const TRANSLATOR_NAMES = {
    jalandhri: 'مولانا فتح محمد جالندھری',
    taqi_usmani: 'مفتی تقی عثمانی (آسان ترجمہ قرآن)',
    maududi: 'مولانا ابو الاعلیٰ مودودی (تفہیم القرآن)',
    kanzul_iman: 'امام احمد رضا خان (کنز الایمان)'
  };
  const SPEEDS = [0.9, 1.0, 1.15];

  let appData = null;
  let currentLessonIndex = 0;
  let activeTranslator = 'all';
  let drawerMode = 'surah';
  let drawerQuery = '';
  let audio = new Audio();
  let audioQueue = [];
  let isPlayingAudio = false;
  let isPlayingTTS = false;
  let fullPlaySequence = [];
  let speechChunks = [];
  let speechSessionId = 0;
  let cachedVoices = [];

  const defaultState = {
    readLessons: [],
    bookmarks: [],
    commitments: [],
    quizAnswered: {},
    notes: {},
    streak: 0,
    lastReadDate: null,
    theme: 'light',
    fontScale: 1,
    speechRate: 1.0
  };

  let state = loadState();

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_KEY);
      return raw ? { ...defaultState, ...JSON.parse(raw) } : { ...defaultState };
    } catch {
      return { ...defaultState };
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {}
  }

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    document.getElementById('themeBtn').textContent = state.theme === 'dark' ? '☀️' : '🌙';
  }

  function applyFontScale() {
    const scale = Math.min(1.4, Math.max(0.8, state.fontScale || 1));
    state.fontScale = scale;
    document.documentElement.style.setProperty('--arabic-size', `${(1.85 * scale).toFixed(2)}rem`);
    document.documentElement.style.setProperty('--urdu-size', `${(1.08 * scale).toFixed(2)}rem`);
  }

  function applySpeedUI() {
    const btn = document.getElementById('speedBtn');
    if (btn) btn.textContent = `${state.speechRate || 1}x`;
  }

  function getTodayLessonIndex() {
    const firstUnread = appData.lessons.findIndex((l) => !state.readLessons.includes(l.id));
    return firstUnread === -1 ? appData.lessons.length - 1 : firstUnread;
  }

  // --- Urdu TTS Helper (Chunked to avoid Chrome 15s cutoff bug) ---
  function loadVoices() {
    if (!('speechSynthesis' in window)) return;
    cachedVoices = window.speechSynthesis.getVoices() || [];
  }
  if ('speechSynthesis' in window) {
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  function pickUrduVoice() {
    if (!cachedVoices.length && 'speechSynthesis' in window) {
      cachedVoices = window.speechSynthesis.getVoices() || [];
    }
    const urPK = cachedVoices.find((v) => /ur[-_]?PK/i.test(v.lang));
    if (urPK) return urPK;
    const urAny = cachedVoices.find((v) => /^ur/i.test(v.lang) || /urdu/i.test(v.name));
    if (urAny) return urAny;
    const hiFallback = cachedVoices.find((v) => /^hi/i.test(v.lang));
    return hiFallback || null;
  }

  function chunkUrduText(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const parts = clean.split(/(?<=[۔!?؟\.])/);
    const out = [];
    for (const p of parts) {
      if (p.length <= 180) {
        out.push(p);
      } else {
        const words = p.split(' ');
        let buf = '';
        for (const w of words) {
          if ((buf + ' ' + w).length > 170) {
            if (buf) out.push(buf.trim());
            buf = w;
          } else {
            buf += (buf ? ' ' : '') + w;
          }
        }
        if (buf) out.push(buf.trim());
      }
    }
    return out;
  }

  function setNowPlaying(label) {
    const bar = document.getElementById('nowPlayingBar');
    const txt = document.getElementById('nowPlayingText');
    const stopBtn = document.getElementById('stopAudioBtn');
    if (label) {
      txt.textContent = label;
      bar.classList.add('active');
      stopBtn.style.display = 'inline-flex';
    } else {
      bar.classList.remove('active');
      stopBtn.style.display = 'none';
    }
  }

  function clearSpeakingButtons() {
    document.querySelectorAll('.btn-listen-sm.speaking').forEach((b) => b.classList.remove('speaking'));
  }

  function stopAllAudio() {
    speechSessionId += 1;
    isPlayingAudio = false;
    isPlayingTTS = false;
    audioQueue = [];
    fullPlaySequence = [];
    speechChunks = [];
    audio.pause();
    audio.currentTime = 0;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    document.querySelectorAll('.ayah-block').forEach((el) => el.classList.remove('playing'));
    document.getElementById('playAudioBtn').textContent = '▶ تلاوت سنیں';
    document.getElementById('playFullLessonBtn').textContent = '🎧 پورا سبق سنیں (تلاوت ← عملی سبق)';
    clearSpeakingButtons();
    setNowPlaying('');
  }

  function speakUrdu(text, label, onDone) {
    if (!('speechSynthesis' in window)) {
      showToast('آپ کا براؤزر اردو آواز (TTS) سپورٹ نہیں کرتا۔');
      if (onDone) onDone();
      return;
    }
    const mySession = speechSessionId;
    isPlayingTTS = true;
    setNowPlaying(label);
    speechChunks = chunkUrduText(text);
    const voice = pickUrduVoice();

    function nextChunk() {
      if (mySession !== speechSessionId || !isPlayingTTS) return;
      if (speechChunks.length === 0) {
        isPlayingTTS = false;
        if (onDone) onDone();
        else stopAllAudio();
        return;
      }
      const chunk = speechChunks.shift();
      const u = new SpeechSynthesisUtterance(chunk);
      u.lang = voice ? voice.lang : 'ur-PK';
      if (voice) u.voice = voice;
      u.rate = state.speechRate || 1.0;
      u.onend = () => {
        if (mySession === speechSessionId) nextChunk();
      };
      u.onerror = () => {
        if (mySession === speechSessionId) nextChunk();
      };
      window.speechSynthesis.speak(u);
    }

    window.speechSynthesis.cancel();
    nextChunk();
  }

  function getSectionSpeechText(lesson, sectionKey) {
    if (sectionKey === 'translation') {
      const trKey = activeTranslator === 'all' ? 'taqi_usmani' : activeTranslator;
      const trName = TRANSLATOR_NAMES[trKey] || 'اردو ترجمہ';
      return `${trName} کا ترجمہ۔ ${lesson.translations[trKey]}۔ لفظی فرق۔ ${lesson.linguistic_nuance}`;
    }
    if (sectionKey === 'tafseer') {
      return lesson.tafseers.map((t) => `${t.scholar}۔ ${t.text}`).join('۔ ');
    }
    if (sectionKey === 'pov' && lesson.modern_pov) {
      return `منفرد اور عصری زاویہ۔ ${lesson.modern_pov.angle_title}۔ ${lesson.modern_pov.perspective}`;
    }
    if (sectionKey === 'flow') {
      return `ربطِ آیات۔ پچھلی آیات سے تعلق۔ ${lesson.connection_flow.previous}۔ اگلی آیات کی طرف رخ۔ ${lesson.connection_flow.next}`;
    }
    if (sectionKey === 'related') {
      return lesson.related.map((r) => `متعلقہ ${r.type}، ${r.ref}۔ ${r.translation}۔ ${r.context}`).join('۔ ');
    }
    if (sectionKey === 'action' && lesson.practical_lesson) {
      return `آج کا عملی سبق۔ ${lesson.practical_lesson.title}۔ ${lesson.practical_lesson.action_ur}`;
    }
    return '';
  }

  function playSectionSpeech(sectionKey, btnEl) {
    const lesson = appData.lessons[currentLessonIndex];
    if (!lesson) return;
    const wasSpeakingThis = btnEl && btnEl.classList.contains('speaking');
    stopAllAudio();
    if (wasSpeakingThis) return;

    const labels = {
      translation: '🔊 سن رہے ہیں: اردو ترجمہ اور لفظی فرق',
      tafseer: '🔊 سن رہے ہیں: تفصیلی تقابلی تفسیر',
      pov: '🔊 سن رہے ہیں: منفرد / عصری زاویہ',
      flow: '🔊 سن رہے ہیں: ربطِ آیات',
      related: '🔊 سن رہے ہیں: متعلقہ آیات اور احادیث',
      action: '🔊 سن رہے ہیں: آج کا عملی سبق'
    };
    const text = getSectionSpeechText(lesson, sectionKey);
    if (!text) return;
    if (btnEl) btnEl.classList.add('speaking');
    speakUrdu(text, labels[sectionKey] || '🔊 سن رہے ہیں...', () => {
      clearSpeakingButtons();
      setNowPlaying('');
    });
  }

  // Audio Recitation Queue (EveryAyah Mishary Alafasy)
  function playTilawat(onComplete) {
    const lesson = appData.lessons[currentLessonIndex];
    const base = appData.app_meta.reciter_audio_base;
    audioQueue = lesson.ayats.map((a, idx) => ({ url: base + a.audio, idx }));
    isPlayingAudio = true;
    document.getElementById('playAudioBtn').textContent = '🔊 تلاوت جاری ہے...';
    setNowPlaying(`🔊 تلاوت: ${lesson.surah_name_ur} (${lesson.ayat_range}) — مشاری العفاسی`);
    playNextInQueue(onComplete);
  }

  function playNextInQueue(onComplete) {
    document.querySelectorAll('.ayah-block').forEach((el) => el.classList.remove('playing'));
    if (!isPlayingAudio || audioQueue.length === 0) {
      isPlayingAudio = false;
      document.getElementById('playAudioBtn').textContent = '▶ تلاوت سنیں';
      if (onComplete) onComplete();
      else setNowPlaying('');
      return;
    }
    const next = audioQueue.shift();
    const block = document.getElementById(`ayah-block-${next.idx}`);
    if (block) block.classList.add('playing');
    audio.src = next.url;
    audio.onended = () => playNextInQueue(onComplete);
    audio.play().catch(() => {
      showToast('تلاوت چلانے کے لیے انٹرنیٹ کنکشن چیک کریں۔');
      if (onComplete) onComplete();
      else stopAllAudio();
    });
  }

  // Master Full-Lesson Sequential Mode: Tilawat -> Tarjuma -> Tafseer -> Modern POV -> Rabt -> Practical Action
  function playFullLesson() {
    const lesson = appData.lessons[currentLessonIndex];
    if (!lesson) return;
    stopAllAudio();
    const mySession = speechSessionId;
    document.getElementById('playFullLessonBtn').textContent = '🎧 پورا سبق جاری ہے...';

    fullPlaySequence = [
      { key: 'translation', label: '🎧 (2/6) اردو ترجمہ اور لفظی فرق' },
      { key: 'tafseer', label: '🎧 (3/6) تفصیلی تقابلی تفسیر' },
      { key: 'pov', label: '🎧 (4/6) منفرد / عصری زاویہ (Modern POV)' },
      { key: 'flow', label: '🎧 (5/6) ربطِ آیات' },
      { key: 'action', label: '🎧 (6/6) آج کا عملی سبق' }
    ];

    function runNextStep() {
      if (mySession !== speechSessionId) return;
      if (fullPlaySequence.length === 0) {
        stopAllAudio();
        showToast('ماشاءاللہ! پورا سبق آڈیو مکمل ہو گیا۔');
        return;
      }
      const step = fullPlaySequence.shift();
      const text = getSectionSpeechText(lesson, step.key);
      if (!text) {
        runNextStep();
        return;
      }
      speakUrdu(text, step.label, runNextStep);
    }

    setNowPlaying(`🎧 (1/6) تلاوت: ${lesson.surah_name_ur} (${lesson.ayat_range})`);
    playTilawat(() => {
      if (mySession === speechSessionId) runNextStep();
    });
  }

  function renderStats() {
    const studiedAyats = appData.lessons
      .filter((l) => state.readLessons.includes(l.id))
      .reduce((sum, l) => sum + l.ayat_count, 0);
    const total = appData.app_meta.total_quran_ayats || 6236;
    const loadedCount = appData.lessons.length;
    const completedLoaded = appData.lessons.filter((l) => state.readLessons.includes(l.id)).length;
    const pct = Math.min(100, Math.max((completedLoaded / Math.max(1, loadedCount)) * 100, studiedAyats > 0 ? 4 : 0));

    document.getElementById('streakBadge').textContent = `🔥 ${state.streak} دن تسلسل`;
    document.getElementById('ayatCountBadge').textContent = `📖 ${studiedAyats} / ${total.toLocaleString()} آیات`;
    document.getElementById('lessonProgressBadge').textContent = `📚 ${completedLoaded} / ${loadedCount} اسباق`;
    document.getElementById('progressFill').style.width = `${pct}%`;

    const todayIdx = getTodayLessonIndex();
    const todayLesson = appData.lessons[todayIdx];
    document.getElementById('todayHint').textContent =
      `آج کا سبق: ${todayLesson.surah_name_ur} (${todayLesson.ayat_range})`;
  }

  function updateCompactNav() {
    const prevBtn = document.getElementById('prevLessonTopBtn');
    const nextBtn = document.getElementById('nextLessonTopBtn');
    if (prevBtn) prevBtn.disabled = currentLessonIndex <= 0;
    if (nextBtn) nextBtn.disabled = currentLessonIndex >= appData.lessons.length - 1;
  }

  function renderIndexDrawer() {
    const container = document.getElementById('drawerList');
    if (!container || !appData) return;
    container.innerHTML = '';

    const todayIdx = getTodayLessonIndex();
    const q = drawerQuery.trim().toLowerCase();

    let filtered = appData.lessons.filter((l) => {
      if (drawerMode === 'unread' && state.readLessons.includes(l.id)) return false;
      if (drawerMode === 'saved' && !state.bookmarks.includes(l.id)) return false;
      if (!q) return true;
      const hay = `${l.surah_name_ur} ${l.surah_name_en} ${l.para_name_ur || ''} ${l.ayat_range} ${l.theme_ur} سبق ${l.lesson_number}`.toLowerCase();
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'section-sub';
      empty.style.padding = '16px 4px';
      empty.textContent = drawerMode === 'saved'
        ? 'ابھی کوئی سبق محفوظ (بک مارک) نہیں کیا گیا۔'
        : 'اس تلاش یا فلٹر میں کوئی سبق نہیں ملا۔';
      container.appendChild(empty);
      return;
    }

    const groupByPara = drawerMode === 'para';
    const groupsMap = new Map();
    filtered.forEach((lesson) => {
      const key = groupByPara ? `para-${lesson.para_number || 1}` : `surah-${lesson.surah_number}`;
      const title = groupByPara
        ? `📕 ${lesson.para_name_ur || 'سپارہ ' + (lesson.para_number || 1)}`
        : `📖 ${lesson.surah_number}. ${lesson.surah_name_ur}`;
      if (!groupsMap.has(key)) groupsMap.set(key, { title, items: [] });
      groupsMap.get(key).items.push(lesson);
    });

    const currentLesson = appData.lessons[currentLessonIndex];
    groupsMap.forEach((group) => {
      const wrap = document.createElement('div');
      const containsCurrent = currentLesson && group.items.some((x) => x.id === currentLesson.id);
      wrap.className = 'index-group' + (containsCurrent || q || groupsMap.size <= 2 ? ' open' : '');

      const doneInGroup = group.items.filter((x) => state.readLessons.includes(x.id)).length;
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'index-group-head';
      head.innerHTML = `<span>${group.title}</span><span class="index-group-meta">${doneInGroup}/${group.items.length} مکمل ▼</span>`;
      head.addEventListener('click', () => wrap.classList.toggle('open'));

      const listEl = document.createElement('div');
      listEl.className = 'index-group-list';

      group.items.forEach((lesson) => {
        const idx = appData.lessons.findIndex((x) => x.id === lesson.id);
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'index-lesson-row' + (idx === currentLessonIndex ? ' active' : '');
        const isRead = state.readLessons.includes(lesson.id);
        const isStar = state.bookmarks.includes(lesson.id);
        const todayTag = idx === todayIdx ? ' • آج' : '';
        row.innerHTML = `
          <span>${isRead ? '✓ ' : ''}${isStar ? '⭐ ' : ''}سبق ${lesson.lesson_number}: ${lesson.surah_name_ur} (آیات ${lesson.ayat_range})${todayTag}</span>
          <span class="index-group-meta">${lesson.para_name_ur ? lesson.para_name_ur.split(' ')[0] + ' ' + (lesson.para_number || 1) : ''}</span>
        `;
        row.addEventListener('click', () => {
          stopAllAudio();
          currentLessonIndex = idx;
          renderLesson();
          updateCompactNav();
          document.getElementById('indexDrawer').classList.remove('open');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        listEl.appendChild(row);
      });

      wrap.appendChild(head);
      wrap.appendChild(listEl);
      container.appendChild(wrap);
    });
  }

  function renderFilterBar() { renderIndexDrawer(); }
  function renderLessonNav() { updateCompactNav(); renderIndexDrawer(); }

  function renderLesson() {
    const lesson = appData.lessons[currentLessonIndex];
    if (!lesson) return;

    document.getElementById('surahTitle').textContent =
      `${lesson.surah_name_ur} — آیات ${lesson.ayat_range}`;
    document.getElementById('surahTheme').textContent =
      `${lesson.revelation} سورت • ${lesson.theme_ur}`;
    document.getElementById('paraBadge').textContent = lesson.para_name_ur || `سپارہ ${lesson.para_number || 1}`;
    document.getElementById('lessonBadge').textContent = `سبق ${lesson.lesson_number}`;

    const hookCard = document.getElementById('hookCard');
    if (lesson.hook) {
      hookCard.style.display = 'block';
      document.getElementById('hookText').textContent = lesson.hook;
    } else {
      hookCard.style.display = 'none';
    }

    const isBookmarked = state.bookmarks.includes(lesson.id);
    document.getElementById('bookmarkBtn').textContent = isBookmarked ? '★ محفوظ شدہ' : '☆ محفوظ';

    const ayatsEl = document.getElementById('ayatsContainer');
    ayatsEl.innerHTML = '';
    lesson.ayats.forEach((a, i) => {
      const div = document.createElement('div');
      div.className = 'ayah-block';
      div.id = `ayah-block-${i}`;
      div.innerHTML = `<p class="ayah-arabic">${a.arabic} <span class="ayah-num">${a.number}</span></p>`;
      ayatsEl.appendChild(div);
    });

    const wbwGrid = document.getElementById('wbwGrid');
    const wbwDetail = document.getElementById('wbwDetailBox');
    wbwGrid.innerHTML = '';
    wbwDetail.style.display = 'none';
    lesson.word_by_word.forEach((w) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'wbw-chip';
      chip.innerHTML = `<span class="wbw-ar">${w.ar}</span><span class="wbw-ur">${w.ur}</span>`;
      chip.addEventListener('click', () => {
        wbwGrid.querySelectorAll('.wbw-chip').forEach((c) => c.classList.remove('selected'));
        chip.classList.add('selected');
        wbwDetail.innerHTML = `<strong class="ar-font" style="font-size:1.25rem; color:var(--emerald);">${w.ar}</strong> — <strong>${w.ur}</strong><br/>${w.nuance}`;
        wbwDetail.style.display = 'block';
      });
      wbwGrid.appendChild(chip);
    });

    renderTranslations(lesson);
    document.getElementById('nuanceBox').innerHTML =
      `<strong>💡 لفظی فرق (Key Nuance):</strong> ${lesson.linguistic_nuance}`;

    const tafEl = document.getElementById('tafseerContainer');
    tafEl.innerHTML = '';
    lesson.tafseers.forEach((t, idx) => {
      const item = document.createElement('div');
      item.className = 'accordion-item' + (idx === 0 ? ' open' : '');
      item.innerHTML = `
        <button type="button" class="accordion-btn">
          <div>
            <span class="accordion-title">${t.scholar}</span>
            <span class="accordion-tag en-font">${t.tag}</span>
          </div>
          <span class="accordion-chevron">▼</span>
        </button>
        <div class="accordion-body">${t.text}</div>
      `;
      item.querySelector('.accordion-btn').addEventListener('click', () => {
        item.classList.toggle('open');
      });
      tafEl.appendChild(item);
    });

    const povSec = document.getElementById('povSection');
    const povEl = document.getElementById('povContainer');
    if (lesson.modern_pov) {
      povSec.style.display = 'block';
      povEl.innerHTML = `
        <div class="pov-meta">
          <span class="pov-badge">💡 ${lesson.modern_pov.thinker}</span>
        </div>
        <div class="pov-title">${lesson.modern_pov.angle_title}</div>
        <p style="margin:0; line-height:2.1;">${lesson.modern_pov.perspective}</p>
        <p class="pov-note">نوٹ: یہ عصری فکری زاویہ تدبر اور غوروفکر کے لیے ہے؛ اصل بنیاد مستند کلاسیکی تفاسیر ہی ہیں۔</p>
      `;
    } else {
      povSec.style.display = 'none';
    }

    document.getElementById('flowContainer').innerHTML = `
      <div class="flow-box">
        <span class="flow-label">⬅ پچھلی آیات سے ربط</span>
        ${lesson.connection_flow.previous}
      </div>
      <div class="flow-box">
        <span class="flow-label">➡ اگلی آیات کی طرف رخ</span>
        ${lesson.connection_flow.next}
      </div>
    `;

    const relEl = document.getElementById('relatedContainer');
    relEl.innerHTML = '';
    lesson.related.forEach((r) => {
      const icon = r.type === 'حدیث' ? '📜' : '📖';
      const box = document.createElement('div');
      box.className = 'related-item';
      box.innerHTML = `
        <div class="related-head">${icon} متعلقہ ${r.type} — ${r.ref}</div>
        ${r.arabic ? `<p class="related-arabic">${r.arabic}</p>` : ''}
        <p>${r.translation}</p>
        <p class="related-context">🔍 ${r.context}</p>
      `;
      relEl.appendChild(box);
    });

    const actionSec = document.getElementById('actionSection');
    const actionEl = document.getElementById('actionContainer');
    if (lesson.practical_lesson) {
      actionSec.style.display = 'block';
      const isCommitted = state.commitments.includes(lesson.id);
      actionEl.innerHTML = `
        <div class="action-title">${lesson.practical_lesson.title}</div>
        <p style="margin:0; line-height:2.1;">${lesson.practical_lesson.action_ur}</p>
        <label class="commit-toggle ${isCommitted ? 'committed' : ''}" id="commitLabel">
          <input type="checkbox" id="commitCheckbox" ${isCommitted ? 'checked' : ''} />
          <span>${lesson.practical_lesson.commitment_prompt}</span>
        </label>
      `;
      const cb = document.getElementById('commitCheckbox');
      cb.addEventListener('change', () => {
        const idx = state.commitments.indexOf(lesson.id);
        if (cb.checked && idx === -1) {
          state.commitments.push(lesson.id);
          showToast('ماشاءاللہ! اللہ آپ کو اس پر عمل کی توفیق دے۔');
        } else if (!cb.checked && idx !== -1) {
          state.commitments.splice(idx, 1);
        }
        document.getElementById('commitLabel').classList.toggle('committed', cb.checked);
        saveState();
      });
    } else {
      actionSec.style.display = 'none';
    }

    const quizSec = document.getElementById('quizSection');
    const quizEl = document.getElementById('quizContainer');
    if (lesson.quick_quiz) {
      quizSec.style.display = 'block';
      const savedAns = state.quizAnswered[lesson.id];
      quizEl.innerHTML = `
        <p class="quiz-question">${lesson.quick_quiz.question}</p>
        <div class="quiz-options" id="quizOptions"></div>
        <div class="quiz-feedback" id="quizFeedback" style="display:${savedAns !== undefined ? 'block' : 'none'};">
          ${savedAns !== undefined ? lesson.quick_quiz.explanation : ''}
        </div>
      `;
      const optsEl = document.getElementById('quizOptions');
      lesson.quick_quiz.options.forEach((optText, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quiz-opt';
        btn.textContent = optText;
        if (savedAns !== undefined) {
          if (i === lesson.quick_quiz.correct_index) btn.classList.add('correct');
          else if (i === savedAns) btn.classList.add('wrong');
        }
        btn.addEventListener('click', () => {
          state.quizAnswered[lesson.id] = i;
          saveState();
          optsEl.querySelectorAll('.quiz-opt').forEach((b, j) => {
            b.classList.remove('correct', 'wrong');
            if (j === lesson.quick_quiz.correct_index) b.classList.add('correct');
            else if (j === i) b.classList.add('wrong');
          });
          const fb = document.getElementById('quizFeedback');
          fb.textContent = lesson.quick_quiz.explanation;
          fb.style.display = 'block';
        });
        optsEl.appendChild(btn);
      });
    } else {
      quizSec.style.display = 'none';
    }

    document.getElementById('journalInput').value = state.notes[lesson.id] || '';
    document.getElementById('journalStatus').textContent = 'آپ کے فون میں محفوظ رہتا ہے';

    const readBtn = document.getElementById('markReadBtn');
    const isRead = state.readLessons.includes(lesson.id);
    readBtn.classList.toggle('completed', isRead);
    readBtn.textContent = isRead ? '✓ مکمل شدہ (آج پڑھا گیا)' : '✓ آج کا سبق مکمل کیا';

    const nextBtn = document.getElementById('nextLessonBtn');
    nextBtn.style.display = currentLessonIndex < appData.lessons.length - 1 ? 'inline-flex' : 'none';
  }

  function renderTranslations(lesson) {
    const container = document.getElementById('translationsContainer');
    container.innerHTML = '';
    const keys = activeTranslator === 'all' ? Object.keys(TRANSLATOR_NAMES) : [activeTranslator];
    keys.forEach((key) => {
      const card = document.createElement('div');
      card.className = 'translation-card';
      card.innerHTML = `
        <span class="translator-label">${TRANSLATOR_NAMES[key]}</span>
        <p>${lesson.translations[key]}</p>
      `;
      container.appendChild(card);
    });
  }

  function toggleReadLesson() {
    const lesson = appData.lessons[currentLessonIndex];
    const idx = state.readLessons.indexOf(lesson.id);
    if (idx === -1) {
      state.readLessons.push(lesson.id);
      const today = todayISO();
      if (state.lastReadDate !== today) {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const yISO = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
        state.streak = state.lastReadDate === yISO ? state.streak + 1 : 1;
        state.lastReadDate = today;
      }
      showToast('ماشاءاللہ! آج کا سبق مکمل ہو گیا۔');
    } else {
      state.readLessons.splice(idx, 1);
      showToast('سبق کو غیر مکمل نشان زد کر دیا گیا۔');
    }
    saveState();
    renderStats();
    renderFilterBar();
    renderLessonNav();
    renderLesson();
  }

  function shareOnWhatsApp() {
    const lesson = appData.lessons[currentLessonIndex];
    const actionLine = lesson.practical_lesson ? `\n\n🧠 *آج کا عملی سبق:* ${lesson.practical_lesson.title}` : '';
    const text = `📖 *${lesson.surah_name_ur} (آیات ${lesson.ayat_range})*\n\n${lesson.whatsapp_summary}${actionLine}\n\n— روزانہ تدبرِ قرآن (صدقہ جاریہ)\n${window.location.href}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  }

  function downloadReminderICS(mode) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Daily Quran Tadabbur//Sadqah-e-Jariyah//UR'
    ];

    if (mode === 'hourly') {
      for (let hour = 10; hour <= 22; hour++) {
        const hh = pad(hour);
        lines.push(
          'BEGIN:VEVENT',
          `DTSTART:${dateStr}T${hh}0000`,
          `DTEND:${dateStr}T${hh}1000`,
          'RRULE:FREQ=DAILY',
          `SUMMARY:📖 تدبرِ قرآن — ${hour > 12 ? hour - 12 + ' PM' : hour + (hour === 12 ? ' PM' : ' AM')} (2 آیات)`,
          'DESCRIPTION:اس گھنٹے کی 2 آیات ترجمہ، تفسیر اور عملی سبق کے ساتھ پڑھیں۔',
          'BEGIN:VALARM',
          'TRIGGER:-PT0M',
          'ACTION:DISPLAY',
          'DESCRIPTION:Hourly Quran Tadabbur',
          'END:VALARM',
          'END:VEVENT'
        );
      }
    } else {
      lines.push(
        'BEGIN:VEVENT',
        `DTSTART:${dateStr}T090000`,
        `DTEND:${dateStr}T091500`,
        'RRULE:FREQ=DAILY',
        'SUMMARY:📖 روزانہ تدبرِ قرآن (Daily Quran Study)',
        'DESCRIPTION:آج کی آیات ترجمہ، تفسیر اور عملی سبق کے ساتھ پڑھنے کا وقت ہو گیا ہے۔',
        'BEGIN:VALARM',
        'TRIGGER:-PT0M',
        'ACTION:DISPLAY',
        'DESCRIPTION:Daily Quran Tadabbur Reminder',
        'END:VALARM',
        'END:VEVENT'
      );
    }

    lines.push('END:VCALENDAR');
    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = mode === 'hourly' ? 'hourly-quran-tadabbur-reminders.ics' : 'daily-quran-tadabbur-reminder.ics';
    a.click();
    URL.revokeObjectURL(url);
    document.getElementById('reminderModal').classList.remove('open');
    showToast(mode === 'hourly' ? 'ہر گھنٹے (10 AM - 10 PM) کی الارم فائل ڈاؤن لوڈ ہو گئی!' : 'روزانہ یاددہانی کی کیلنڈر فائل ڈاؤن لوڈ ہو گئی!');
  }

  function bindEvents() {
    document.getElementById('themeBtn').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyTheme();
    });

    document.getElementById('fontUpBtn').addEventListener('click', () => {
      state.fontScale = Math.min(1.4, (state.fontScale || 1) + 0.1);
      saveState();
      applyFontScale();
    });

    document.getElementById('fontDownBtn').addEventListener('click', () => {
      state.fontScale = Math.max(0.8, (state.fontScale || 1) - 0.1);
      saveState();
      applyFontScale();
    });

    document.getElementById('speedBtn').addEventListener('click', () => {
      const idx = SPEEDS.indexOf(state.speechRate || 1.0);
      state.speechRate = SPEEDS[(idx + 1) % SPEEDS.length];
      saveState();
      applySpeedUI();
      showToast(`آواز کی رفتار: ${state.speechRate}x`);
    });

    document.getElementById('playAudioBtn').addEventListener('click', () => {
      if (isPlayingAudio) stopAllAudio();
      else {
        stopAllAudio();
        playTilawat();
      }
    });

    document.getElementById('playFullLessonBtn').addEventListener('click', () => {
      if (isPlayingAudio || isPlayingTTS) stopAllAudio();
      else playFullLesson();
    });

    document.getElementById('stopAudioBtn').addEventListener('click', stopAllAudio);
    document.getElementById('stopNowPlayingBtn').addEventListener('click', stopAllAudio);

    document.querySelectorAll('[data-speak]').forEach((btn) => {
      btn.addEventListener('click', () => {
        playSectionSpeech(btn.dataset.speak, btn);
      });
    });

    document.getElementById('bookmarkBtn').addEventListener('click', () => {
      const lesson = appData.lessons[currentLessonIndex];
      const idx = state.bookmarks.indexOf(lesson.id);
      if (idx === -1) {
        state.bookmarks.push(lesson.id);
        showToast('سبق محفوظ (بک مارک) ہو گیا ⭐');
      } else {
        state.bookmarks.splice(idx, 1);
        showToast('بک مارک ہٹا دیا گیا۔');
      }
      saveState();
      renderStats();
      renderFilterBar();
      renderLessonNav();
      renderLesson();
    });

    document.getElementById('translatorTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-pill');
      if (!btn) return;
      activeTranslator = btn.dataset.tr;
      document.querySelectorAll('#translatorTabs .tab-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderTranslations(appData.lessons[currentLessonIndex]);
    });

    let noteTimer = null;
    document.getElementById('journalInput').addEventListener('input', (e) => {
      const lesson = appData.lessons[currentLessonIndex];
      state.notes[lesson.id] = e.target.value;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => {
        saveState();
        document.getElementById('journalStatus').textContent = '✓ محفوظ ہو گیا';
      }, 400);
    });

    document.getElementById('markReadBtn').addEventListener('click', toggleReadLesson);
    document.getElementById('whatsappBtn').addEventListener('click', shareOnWhatsApp);

    const modal = document.getElementById('reminderModal');
    document.getElementById('reminderBtn').addEventListener('click', () => modal.classList.add('open'));
    document.getElementById('closeReminderModalBtn').addEventListener('click', () => modal.classList.remove('open'));
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.remove('open');
    });
    document.getElementById('dlDailyIcsBtn').addEventListener('click', () => downloadReminderICS('daily'));
    document.getElementById('dlHourlyIcsBtn').addEventListener('click', () => downloadReminderICS('hourly'));

    const drawer = document.getElementById('indexDrawer');
    document.getElementById('openIndexBtn').addEventListener('click', () => {
      renderIndexDrawer();
      drawer.classList.add('open');
    });
    document.getElementById('closeIndexBtn').addEventListener('click', () => drawer.classList.remove('open'));
    drawer.addEventListener('click', (e) => {
      if (e.target === drawer) drawer.classList.remove('open');
    });

    document.getElementById('indexSearchInput').addEventListener('input', (e) => {
      drawerQuery = e.target.value;
      renderIndexDrawer();
    });

    document.getElementById('drawerTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.filter-chip');
      if (!btn) return;
      drawerMode = btn.dataset.mode;
      document.querySelectorAll('#drawerTabs .filter-chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderIndexDrawer();
    });

    document.getElementById('jumpTodayBtn').addEventListener('click', () => {
      stopAllAudio();
      currentLessonIndex = getTodayLessonIndex();
      renderLesson();
      updateCompactNav();
      showToast('آج کا سبق کھول دیا گیا۔');
    });

    document.getElementById('prevLessonTopBtn').addEventListener('click', () => {
      if (currentLessonIndex > 0) {
        stopAllAudio();
        currentLessonIndex -= 1;
        renderLesson();
        updateCompactNav();
      }
    });

    document.getElementById('nextLessonTopBtn').addEventListener('click', () => {
      if (currentLessonIndex < appData.lessons.length - 1) {
        stopAllAudio();
        currentLessonIndex += 1;
        renderLesson();
        updateCompactNav();
      }
    });

    document.getElementById('nextLessonBtn').addEventListener('click', () => {
      if (currentLessonIndex < appData.lessons.length - 1) {
        stopAllAudio();
        currentLessonIndex += 1;
        renderLesson();
        renderLessonNav();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  }

  async function init() {
    applyTheme();
    applyFontScale();
    applySpeedUI();
    bindEvents();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    try {
      const res = await fetch('./data/lessons.json');
      appData = await res.json();
      currentLessonIndex = getTodayLessonIndex();
      renderStats();
      renderFilterBar();
      renderLessonNav();
      renderLesson();
    } catch {
      showToast('اسباق لوڈ کرنے میں مسئلہ آیا۔');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
