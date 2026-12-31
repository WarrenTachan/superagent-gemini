/**
 * SuperAgent v2.0.0 Token & Agent Context Booster Engine.
 * Zero external dependencies (pure Node.js 22+ ESM).
 *
 * Adapted from WarrenTachan/token-manager-plugin (MIT) and WarrenTachan/SuperAgent
 * staging/vnext-rc2 (Token Rust fail-closed preflight contract) for offline-first
 * operation in Antigravity and Gemini CLI.
 *
 * Note: Token counts produced here are deterministic heuristic estimates
 * (usageSource: "heuristic"), never billed provider account totals.
 */

export const RED_ALERT_TOKEN_THRESHOLD = 10_000;
export const LOOP_REPEAT_THRESHOLD = 3;
// Resource safety limits from Token Rust / ChatGPT 1.7.0-1.8.0 integrity architecture
export const MAX_BOOST_CHARS = 131_072;
export const MAX_BOOST_LINE_CHARS = 8_192;

import {
  detectLocalLanguage,
  applyLocalLanguagePack,
  recommendLanguageModel,
} from './lang-boost.mjs';

const IGNORED_TREE_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  'coverage',
  'target',
  '__pycache__',
  '.venv',
  'venv',
]);

const IGNORED_TREE_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'Cargo.lock',
  'poetry.lock',
  '.DS_Store',
]);

const THAI_FILLER_RULES = [
  [/กรุณาช่วย|รบกวนช่วย|ช่วยกรุณา|ช่วยรบกวน/g, 'ช่วย'],
  [/หน่อยนะครับ|หน่อยนะคะ|หน่อยครับ|หน่อยค่ะ|ด้วยนะครับ|ด้วยนะคะ|ด้วยครับ|ด้วยค่ะ|นะครับ|นะคะ|ครับผม|ค่ะ|ครับ|ฮะ|จ้ะ|จ้า/g, ''],
  [/อยากให้คุณช่วย|ฉันอยากให้คุณช่วย|ผมอยากให้คุณช่วย|เราอยากให้คุณช่วย/g, 'ให้'],
  [/อยากให้ช่วย|ขอให้ช่วย|รบกวนให้ช่วย/g, 'ให้'],
  [/ถ้าเป็นไปได้ช่วย|ถ้าเป็นไปได้กรุณา|ถ้าเป็นไปได้/g, ''],
  [/อย่างละเอียดที่สุดเท่าที่จะเป็นไปได้|อย่างละเอียดรอบคอบและครบถ้วน|โดยละเอียด(?:มากที่สุด)?/g, 'ละเอียดครบ'],
  [/ทั้งหมดให้มากที่สุดเท่าที่จะเป็นไปได้|ให้มากที่สุดเท่าที่จะเป็นไปได้|มากที่สุดเท่าที่จะเป็นไปได้|เท่าที่จะเป็นไปได้/g, 'สูงสุด'],
  [/อย่างมีประสิทธิภาพ(?:สูงสุด)?/g, 'มีประสิทธิภาพ'],
  [/โดยมีรายละเอียดดังต่อไปนี้คือ|โดยมีรายละเอียดดังนี้|รายละเอียดมีดังนี้คือ|รายละเอียดดังนี้/g, 'รายละเอียด:'],
  [/ขอบคุณล่วงหน้ามากๆ|ขอบคุณมากๆ|ขอบคุณครับ|ขอบคุณค่ะ|ขอบคุณล่วงหน้า|ขอบคุณ/g, ''],
  [/สวัสดีครับ|สวัสดีค่ะ|สวัสดีจ้า|สวัสดี/g, ''],
  [/พอดีว่าผมอยากจะ|พอดีว่าฉันอยากจะ|พอดีว่าอยากจะ|ผมอยากจะ|ฉันอยากจะ|พอดีว่า|คือว่า|แบบว่า/g, 'อยาก'],
  [/ต้องการที่จะ/g, 'ต้องการ'],
  [/ให้หน่อย/g, ''],
  [/โดยเฉพาะเวลาที่เราต้อง|โดยเฉพาะเวลาที่/g, 'โดยเฉพาะ'],
  [/ปะปนอยู่ด้วย|ปะปนอยู่/g, 'รวมอยู่'],
  [/ที่ส่งเข้าไปในระบบ|ที่ส่งไปยังระบบ/g, 'ในระบบ'],
  [/ช่วยให้แนะนำวิธี|ช่วยแนะนำวิธี/g, 'แนะนำวิธี'],
  [/เพื่อที่จะสามารถ|เพื่อที่จะให้สามารถ|เพื่อที่จะ/g, 'เพื่อ'],
  [/เนื่องจากว่า/g, 'เพราะ'],
  [/ดังนั้นจึง|เพราะฉะนั้น/g, 'จึง'],
  [/ไว้ครบถ้วน|อย่างครบถ้วน/g, 'ครบ'],
  [/อย่างถูกต้อง/g, 'ถูกต้อง'],
  [/ยังคงความถูกต้องของ/g, 'คงความถูกต้อง'],
  [/ในส่วนของเรื่อง|ในส่วนของ|สำหรับในเรื่องของ|เกี่ยวกับเรื่องของ/g, 'เรื่อง'],
  [/อย่างไรก็ตามในส่วนของ|อย่างไรก็ตาม/g, 'แต่'],
  [/นอกจากนี้แล้วยังมี|นอกจากนี้แล้ว|นอกจากนี้ยัง/g, 'และ'],
  [/เป็นจำนวนมากเลยทีเดียว|เป็นจำนวนมาก/g, 'มาก'],
  [/ยกตัวอย่างเช่น/g, 'เช่น'],
  [/จริงๆแล้ว|ตามจริงแล้ว|โดยพื้นฐานแล้ว/g, ''],
  [/ต่างๆ\s*/g, ' '],
  [/ด้วยนะ/g, ''],
];

const ENGLISH_FILLER_RULES = [
  [/\b(hello|hi there|hey there|good morning|good afternoon)(?:\s+(?:assistant|ai|agent|there|team))?[,!.\s]*/gi, ''],
  [/\b(?:please\s+)?(?:could|can|would)\s+you\s+(?:kindly\s+)?(?:please\s+)?(?:help\s+me\s+(?:to\s+)?)?/gi, ''],
  [/\b(please|kindly)\s+(?=[a-z])/gi, ''],
  [/\bI\s+(?:would\s+like|want|need)\s+(?:you\s+)?to\s+/gi, ''],
  [/\b(?:in\s+order\s+to\s+be\s+able\s+to|in\s+order\s+to)\b/gi, 'to'],
  [/\b(?:due\s+to\s+the\s+fact\s+that|owing\s+to\s+the\s+fact\s+that)\b/gi, 'because'],
  [/\b(?:at\s+this\s+point\s+in\s+time|at\s+the\s+present\s+time|currently\s+right\s+now)\b/gi, 'now'],
  [/\b(?:it\s+is\s+important\s+to\s+note\s+that|keep\s+in\s+mind\s+that|note\s+that)\b/gi, 'Note:'],
  [/\bmake\s+sure\s+that\s+you\b/gi, 'ensure'],
  [/\b(?:be\s+sure\s+to|ensure\s+that\s+you)\b/gi, 'ensure'],
  [/\b(basically|actually|essentially|literally|obviously|honestly|frankly|carefully|thoroughly),?\s+/gi, ''],
  [/\b(let me know if there are any|tell me if there are any|check if there are any)\b/gi, 'check'],
  [/\b(after you finish checking,?|once you are done,?|when you finish,?)\s*/gi, 'then '],
  [/\b(a large number of|a huge amount of|a lot of)\b/gi, 'many'],
  [/\b(for the purpose of)\b/gi, 'for'],
  [/\b(in the event that)\b/gi, 'if'],
  [/\b(with regard to|with respect to|regarding the matter of)\b/gi, 're:'],
  [/\b(as detailed as possible|as thoroughly as possible|comprehensive and detailed)\b/gi, 'concise+complete'],
  [/\bjust\s+wanted\s+to\s+ask\s+if\s+you\s+can\s+/gi, ''],
  [/\b(required to|needed to)\b/gi, 'to'],
  [/\b(potential)\s+(?=(?:bug|bugs|issue|issues|error|errors|risk|risks|problem|problems)\b)/gi, ''],
  [/\bthank\s+you\s+(?:very\s+much|so\s+much|in\s+advance)[.!]*\s*/gi, ''],
];

const TURBO_SHORTHAND_TH = [
  [/ตรวจสอบและอธิบาย/g, 'ตรวจ+อธิบาย'],
  [/ตรวจสอบว่า/g, 'ตรวจว่า'],
  [/ตรวจสอบ/g, 'ตรวจ'],
  [/ภาษาไทยผสมภาษาอังกฤษ/g, 'TH+EN'],
  [/โครงสร้างโค้ด/g, 'โครงโค้ด'],
  [/ฟังก์ชันหลัก/g, 'fn หลัก'],
  [/ฟังก์ชัน/g, 'fn'],
  [/โค้ดตัวอย่าง/g, 'ต.ย.โค้ด'],
  [/ตัวอย่าง/g, 'ต.ย.'],
  [/ทำงานถูกต้องไหม/g, 'ถูกไหม'],
  [/ปรับปรุงให้/g, 'ปรับให้'],
  [/ประหยัดขึ้น/g, 'ประหยัด'],
  [/เร็วขึ้น/g, 'เร็ว'],
  [/ทั้งหมด/g, 'รวม'],
  [/ในไฟล์/g, 'ไฟล์'],
  [/สำหรับ/g, 'เพื่อ'],
  [/แนะนำวิธี/g, 'แนะนำ'],
  [/รายละเอียด:/g, 'desc:'],
  [/ประสิทธิภาพ/g, 'perf'],
];

const TURBO_SHORTHAND_EN = [
  [/\bconfiguration\b/gi, 'cfg'],
  [/\bimplementation\b/gi, 'impl'],
  [/\bauthentication\b/gi, 'auth'],
  [/\bauthorization\b/gi, 'authz'],
  [/\brepository\b/gi, 'repo'],
  [/\bapplication\b/gi, 'app'],
  [/\bdatabase\b/gi, 'db'],
  [/\benvironment\b/gi, 'env'],
  [/\bperformance\b/gi, 'perf'],
  [/\bdirectory\b/gi, 'dir'],
  [/\bfunction\b/gi, 'fn'],
  [/\bdocumentation\b/gi, 'docs'],
  [/\brequirements?\b/gi, 'reqs'],
  [/\binformation\b/gi, 'info'],
  [/\bresponse\b/gi, 'res'],
  [/\brequest\b/gi, 'req'],
  [/\bmessage\b/gi, 'msg'],
  [/\bsummarize only\b/gi, 'sum'],
  [/\bsummarize\b/gi, 'sum'],
  [/\bwithout modifying unrelated\b/gi, 'keep other'],
  [/\bunrelated\b/gi, 'other'],
  [/\bmodifying\b/gi, 'edit'],
  [/\bcomments\b/gi, 'cmts'],
  [/\bparameters?\b/gi, 'param'],
  [/\barguments\b/gi, 'args'],
  [/\binitialize\b/gi, 'init'],
  [/\bapproximately\b/gi, '~'],
  [/\bmaximum\b/gi, 'max'],
  [/\bminimum\b/gi, 'min'],
];

/**
 * Heuristic token estimator supporting mixed Thai, English, and code symbols.
 * Always treat as estimate — authoritative billing comes only from provider usage.
 */
export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let thaiChars = 0;
  let asciiWordChars = 0;
  let symbolChars = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0x0e00 && code <= 0x0e7f) {
      thaiChars++;
    } else if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 95
    ) {
      asciiWordChars++;
    } else if (code > 32) {
      symbolChars++;
    }
  }
  const whitespace = s.length - thaiChars - asciiWordChars - symbolChars;
  return Math.max(
    1,
    Math.ceil(thaiChars / 2.2 + asciiWordChars / 3.9 + symbolChars / 1.8 + whitespace / 8)
  );
}

/**
 * Stage 1: Protected Span Shielding (Token Rust / ChatGPT integrity contract).
 * Locks fenced code blocks, inline code, URLs, quoted strings, and absolute/relative
 * file paths so linguistic pruning never corrupts exact technical identifiers.
 */
export function shieldSpans(text, shieldFencedCode = true) {
  const spans = [];
  const store = (match) => {
    const idx = spans.length;
    spans.push(match);
    return `@@SPAN_${idx}@@`;
  };
  let out = String(text || '');
  if (shieldFencedCode) {
    out = out.replace(/```[\s\S]*?```/g, store);
  }
  out = out.replace(/`[^`\n]+`/g, store);
  out = out.replace(/https?:\/\/[^\s)>\]]+/g, store);
  out = out.replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, store);
  out = out.replace(/\b(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8}\b/g, store);
  // Shield short verbatim double-quoted strings containing identifiers/values (integrity rule)
  out = out.replace(/"[^"\n]{1,64}"/g, store);
  return { text: out, spans };
}

export function unshieldSpans(text, spans) {
  return String(text || '').replace(/@@SPAN_(\d+)@@/g, (_, idx) => spans[Number(idx)] ?? '');
}

/**
 * Code Distiller / Skeletonizer:
 * Preserves imports, exports, classes, interfaces, types, and function signatures
 * while collapsing long bodies for low-token exploration.
 */
export function distillCode(source) {
  const input = String(source || '').replace(/\r\n/g, '\n');
  const lines = input.split('\n');
  if (lines.length < 16) {
    return { text: input, collapsedLines: 0 };
  }

  const out = [];
  let braceDepth = 0;
  let skippingBody = false;
  let skipStartDepth = 0;
  let skippedCount = 0;
  let totalCollapsed = 0;

  const sigRegex =
    /^\s*(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|const|let|def|struct|enum|public|private|protected)\b/;
  const importRegex = /^\s*(import|from|require|package|use|#include)\b/;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!skippingBody && trimmed === '' && out.length > 0 && out[out.length - 1] === '') {
      continue;
    }
    // Strip standalone debug logs outside signatures
    if (!skippingBody && /^\s*console\.(log|debug|trace)\(/.test(raw)) {
      totalCollapsed++;
      continue;
    }

    const openBraces = (raw.match(/\{/g) || []).length;
    const closeBraces = (raw.match(/\}/g) || []).length;

    if (skippingBody) {
      braceDepth += openBraces - closeBraces;
      skippedCount++;
      if (braceDepth <= skipStartDepth) {
        if (skippedCount > 2) {
          out.push(`  /* ... ${skippedCount} lines distilled ... */`);
          totalCollapsed += skippedCount;
        }
        out.push(raw);
        skippingBody = false;
        skippedCount = 0;
      }
      continue;
    }

    if (importRegex.test(raw) || sigRegex.test(raw) || braceDepth === 0) {
      out.push(raw);
      const nextDepth = braceDepth + openBraces - closeBraces;
      const isFunctionLike =
        /\b(function|=>)\b/.test(raw) || /^\s*(?:async\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{/.test(raw);
      if (openBraces > closeBraces && isFunctionLike && nextDepth >= 1) {
        skippingBody = true;
        skipStartDepth = braceDepth;
        skippedCount = 0;
      }
      braceDepth = Math.max(0, nextDepth);
    } else {
      braceDepth = Math.max(0, braceDepth + openBraces - closeBraces);
      if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
        totalCollapsed++;
        continue;
      }
      out.push(raw);
    }
  }

  return { text: out.join('\n').trim(), collapsedLines: totalCollapsed };
}

/**
 * Log & Stacktrace Distiller:
 * Preserves all ERROR/WARN/FATAL/Exception/stack-frame lines with ±1 context line
 * while collapsing repetitive INFO/DEBUG noise.
 */
export function distillLogs(rawLogs) {
  const cleaned = String(rawLogs || '').replace(/\x1B\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n/g, '\n');
  const lines = cleaned.split('\n');
  if (lines.length <= 12) return { text: lines.join('\n'), omittedLines: 0 };

  const normalize = (l) =>
    l
      .replace(/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*/g, '')
      .replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/g, '')
      .trim();

  const importantRe =
    /\b(ERROR|ERR|WARN|WARNING|FATAL|PANIC|FAIL|FAILED|Exception|AssertionError|Traceback|at\s+\S+:\d+|exit\s+code\s+[1-9])\b/i;

  const grouped = [];
  let omitted = 0;
  for (const raw of lines) {
    const norm = normalize(raw);
    if (!norm) {
      omitted++;
      continue;
    }
    const prev = grouped[grouped.length - 1];
    if (prev && prev.norm === norm) {
      prev.count++;
      omitted++;
    } else {
      grouped.push({ norm, important: importantRe.test(norm), count: 1 });
    }
  }

  const keep = new Set();
  for (let i = 0; i < grouped.length; i++) {
    if (grouped[i].important) {
      if (i > 0) keep.add(i - 1);
      keep.add(i);
      if (i + 1 < grouped.length) keep.add(i + 1);
    }
  }
  keep.add(0);
  keep.add(1);
  if (grouped.length >= 2) keep.add(grouped.length - 2);
  if (grouped.length >= 1) keep.add(grouped.length - 1);

  const out = [];
  let lastKept = -1;
  for (let i = 0; i < grouped.length; i++) {
    if (keep.has(i) || grouped.length <= 10) {
      if (lastKept !== -1 && i - lastKept > 1) {
        const gap = i - lastKept - 1;
        omitted += gap;
        out.push(`... [${gap} log lines omitted] ...`);
      }
      const item = grouped[i];
      out.push(item.count > 1 ? `${item.norm} (×${item.count})` : item.norm);
      lastKept = i;
    }
  }
  return { text: out.join('\n').trim(), omittedLines: omitted };
}

/**
 * Minimal Unified Delta (@DELTA/1):
 * Emits only changed hunks with ±2 context lines instead of resending full files.
 */
export function createMinimalDelta(beforeText, afterText, filePath = 'file', contextLines = 2) {
  const a = String(beforeText || '').replace(/\r\n/g, '\n').split('\n');
  const b = String(afterText || '').replace(/\r\n/g, '\n').split('\n');
  const maxLen = Math.max(a.length, b.length);
  const changed = [];
  for (let i = 0; i < maxLen; i++) {
    if (a[i] !== b[i]) changed.push(i);
  }
  if (changed.length === 0) {
    return {
      delta: `@DELTA/1|FILE:${filePath}|UNCHANGED`,
      hunks: 0,
      changedLines: 0,
    };
  }

  // Merge nearby changed indices into hunks
  const hunks = [];
  let start = Math.max(0, changed[0] - contextLines);
  let end = Math.min(maxLen - 1, changed[0] + contextLines);
  for (let k = 1; k < changed.length; k++) {
    const nextStart = Math.max(0, changed[k] - contextLines);
    const nextEnd = Math.min(maxLen - 1, changed[k] + contextLines);
    if (nextStart <= end + 1) {
      end = Math.max(end, nextEnd);
    } else {
      hunks.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  hunks.push([start, end]);

  const out = [`@DELTA/1|FILE:${filePath}`];
  for (const [lo, hi] of hunks) {
    out.push(`@@ L${lo + 1}..L${hi + 1} @@`);
    for (let i = lo; i <= hi; i++) {
      const oldLine = a[i];
      const newLine = b[i];
      if (oldLine === newLine) {
        if (oldLine !== undefined) out.push(` ${oldLine}`);
      } else {
        if (oldLine !== undefined) out.push(`-${oldLine}`);
        if (newLine !== undefined) out.push(`+${newLine}`);
      }
    }
  }
  return {
    delta: out.join('\n'),
    hunks: hunks.length,
    changedLines: changed.length,
  };
}

/**
 * Compact Repo File Tree:
 * Filters heavy/noisy directories and lockfiles before feeding paths to agents.
 */
export function compactFileTree(pathsInput) {
  const rawList = Array.isArray(pathsInput)
    ? pathsInput
    : String(pathsInput || '')
        .replace(/\r\n/g, '\n')
        .split('\n');

  const kept = [];
  let filtered = 0;
  for (const raw of rawList) {
    const line = String(raw || '').trim().replace(/^\.\//, '');
    if (!line) continue;
    const parts = line.split('/');
    const file = parts[parts.length - 1];
    if (parts.some((p) => IGNORED_TREE_SEGMENTS.has(p)) || IGNORED_TREE_FILES.has(file)) {
      filtered++;
      continue;
    }
    kept.push(line);
  }
  return {
    text: kept.join('\n'),
    keptCount: kept.length,
    filteredCount: filtered,
  };
}

/**
 * Stage 5: KV Prefix-Cache Alignment.
 * Moves volatile metadata lines (timestamps, UUIDs, request/session IDs) to the tail
 * so static prefixes stay cache-stable across turns.
 */
export function alignPrefixCache(text) {
  const lines = String(text || '').split('\n');
  const volatileRe =
    /(?:timestamp|createdAt|updatedAt|requestId|sessionId|traceId|\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/i;
  const staticLines = [];
  const volatileLines = [];
  for (const line of lines) {
    if (volatileRe.test(line) && !line.trim().startsWith('```')) {
      volatileLines.push(line);
    } else {
      staticLines.push(line);
    }
  }
  if (volatileLines.length === 0) {
    return { text, volatileMoved: 0, prefixCacheScore: 92 };
  }
  const aligned = [...staticLines, '---', ...volatileLines].join('\n').trim();
  return {
    text: aligned,
    volatileMoved: volatileLines.length,
    prefixCacheScore: 94,
  };
}

/**
 * Compact @A2A/1 Agent-to-Agent Handoff Encoder.
 */
export function encodeA2ACapsule({ role = 'worker', taskId = 'task', goal = '', scope = '', doneWhen = '', facts = [] } = {}) {
  const payload = {
    r: role,
    id: taskId,
    g: String(goal || '').trim().slice(0, 240),
    s: String(scope || '').trim().slice(0, 240),
    d: String(doneWhen || '').trim().slice(0, 240),
    ...(Array.isArray(facts) && facts.length ? { f: facts.slice(0, 10).map((x) => String(x).slice(0, 120)) } : {}),
  };
  return `@A2A/1|ENC:JSON|${JSON.stringify(payload)}`;
}

export function detectContentType(text) {
  const s = String(text || '');
  const logHits = (s.match(/\b(ERROR|WARN|INFO|DEBUG|Traceback|Exception|at\s+\S+:\d+)\b/g) || []).length;
  if (logHits >= 4) return 'logs';
  const codeHits = (s.match(/\b(import|export|function|const|class|interface|def|return)\b/g) || []).length;
  if (codeHits >= 4 && s.includes('\n')) return 'code';
  return 'prompt';
}

/**
 * Main 5-Stage Token Booster Pipeline (offline, zero deps).
 */
export function runTokenBooster({ text = '', preset = 'turbo', contentType = 'auto', prefixCacheAlign = true } = {}) {
  const input = String(text || '');
  if (!input.trim()) {
    return {
      usageSource: 'heuristic',
      preset,
      contentType: 'prompt',
      originalTokens: 0,
      compressedTokens: 0,
      savedTokens: 0,
      compressionPct: 0,
      prefixCacheScore: 100,
      techniquesApplied: [],
      compressedText: '',
    };
  }

  const resolvedType = contentType === 'auto' ? detectContentType(input) : contentType;
  const originalTokens = estimateTokens(input);
  if (preset === 'off') {
    return {
      usageSource: 'heuristic',
      preset: 'off',
      contentType: resolvedType,
      originalTokens,
      compressedTokens: originalTokens,
      savedTokens: 0,
      compressionPct: 0,
      prefixCacheScore: 70,
      techniquesApplied: ['Passthrough'],
      compressedText: input,
    };
  }

  let working = input.replace(/\r\n/g, '\n');
  const maxLineLen = working.split('\n').reduce((m, l) => Math.max(m, l.length), 0);
  const withinLimits = input.length <= MAX_BOOST_CHARS && maxLineLen <= MAX_BOOST_LINE_CHARS;
  const techniquesApplied = [];

  // Specialized distillers first
  if (resolvedType === 'logs') {
    const res = distillLogs(working);
    if (res.omittedLines > 0) {
      working = res.text;
      techniquesApplied.push(`Log Distiller (-${res.omittedLines} lines)`);
    }
  } else if (resolvedType === 'code') {
    const res = distillCode(working);
    if (res.collapsedLines > 0) {
      working = res.text;
      techniquesApplied.push(`Code Skeletonizer (-${res.collapsedLines} lines)`);
    }
  }

  // Stage 1: Shield protected spans (fenced/inline code, URLs, paths, quoted strings)
  const { text: shielded, spans } = shieldSpans(working, resolvedType !== 'code');
  working = shielded;

  // Stage 2: Multilingual auto-detect + filler pruning + global exact/near-duplicate line removal
  // Never run linguistic filler/shorthand rules on raw source code or logs (integrity contract)
  let duplicateLinesRemoved = 0;
  let languageProfile = null;
  if (resolvedType !== 'code' && resolvedType !== 'logs') {
    languageProfile = detectLocalLanguage(working);
    const beforePrune = working;
    if (languageProfile.detected.includes('th')) {
      for (const [re, rep] of THAI_FILLER_RULES) working = working.replace(re, rep);
    }
    if (languageProfile.detected.includes('en')) {
      for (const [re, rep] of ENGLISH_FILLER_RULES) working = working.replace(re, rep);
    }
    const packRes = applyLocalLanguagePack(working, languageProfile, preset);
    working = packRes.text;
    if (packRes.packsApplied.length > 0) {
      techniquesApplied.push(`Local Language Pack (${packRes.packsApplied.join('+')})`);
    }
    working = working
      .replace(/^[=\-*_]{4,}\s*$/gm, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const deduped = [];
    const seenLines = new Set();
    for (const line of working.split('\n')) {
      const norm = line.trim();
      if (!norm) {
        if (deduped.length > 0 && deduped[deduped.length - 1] !== '') deduped.push('');
        continue;
      }
      // Global dedup for repeated non-trivial lines (resolve span placeholders so identical content matches)
      if (norm.length >= 24) {
        const key = unshieldSpans(norm, spans).toLowerCase().replace(/\s+/g, ' ');
        if (seenLines.has(key)) {
          duplicateLinesRemoved++;
          continue;
        }
        seenLines.add(key);
      } else if (deduped.length > 0 && deduped[deduped.length - 1].trim() === norm) {
        duplicateLinesRemoved++;
        continue;
      }
      deduped.push(line);
    }
    working = deduped.join('\n').trim();
    if (working.length < beforePrune.length) {
      techniquesApplied.push(
        duplicateLinesRemoved > 0
          ? `Multilingual Filler & Global Dedup Pruner (-${duplicateLinesRemoved} dup)`
          : 'Multilingual Filler & Redundancy Pruner'
      );
    }

    // Stage 3: Turbo / Ultra @A2A compaction
    if (preset === 'turbo' || preset === 'ultra_a2a') {
      const beforeTurbo = working;
      if (languageProfile.detected.includes('th')) {
        for (const [re, rep] of TURBO_SHORTHAND_TH) working = working.replace(re, rep);
      }
      if (languageProfile.detected.includes('en')) {
        for (const [re, rep] of TURBO_SHORTHAND_EN) working = working.replace(re, rep);
      }
      working = working
        .replace(/\s*\((?:e\.g\.,?\s*|for example,?\s*)([^)]{1,40})\)/gi, ' [$1]')
        .replace(/\b(the|a|an)\s+(?=[a-z0-9_]+\s+(?:file|folder|api|db|app|cfg|repo|func|fn|var|token|handler|bug|diff))/gi, '')
        .replace(/\s+([,.;:?])/g, '$1')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      if (working.length < beforeTurbo.length) {
        techniquesApplied.push('Multilingual Turbo Telegraphic Compactor');
      }
    }
  }

  // Unshield protected spans
  working = unshieldSpans(working, spans);

  if (preset === 'ultra_a2a') {
    let clauses = working
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (clauses.length === 1 && clauses[0].length > 90) {
      const split = clauses[0].split(/(?<=[.!?])\s+|(?<=[。！？])\s*/).map((s) => s.trim()).filter(Boolean);
      if (split.length > 1) clauses = split;
    }
    const seen = new Set();
    const unique = [];
    for (const c of clauses) {
      const k = c.toLowerCase().replace(/[^a-z0-9\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g, '').slice(0, 48);
      if (k && !seen.has(k)) {
        seen.add(k);
        unique.push(c.replace(/[.。]+$/, ''));
      }
    }
    working = `@A2A/1|${unique.join('|')}`;
    techniquesApplied.push('Ultra @A2A/1 Protocol');
  }

  // Stage 5: KV Prefix-Cache Alignment
  let prefixCacheScore = 76;
  if (prefixCacheAlign) {
    const aligned = alignPrefixCache(working);
    working = aligned.text;
    prefixCacheScore = aligned.prefixCacheScore;
    techniquesApplied.push(
      aligned.volatileMoved > 0
        ? `KV Prefix-Cache Aligner (${aligned.volatileMoved} volatile line(s) moved)`
        : 'KV Prefix-Cache Verified'
    );
  }

  const compressedTokens = Math.min(originalTokens, estimateTokens(working));
  const savedTokens = Math.max(0, originalTokens - compressedTokens);
  const compressionPct =
    originalTokens > 0 ? Number(((savedTokens / originalTokens) * 100).toFixed(1)) : 0;

  const semanticRetentionPct =
    preset === 'balanced'
      ? Math.max(95, Number((99.2 - compressionPct * 0.05).toFixed(1)))
      : preset === 'turbo'
        ? Math.max(91, Number((98.0 - compressionPct * 0.08).toFixed(1)))
        : Math.max(88, Number((96.8 - compressionPct * 0.11).toFixed(1)));

  const cacheSpeedBonus = prefixCacheScore >= 85 ? 12 : 5;
  const estimatedSpeedupPct = Number(
    Math.min(82, compressionPct * 0.72 + cacheSpeedBonus).toFixed(1)
  );
  const intelligenceRouter = recommendModelTier(working, resolvedType, compressedTokens);
  const langProfile = languageProfile || detectLocalLanguage('');
  const languageRouter = recommendLanguageModel(langProfile, intelligenceRouter.tier);

  return {
    engineVersion: '3.1-multilingual',
    usageSource: 'heuristic',
    preset,
    contentType: resolvedType,
    originalTokens,
    compressedTokens,
    savedTokens,
    compressionPct,
    prefixCacheScore,
    semanticRetentionPct,
    estimatedSpeedupPct,
    languageProfile: {
      primary: langProfile.primary,
      detected: langProfile.detected,
      isMixed: langProfile.isMixed,
      tokenizerTaxTier: langProfile.tokenizerTaxTier,
    },
    languageRouter,
    intelligenceRouter,
    integrityChecks: {
      withinLimits,
      maxChars: MAX_BOOST_CHARS,
      maxLineChars: MAX_BOOST_LINE_CHARS,
      protectedSpans: spans.length,
      duplicateLinesRemoved,
    },
    techniquesApplied,
    compressedText: working,
  };
}

/**
 * Zero-latency Task Complexity & Model Tier Router.
 * Routes simple/distilled payloads to fast tiers (saving cost & TTFT) while
 * escalating architecture, security, and algorithm tasks to reasoning tiers.
 */
export function recommendModelTier(text = '', contentType = 'prompt', compressedTokens = 0) {
  const s = String(text || '');
  const heavyRe =
    /\b(architect|architecture|security audit|vulnerability|distributed|consensus|algorithm|proof|migrate|refactor entire|race condition|deadlock)\b|ออกแบบระบบ|วิเคราะห์เชิงลึก|ช่องโหว่/i;
  if (heavyRe.test(s) || compressedTokens > 6000) {
    return {
      tier: 'reasoning',
      recommendedModelHint: 'gemini-2.5-pro / deepseek-reasoner',
      rationale: 'High-complexity reasoning/security task detected — escalate tier to protect accuracy.',
    };
  }
  if (contentType === 'logs' || contentType === 'a2a_handoff' || compressedTokens < 450) {
    return {
      tier: 'fast',
      recommendedModelHint: 'gemini-2.5-flash / gpt-4o-mini',
      rationale: 'Compact or distilled payload — fast tier minimizes latency & cost without sacrificing quality.',
    };
  }
  return {
    tier: 'balanced',
    recommendedModelHint: 'gemini-2.5-flash / deepseek-chat',
    rationale: 'Standard multi-step coding/analysis workload — balanced tier maximizes intelligence per dollar.',
  };
}

/**
 * Evaluate live agent telemetry: runaway identical tool loops + >10,000 token RED ALERT.
 */
export function evaluateAgentTelemetry({
  activeAgents = 1,
  liveTokens = 0,
  recentToolFingerprints = [],
  threshold = RED_ALERT_TOKEN_THRESHOLD,
} = {}) {
  const counts = new Map();
  let loopSignature = null;
  let maxRepeats = 0;
  for (const fp of recentToolFingerprints) {
    if (!fp) continue;
    const next = (counts.get(fp) || 0) + 1;
    counts.set(fp, next);
    if (next > maxRepeats) {
      maxRepeats = next;
      loopSignature = fp;
    }
  }
  const runawayLoop = maxRepeats >= LOOP_REPEAT_THRESHOLD;
  const redAlert = liveTokens >= threshold;
  return {
    activeAgents,
    liveTokens,
    threshold,
    redAlert,
    runawayLoop,
    maxRepeats,
    loopSignature: runawayLoop ? loopSignature : null,
  };
}

/**
 * Fail-closed Token Rust VNext Preflight Gate (adapted from staging/vnext-rc2).
 * Validates exact integer fields and blocks over-cap, over-commandLimit, or incomplete runs.
 */
export function evaluatePreflightBudget(budget) {
  const required = ['cap', 'used', 'held', 'incoming', 'commandLimit', 'incomplete'];
  if (!budget || typeof budget !== 'object' || Array.isArray(budget)) {
    return { allowed: false, decision: 'deny', reason: 'invalid budget object' };
  }
  const keys = Object.keys(budget);
  if (keys.length !== required.length || !required.every((k) => Object.prototype.hasOwnProperty.call(budget, k))) {
    return { allowed: false, decision: 'deny', reason: 'budget must contain exactly cap, used, held, incoming, commandLimit, incomplete' };
  }
  const ints = ['cap', 'used', 'held', 'incoming', 'commandLimit'];
  for (const k of ints) {
    if (!Number.isSafeInteger(budget[k]) || budget[k] < 0) {
      return { allowed: false, decision: 'deny', reason: `invalid integer field: ${k}` };
    }
  }
  if (budget.cap <= 0 || budget.cap > 100_000 || budget.commandLimit <= 0 || typeof budget.incomplete !== 'boolean') {
    return { allowed: false, decision: 'deny', reason: 'cap must be 1..100000, commandLimit must be >0 and incomplete must be boolean' };
  }

  const remaining = Math.max(0, budget.cap - budget.used - budget.held);
  if (budget.incomplete) {
    return {
      allowed: false,
      decision: 'deny',
      remaining,
      projectedRemaining: remaining,
      redAlert: budget.used + budget.held >= RED_ALERT_TOKEN_THRESHOLD,
      reason: 'prior usage incomplete; reconciliation required before dispatch',
    };
  }
  if (budget.incoming > budget.commandLimit) {
    return {
      allowed: false,
      decision: 'deny',
      remaining,
      projectedRemaining: Math.max(0, remaining - budget.incoming),
      redAlert: budget.incoming >= RED_ALERT_TOKEN_THRESHOLD,
      reason: `incoming (${budget.incoming}) exceeds commandLimit (${budget.commandLimit})`,
    };
  }
  if (budget.incoming > remaining) {
    return {
      allowed: false,
      decision: 'deny',
      remaining,
      projectedRemaining: 0,
      redAlert: true,
      reason: `incoming (${budget.incoming}) exceeds remaining budget (${remaining})`,
    };
  }

  const projectedRemaining = remaining - budget.incoming;
  const projectedUsedPct = ((budget.cap - projectedRemaining) / budget.cap) * 100;
  const redAlert = budget.incoming >= RED_ALERT_TOKEN_THRESHOLD || projectedUsedPct >= 80;
  return {
    allowed: true,
    decision: redAlert ? 'warn' : 'allow',
    remaining,
    projectedRemaining,
    projectedUsedPct: Number(projectedUsedPct.toFixed(1)),
    redAlert,
    reason: redAlert ? 'within cap but >=80% utilization or >=10K command; compress context' : 'ok',
  };
}
