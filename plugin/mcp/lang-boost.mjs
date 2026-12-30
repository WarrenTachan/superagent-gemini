/**
 * Multilingual Token-Tax Detector & Modular Language Pack Loader (Zero-GPU, Pure JS).
 *
 * Detects Unicode scripts & Southeast Asian Latin languages in a single fast pass
 * and dynamically loads ONLY the language pack modules present in `./lang-packs/`
 * (`th.mjs`, `zh.mjs`, `ja.mjs`, `ko.mjs`, `vi.mjs`, `id.mjs`).
 * When unused packs are pruned at install time to save disk/memory, missing packs
 * are silently skipped with zero errors.
 *
 * Note: Token counts remain heuristic estimates; never auto-translates user prose.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PACKS_DIR = join(THIS_DIR, 'lang-packs');
export const AVAILABLE_PACK_CODES = ['th', 'zh', 'ja', 'ko', 'vi', 'id'];

// Load installed modular language packs once at startup (keeps runtime calls synchronous & fast)
const INSTALLED_PACKS = new Map();
for (const code of AVAILABLE_PACK_CODES) {
  const packPath = join(PACKS_DIR, `${code}.mjs`);
  if (!existsSync(packPath)) continue;
  try {
    const mod = await import(pathToFileURL(packPath).href);
    INSTALLED_PACKS.set(code, {
      code,
      name: mod.PACK_NAME || code,
      fillerRules: Array.isArray(mod.FILLER_RULES) ? mod.FILLER_RULES : [],
      turboShorthand: Array.isArray(mod.TURBO_SHORTHAND) ? mod.TURBO_SHORTHAND : [],
    });
  } catch {
    // Ignore corrupted/removed optional pack to keep startup resilient
  }
}

export function getInstalledLanguagePacks() {
  return [...INSTALLED_PACKS.keys()];
}

const HIGH_TAX_LANGS = new Set(['th', 'ar', 'hi', 'ko', 'ja', 'vi']);
const MEDIUM_TAX_LANGS = new Set(['zh', 'ru', 'id']);

const VI_DIACRITIC_RE = /[\u0102\u0103\u0110\u0111\u0128\u0129\u0168\u0169\u01A0-\u01B0\u1EA0-\u1EF9]/;
const ID_STOPWORD_RE = /\b(?:tolong|mohon|silakan|terima\s+kasih|bisakah|apakah|bagaimana|periksa|konfigurasi|aplikasi|basis\s+data|variabel|kesalahan|dokumentasi|dengan|untuk|tanpa|mengubah|tidak|yang|saya|anda)\b/gi;

/**
 * Single-pass Unicode script detector with Vietnamese & Indonesian disambiguation.
 */
export function detectLocalLanguage(text = '') {
  const s = String(text || '');
  const counts = {
    th: 0,
    ja: 0,
    zh: 0,
    ko: 0,
    ar: 0,
    hi: 0,
    ru: 0,
    vi: 0,
    id: 0,
    en: 0,
  };

  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x0e00 && c <= 0x0e7f) counts.th++;
    else if ((c >= 0x3040 && c <= 0x309f) || (c >= 0x30a0 && c <= 0x30ff)) counts.ja++;
    else if (c >= 0x4e00 && c <= 0x9fff) counts.zh++;
    else if ((c >= 0xac00 && c <= 0xd7af) || (c >= 0x1100 && c <= 0x11ff)) counts.ko++;
    else if (c >= 0x0600 && c <= 0x06ff) counts.ar++;
    else if (c >= 0x0900 && c <= 0x097f) counts.hi++;
    else if (c >= 0x0400 && c <= 0x04ff) counts.ru++;
    else if (
      c === 0x0102 || c === 0x0103 || c === 0x0110 || c === 0x0111 ||
      c === 0x0128 || c === 0x0129 || c === 0x0168 || c === 0x0169 ||
      (c >= 0x01a0 && c <= 0x01b0) || (c >= 0x1ea0 && c <= 0x1ef9)
    ) {
      counts.vi++;
    } else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) {
      counts.en++;
    }
  }

  // Disambiguate Japanese (Kanji + Kana) vs Chinese (CJK without Kana)
  const effectiveCounts = { ...counts };
  if (effectiveCounts.ja >= 2 && effectiveCounts.zh > 0) {
    effectiveCounts.ja += effectiveCounts.zh;
    effectiveCounts.zh = 0;
  }

  // Disambiguate Vietnamese (Latin with Vietnamese diacritics) vs English
  if (effectiveCounts.vi >= 2 || (effectiveCounts.vi >= 1 && VI_DIACRITIC_RE.test(s))) {
    effectiveCounts.vi = Math.max(effectiveCounts.vi, effectiveCounts.en);
    effectiveCounts.en = 0;
  } else if (effectiveCounts.en >= 8) {
    // Disambiguate Indonesian (Latin without Vietnamese diacritics) via lexical markers
    const idHits = s.match(ID_STOPWORD_RE);
    if (idHits && idHits.length >= 2) {
      effectiveCounts.id = effectiveCounts.en;
      effectiveCounts.en = 0;
    }
  }

  const detected = Object.entries(effectiveCounts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([lang]) => lang);

  const primary = detected[0] || 'en';
  const isMixed = detected.length > 1;
  const tokenizerTaxTier = HIGH_TAX_LANGS.has(primary)
    ? 'high'
    : MEDIUM_TAX_LANGS.has(primary)
      ? 'medium'
      : 'baseline';

  return {
    primary,
    detected: detected.length ? detected : ['en'],
    scriptCounts: effectiveCounts,
    isMixed,
    tokenizerTaxTier,
  };
}

/**
 * Apply zero-cost deterministic filler pruning & shorthand for installed modular packs.
 * Missing/pruned packs are skipped gracefully.
 */
export function applyLocalLanguagePack(text = '', langProfile = null, preset = 'turbo') {
  const detected = langProfile?.detected || detectLocalLanguage(text).detected;
  let working = String(text || '');
  const packsApplied = [];
  const isTurbo = preset === 'turbo' || preset === 'ultra_a2a';

  for (const code of ['zh', 'ja', 'ko', 'vi', 'id']) {
    if (!detected.includes(code)) continue;
    const pack = INSTALLED_PACKS.get(code);
    if (!pack) continue;
    const before = working.length;
    for (const [re, rep] of pack.fillerRules) working = working.replace(re, rep);
    if (isTurbo) {
      for (const [re, rep] of pack.turboShorthand) working = working.replace(re, rep);
    }
    if (working.length < before) packsApplied.push(code);
  }

  return { text: working, packsApplied };
}

/**
 * Language-aware model hint accounting for multilingual tokenizer tax.
 */
export function recommendLanguageModel(langProfile, complexityTier = 'balanced') {
  const primary = langProfile?.primary || 'en';
  if (complexityTier === 'reasoning') {
    if (primary === 'zh') {
      return {
        tier: 'reasoning',
        recommendedModelHint: 'deepseek-reasoner / gemini-2.5-pro',
        taxNote: 'Chinese CJK task — DeepSeek/Gemini reasoning tiers offer strong token efficiency.',
      };
    }
    return {
      tier: 'reasoning',
      recommendedModelHint: 'gemini-2.5-pro / deepseek-reasoner',
      taxNote:
        langProfile?.tokenizerTaxTier === 'high'
          ? `High tokenizer-tax language (${primary}) — verify exact provider countTokens before large runs.`
          : 'High-complexity reasoning task — escalate tier to protect accuracy.',
    };
  }

  if (primary === 'zh') {
    return {
      tier: complexityTier,
      recommendedModelHint: 'deepseek-chat / qwen3-max / gemini-2.5-flash',
      taxNote: 'Chinese CJK detected — DeepSeek/Qwen/Gemini typically provide strong CJK token fertility.',
    };
  }

  if (primary === 'th' || primary === 'ja' || primary === 'ko' || primary === 'vi' || primary === 'id') {
    return {
      tier: complexityTier,
      recommendedModelHint: 'gemini-2.5-flash / gpt-4o-mini',
      taxNote: `Local SEA/East Asia language (${primary}) — deterministic local pruning saves tokens without extra rewrite calls.`,
    };
  }

  return {
    tier: complexityTier,
    recommendedModelHint: 'gemini-2.5-flash / gpt-4o-mini',
    taxNote: 'Baseline Latin tokenization efficiency.',
  };
}
