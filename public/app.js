const LETTERS = ['A', 'B', 'C', 'D'];

const SAMPLE_QUESTIONS = [
  'Algoritmning asimptotik murakkabligi nima va u qanday belgilanadi?',
  'SQL tilida jadvallarni birlashtirish uchun qaysi operator ishlatiladi?',
  'HTTP protokolida resurs muvaffaqiyatli yaratilganda qaysi status kod qaytadi?',
  'OOP (obyektga yo‘naltirilgan dasturlash) da inkapsulyatsiya nimani anglatadi?',
  'Operatsion tizimda deadlock (o‘lik qulf) holati qanday yuzaga keladi?',
  'TCP va UDP protokollari orasidagi asosiy farq nimada?'
];

const DEFAULT_MODELS = {
  gemini: 'gemini-3.5-flash-lite',
  openai: 'gpt-4o-mini',
  custom: 'llama-3.3-70b-versatile',
  demo: 'demo-bank'
};

const state = {
  view: 'create',
  theme: localStorage.getItem('testai_theme') || 'light',
  ai: loadAiSettings(),
  envKeys: { gemini: false, openai: false, custom: false },
  parsedQuestions: [],
  tests: [],
  // Active quiz state
  activeTest: null,
  sessionQuestions: [],
  mode: 'practice', // 'practice' | 'exam'
  currentIndex: 0,
  answers: {}, // { questionId: selectedIndex }
  flagged: new Set(),
  finished: false,
  reviewFilter: 'all',
  timerSeconds: 0,
  timerInterval: null,
  editingQuestionIndex: null
};

function loadAiSettings() {
  try {
    const raw = localStorage.getItem('testai_settings');
    if (raw) {
      const parsed = JSON.parse(raw);
      const provider = parsed.provider || 'gemini';
      let model = parsed.model || DEFAULT_MODELS[provider];
      if (provider === 'gemini' && model === 'gemini-2.5-flash') {
        model = 'gemini-3.5-flash-lite';
      }
      return {
        provider,
        model,
        apiKey: parsed.apiKey || '',
        baseUrl: parsed.baseUrl || '',
        batchSize: Number(parsed.batchSize) || 8
      };
    }
  } catch {
    // ignore
  }
  return {
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    apiKey: '',
    baseUrl: '',
    batchSize: 8
  };
}

function saveAiSettings() {
  localStorage.setItem('testai_settings', JSON.stringify(state.ai));
  updateAiPill();
}

// DOM Helpers
const $ = (id) => document.getElementById(id);

function showToast(message, type = 'info') {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shuffleCopy(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Theme
function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  localStorage.setItem('testai_theme', state.theme);
}

// View Navigation
function switchView(viewName) {
  state.view = viewName;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(`view-${viewName}`).classList.add('active');

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'library') {
    loadTestsLibrary();
  }
}

function updateAiPill() {
  const dot = $('aiStatusDot');
  const label = $('aiProviderLabel');
  const { provider, model, apiKey } = state.ai;

  const hasKey =
    provider === 'demo' ||
    Boolean(apiKey) ||
    (provider === 'gemini' && state.envKeys.gemini) ||
    (provider === 'openai' && state.envKeys.openai) ||
    (provider === 'custom' && state.envKeys.custom);

  dot.classList.toggle('ready', hasKey);

  if (provider === 'demo') {
    label.textContent = 'Demo rejim';
  } else if (provider === 'gemini') {
    label.textContent = hasKey ? `Gemini (${model || '3.5-flash-lite'})` : 'Gemini — Kalit kiriting';
  } else if (provider === 'openai') {
    label.textContent = hasKey ? `OpenAI (${model || 'gpt-4o-mini'})` : 'OpenAI — Kalit kiriting';
  } else {
    label.textContent = hasKey ? `Custom (${model || 'AI'})` : 'Custom AI — Sozlang';
  }
}

// Health check
async function fetchHealth() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (data?.envKeys) {
      state.envKeys = data.envKeys;
    }
  } catch {
    // ignore
  }
  updateAiPill();
}

// File Upload & Parsing
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Faylni o‘qishda xatolik yuz berdi.'));
    reader.readAsDataURL(file);
  });
}

function canUseRealAi() {
  const { provider, apiKey } = state.ai;
  if (provider === 'demo') return false;
  return (
    Boolean(apiKey) ||
    (provider === 'gemini' && state.envKeys.gemini) ||
    (provider === 'openai' && state.envKeys.openai) ||
    (provider === 'custom' && state.envKeys.custom)
  );
}

async function extractHtmlWithAi(html) {
  const res = await fetch('/api/extract-html-ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      html,
      provider: state.ai.provider,
      apiKey: state.ai.apiKey,
      model: state.ai.model,
      baseUrl: state.ai.baseUrl
    })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'HTML dan savollarni ajratib bo‘lmadi.');
  return data.questions || [];
}

async function handleUploadedFile(file) {
  if (!file) return;
  const statusEl = $('fileStatus');
  statusEl.classList.remove('hidden');
  statusEl.textContent = `Yuklanmoqda: ${file.name}...`;

  try {
    const base64 = await fileToBase64(file);
    const stripExistingOptions = $('stripOptionsCheckbox').checked;

    const res = await fetch('/api/parse-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: file.name,
        mimeType: file.type,
        base64,
        stripExistingOptions
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Faylni tahlil qilib bo‘lmadi.');

    if (data.needsAiPdfExtraction) {
      statusEl.textContent = `${file.name}: skaner qilingan PDF aniqlandi, Gemini orqali o‘qilmoqda...`;
      if (state.ai.provider === 'gemini' && (state.ai.apiKey || state.envKeys.gemini)) {
        const aiPdfRes = await fetch('/api/extract-pdf-ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            base64,
            apiKey: state.ai.apiKey,
            model: state.ai.model
          })
        });
        const aiPdfData = await aiPdfRes.json();
        if (!aiPdfRes.ok) throw new Error(aiPdfData.error || 'PDF dan matn olinmadi.');
        setParsedQuestions(aiPdfData.questions || []);
        $('rawQuestionsInput').value = (aiPdfData.questions || []).map((q, i) => `${i + 1}. ${q}`).join('\n');
        statusEl.textContent = `✓ ${file.name} (AI PDF): ${aiPdfData.count} ta savol ajratildi`;
        showToast(`PDF dan ${aiPdfData.count} ta savol ajratildi`, 'success');
        return;
      } else {
        statusEl.textContent = `⚠ ${file.name} skaner qilingan PDF. Gemini API kalitini kiriting yoki matnni copy-paste qiling.`;
        showToast('Skaner qilingan PDF uchun Gemini API kaliti kerak yoki matnni joylang.', 'error');
        return;
      }
    }

    if (!$('testTitleInput').value.trim()) {
      $('testTitleInput').value = file.name.replace(/\.[^.]+$/, '');
    }

    if (data.isHtml && $('aiHtmlParseCheckbox').checked && canUseRealAi()) {
      statusEl.textContent = `${file.name}: HTML kod AI orqali tozalanib savollar ajratilmoqda...`;
      try {
        const aiQs = await extractHtmlWithAi(data.rawHtml || data.text || '');
        if (aiQs.length > 0) {
          $('rawQuestionsInput').value = aiQs.map((q, i) => `${i + 1}. ${q}`).join('\n');
          setParsedQuestions(aiQs);
          statusEl.textContent = `✓ ${file.name} (AI HTML): ${aiQs.length} ta savol ajratildi`;
          showToast(`HTML fayldan ${aiQs.length} ta savol ajratildi!`, 'success');
          return;
        }
      } catch (aiErr) {
        showToast(`AI HTML ajratishda xato (${aiErr.message}), oddiy HTML ajratish qo‘llandi.`, 'info');
      }
    }

    $('rawQuestionsInput').value = data.text || '';
    setParsedQuestions(data.questions || []);

    statusEl.textContent = `✓ ${file.name}: ${data.count} ta savol topildi`;
    showToast(`${data.count} ta savol ajratib olindi!`, 'success');
  } catch (err) {
    statusEl.textContent = `✕ Xato: ${err.message}`;
    showToast(err.message, 'error');
  }
}

async function parseRawTextarea() {
  const text = $('rawQuestionsInput').value;
  if (!text.trim()) {
    showToast('Iltimos, avval savollar matnini yoki HTML kodni kiriting.', 'error');
    return;
  }
  const btn = $('parseTextBtn');
  const origLabel = btn.textContent;
  btn.disabled = true;

  try {
    const res = await fetch('/api/parse-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        stripExistingOptions: $('stripOptionsCheckbox').checked
      })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Ajratishda xato.');
    }

    if (data.isHtml && $('aiHtmlParseCheckbox').checked && canUseRealAi()) {
      btn.textContent = 'HTML tahlil qilinmoqda...';
      try {
        const aiQs = await extractHtmlWithAi(text);
        if (aiQs.length > 0) {
          setParsedQuestions(aiQs);
          showToast(`HTML koddan ${aiQs.length} ta toza savol ajratildi!`, 'success');
          return;
        }
      } catch (aiErr) {
        showToast(`AI HTML xatosi (${aiErr.message}), oddiy ajratish qo‘llandi.`, 'info');
      }
    }

    setParsedQuestions(data.questions || []);
    showToast(`${data.count} ta savol ajratildi.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = origLabel;
  }
}

function setParsedQuestions(questions) {
  state.parsedQuestions = questions.map((q) => String(q).trim()).filter(Boolean);
  renderParsedQuestions();
}

function renderParsedQuestions() {
  const listEl = $('parsedQuestionsList');
  const countEl = $('parsedCount');
  const genBtn = $('generateTestBtn');

  countEl.textContent = String(state.parsedQuestions.length);
  genBtn.disabled = state.parsedQuestions.length === 0;

  if (state.parsedQuestions.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <p>Hozircha savollar ajratilmagan.</p>
        <p class="muted">Chap tomondan fayl yuklang, matn kiriting yoki <strong>“Namuna savollarni yuklash”</strong> tugmasini bosing.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = '';
  state.parsedQuestions.forEach((q, idx) => {
    const row = document.createElement('div');
    row.className = 'parsed-item';

    const num = document.createElement('div');
    num.className = 'parsed-num';
    num.textContent = String(idx + 1);

    const ta = document.createElement('textarea');
    ta.value = q;
    ta.rows = 2;
    ta.addEventListener('input', () => {
      state.parsedQuestions[idx] = ta.value;
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'parsed-del';
    del.title = 'Savolni o‘chirish';
    del.textContent = '✕';
    del.addEventListener('click', () => {
      state.parsedQuestions.splice(idx, 1);
      renderParsedQuestions();
    });

    row.append(num, ta, del);
    listEl.appendChild(row);
  });
}

// LocalStorage Test Persistence (guarantees persistence on Vercel serverless)
const TESTS_STORAGE_KEY = 'testai_saved_tests';

function loadLocalTests() {
  try {
    const raw = localStorage.getItem(TESTS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalTests(tests) {
  try {
    localStorage.setItem(TESTS_STORAGE_KEY, JSON.stringify(tests));
  } catch {
    // ignore quota errors
  }
}

function upsertLocalTest(test) {
  const list = loadLocalTests();
  const idx = list.findIndex((t) => t.id === test.id);
  if (idx >= 0) list[idx] = test;
  else list.unshift(test);
  saveLocalTests(list);
}

function removeLocalTest(id) {
  saveLocalTests(loadLocalTests().filter((t) => t.id !== id));
}

// AI Test Generation (chunked requests + NDJSON streaming for Vercel compatibility)
async function generateTest() {
  const questions = state.parsedQuestions.map((q) => q.trim()).filter(Boolean);
  if (questions.length === 0) {
    showToast('Avval kamida 1 ta savol kiriting.', 'error');
    return;
  }

  const title = $('testTitleInput').value.trim() || 'Yakuniy imtihon testi';
  const subject = $('testSubjectInput').value.trim();
  const genBtn = $('generateTestBtn');
  const panel = $('generationProgressPanel');
  const fill = $('generationProgressFill');
  const statusText = $('generationStatusText');
  const percentText = $('generationPercentText');

  genBtn.disabled = true;
  panel.classList.remove('hidden');
  fill.style.width = '5%';
  percentText.textContent = '0%';
  statusText.textContent = `AI ${questions.length} ta savolni yechmoqda...`;

  const allGenerated = [];
  const total = questions.length;

  try {
    // Larger chunks on localhost (fast), smaller chunks on Vercel (stays under 10s limit)
    const isLocal = ['127.0.0.1', 'localhost'].includes(window.location.hostname);
    const maxChunk = isLocal ? 10 : 5;
    const chunkSize = Math.min(Math.max(Number(state.ai.batchSize) || maxChunk, 1), maxChunk);

    for (let start = 0; start < total; start += chunkSize) {
      if (start > 0) {
        await new Promise((r) => setTimeout(r, 350));
      }
      const chunk = questions.slice(start, start + chunkSize);

      const res = await fetch('/api/generate-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          subject,
          questions: chunk,
          provider: state.ai.provider,
          apiKey: state.ai.apiKey,
          model: state.ai.model,
          baseUrl: state.ai.baseUrl,
          batchSize: chunkSize,
          save: false
        })
      });

      if (!res.ok) {
        throw new Error(`Server xatosi (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let chunkResult = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim()) continue;
          const evt = JSON.parse(line);
          if (evt.type === 'progress') {
            const doneCount = start + evt.processed;
            const pct = Math.round((doneCount / total) * 100);
            fill.style.width = `${pct}%`;
            percentText.textContent = `${pct}%`;
            statusText.textContent = `${doneCount} / ${total} ta savol (1 to‘g‘ri + 3 noto‘g‘ri) tayyor...`;
          } else if (evt.type === 'done') {
            chunkResult = evt.questions || evt.test?.questions || [];
          } else if (evt.type === 'error') {
            throw new Error(evt.error);
          }
        }
      }

      if (!chunkResult || chunkResult.length === 0) {
        throw new Error('Test yaratish yakunlanmadi.');
      }

      allGenerated.push(...chunkResult);
      const donePct = Math.round((allGenerated.length / total) * 100);
      fill.style.width = `${donePct}%`;
      percentText.textContent = `${donePct}%`;
      statusText.textContent = `${allGenerated.length} / ${total} ta savol tayyor...`;
    }

    // Save completed test to backend (for local node) and localStorage (for Vercel)
    let createdTest = {
      id: crypto.randomUUID(),
      title,
      subject,
      provider: state.ai.provider,
      model: state.ai.model,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: allGenerated,
      attempts: []
    };

    try {
      const saveRes = await fetch('/api/tests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(createdTest)
      });
      if (saveRes.ok) {
        const savedData = await saveRes.json();
        if (savedData?.test) createdTest = savedData.test;
      }
    } catch {
      // Fallback to localStorage only
    }

    upsertLocalTest(createdTest);
    showToast(`Test tayyor! ${createdTest.questions.length} ta savol yaratildi.`, 'success');
    await loadTestsLibrary();
    openTestInPlayer(createdTest);
  } catch (err) {
    if (allGenerated.length > 0) {
      const partialTest = {
        id: crypto.randomUUID(),
        title: `${title} (${allGenerated.length}/${total})`,
        subject,
        provider: state.ai.provider,
        model: state.ai.model,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        questions: allGenerated,
        attempts: []
      };
      upsertLocalTest(partialTest);
      await loadTestsLibrary();
      showToast(`Xato yuz berdi, lekin ${allGenerated.length} ta tayyor savol saqlandi: ${err.message}`, 'error');
    } else {
      showToast(err.message, 'error');
    }
    if (err.message.toLowerCase().includes('kalit')) {
      openAiModal();
    }
  } finally {
    genBtn.disabled = state.parsedQuestions.length === 0;
    setTimeout(() => {
      panel.classList.add('hidden');
    }, 1000);
  }
}

// Library
async function loadTestsLibrary() {
  const localMap = new Map(loadLocalTests().map((t) => [t.id, t]));
  try {
    const res = await fetch('/api/tests');
    if (res.ok) {
      const data = await res.json();
      for (const serverTest of data.tests || []) {
        const localTest = localMap.get(serverTest.id);
        if (!localTest || new Date(serverTest.updatedAt || 0) >= new Date(localTest.updatedAt || 0)) {
          localMap.set(serverTest.id, serverTest);
        }
      }
    }
  } catch {
    // Use localStorage tests if API unavailable
  }
  const merged = [...localMap.values()].sort(
    (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
  );
  state.tests = merged;
  saveLocalTests(merged);
  $('libraryCountBadge').textContent = String(state.tests.length);
  renderLibrary();
}

function renderLibrary() {
  const grid = $('libraryGrid');
  if (state.tests.length === 0) {
    grid.innerHTML = `
      <div class="card empty-state" style="grid-column: 1 / -1">
        <p>Hozircha saqlangan testlar yo‘q.</p>
        <p class="muted">“Test yaratish” bo‘limida savollarni yuklab, birinchi AI testingizni yarating.</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = '';
  state.tests.forEach((test) => {
    const card = document.createElement('div');
    card.className = 'card test-card';

    const lastAttempt = test.attempts?.[0];
    const dateStr = new Date(test.createdAt).toLocaleDateString('uz-UZ', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });

    card.innerHTML = `
      <div class="test-card-top">
        <h3>${escapeHtml(test.title)}</h3>
        <div class="test-meta-pills">
          <span class="meta-pill">${test.questions.length} ta savol</span>
          ${test.subject ? `<span class="meta-pill">${escapeHtml(test.subject)}</span>` : ''}
          <span class="meta-pill">${escapeHtml(test.provider || 'ai')}</span>
          ${lastAttempt ? `<span class="meta-pill">Oxirgi natija: ${lastAttempt.percent}%</span>` : ''}
        </div>
        <div class="muted" style="font-size:0.8rem">Yaratildi: ${dateStr}</div>
      </div>
      <div class="test-card-actions">
        <button class="primary-btn open-btn" type="button">Testni boshlash</button>
        <button class="ghost-btn danger-text del-btn" type="button" title="O‘chirish">O‘chirish</button>
      </div>
    `;

    card.querySelector('.open-btn').addEventListener('click', () => openTestInPlayer(test));
    card.querySelector('.del-btn').addEventListener('click', async () => {
      if (!confirm(`"${test.title}" testini o‘chirmoqchimisiz?`)) return;
      removeLocalTest(test.id);
      await fetch(`/api/tests/${encodeURIComponent(test.id)}`, { method: 'DELETE' }).catch(() => {});
      showToast('Test o‘chirildi.', 'success');
      loadTestsLibrary();
    });

    grid.appendChild(card);
  });
}

// Exam / Practice Player
function openTestInPlayer(test, customQuestionsSubset = null) {
  state.activeTest = test;
  state.sessionQuestions = (customQuestionsSubset || test.questions).map((q) => ({ ...q }));
  state.currentIndex = 0;
  state.answers = {};
  state.flagged = new Set();
  state.finished = false;
  state.reviewFilter = 'all';

  $('examTabBtn').classList.remove('hidden');
  $('examResultsArea').classList.add('hidden');
  $('examPlayArea').classList.remove('hidden');

  $('examTitleHeading').textContent = test.title;
  $('examSubmeta').textContent = `${state.sessionQuestions.length} ta savol • 1 to‘g‘ri + 3 noto‘g‘ri`;

  setExamMode(state.mode);
  switchView('exam');
  renderExamView();
}

function setExamMode(mode) {
  state.mode = mode;
  $('modePracticeBtn').classList.toggle('active', mode === 'practice');
  $('modeExamBtn').classList.toggle('active', mode === 'exam');

  clearInterval(state.timerInterval);
  state.timerInterval = null;

  if (mode === 'exam' && !state.finished) {
    // 90 seconds per question, minimum 5 minutes
    state.timerSeconds = Math.max(300, state.sessionQuestions.length * 90);
    $('timerBox').classList.remove('hidden');
    updateTimerDisplay();
    state.timerInterval = setInterval(() => {
      state.timerSeconds--;
      updateTimerDisplay();
      if (state.timerSeconds <= 0) {
        clearInterval(state.timerInterval);
        showToast('Imtihon vaqti tugadi!', 'info');
        finishExam();
      }
    }, 1000);
  } else {
    $('timerBox').classList.add('hidden');
  }

  renderExamView();
}

function updateTimerDisplay() {
  const m = Math.floor(Math.max(0, state.timerSeconds) / 60);
  const s = Math.max(0, state.timerSeconds) % 60;
  $('timerValue').textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function shuffleCurrentSession() {
  const reshuffled = shuffleCopy(state.sessionQuestions).map((q) => {
    const tagged = q.options.map((text, idx) => ({
      text,
      isCorrect: idx === q.correctIndex
    }));
    const mixed = shuffleCopy(tagged);
    return {
      ...q,
      options: mixed.map((x) => x.text),
      correctIndex: mixed.findIndex((x) => x.isCorrect)
    };
  });
  state.sessionQuestions = reshuffled;
  state.currentIndex = 0;
  state.answers = {};
  state.flagged = new Set();
  state.finished = false;
  $('examResultsArea').classList.add('hidden');
  $('examPlayArea').classList.remove('hidden');
  renderExamView();
  showToast('Savollar va A/B/C/D variantlar aralashtirildi.', 'success');
}

function renderExamView() {
  const questions = state.sessionQuestions;
  if (!questions.length) return;

  const q = questions[state.currentIndex];
  const selected = state.answers[q.id];
  const hasAnswered = selected !== undefined;
  const showInstantFeedback = state.mode === 'practice' && hasAnswered;

  // Sidebar stats
  const answeredCount = questions.filter((item) => state.answers[item.id] !== undefined).length;
  $('statAnswered').textContent = String(answeredCount);
  $('statFlagged').textContent = String(state.flagged.size);
  $('statRemaining').textContent = String(questions.length - answeredCount);

  // Nav grid
  const navGrid = $('questionNavGrid');
  navGrid.innerHTML = '';
  questions.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'q-nav-btn';
    btn.textContent = String(idx + 1);

    if (idx === state.currentIndex) btn.classList.add('current');
    if (state.flagged.has(item.id)) btn.classList.add('flagged');

    const ans = state.answers[item.id];
    if (ans !== undefined) {
      if (state.mode === 'practice') {
        btn.classList.add(ans === item.correctIndex ? 'correct' : 'wrong');
      } else {
        btn.classList.add('answered');
      }
    }

    btn.addEventListener('click', () => {
      state.currentIndex = idx;
      renderExamView();
    });
    navGrid.appendChild(btn);
  });

  // Question stage
  $('qIndexBadge').textContent = `Savol ${state.currentIndex + 1} / ${questions.length}`;
  $('qTopicBadge').textContent = q.topic || 'Umumiy';
  $('flagQuestionBtn').textContent = state.flagged.has(q.id) ? '★ Belgilangan' : '☆ Belgilash';
  $('activeQuestionText').textContent = q.question;

  const optsList = $('activeOptionsList');
  optsList.innerHTML = '';
  q.options.forEach((optText, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'option-btn';

    if (selected === idx) btn.classList.add('selected');
    if (showInstantFeedback) {
      if (idx === q.correctIndex) {
        btn.classList.add('is-correct');
      } else if (selected === idx) {
        btn.classList.add('is-wrong');
      }
    }

    btn.innerHTML = `
      <span class="option-letter">${LETTERS[idx]}</span>
      <span>${escapeHtml(optText)}</span>
    `;

    btn.addEventListener('click', () => {
      if (state.mode === 'practice' && state.answers[q.id] !== undefined) return;
      state.answers[q.id] = idx;
      renderExamView();
    });

    optsList.appendChild(btn);
  });

  // Explanation box
  const expBox = $('activeExplanationBox');
  if (showInstantFeedback) {
    const isCorrect = selected === q.correctIndex;
    expBox.classList.remove('hidden', 'ok', 'bad');
    expBox.classList.add(isCorrect ? 'ok' : 'bad');
    $('explanationTitle').textContent = isCorrect
      ? '✓ To‘g‘ri javob!'
      : `✕ Noto‘g‘ri. To‘g‘ri javob: ${LETTERS[q.correctIndex]}) ${q.options[q.correctIndex]}`;
    $('explanationBody').textContent = q.explanation || 'AI izohi mavjud emas.';
  } else {
    expBox.classList.add('hidden');
  }

  $('prevQuestionBtn').disabled = state.currentIndex === 0;
  $('nextQuestionBtn').textContent =
    state.currentIndex === questions.length - 1 ? 'Yakunlash →' : 'Keyingi →';
}

async function finishExam() {
  clearInterval(state.timerInterval);
  state.timerInterval = null;
  state.finished = true;

  const questions = state.sessionQuestions;
  let correct = 0;
  let wrong = 0;
  let skipped = 0;

  for (const q of questions) {
    const ans = state.answers[q.id];
    if (ans === undefined) skipped++;
    else if (ans === q.correctIndex) correct++;
    else wrong++;
  }

  const percent = questions.length ? Math.round((correct / questions.length) * 100) : 0;

  let grade = 'Qoniqarsiz (2)';
  if (percent >= 86) grade = "A'lo (5)";
  else if (percent >= 71) grade = 'Yaxshi (4)';
  else if (percent >= 56) grade = 'Qoniqarli (3)';

  $('examPlayArea').classList.add('hidden');
  $('examResultsArea').classList.remove('hidden');

  $('scorePercentLabel').textContent = `${percent}%`;
  $('scoreCircle').style.background = `conic-gradient(var(--primary) ${percent * 3.6}deg, var(--surface-2) 0deg)`;
  $('gradeLabel').textContent = grade;
  $('resultsHeadline').textContent =
    percent >= 71 ? 'Ajoyib natija!' : percent >= 56 ? 'Yomon emas, yana mashq qiling!' : 'Xatolar ustida ishlang!';
  $('resultsStatsText').textContent = `${correct} ta to‘g‘ri • ${wrong} ta xato • ${skipped} ta javobsiz (jami ${questions.length})`;
  $('retryWrongBtn').classList.toggle('hidden', wrong + skipped === 0);

  // Save attempt to localStorage + backend
  if (state.activeTest && state.sessionQuestions.length === state.activeTest.questions.length) {
    const attempts = [
      { date: new Date().toISOString(), percent, correct, total: questions.length },
      ...(state.activeTest.attempts || []).slice(0, 9)
    ];
    state.activeTest.attempts = attempts;
    state.activeTest.updatedAt = new Date().toISOString();
    upsertLocalTest(state.activeTest);
    fetch(`/api/tests/${encodeURIComponent(state.activeTest.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attempts })
    }).catch(() => {});
  }

  renderReviewList();
}

function renderReviewList() {
  const list = $('reviewList');
  list.innerHTML = '';

  const filtered = state.sessionQuestions
    .map((q, idx) => ({ q, idx, ans: state.answers[q.id] }))
    .filter(({ q, ans }) => {
      const isOk = ans === q.correctIndex;
      if (state.reviewFilter === 'wrong') return !isOk;
      if (state.reviewFilter === 'correct') return isOk;
      return true;
    });

  if (filtered.length === 0) {
    list.innerHTML = '<div class="empty-state"><p>Bu filtr bo‘yicha savollar yo‘q.</p></div>';
    return;
  }

  filtered.forEach(({ q, idx, ans }) => {
    const isOk = ans === q.correctIndex;
    const item = document.createElement('div');
    item.className = `review-item ${isOk ? 'ok' : 'bad'}`;

    const yourText =
      ans !== undefined ? `${LETTERS[ans]}) ${q.options[ans]}` : 'Javob belgilanmagan';
    const rightText = `${LETTERS[q.correctIndex]}) ${q.options[q.correctIndex]}`;

    item.innerHTML = `
      <div class="review-q">${idx + 1}. ${escapeHtml(q.question)}</div>
      <div class="review-ans-row">
        <strong>Sizning javobingiz:</strong>
        <span style="color:${isOk ? 'var(--success)' : 'var(--danger)'}">${escapeHtml(yourText)}</span>
      </div>
      ${
        !isOk
          ? `<div class="review-ans-row"><strong>To‘g‘ri javob:</strong> <span style="color:var(--success)">${escapeHtml(rightText)}</span></div>`
          : ''
      }
      ${
        q.explanation
          ? `<div class="muted" style="font-size:0.86rem;margin-top:6px"><strong>Izoh:</strong> ${escapeHtml(q.explanation)}</div>`
          : ''
      }
    `;
    list.appendChild(item);
  });
}

// Edit Question Modal
function openEditQuestionModal() {
  const q = state.sessionQuestions[state.currentIndex];
  if (!q) return;
  state.editingQuestionIndex = state.currentIndex;

  const wrongOpts = q.options.filter((_, idx) => idx !== q.correctIndex);

  $('editQuestionInput').value = q.question;
  $('editCorrectInput').value = q.options[q.correctIndex] || '';
  $('editWrong1Input').value = wrongOpts[0] || '';
  $('editWrong2Input').value = wrongOpts[1] || '';
  $('editWrong3Input').value = wrongOpts[2] || '';
  $('editExplanationInput').value = q.explanation || '';

  $('editModalBackdrop').classList.remove('hidden');
}

async function saveEditedQuestion() {
  const idx = state.editingQuestionIndex;
  if (idx === null) return;
  const q = state.sessionQuestions[idx];

  const question = $('editQuestionInput').value.trim();
  const correct = $('editCorrectInput').value.trim();
  const w1 = $('editWrong1Input').value.trim();
  const w2 = $('editWrong2Input').value.trim();
  const w3 = $('editWrong3Input').value.trim();
  const explanation = $('editExplanationInput').value.trim();

  if (!question || !correct || !w1 || !w2 || !w3) {
    showToast('Savol, 1 ta to‘g‘ri va 3 ta noto‘g‘ri javob bo‘sh bo‘lmasin.', 'error');
    return;
  }

  const tagged = shuffleCopy([
    { text: correct, isCorrect: true },
    { text: w1, isCorrect: false },
    { text: w2, isCorrect: false },
    { text: w3, isCorrect: false }
  ]);

  const updatedQ = {
    ...q,
    question,
    correctAnswer: correct,
    wrongAnswers: [w1, w2, w3],
    options: tagged.map((x) => x.text),
    correctIndex: tagged.findIndex((x) => x.isCorrect),
    explanation
  };

  state.sessionQuestions[idx] = updatedQ;

  if (state.activeTest) {
    const origIdx = state.activeTest.questions.findIndex((item) => item.id === q.id);
    if (origIdx !== -1) {
      state.activeTest.questions[origIdx] = updatedQ;
      state.activeTest.updatedAt = new Date().toISOString();
      upsertLocalTest(state.activeTest);
      await fetch(`/api/tests/${encodeURIComponent(state.activeTest.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questions: state.activeTest.questions })
      }).catch(() => {});
    }
  }

  $('editModalBackdrop').classList.add('hidden');
  renderExamView();
  showToast('Savol yangilandi.', 'success');
}

// Export & Print
function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function buildTxtExport(withKey) {
  const test = state.activeTest;
  const qs = state.sessionQuestions;
  const lines = [test.title, '='.repeat(test.title.length), ''];

  qs.forEach((q, idx) => {
    lines.push(`${idx + 1}. ${q.question}`);
    q.options.forEach((opt, oIdx) => {
      const mark = withKey && oIdx === q.correctIndex ? ' [TO‘G‘RI]' : '';
      lines.push(`   ${LETTERS[oIdx]}) ${opt}${mark}`);
    });
    if (withKey && q.explanation) {
      lines.push(`   Izoh: ${q.explanation}`);
    }
    lines.push('');
  });

  if (withKey) {
    lines.push('--- JAVOB KALITI ---');
    lines.push(qs.map((q, idx) => `${idx + 1}-${LETTERS[q.correctIndex]}`).join(', '));
  }

  return lines.join('\n');
}

function printTestSheet(withKey) {
  const test = state.activeTest;
  const qs = state.sessionQuestions;
  const sheet = $('printSheet');

  let html = `<h1>${escapeHtml(test.title)}</h1>`;
  if (test.subject) html += `<p><strong>Fan:</strong> ${escapeHtml(test.subject)}</p>`;
  html += `<hr/>`;

  qs.forEach((q, idx) => {
    html += `<div class="print-q"><strong>${idx + 1}. ${escapeHtml(q.question)}</strong><div class="print-opts">`;
    q.options.forEach((opt, oIdx) => {
      const mark = withKey && oIdx === q.correctIndex ? ' <strong>(✓ To‘g‘ri)</strong>' : '';
      html += `<div>${LETTERS[oIdx]}) ${escapeHtml(opt)}${mark}</div>`;
    });
    html += `</div></div>`;
  });

  if (withKey) {
    html += `<hr/><h3>Javob kaliti</h3><p>${qs.map((q, i) => `${i + 1}-${LETTERS[q.correctIndex]}`).join(' | ')}</p>`;
  }

  sheet.innerHTML = html;
  $('exportModalBackdrop').classList.add('hidden');
  window.print();
}

// AI Settings Modal
function openAiModal() {
  $('providerSelect').value = state.ai.provider;
  $('modelInput').value = state.ai.model;
  $('apiKeyInput').value = state.ai.apiKey;
  $('baseUrlInput').value = state.ai.baseUrl;
  $('batchSizeSelect').value = String(state.ai.batchSize || 8);

  syncAiModalFields();

  const banner = $('envKeyBanner');
  if (state.envKeys.gemini || state.envKeys.openai) {
    banner.classList.remove('hidden');
    banner.textContent = 'Server (.env) da API kaliti topildi — kalit maydonini bo‘sh qoldirsangiz ham ishlaydi.';
  } else {
    banner.classList.add('hidden');
  }

  $('aiModalBackdrop').classList.remove('hidden');
}

function syncAiModalFields() {
  const provider = $('providerSelect').value;
  $('apiKeyFields').style.display = provider === 'demo' ? 'none' : 'block';
  $('baseUrlField').style.display = provider === 'custom' ? 'flex' : 'none';
  $('modelInput').placeholder = DEFAULT_MODELS[provider] || '';
}

// Event Bindings
function initEvents() {
  applyTheme();

  $('themeToggleBtn').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
  });

  $('brandBtn').addEventListener('click', () => switchView('create'));
  $('newTestFromLibraryBtn').addEventListener('click', () => switchView('create'));

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Dropzone
  const dropzone = $('fileDropzone');
  const fileInput = $('fileInput');

  $('browseFileBtn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', (e) => {
    if (e.target.files?.[0]) handleUploadedFile(e.target.files[0]);
    fileInput.value = '';
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleUploadedFile(file);
  });

  // Sample & Parse
  $('loadSampleBtn').addEventListener('click', () => {
    $('testTitleInput').value = 'Dasturlash va Tizimlar — Yakuniy Imtihon';
    $('testSubjectInput').value = 'Informatika';
    $('rawQuestionsInput').value = SAMPLE_QUESTIONS.map((q, i) => `${i + 1}. ${q}`).join('\n');
    setParsedQuestions(SAMPLE_QUESTIONS);
    showToast('6 ta namuna universitet savoli yuklandi.', 'success');
  });

  $('parseTextBtn').addEventListener('click', parseRawTextarea);
  $('addManualQuestionBtn').addEventListener('click', () => {
    state.parsedQuestions.push('Yangi savol matnini kiriting...');
    renderParsedQuestions();
  });
  $('clearParsedBtn').addEventListener('click', () => {
    setParsedQuestions([]);
    $('rawQuestionsInput').value = '';
    $('fileStatus').classList.add('hidden');
  });

  $('generateTestBtn').addEventListener('click', generateTest);

  // Exam controls
  $('backToLibraryBtn').addEventListener('click', () => {
    clearInterval(state.timerInterval);
    switchView('library');
  });
  $('modePracticeBtn').addEventListener('click', () => setExamMode('practice'));
  $('modeExamBtn').addEventListener('click', () => setExamMode('exam'));
  $('shuffleExamBtn').addEventListener('click', shuffleCurrentSession);
  $('finishExamBtn').addEventListener('click', finishExam);

  $('flagQuestionBtn').addEventListener('click', () => {
    const q = state.sessionQuestions[state.currentIndex];
    if (!q) return;
    if (state.flagged.has(q.id)) state.flagged.delete(q.id);
    else state.flagged.add(q.id);
    renderExamView();
  });

  $('editQuestionBtn').addEventListener('click', openEditQuestionModal);
  $('closeEditModalBtn').addEventListener('click', () => $('editModalBackdrop').classList.add('hidden'));
  $('cancelEditModalBtn').addEventListener('click', () => $('editModalBackdrop').classList.add('hidden'));
  $('saveEditModalBtn').addEventListener('click', saveEditedQuestion);

  $('prevQuestionBtn').addEventListener('click', () => {
    if (state.currentIndex > 0) {
      state.currentIndex--;
      renderExamView();
    }
  });

  $('nextQuestionBtn').addEventListener('click', () => {
    if (state.currentIndex < state.sessionQuestions.length - 1) {
      state.currentIndex++;
      renderExamView();
    } else {
      finishExam();
    }
  });

  // Results buttons
  $('retryWrongBtn').addEventListener('click', () => {
    const wrongOnes = state.sessionQuestions.filter((q) => state.answers[q.id] !== q.correctIndex);
    if (wrongOnes.length > 0) {
      openTestInPlayer(state.activeTest, wrongOnes);
    }
  });

  $('retakeAllBtn').addEventListener('click', () => {
    openTestInPlayer(state.activeTest);
    shuffleCurrentSession();
  });

  $('printResultsBtn').addEventListener('click', () => printTestSheet(true));

  document.querySelectorAll('#reviewFilterGroup .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#reviewFilterGroup .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.reviewFilter = btn.dataset.filter;
      renderReviewList();
    });
  });

  // Export modal
  $('exportMenuBtn').addEventListener('click', () => $('exportModalBackdrop').classList.remove('hidden'));
  $('closeExportModalBtn').addEventListener('click', () => $('exportModalBackdrop').classList.add('hidden'));
  $('exportTxtWithKeyBtn').addEventListener('click', () => {
    downloadTextFile(`${state.activeTest.title}-kalitli.txt`, buildTxtExport(true));
  });
  $('exportTxtNoKeyBtn').addEventListener('click', () => {
    downloadTextFile(`${state.activeTest.title}.txt`, buildTxtExport(false));
  });
  $('exportJsonBtn').addEventListener('click', () => {
    downloadTextFile(
      `${state.activeTest.title}.json`,
      JSON.stringify(state.activeTest, null, 2),
      'application/json;charset=utf-8'
    );
  });
  $('printWithKeyBtn').addEventListener('click', () => printTestSheet(true));
  $('printNoKeyBtn').addEventListener('click', () => printTestSheet(false));

  // AI settings modal
  $('aiSettingsBtn').addEventListener('click', openAiModal);
  $('closeAiModalBtn').addEventListener('click', () => $('aiModalBackdrop').classList.add('hidden'));
  $('cancelAiModalBtn').addEventListener('click', () => $('aiModalBackdrop').classList.add('hidden'));
  $('providerSelect').addEventListener('change', () => {
    syncAiModalFields();
    const p = $('providerSelect').value;
    $('modelInput').value = DEFAULT_MODELS[p] || '';
  });
  $('saveAiModalBtn').addEventListener('click', () => {
    const provider = $('providerSelect').value;
    state.ai = {
      provider,
      model: $('modelInput').value.trim() || DEFAULT_MODELS[provider] || '',
      apiKey: $('apiKeyInput').value.trim(),
      baseUrl: $('baseUrlInput').value.trim(),
      batchSize: Number($('batchSizeSelect').value) || 8
    };
    saveAiSettings();
    $('aiModalBackdrop').classList.add('hidden');
    showToast('AI sozlamalari saqlandi.', 'success');
  });

  // Keyboard shortcuts during quiz
  document.addEventListener('keydown', (e) => {
    if (state.view !== 'exam' || state.finished) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

    const q = state.sessionQuestions[state.currentIndex];
    if (!q) return;

    const keyMap = { '1': 0, '2': 1, '3': 2, '4': 3, a: 0, b: 1, c: 2, d: 3 };
    const lower = e.key.toLowerCase();
    if (lower in keyMap) {
      if (state.mode === 'practice' && state.answers[q.id] !== undefined) return;
      state.answers[q.id] = keyMap[lower];
      renderExamView();
    } else if (e.key === 'ArrowRight') {
      if (state.currentIndex < state.sessionQuestions.length - 1) {
        state.currentIndex++;
        renderExamView();
      }
    } else if (e.key === 'ArrowLeft') {
      if (state.currentIndex > 0) {
        state.currentIndex--;
        renderExamView();
      }
    }
  });
}

// Init
initEvents();
fetchHealth();
loadTestsLibrary();
