import zlib from 'node:zlib';

/**
 * Decode common XML/HTML entities.
 */
function decodeEntities(str) {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&laquo;/gi, '«')
    .replace(/&raquo;/gi, '»')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

/**
 * Detect whether a text string looks like HTML markup.
 */
export function looksLikeHtml(str = '') {
  return /<\s*(?:!doctype|html|head|body|div|p|table|tr|td|th|ul|ol|li|span|h[1-6]|form|label|section|article)\b[^>]*>/i.test(
    str
  );
}

/**
 * Strip heavy non-content HTML noise while keeping structural cues for AI extraction.
 */
export function compactHtmlForAi(html = '') {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|script|style|noscript|svg|canvas|iframe|nav|footer)[\s\S]*?<\/\1>/gi, '')
    .replace(/\s+(?:style|onclick|onload|onerror|tabindex|aria-[a-z-]+|data-[a-z-]+)="[^"]*"/gi, '')
    .replace(/\s+(?:style|onclick|onload|onerror)='[^']*'/gi, '')
    .replace(/<\/?(?:span|b|i|strong|em|u|font|small)\b[^>]*>/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Convert HTML markup into clean line-separated text suitable for question parsing.
 */
export function extractTextFromHtml(html = '', { stripExistingOptions = true } = {}) {
  let prepared = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|script|style|noscript|svg|canvas|iframe|nav|footer|button)[\s\S]*?<\/\1>/gi, '');

  if (stripExistingOptions) {
    prepared = prepared
      .replace(/<label\b[^>]*>[\s\S]*?<input\b[^>]*type=["']?(?:radio|checkbox)["']?[^>]*>[\s\S]*?<\/label>/gi, '\n')
      .replace(/<(?:div|ul|ol)\b[^>]*class=["'][^"']*\b(?:answer|answers|options|choices)\b[^"']*["'][^>]*>[\s\S]*?<\/\1>/gi, '\n');
  }

  const cleaned = prepared
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote|dt|dd|label|option)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeEntities(cleaned)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

/**
 * Extract plain text from a .docx buffer using built-in Node zlib (ZIP parser).
 */
export function extractTextFromDocx(buffer) {
  // Locate End of Central Directory (PK\x05\x06)
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('DOCX fayl tuzilishi noto‘g‘ri (ZIP EOCD topilmadi).');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  let offset = cdOffset;
  let documentXml = null;

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buffer.length) break;
    const sig = buffer.readUInt32LE(offset);
    if (sig !== 0x02014b50) break;

    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const fileNameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);

    const fileName = buffer.toString('utf8', offset + 46, offset + 46 + fileNameLen);
    offset += 46 + fileNameLen + extraLen + commentLen;

    if (fileName === 'word/document.xml') {
      const lfhFileNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const lfhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lfhFileNameLen + lfhExtraLen;
      const compressedData = buffer.subarray(dataStart, dataStart + compressedSize);

      if (method === 0) {
        documentXml = compressedData.toString('utf8');
      } else if (method === 8) {
        documentXml = zlib.inflateRawSync(compressedData).toString('utf8');
      } else {
        throw new Error(`Qo‘llab-quvvatlanmaydigan DOCX siqish usuli: ${method}`);
      }
      break;
    }
  }

  if (!documentXml) {
    throw new Error('DOCX ichida word/document.xml topilmadi.');
  }

  // Convert Word XML paragraphs and line breaks into clean text
  const paragraphs = documentXml.split(/<\/w:p>/g);
  const lines = [];
  for (const para of paragraphs) {
    const withBreaks = para
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<w:tab[^>]*\/>/g, '\t');
    const textMatches = [...withBreaks.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)];
    if (textMatches.length > 0) {
      const line = decodeEntities(textMatches.map((m) => m[1]).join('')).trim();
      if (line) lines.push(line);
    }
  }
  return lines.join('\n');
}

/**
 * Unescape PDF literal string escapes.
 */
function unescapePdfString(str) {
  return str
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\b/g, '\b')
    .replace(/\\f/g, '\f')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

/**
 * Best-effort pure-JS text extraction from simple text-based PDFs.
 * Returns { text, isLikelyScanned }.
 */
export function extractTextFromPdf(buffer) {
  const raw = buffer.toString('latin1');
  const textChunks = [];

  const streamRegex = /stream[\r\n]+([\s\S]*?)[\r\n]*endstream/g;
  let match;
  while ((match = streamRegex.exec(raw)) !== null) {
    const streamBytes = Buffer.from(match[1], 'latin1');
    let content = '';
    try {
      content = zlib.inflateSync(streamBytes).toString('latin1');
    } catch {
      content = match[1];
    }

    if (!content.includes('BT') && !content.includes('Tj') && !content.includes('TJ')) {
      continue;
    }

    // Extract text inside Tj and TJ operators
    const tjMatches = content.matchAll(/\(((?:\\.|[^\\()])*)\)\s*Tj/g);
    for (const m of tjMatches) {
      textChunks.push(unescapePdfString(m[1]));
    }

    const tjArrMatches = content.matchAll(/\[([\s\S]*?)\]\s*TJ/g);
    for (const m of tjArrMatches) {
      const parts = [...m[1].matchAll(/\(((?:\\.|[^\\()])*)\)/g)];
      if (parts.length > 0) {
        textChunks.push(parts.map((p) => unescapePdfString(p[1])).join(''));
      }
    }
  }

  const combined = textChunks
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Check if extracted text looks readable (ASCII/Cyrillic/Latin)
  const readableChars = (combined.match(/[a-zA-Zа-яА-ЯёЁ0-9?!.,:;'"()-]/g) || []).length;
  const ratio = combined.length > 0 ? readableChars / combined.length : 0;
  const isLikelyScanned = combined.length < 40 || ratio < 0.65;

  return {
    text: combined,
    isLikelyScanned
  };
}

/**
 * Extract text from uploaded file buffer based on extension/mimeType.
 */
export function extractTextFromFile(buffer, filename = '', mimeType = '', { stripExistingOptions = true } = {}) {
  const lower = filename.toLowerCase();

  if (lower.endsWith('.docx') || mimeType.includes('wordprocessingml')) {
    return {
      text: extractTextFromDocx(buffer),
      needsAiPdfExtraction: false
    };
  }

  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
    const { text, isLikelyScanned } = extractTextFromPdf(buffer);
    return {
      text,
      needsAiPdfExtraction: isLikelyScanned
    };
  }

  if (lower.endsWith('.html') || lower.endsWith('.htm') || mimeType.includes('text/html')) {
    const html = buffer.toString('utf8');
    return {
      text: extractTextFromHtml(html, { stripExistingOptions }),
      rawHtml: html,
      isHtml: true,
      needsAiPdfExtraction: false
    };
  }

  if (lower.endsWith('.json')) {
    const raw = buffer.toString('utf8');
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const lines = parsed.map((item, idx) => {
          if (typeof item === 'string') return `${idx + 1}. ${item}`;
          if (item && typeof item === 'object') {
            return `${idx + 1}. ${item.question || item.savol || item.text || JSON.stringify(item)}`;
          }
          return '';
        }).filter(Boolean);
        return { text: lines.join('\n'), needsAiPdfExtraction: false };
      }
    } catch {
      // Fallback to raw text
    }
    return { text: raw, needsAiPdfExtraction: false };
  }

  // .txt, .md, .csv, etc.
  return {
    text: buffer.toString('utf8'),
    needsAiPdfExtraction: false
  };
}

/**
 * Parse raw exam text into an array of clean question strings.
 * Handles numbered questions ("1.", "1)", "Savol 1:", "1-savol."), bulleted lines,
 * or paragraph-separated questions. Optionally strips existing A/B/C/D options.
 */
export function parseQuestionsFromText(rawText, { stripExistingOptions = true } = {}) {
  if (!rawText || typeof rawText !== 'string') return [];

  const source = looksLikeHtml(rawText)
    ? extractTextFromHtml(rawText, { stripExistingOptions })
    : rawText;
  let normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  let lines = normalized.split('\n');

  if (stripExistingOptions) {
    // Filter out lines that clearly look like existing multiple-choice options or answer keys
    lines = lines.filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      // e.g. "A) ...", "a. ...", "*A) ...", "Javob: ..."
      if (/^[\*\+\-]?\s*[A-Da-dА-Да-д]\s*[\)\.\:]\s+/.test(trimmed)) return false;
      if (/^(To['‘’]?g['‘’]?ri\s+javob|Javob|Answer|Ответ)\s*[:\-]/i.test(trimmed)) return false;
      return true;
    });
  }

  const cleanedText = lines.join('\n').trim();
  if (!cleanedText) return [];

  // Detect numbered question boundaries:
  // "1. ", "1) ", "1-savol", "Savol 1:", "Question 1:", "[1]"
  const startRegex = /^(?:(?:Savol|Question|Вопрос)\s*#?\s*\d+\s*[:\.\-\)]|\[\d+\]|\d{1,4}\s*[\.\)]\s+|\d{1,4}\s*-\s*savol[\.\:\s])/i;

  const numberedItems = [];
  let current = [];

  for (const line of cleanedText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (current.length > 0 && current[current.length - 1] !== '') {
        current.push('');
      }
      continue;
    }

    if (startRegex.test(trimmed)) {
      if (current.length > 0) {
        const joined = current.join(' ').replace(/\s+/g, ' ').trim();
        if (joined) numberedItems.push(joined);
      }
      const withoutPrefix = trimmed.replace(startRegex, '').trim();
      current = [withoutPrefix || trimmed];
    } else {
      if (current.length > 0 && current[current.length - 1] === '') {
        // Blank line inside unnumbered block
        current.pop();
      }
      current.push(trimmed);
    }
  }

  if (current.length > 0) {
    const joined = current.join(' ').replace(/\s+/g, ' ').trim();
    if (joined) numberedItems.push(joined);
  }

  // If numbered splitting found >= 2 questions (or 1 clear numbered question), return it
  if (numberedItems.length >= 2 || (numberedItems.length === 1 && startRegex.test(cleanedText))) {
    return numberedItems.filter((q) => q.length >= 3);
  }

  // Otherwise split by blank lines if multiple paragraphs exist
  const blocks = cleanedText
    .split(/\n\s*\n+/)
    .map((b) => b.replace(/\s+/g, ' ').trim())
    .filter((b) => b.length >= 3);

  if (blocks.length >= 2) {
    return blocks;
  }

  // Otherwise treat each non-empty line as an individual question
  return cleanedText
    .split('\n')
    .map((l) => l.replace(/^[-•*]\s*/, '').trim())
    .filter((l) => l.length >= 3);
}
