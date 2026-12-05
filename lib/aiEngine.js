import crypto from 'node:crypto';
import { compactHtmlForAi } from './fileParser.js';

/**
 * Fisher-Yates shuffle returning a new array.
 */
export function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Build the system + user prompt for generating 1 correct + 3 plausible wrong answers.
 */
function buildBatchPrompt(questionsBatch, subjectHint = '') {
  const subjectLine = subjectHint
    ? `Fan / Yo‘nalish konteksti: "${subjectHint}".`
    : 'Fan / Yo‘nalish: savollar mazmunidan avtomatik aniqlang.';

  const numbered = questionsBatch
    .map((q, idx) => `${idx + 1}. ${q}`)
    .join('\n');

  return `Siz universitet yakuniy imtihonlari bo‘yicha ekspert professor va test tuzuvchi sun'iy intellektsiz.
${subjectLine}

Vazifa: Quyida berilgan har bir imtihon savoli uchun:
1) Savolning tilini aniqlang (o‘zbek, rus, ingliz va h.k.) va BARCHA javob hamda tushuntirishlarni AYNAN O‘SHA TILDA yozing.
2) Savolga aniq, ilmiy asoslangan 1 ta TO‘G‘RI javob ("correctAnswer") toping.
3) Imtihon darajasiga mos, chalg‘ituvchi, mantiqan yaqin AYNAN 3 ta NOTO‘G‘RI javob ("wrongAnswers") tuzing.
4) MUHIM QOIDA — VARIANTLAR UZUNLIGI VA USLUBI TENG BO‘LSIN:
   - Barcha 4 ta variant (1 ta to‘g‘ri + 3 ta noto‘g‘ri) so‘z soni va belgilar uzunligi jihatidan DEYARLI BIR XIL bo‘lsin (±20% atrofida).
   - To‘g‘ri javobni noto‘g‘ri javoblardan uzunroq, batafsilroq yoki qavs ichidagi izohlar bilan (masalan, "(to‘g‘ri)", "(Big-O)") ajratib qo‘ymang! Qo‘shimcha tafsilotlarni faqat "explanation" maydoniga yozing.
   - To‘g‘ri javob ham, noto‘g‘ri javoblar ham bir xil grammatik tuzilishda bo‘lsin (masalan, hammasi qisqa atama yoki hammasi bir xil uzunlikdagi ta'rif).
   - Noto‘g‘ri javoblar kulgili yoki yaqqol xato bo‘lmasin; haqiqiy universitet testidagi chalg‘ituvchi variantlar bo‘lsin.
   - "Barchasi to‘g‘ri" yoki "To‘g‘ri javob yo‘q" kabi umumiy iboralardan foydalanmang.
5) Talaba o‘rganishi uchun 1–2 gaplik qisqa va tushunarli izoh ("explanation") yozing.
6) Qisqa mavzu nomi ("topic") bering.

Javobni FAQAT quyidagi JSON formatida qaytaring (hech qanday qo‘shimcha matnsiz):
{
  "items": [
    {
      "index": 1,
      "question": "Asl savol matni",
      "correctAnswer": "To‘g‘ri javob (uzunligi noto‘g‘rilar bilan teng)",
      "wrongAnswers": ["Noto‘g‘ri variant 1", "Noto‘g‘ri variant 2", "Noto‘g‘ri variant 3"],
      "explanation": "Nima uchun bu javob to‘g‘ri ekanligi haqida qisqa izoh.",
      "topic": "Mavzu nomi"
    }
  ]
}

Savollar ro‘yxati:
${numbered}`;
}

/**
 * Safely parse JSON even if wrapped in markdown code fences.
 */
function safeParseJson(rawText) {
  const trimmed = (rawText || '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1].trim());
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('AI javobini JSON formatida o‘qib bo‘lmadi.');
  }
}

/**
 * Normalize a single AI result item into a strict 1-correct + 3-wrong test question.
 */
function normalizeQuestionItem(rawItem, fallbackQuestion) {
  const questionText = (rawItem?.question || fallbackQuestion || '').trim();
  const correctAnswer = String(rawItem?.correctAnswer ?? '').trim();

  if (!correctAnswer) {
    throw new Error(`"${questionText.slice(0, 40)}..." savoli uchun to‘g‘ri javob bo‘sh qaytdi.`);
  }

  const seen = new Set([correctAnswer.toLowerCase()]);
  const wrongAnswers = [];

  if (Array.isArray(rawItem?.wrongAnswers)) {
    for (const w of rawItem.wrongAnswers) {
      const cleaned = String(w ?? '').trim();
      if (!cleaned) continue;
      if (seen.has(cleaned.toLowerCase())) continue;
      seen.add(cleaned.toLowerCase());
      wrongAnswers.push(cleaned);
      if (wrongAnswers.length === 3) break;
    }
  }

  // Safety guard in case model returned fewer than 3 unique distractors
  let padIdx = 1;
  while (wrongAnswers.length < 3) {
    const candidate = `Alternativ noto‘g‘ri variant ${padIdx++}`;
    if (!seen.has(candidate.toLowerCase())) {
      seen.add(candidate.toLowerCase());
      wrongAnswers.push(candidate);
    }
  }

  const tagged = [
    { text: correctAnswer, isCorrect: true },
    { text: wrongAnswers[0], isCorrect: false },
    { text: wrongAnswers[1], isCorrect: false },
    { text: wrongAnswers[2], isCorrect: false }
  ];

  const shuffled = shuffleArray(tagged);
  const correctIndex = shuffled.findIndex((o) => o.isCorrect);

  return {
    id: crypto.randomUUID(),
    question: questionText,
    correctAnswer,
    wrongAnswers,
    options: shuffled.map((o) => o.text),
    correctIndex,
    explanation: String(rawItem?.explanation || '').trim(),
    topic: String(rawItem?.topic || 'Umumiy').trim()
  };
}

/**
 * Send generateContent request to Gemini Developer API (supports both AIza* and AQ.* keys).
 */
async function postGeminiRequest({ body, apiKey, model = 'gemini-3.5-flash-lite' }) {
  const cleanModel = (model || 'gemini-3.5-flash-lite').replace(/^models\//, '');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;

  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      const waitMs = lastError?.status === 429 ? 4000 * attempt : 1500 * attempt;
      await new Promise((r) => setTimeout(r, waitMs));
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(body)
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) {
          throw new Error('Gemini bo‘sh javob qaytardi.');
        }
        return safeParseJson(text);
      }

      const msg = data?.error?.message || `Gemini API xatosi (${res.status})`;
      lastError = new Error(msg);
      lastError.status = res.status;
      if (res.status !== 429 && res.status !== 503) {
        throw lastError;
      }
    } catch (err) {
      lastError = err;
      if (err.status && err.status !== 429 && err.status !== 503) {
        throw err;
      }
    }
  }
  throw lastError;
}

/**
 * Call Google Gemini API generateContent endpoint.
 */
async function callGemini({ prompt, apiKey, model = 'gemini-3.5-flash-lite' }) {
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.3,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          items: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                index: { type: 'INTEGER' },
                question: { type: 'STRING' },
                correctAnswer: { type: 'STRING' },
                wrongAnswers: {
                  type: 'ARRAY',
                  items: { type: 'STRING' }
                },
                explanation: { type: 'STRING' },
                topic: { type: 'STRING' }
              },
              required: ['index', 'question', 'correctAnswer', 'wrongAnswers', 'explanation']
            }
          }
        },
        required: ['items']
      }
    }
  };

  return postGeminiRequest({ body, apiKey, model });
}

/**
 * Call OpenAI or OpenAI-compatible Chat Completions API (OpenAI, Groq, OpenRouter, DeepSeek, Ollama).
 */
async function callOpenAICompatible({
  prompt,
  apiKey,
  model = 'gpt-4o-mini',
  baseUrl = 'https://api.openai.com/v1'
}) {
  const cleanBase = (baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const url = `${cleanBase}/chat/completions`;

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const body = {
    model,
    temperature: 0.3,
    messages: [
      {
        role: 'system',
        content: 'You output strictly valid JSON with an "items" array. Never include markdown outside JSON.'
      },
      { role: 'user', content: prompt }
    ]
  };

  // Only add response_format for providers known to support it cleanly
  if (cleanBase.includes('openai.com') || cleanBase.includes('groq.com') || cleanBase.includes('deepseek.com')) {
    body.response_format = { type: 'json_object' };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `AI API xatosi (${res.status})`;
    throw new Error(msg);
  }

  const text = data?.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error('AI API bo‘sh javob qaytardi.');
  }
  return safeParseJson(text);
}

/**
 * Built-in knowledge base for the sample demo questions so users can try test.ai
 * immediately without needing an API key first.
 */
const DEMO_BANK = {
  'algoritmning asimptotik murakkabligi': {
    correctAnswer: 'Kirish hajmi oshganda algoritm vaqt yoki xotira sarfining o‘sish tartibi',
    wrongAnswers: [
      'Dastur kodidagi umumiy satrlar va funksiyalar sonining yig‘indisi',
      'Kompilyatorning kodni mashina tiliga o‘girishdagi o‘rtacha tezligi',
      'Foydalanuvchi interfeysining ekranda chizilishidagi kechikish vaqti'
    ],
    explanation: 'Asimptotik murakkablik (masalan, O(n log n)) kirish hajmi n cheksizlikka intilganda algoritm resurs sarfini baholaydi.',
    topic: 'Algoritmlar nazariyasi'
  },
  'sql tilida jadvallarni birlashtirish': {
    correctAnswer: 'INNER JOIN operatori',
    wrongAnswers: [
      'GROUP BY operatori',
      'ORDER BY operatori',
      'UNION ALL operatori'
    ],
    explanation: 'JOIN operatorlari (INNER JOIN, LEFT JOIN va h.k.) ikki yoki undan ortiq jadvallarni umumiy ustun orqali bog‘laydi.',
    topic: 'Ma’lumotlar bazasi'
  },
  'http protokolida resurs yaratilganda': {
    correctAnswer: '201 Created',
    wrongAnswers: [
      '204 No Content',
      '301 Moved Permanently',
      '404 Not Found'
    ],
    explanation: 'POST so‘rovi orqali serverda yangi resurs muvaffaqiyatli yaratilganda HTTP 201 Created kodi qaytariladi.',
    topic: 'Web texnologiyalar'
  },
  'oop (obyektga yo‘naltirilgan dasturlash) inkapsulyatsiya': {
    correctAnswer: 'Ma’lumotlar va metodlarni bitta klassda birlashtirib, ichki holatni himoyalash',
    wrongAnswers: [
      'Bitta funksiyaning o‘zini o‘zi rekursiv tarzda qayta-qayta chaqirib ishlashi',
      'Bir nechta serverlar orasida tarmoq yuklamasini teng taqsimlab berish usuli',
      'Barcha o‘zgaruvchilarni global maydonda ochiq saqlab ularga ruxsat berish'
    ],
    explanation: 'Inkapsulyatsiya obyektning ichki holatini private/protected modifikatorlari orqali yashirib, faqat ruxsat etilgan interfeys orqali boshqarishni ta’minlaydi.',
    topic: 'OOP asoslari'
  },
  'operatsion tizimda deadlock': {
    correctAnswer: 'Jarayonlarning bir-biridagi band resursni cheksiz kutib qolish holati',
    wrongAnswers: [
      'Operativ xotira hajmini tashqi SSD disk hisobiga kengaytirish jarayoni',
      'Protsessorning barcha yadrolarini maksimal chastotada ishlatish rejimi',
      'Tarmoq paketlarini shifrlangan kanal orqali navbat bilan uzatish usuli'
    ],
    explanation: 'Deadlock (o‘lik qulf) jarayonlar o‘zaro resurslarni bo‘shatmasdan bir-birini kutganda yuzaga keladi.',
    topic: 'Operatsion tizimlar'
  },
  'tcp va udp': {
    correctAnswer: 'TCP ulanish o‘rnatib kafolatli uzatadi; UDP esa ulanishsiz va tezroq ishlaydi',
    wrongAnswers: [
      'UDP faqat matnli fayllarni, TCP esa faqat jonli video oqimlarni uzatib beradi',
      'TCP shifrlashni majburiy qiladi, UDP esa faqat lokal tarmoq ichida ishlaydi',
      'UDP ulanish o‘rnatib tasdiqlaydi; TCP esa tekshiruvsiz paket yuborib turadi'
    ],
    explanation: 'TCP ishonchli va tartibli yetkazib berishni (3-way handshake, ACK) ta’minlaydi, UDP esa minimal kechikish talab qilinadigan oqimlar uchun qulay.',
    topic: 'Kompyuter tarmoqlari'
  }
};

function solveDemoQuestion(questionText) {
  const lower = questionText.toLowerCase();
  for (const [key, entry] of Object.entries(DEMO_BANK)) {
    if (lower.includes(key)) {
      return normalizeQuestionItem({ question: questionText, ...entry }, questionText);
    }
  }
  throw new Error(
    'Shaxsiy savollarni yechish uchun AI API kaliti (Gemini yoki OpenAI/Groq/Ollama) kiriting. Yuqoridagi "AI Sozlamalari" tugmasini bosing.'
  );
}

/**
 * Detect whether the correct answer stands out by length compared to the 3 distractors.
 */
function hasLengthSkew(item) {
  const cLen = item.correctAnswer.length;
  const wLens = item.wrongAnswers.map((w) => w.length);
  const avgWrong = wLens.reduce((a, b) => a + b, 0) / wLens.length;
  const maxLen = Math.max(cLen, ...wLens);

  // Short answers (dates, numbers, 1-word codes) don't need rebalancing unless extreme
  if (maxLen <= 22) return false;

  return cLen > avgWrong * 1.45 || cLen < avgWrong * 0.62;
}

/**
 * Ask the AI model to equalize option lengths on any skewed items.
 */
async function rebalanceSkewedItems(skewedItems, runPrompt) {
  if (skewedItems.length === 0) return [];
  const payload = skewedItems.map((it, idx) => ({
    index: idx + 1,
    question: it.question,
    correctAnswer: it.correctAnswer,
    wrongAnswers: it.wrongAnswers,
    explanation: it.explanation,
    topic: it.topic
  }));

  const prompt = `Quyidagi test savollarida to‘g‘ri javob va 3 ta noto‘g‘ri javob uzunligi bir-biridan sezilarli darajada farq qilib qolibdi.
Vazifa: Har bir savol uchun to‘g‘ri javobning ilmiy ma'nosini saqlagan holda, BARCHA 4 ta variantni (1 ta correctAnswer + 3 ta wrongAnswers) uzunligi va so‘z soni jihatidan DEYARLI BIR XIL (±15%) qilib qayta yozing!
- Agar to‘g‘ri javob juda uzun bo‘lsa, uni ixchamlashtiring va ortiqcha tafsilotni "explanation" ga o‘tkazing, YOKI 3 ta noto‘g‘ri variantni ham xuddi shunday akademik uslubda kengaytiring.
- Agar to‘g‘ri javob juda qisqa bo‘lsa, 4 ta variantning hammasini bir xil ixcham uzunlikka keltiring.
- Javobni FAQAT {"items": [...]} JSON formatida qaytaring.

Savollar:
${JSON.stringify(payload, null, 2)}`;

  try {
    const parsed = await runPrompt(prompt);
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

/**
 * Generate a complete test (1 correct + 3 wrong per question) in batches.
 */
export async function generateTestWithAI({
  questions,
  provider = 'gemini',
  apiKey = '',
  model = '',
  baseUrl = '',
  subjectHint = '',
  batchSize = 8,
  onProgress = () => {}
}) {
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new Error('Test yaratish uchun kamida 1 ta savol kerak.');
  }

  const cleanQuestions = questions.map((q) => String(q).trim()).filter(Boolean);
  const total = cleanQuestions.length;
  const results = [];

  if (provider === 'demo') {
    for (let i = 0; i < total; i++) {
      const solved = solveDemoQuestion(cleanQuestions[i]);
      results.push(solved);
      onProgress({
        processed: i + 1,
        total,
        latestItems: [solved]
      });
    }
    return results;
  }

  if (provider === 'gemini' && !apiKey) {
    throw new Error('Gemini API kaliti kiritilmagan. "AI Sozlamalari" orqali Gemini API kalitingizni kiriting.');
  }
  if (provider === 'openai' && !apiKey && (!baseUrl || baseUrl.includes('openai.com'))) {
    throw new Error('OpenAI API kaliti kiritilmagan. "AI Sozlamalari" orqali API kalitini kiriting.');
  }

  const runPrompt = async (prompt) => {
    if (provider === 'gemini') {
      return callGemini({
        prompt,
        apiKey,
        model: model || 'gemini-3.5-flash-lite'
      });
    }
    if (provider === 'openai' || provider === 'custom') {
      return callOpenAICompatible({
        prompt,
        apiKey,
        model: model || 'gpt-4o-mini',
        baseUrl: baseUrl || 'https://api.openai.com/v1'
      });
    }
    throw new Error(`Noma'lum AI provayder: ${provider}`);
  };

  for (let start = 0; start < total; start += batchSize) {
    const batch = cleanQuestions.slice(start, start + batchSize);
    const prompt = buildBatchPrompt(batch, subjectHint);
    const parsed = await runPrompt(prompt);

    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    const batchNormalized = [];

    for (let i = 0; i < batch.length; i++) {
      const matched =
        items.find((it) => Number(it.index) === i + 1) ||
        items[i] ||
        null;

      if (!matched) {
        throw new Error(`AI ${start + i + 1}-savol uchun javob qaytarmadi. Qayta urinib ko‘ring.`);
      }
      batchNormalized.push(normalizeQuestionItem(matched, batch[i]));
    }

    // Check for any option length skew and automatically rebalance
    const skewedEntries = batchNormalized
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => hasLengthSkew(item));

    if (skewedEntries.length > 0) {
      const fixedItems = await rebalanceSkewedItems(
        skewedEntries.map((e) => e.item),
        runPrompt
      );
      skewedEntries.forEach(({ item, idx }, k) => {
        const fixed = fixedItems.find((it) => Number(it.index) === k + 1) || fixedItems[k];
        if (fixed?.correctAnswer && Array.isArray(fixed?.wrongAnswers)) {
          batchNormalized[idx] = normalizeQuestionItem(fixed, item.question);
        }
      });
    }

    results.push(...batchNormalized);
    onProgress({
      processed: results.length,
      total,
      latestItems: batchNormalized
    });
  }

  return results;
}

/**
 * Use Gemini multimodal capability to extract exam questions from scanned/complex PDFs.
 */
export async function extractQuestionsFromPdfWithGemini({ base64Pdf, apiKey, model = 'gemini-3.5-flash-lite' }) {
  if (!apiKey) {
    throw new Error('Skaner qilingan PDF dan savollarni o‘qish uchun Gemini API kaliti kerak.');
  }

  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: base64Pdf
            }
          },
          {
            text: `Ushbu PDF hujjatdagi barcha imtihon savollarini matn ko‘rinishida ajratib oling.
Agar hujjatda A/B/C/D variantlar bo‘lsa, ularni olib tashlab faqat savol matnlarini qoldiring.
Javobni FAQAT JSON formatida qaytaring: {"questions": ["1-savol matni", "2-savol matni", ...]}`
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          questions: {
            type: 'ARRAY',
            items: { type: 'STRING' }
          }
        },
        required: ['questions']
      }
    }
  };

  const parsed = await postGeminiRequest({ body, apiKey, model });
  return Array.isArray(parsed?.questions)
    ? parsed.questions.map((q) => String(q).trim()).filter(Boolean)
    : [];
}

/**
 * Use AI to cleanly extract pure exam questions from raw HTML markup
 * (removes menus, timers, buttons, headers, and existing A/B/C/D options).
 */
export async function extractQuestionsFromHtmlWithAI({
  html,
  provider = 'gemini',
  apiKey = '',
  model = '',
  baseUrl = ''
}) {
  const compacted = compactHtmlForAi(html);
  if (!compacted) return [];

  if (provider === 'gemini' && !apiKey) {
    throw new Error('HTML kodni AI bilan o‘qish uchun Gemini API kaliti kerak.');
  }
  if (provider === 'openai' && !apiKey && (!baseUrl || baseUrl.includes('openai.com'))) {
    throw new Error('HTML kodni AI bilan o‘qish uchun OpenAI API kaliti kerak.');
  }

  // Split large HTML into ~14KB line-aligned chunks so even 120+ question HTML files extract cleanly
  const chunks = [];
  const maxChunkChars = 14000;
  let current = [];
  let len = 0;

  for (const line of compacted.split('\n')) {
    if (len + line.length + 1 > maxChunkChars && current.length > 0) {
      chunks.push(current.join('\n'));
      current = [line];
      len = line.length;
    } else {
      current.push(line);
      len += line.length + 1;
    }
  }
  if (current.length > 0) chunks.push(current.join('\n'));

  const allQuestions = [];
  const seen = new Set();

  for (const chunk of chunks) {
    const prompt = `Quyidagi HTML kod (imtihon sahifasi yoki test hujjati) ichidan FAQAT imtihon savollarini ajratib oling.
Qoidalar:
- Sayt menyulari, tugmalar ("Keyingi", "Yuborish"), sarlavhalar, ball/vaqt ko‘rsatkichlari va HTML teglarni olib tashlang.
- Agar HTML ichida oldingi A/B/C/D javob variantlari bo‘lsa, ularni ham olib tashlang — FAQAT savol matnlarini qoldiring!
- Savolning asl matni va tilini o‘zgartirmang (raqamlarini olib tashlang).
- Javobni FAQAT JSON formatida qaytaring: {"questions": ["1-savol matni", "2-savol matni"]}

HTML qismi:
${chunk}`;

    let parsed;
    if (provider === 'gemini') {
      const body = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              questions: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              }
            },
            required: ['questions']
          }
        }
      };
      parsed = await postGeminiRequest({ body, apiKey, model: model || 'gemini-3.5-flash-lite' });
    } else {
      parsed = await callOpenAICompatible({
        prompt,
        apiKey,
        model: model || 'gpt-4o-mini',
        baseUrl: baseUrl || 'https://api.openai.com/v1'
      });
    }

    const extracted = Array.isArray(parsed?.questions) ? parsed.questions : [];
    for (const q of extracted) {
      const clean = String(q || '').replace(/^\d+[\.\)]\s*/, '').trim();
      if (clean.length < 3) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        allQuestions.push(clean);
      }
    }
  }

  return allQuestions;
}
