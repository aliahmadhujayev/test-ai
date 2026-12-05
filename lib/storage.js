import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'test-ai-data')
  : path.resolve(__dirname, '..', 'data');
const TESTS_FILE = path.join(DATA_DIR, 'tests.json');

async function ensureStorage() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(TESTS_FILE);
  } catch {
    await fs.writeFile(TESTS_FILE, '[]', 'utf8');
  }
}

export async function listTests() {
  await ensureStorage();
  try {
    const raw = await fs.readFile(TESTS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function getTestById(id) {
  const tests = await listTests();
  return tests.find((t) => t.id === id) || null;
}

export async function createTest({ title, subject, provider, model, questions }) {
  const tests = await listTests();
  const newTest = {
    id: crypto.randomUUID(),
    title: (title || 'Yakuniy imtihon testi').trim(),
    subject: (subject || '').trim(),
    provider,
    model: model || '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    questions,
    attempts: []
  };
  tests.unshift(newTest);
  await fs.writeFile(TESTS_FILE, JSON.stringify(tests, null, 2), 'utf8');
  return newTest;
}

export async function updateTest(id, patch) {
  const tests = await listTests();
  const idx = tests.findIndex((t) => t.id === id);
  if (idx === -1) return null;

  const updated = {
    ...tests[idx],
    ...patch,
    id: tests[idx].id,
    updatedAt: new Date().toISOString()
  };
  tests[idx] = updated;
  await fs.writeFile(TESTS_FILE, JSON.stringify(tests, null, 2), 'utf8');
  return updated;
}

export async function deleteTest(id) {
  const tests = await listTests();
  const filtered = tests.filter((t) => t.id !== id);
  if (filtered.length === tests.length) return false;
  await fs.writeFile(TESTS_FILE, JSON.stringify(filtered, null, 2), 'utf8');
  return true;
}
