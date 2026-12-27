(() => {
  const STORAGE_KEY = 'daily_quran_tadabbur_state_v2';
  const LEGACY_KEY = 'daily_quran_tadabbur_state_v1';
  const TRANSLATOR_NAMES = {
    jalandhri: 'مولانا فتح محمد جالندھری',
    taqi_usmani: 'مفتی تقی عثمانی (آسان ترجمہ قرآن)',
    maududi: 'مولانا ابو الاعلیٰ مودودی (تفہیم القرآن)',
    kanzul_iman: 'امام احمد رضا خان (کنز الایمان)'
  };

  let appData = null;
  let currentLessonIndex = 0;
  let activeTranslator = 'all';
  let activeFilter = 'all'; // 'all' | 'unread' | 'saved' | 'surah:1' | 'para:1'
  let audio = new Audio();
  let audioQueue = [];
  let isPlaying = false;

  const defaultState = {
    readLessons: [],
    bookmarks: [],
    commitments: [],
    quizAnswered: {},
    notes: {},
    streak: 0,
    lastReadDate: null,
    theme: 'light',
    fontScale: 1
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

  function getTodayLessonIndex() {
    const firstUnread = appData.lessons.findIndex((l) => !state.readLessons.includes(l.id));
    return firstUnread === -1 ? appData.lessons.length - 1 : firstUnread;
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

  function renderFilterBar() {
    const bar = document.getElementById('filterBar');
    bar.innerHTML = '';

    const surahs = [];
    const seenSurahs = new Set();
    const paras = [];
    const seenParas = new Set();

    appData.lessons.forEach((l) => {
      if (!seenSurahs.has(l.surah_number)) {
        seenSurahs.add(l.surah_number);
        surahs.push({ num: l.surah_number, name: l.surah_name_ur });
      }
      const pNum = l.para_number || 1;
      if (!seenParas.has(pNum)) {
        seenParas.add(pNum);
        paras.push({ num: pNum, name: l.para_name_ur || `سپارہ ${pNum}` });
      }
    });

    const unreadCount = appData.lessons.filter((l) => !state.readLessons.includes(l.id)).length;
    const chips = [
      { key: 'all', label: `سب (${appData.lessons.length})` },
      { key: 'unread', label: `📌 باقی (${unreadCount})` },
      { key: 'saved', label: `⭐ محفوظ (${state.bookmarks.length})` },
      ...paras.map((p) => ({ key: `para:${p.num}`, label: `📕 ${p.name}` })),
      ...surahs.map((s) => ({ key: `surah:${s.num}`, label: `📖 ${s.name}` }))
    ];

    chips.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-chip' + (activeFilter === c.key ? ' active' : '');
      btn.textContent = c.label;
      btn.addEventListener('click', () => {
        activeFilter = c.key;
        renderFilterBar();
        renderLessonNav();
      });
      bar.appendChild(btn);
    });
  }

  function getFilteredLessons() {
    if (activeFilter === 'saved') {
      return appData.lessons.filter((l) => state.bookmarks.includes(l.id));
    }
    if (activeFilter === 'unread') {
      return appData.lessons.filter((l) => !state.readLessons.includes(l.id));
    }
    if (activeFilter.startsWith('surah:')) {
      const num = Number(activeFilter.split(':')[1]);
      return appData.lessons.filter((l) => l.surah_number === num);
    }
    if (activeFilter.startsWith('para:')) {
      const num = Number(activeFilter.split(':')[1]);
      return appData.lessons.filter((l) => (l.para_number || 1) === num);
    }
    return appData.lessons;
  }

  function renderLessonNav() {
    const nav = document.getElementById('lessonNav');
    nav.innerHTML = '';
    const todayIdx = getTodayLessonIndex();
    const list = getFilteredLessons();

    if (list.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'section-sub';
      empty.textContent = activeFilter === 'saved'
        ? 'ابھی کوئی سبق محفوظ (بک مارک) نہیں کیا گیا۔'
        : 'ماشاءاللہ! اس فلٹر میں کوئی باقی سبق نہیں۔';
      nav.appendChild(empty);
      return;
    }

    list.forEach((lesson) => {
      const idx = appData.lessons.findIndex((x) => x.id === lesson.id);
      const btn = document.createElement('button');
      btn.className = 'lesson-pill';
      if (idx === currentLessonIndex) btn.classList.add('active');
      if (idx === todayIdx) btn.classList.add('today-tag');

      const isRead = state.readLessons.includes(lesson.id);
      const star = state.bookmarks.includes(lesson.id) ? '⭐ ' : '';
      const check = isRead ? '<span class="pill-check">✓</span> ' : '';
      const todayBadge = idx === todayIdx ? ' • آج' : '';
      btn.innerHTML = `${check}${star}${lesson.surah_name_ur} (${lesson.ayat_range})${todayBadge}`;
      btn.addEventListener('click', () => {
        stopAudio();
        currentLessonIndex = idx;
        renderLesson();
        renderLessonNav();
      });
      nav.appendChild(btn);
    });
  }

  function renderLesson() {
    const lesson = appData.lessons[currentLessonIndex];
    if (!lesson) return;

    document.getElementById('surahTitle').textContent =
      `${lesson.surah_name_ur} — آیات ${lesson.ayat_range}`;
    document.getElementById('surahTheme').textContent =
      `${lesson.revelation} سورت • ${lesson.theme_ur}`;
    document.getElementById('paraBadge').textContent = lesson.para_name_ur || `سپارہ ${lesson.para_number || 1}`;
    document.getElementById('lessonBadge').textContent = `سبق ${lesson.lesson_number}`;

    // Hook
    const hookCard = document.getElementById('hookCard');
    if (lesson.hook) {
      hookCard.style.display = 'block';
      document.getElementById('hookText').textContent = lesson.hook;
    } else {
      hookCard.style.display = 'none';
    }

    // Bookmark state
    const isBookmarked = state.bookmarks.includes(lesson.id);
    const bmBtn = document.getElementById('bookmarkBtn');
    bmBtn.textContent = isBookmarked ? '★ محفوظ شدہ' : '☆ محفوظ';

    // Ayats
    const ayatsEl = document.getElementById('ayatsContainer');
    ayatsEl.innerHTML = '';
    lesson.ayats.forEach((a, i) => {
      const div = document.createElement('div');
      div.className = 'ayah-block';
      div.id = `ayah-block-${i}`;
      div.innerHTML = `<p class="ayah-arabic">${a.arabic} <span class="ayah-num">${a.number}</span></p>`;
      ayatsEl.appendChild(div);
    });

    // Word-by-word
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

    // Translations
    renderTranslations(lesson);
    document.getElementById('nuanceBox').innerHTML =
      `<strong>💡 لفظی فرق (Key Nuance):</strong> ${lesson.linguistic_nuance}`;

    // Tafseers Accordion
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

    // Modern & Unorthodox POV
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

    // Connection & Flow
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

    // Related Ayat & Ahadith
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

    // Practical Daily Action + Commit Toggle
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

    // 1-Tap Quick Tadabbur Quiz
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

    // Journal note
    const noteEl = document.getElementById('journalInput');
    noteEl.value = state.notes[lesson.id] || '';
    document.getElementById('journalStatus').textContent = 'آپ کے فون میں محفوظ رہتا ہے';

    // Read Today button
    const readBtn = document.getElementById('markReadBtn');
    const isRead = state.readLessons.includes(lesson.id);
    readBtn.classList.toggle('completed', isRead);
    readBtn.textContent = isRead ? '✓ مکمل شدہ (آج پڑھا گیا)' : '✓ آج کا سبق مکمل کیا';

    // Next button visibility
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

  // Audio Recitation Queue (EveryAyah Mishary Alafasy)
  function playLessonAudio() {
    const lesson = appData.lessons[currentLessonIndex];
    const base = appData.app_meta.reciter_audio_base;
    audioQueue = lesson.ayats.map((a, idx) => ({ url: base + a.audio, idx }));
    isPlaying = true;
    document.getElementById('playAudioBtn').textContent = '🔊 تلاوت جاری ہے...';
    document.getElementById('stopAudioBtn').style.display = 'inline-flex';
    playNextInQueue();
  }

  function playNextInQueue() {
    document.querySelectorAll('.ayah-block').forEach((el) => el.classList.remove('playing'));
    if (!isPlaying || audioQueue.length === 0) {
      stopAudio();
      return;
    }
    const next = audioQueue.shift();
    const block = document.getElementById(`ayah-block-${next.idx}`);
    if (block) block.classList.add('playing');
    audio.src = next.url;
    audio.play().catch(() => {
      showToast('آڈیو چلانے کے لیے انٹرنیٹ کنکشن چیک کریں۔');
      stopAudio();
    });
  }

  function stopAudio() {
    isPlaying = false;
    audioQueue = [];
    audio.pause();
    audio.currentTime = 0;
    document.querySelectorAll('.ayah-block').forEach((el) => el.classList.remove('playing'));
    document.getElementById('playAudioBtn').textContent = '▶ تلاوت سنیں (مشاری العفاسی)';
    document.getElementById('stopAudioBtn').style.display = 'none';
  }

  audio.addEventListener('ended', playNextInQueue);

  // Mark Read & Streak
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

  // Share on WhatsApp
  function shareOnWhatsApp() {
    const lesson = appData.lessons[currentLessonIndex];
    const actionLine = lesson.practical_lesson ? `\n\n🧠 *آج کا عملی سبق:* ${lesson.practical_lesson.title}` : '';
    const text = `📖 *${lesson.surah_name_ur} (آیات ${lesson.ayat_range})*\n\n${lesson.whatsapp_summary}${actionLine}\n\n— روزانہ تدبرِ قرآن (صدقہ جاریہ)\n${window.location.href}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  }

  // Download Daily or Hourly Calendar Reminder (.ics)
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

    document.getElementById('playAudioBtn').addEventListener('click', () => {
      if (isPlaying) stopAudio();
      else playLessonAudio();
    });

    document.getElementById('stopAudioBtn').addEventListener('click', stopAudio);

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

    document.getElementById('nextLessonBtn').addEventListener('click', () => {
      if (currentLessonIndex < appData.lessons.length - 1) {
        stopAudio();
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
