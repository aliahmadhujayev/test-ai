import { extractTextFromFile, parseQuestionsFromText, looksLikeHtml } from './fileParser.js';
import {
  generateTestWithAI,
  extractQuestionsFromPdfWithGemini,
  extractQuestionsFromHtmlWithAI
} from './aiEngine.js';
import { listTests, getTestById, createTest, updateTest, deleteTest } from './storage.js';

const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB

export function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

export function readJsonBody(req) {
  // Vercel Node runtime may pre-parse req.body
  if (req.body !== undefined) {
    if (typeof req.body === 'object' && req.body !== null && !Buffer.isBuffer(req.body)) {
      return Promise.resolve(req.body);
    }
    try {
      const str = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
      return Promise.resolve(str ? JSON.parse(str) : {});
    } catch {
      return Promise.reject(new Error('JSON ma’lumot formati noto‘g‘ri.'));
    }
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Fayl yoki so‘rov hajmi 25 MB dan oshib ketdi.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('JSON ma’lumot formati noto‘g‘ri.'));
      }
    });
    req.on('error', reject);
  });
}

function resolveCredentials(body = {}) {
  const provider = body.provider || 'gemini';
  let apiKey = (body.apiKey || '').trim();
  let baseUrl = (body.baseUrl || '').trim();
  let model = (body.model || '').trim();

  if (!apiKey) {
    if (provider === 'gemini') {
      apiKey = (process.env.GEMINI_API_KEY || '').trim();
    } else if (provider === 'openai') {
      apiKey = (process.env.OPENAI_API_KEY || '').trim();
    } else if (provider === 'custom') {
      apiKey = (process.env.CUSTOM_AI_API_KEY || '').trim();
    }
  }
  if (!baseUrl && provider === 'custom') {
    baseUrl = (process.env.CUSTOM_AI_BASE_URL || '').trim();
  }
  return { provider, apiKey, model, baseUrl };
}

export async function handleApi(req, res, pathname) {
  // Health & config status
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      app: 'test.ai',
      vercel: Boolean(process.env.VERCEL),
      envKeys: {
        gemini: Boolean(process.env.GEMINI_API_KEY),
        openai: Boolean(process.env.OPENAI_API_KEY),
        custom: Boolean(process.env.CUSTOM_AI_BASE_URL)
      }
    });
  }

  // Parse raw pasted text into questions
  if (req.method === 'POST' && pathname === '/api/parse-text') {
    const body = await readJsonBody(req);
    const raw = body.text || '';
    const isHtml = looksLikeHtml(raw);
    const questions = parseQuestionsFromText(raw, {
      stripExistingOptions: body.stripExistingOptions !== false
    });
    return sendJson(res, 200, { questions, count: questions.length, isHtml });
  }

  // Parse uploaded file (base64)
  if (req.method === 'POST' && pathname === '/api/parse-file') {
    const body = await readJsonBody(req);
    const { filename = '', mimeType = '', base64 = '', stripExistingOptions = true } = body;
    if (!base64) {
      return sendJson(res, 400, { error: 'Fayl tarkibi bo‘sh.' });
    }
    const buffer = Buffer.from(base64, 'base64');
    const extracted = extractTextFromFile(buffer, filename, mimeType, { stripExistingOptions });
    const questions = extracted.text
      ? parseQuestionsFromText(extracted.text, { stripExistingOptions })
      : [];

    return sendJson(res, 200, {
      text: extracted.text,
      rawHtml: extracted.rawHtml || '',
      isHtml: Boolean(extracted.isHtml),
      questions,
      count: questions.length,
      needsAiPdfExtraction: extracted.needsAiPdfExtraction
    });
  }

  // Extract questions from HTML markup via AI
  if (req.method === 'POST' && pathname === '/api/extract-html-ai') {
    const body = await readJsonBody(req);
    const { html = '' } = body;
    if (!html.trim()) {
      return sendJson(res, 400, { error: 'HTML matni bo‘sh.' });
    }
    const creds = resolveCredentials(body);
    const questions = await extractQuestionsFromHtmlWithAI({
      html,
      provider: creds.provider,
      apiKey: creds.apiKey,
      model: creds.model,
      baseUrl: creds.baseUrl
    });
    return sendJson(res, 200, { questions, count: questions.length });
  }

  // Extract questions from scanned/complex PDF via Gemini multimodal
  if (req.method === 'POST' && pathname === '/api/extract-pdf-ai') {
    const body = await readJsonBody(req);
    const { base64 = '' } = body;
    if (!base64) {
      return sendJson(res, 400, { error: 'PDF fayl ma’lumoti topilmadi.' });
    }
    const { apiKey, model } = resolveCredentials({ ...body, provider: 'gemini' });
    const questions = await extractQuestionsFromPdfWithGemini({
      base64Pdf: base64,
      apiKey,
      model: model || 'gemini-3.5-flash-lite'
    });
    return sendJson(res, 200, { questions, count: questions.length });
  }

  // Stream AI test generation (NDJSON)
  if (req.method === 'POST' && pathname === '/api/generate-test') {
    const body = await readJsonBody(req);
    const { title = '', subject = '', questions = [], batchSize = 8, save = true } = body;
    const creds = resolveCredentials(body);

    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });

    const emit = (obj) => {
      res.write(JSON.stringify(obj) + '\n');
    };

    try {
      emit({ type: 'start', total: questions.length });
      const generatedQuestions = await generateTestWithAI({
        questions,
        provider: creds.provider,
        apiKey: creds.apiKey,
        model: creds.model,
        baseUrl: creds.baseUrl,
        subjectHint: subject || title,
        batchSize: Math.min(Math.max(Number(batchSize) || 8, 1), 15),
        onProgress: ({ processed, total }) => {
          emit({ type: 'progress', processed, total });
        }
      });

      if (save === false) {
        emit({ type: 'done', questions: generatedQuestions });
      } else {
        const savedTest = await createTest({
          title: title || 'Yakuniy imtihon testi',
          subject,
          provider: creds.provider,
          model: creds.model,
          questions: generatedQuestions
        });
        emit({ type: 'done', test: savedTest });
      }
    } catch (err) {
      emit({ type: 'error', error: err.message || 'AI test yaratishda xatolik yuz berdi.' });
    } finally {
      res.end();
    }
    return;
  }

  // Saved tests CRUD
  if (req.method === 'GET' && pathname === '/api/tests') {
    const tests = await listTests();
    return sendJson(res, 200, { tests });
  }

  if (req.method === 'POST' && pathname === '/api/tests') {
    const body = await readJsonBody(req);
    const savedTest = await createTest({
      title: body.title || 'Yakuniy imtihon testi',
      subject: body.subject || '',
      provider: body.provider || 'gemini',
      model: body.model || '',
      questions: Array.isArray(body.questions) ? body.questions : []
    });
    return sendJson(res, 201, { test: savedTest });
  }

  const testMatch = pathname.match(/^\/api\/tests\/([^/]+)$/);
  if (testMatch) {
    const id = decodeURIComponent(testMatch[1]);
    if (req.method === 'GET') {
      const test = await getTestById(id);
      if (!test) return sendJson(res, 404, { error: 'Test topilmadi.' });
      return sendJson(res, 200, { test });
    }
    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      const updated = await updateTest(id, body);
      if (!updated) return sendJson(res, 404, { error: 'Test topilmadi.' });
      return sendJson(res, 200, { test: updated });
    }
    if (req.method === 'DELETE') {
      const ok = await deleteTest(id);
      if (!ok) return sendJson(res, 404, { error: 'Test topilmadi.' });
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: 'API endpoint topilmadi.' });
}
