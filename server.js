import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractTextFromFile, parseQuestionsFromText } from './lib/fileParser.js';
import { generateTestWithAI, extractQuestionsFromPdfWithGemini } from './lib/aiEngine.js';
import { listTests, getTestById, createTest, updateTest, deleteTest } from './lib/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

// Load .env if present
function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}
loadEnvFile();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function readJsonBody(req) {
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

async function handleApi(req, res, pathname) {
  // Health & config status
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      app: 'test.ai',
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
    const questions = parseQuestionsFromText(body.text || '', {
      stripExistingOptions: body.stripExistingOptions !== false
    });
    return sendJson(res, 200, { questions, count: questions.length });
  }

  // Parse uploaded file (base64)
  if (req.method === 'POST' && pathname === '/api/parse-file') {
    const body = await readJsonBody(req);
    const { filename = '', mimeType = '', base64 = '', stripExistingOptions = true } = body;
    if (!base64) {
      return sendJson(res, 400, { error: 'Fayl tarkibi bo‘sh.' });
    }
    const buffer = Buffer.from(base64, 'base64');
    const extracted = extractTextFromFile(buffer, filename, mimeType);
    const questions = extracted.text
      ? parseQuestionsFromText(extracted.text, { stripExistingOptions })
      : [];

    return sendJson(res, 200, {
      text: extracted.text,
      questions,
      count: questions.length,
      needsAiPdfExtraction: extracted.needsAiPdfExtraction
    });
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
    const { title = '', subject = '', questions = [], batchSize = 8 } = body;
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

      const savedTest = await createTest({
        title: title || 'Yakuniy imtihon testi',
        subject,
        provider: creds.provider,
        model: creds.model,
        questions: generatedQuestions
      });

      emit({ type: 'done', test: savedTest });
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

async function handleStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  relPath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, relPath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  try {
    const stat = await fsp.stat(filePath);
    if (stat.isDirectory()) {
      const indexFile = path.join(filePath, 'index.html');
      const data = await fsp.readFile(indexFile);
      res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
      return res.end(data);
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fsp.readFile(filePath);
    res.writeHead(200, { 'Content-Type': contentType });
    return res.end(data);
  } catch {
    // SPA fallback to index.html for non-file routes
    try {
      const data = await fsp.readFile(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
      return res.end(data);
    } catch {
      res.writeHead(404);
      return res.end('Not found');
    }
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
    } else {
      await handleStatic(req, res, pathname);
    }
  } catch (err) {
    console.error('Server error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'Ichki server xatosi' });
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`test.ai server running at http://${HOST}:${PORT}`);
});
