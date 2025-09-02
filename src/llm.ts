// src/llm.ts
// Panggil Groq Chat Completions (streaming) + parsing blok ```json docsmith.v2``` & ```md docsmith.v2```.
// Env yang dibaca: GROQ_API_KEY, GROQ_MODEL, GROQ_TEMPERATURE, GROQ_TOP_P, GROQ_MAX_TOKENS, DOCSMITH_MAX_CODE_CHARS

import * as path from 'path';
import * as fs from 'fs';
import * as dotenv from 'dotenv';
import { buildSystemPrompt, buildUserPrompt } from './prompts';

export type DocSmithBundle = {
  LANGUAGE?: string;
  FILE_PATH?: string;
  SELECTION_RANGE?: string; // "L10-L42"
  CODE?: string;
  CONTEXT_FILES?: string;
  RUNTIME_HINTS?: string;
  RECENT_DIFF?: string | null;
  VCS_BRANCH?: string;
};

export type LlmResult = { json: any; md: string; raw: string };

// ---- Load .env (dev & production) ----
(function loadEnvOnce() {
  const candidates = [
    path.resolve(__dirname, '..', '.env'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '..', '..', '.env')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) { dotenv.config({ path: p }); break; }
  }
})();

function num(v: string | undefined, def: number) {
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : def;
}

function cfg() {
  const apiKey = process.env.GROQ_API_KEY || '';
  const model = process.env.GROQ_MODEL || 'meta-llama/llama-4-maverick-17b-128e-instruct';
  const temperature = num(process.env.GROQ_TEMPERATURE, 0.1);
  const top_p = num(process.env.GROQ_TOP_P, 0.9);
  const max_completion_tokens = Math.floor(num(process.env.GROQ_MAX_TOKENS, 4096));
  const MAX_CODE_CHARS = Math.floor(num(process.env.DOCSMITH_MAX_CODE_CHARS, 120000));
  return { apiKey, model, temperature, top_p, max_completion_tokens, MAX_CODE_CHARS };
}

// Potong CODE bila terlalu panjang (ambil head + tail agar konteks tetap representatif)
function clampCode(code = '', maxChars = 120000) {
  if (code.length <= maxChars) return code;
  const half = Math.floor(maxChars / 2);
  const head = code.slice(0, half);
  const tail = code.slice(-half);
  const note = `\n/* [DocSmith NOTE] Code truncated for length. Showing first ${half} and last ${half} chars. */\n`;
  return head + note + tail;
}

function extractFence(text: string, fence: 'json' | 'md') {
  const re =
    fence === 'json'
      ? /```json\s+docsmith\.v2([\s\S]*?)```/i
      : /```md\s+docsmith\.v2([\s\S]*?)```/i;
  const m = text.match(re);
  return m ? m[1].trim() : null;
}

export async function callDocSmith(bundle: DocSmithBundle): Promise<LlmResult> {
  const { apiKey, model, temperature, top_p, max_completion_tokens, MAX_CODE_CHARS } = cfg();
  if (!apiKey) throw new Error('GROQ_API_KEY belum di-set di .env');

  // Sanitize ukuran kode
  const safeBundle: DocSmithBundle = { ...bundle, CODE: clampCode(bundle.CODE, MAX_CODE_CHARS) };

  // Bangun pesan sistem & user
  const system = buildSystemPrompt();
  const user = buildUserPrompt(safeBundle);

  // Dynamic import agar aman untuk CJS bundling
  const { Groq } = await import('groq-sdk');
  const groq = new Groq({ apiKey });

  // Streaming: gabungkan semua chunk ke satu string
  let full = '';
  try {
    const stream = await groq.chat.completions.create({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      model,
      temperature,
      top_p,
      max_completion_tokens,
      stream: true,
      // Pastikan model berhenti di sentinel yang kita minta outputkan
      stop: ['```end']
    });

    for await (const chunk of stream as any) {
      const piece = chunk?.choices?.[0]?.delta?.content || '';
      if (piece) full += piece;
    }
  } catch (e: any) {
    throw new Error(`Groq SDK error: ${e?.message ?? e}`);
  }

  if (!full) throw new Error('Model tidak mengembalikan output.');

  const jsonBlock = extractFence(full, 'json');
  const mdBlock = extractFence(full, 'md');
  if (!jsonBlock || !mdBlock) {
    const snap = full.slice(0, 800);
    throw new Error(`Output tidak menemukan blok docsmith.v2. Snapshot: ${snap}`);
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonBlock);
  } catch (e: any) {
    throw new Error(`Gagal parse JSON docsmith.v2: ${e?.message ?? e}\nSnippet: ${jsonBlock.slice(0, 400)}...`);
  }

  return { json: parsed, md: mdBlock, raw: full };
}
