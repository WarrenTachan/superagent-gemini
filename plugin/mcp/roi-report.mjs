/**
 * Multilingual Token-Tax & Commercial ROI Report Engine (Zero-GPU, Pure JS).
 *
 * Converts measured/heuristic compression savings into business-ready ROI metrics
 * across currencies (USD, THB, JPY, CNY, KRW) and generates copy-paste-ready
 * social proof snippets for GitHub READMEs, X/Twitter, LinkedIn, and Show HN.
 *
 * Transparency rule: always label outputs as heuristic estimates (`usageSource: "heuristic"`)
 * unless authoritative provider token counts are supplied.
 */

import { runTokenBooster } from './booster.mjs';
import { detectLocalLanguage } from './lang-boost.mjs';

export const CURRENCY_RATES = {
  USD: { symbol: '$', rate: 1.0, decimals: 2 },
  THB: { symbol: '฿', rate: 34.5, decimals: 0 },
  JPY: { symbol: '¥', rate: 152.0, decimals: 0 },
  CNY: { symbol: '¥', rate: 7.25, decimals: 0 },
  KRW: { symbol: '₩', rate: 1430.0, decimals: 0 },
};

// Conservative reference pricing ($ per 1M input tokens) & published 2026 tokenizer-tax context
export const LANG_MARKET_PROFILE = {
  th: { name: 'Thai', nativeName: 'ไทย', defaultCurrency: 'THB', taxRange: '2.14×–2.59× (cross-model)', typicalSavingsPct: 50.8 },
  zh: { name: 'Chinese', nativeName: '中文', defaultCurrency: 'CNY', taxRange: '1.14×–1.32× (CJK)', typicalSavingsPct: 57.7 },
  ja: { name: 'Japanese', nativeName: '日本語', defaultCurrency: 'JPY', taxRange: '1.52× vs English', typicalSavingsPct: 69.0 },
  ko: { name: 'Korean', nativeName: '한국어', defaultCurrency: 'KRW', taxRange: '1.38×–1.88× vs English', typicalSavingsPct: 57.6 },
  en: { name: 'English', nativeName: 'English', defaultCurrency: 'USD', taxRange: '1.00× (baseline)', typicalSavingsPct: 50.6 },
};

export const MODEL_INPUT_PRICE_PER_1M_USD = {
  'gemini-2.5-flash': 0.30,
  'gemini-2.5-pro': 1.25,
  'gpt-4o': 2.50,
  'claude-sonnet': 3.00,
  'deepseek-chat': 0.27,
};

function formatCurrency(usd, currency = 'USD') {
  const spec = CURRENCY_RATES[currency] || CURRENCY_RATES.USD;
  const val = usd * spec.rate;
  const formatted = val.toLocaleString('en-US', {
    minimumFractionDigits: spec.decimals,
    maximumFractionDigits: spec.decimals,
  });
  return `${spec.symbol}${formatted}`;
}

export function calculateTeamRoi({
  lang = 'th',
  model = 'claude-sonnet',
  teamSize = 10,
  callsPerDevPerDay = 80,
  avgInputTokensPerCall = 3500,
  workingDaysPerMonth = 22,
  savingsPct = null,
  currency = null,
  sampleText = null,
} = {}) {
  const safeTeam = Math.max(1, Math.min(100_000, Number(teamSize) || 1));
  const safeCalls = Math.max(1, Math.min(100_000, Number(callsPerDevPerDay) || 1));
  const safeAvgTk = Math.max(1, Math.min(2_000_000, Number(avgInputTokensPerCall) || 1));
  const safeDays = Math.max(1, Math.min(31, Number(workingDaysPerMonth) || 22));

  let resolvedLang = LANG_MARKET_PROFILE[lang] ? lang : 'en';
  let measuredSample = null;
  if (typeof sampleText === 'string' && sampleText.trim()) {
    const profile = detectLocalLanguage(sampleText);
    if (LANG_MARKET_PROFILE[profile.primary]) resolvedLang = profile.primary;
    measuredSample = runTokenBooster({ text: sampleText, preset: 'turbo', contentType: 'prompt' });
  }

  const market = LANG_MARKET_PROFILE[resolvedLang];
  const effectiveCurrency = currency && CURRENCY_RATES[currency] ? currency : market.defaultCurrency;
  const effectiveSavingsPct =
    typeof savingsPct === 'number' && savingsPct >= 0 && savingsPct <= 99
      ? savingsPct
      : measuredSample
        ? measuredSample.compressionPct
        : market.typicalSavingsPct;

  const pricePer1M = MODEL_INPUT_PRICE_PER_1M_USD[model] ?? MODEL_INPUT_PRICE_PER_1M_USD['claude-sonnet'];

  const monthlyCalls = safeTeam * safeCalls * safeDays;
  const monthlyInputTokensRaw = monthlyCalls * safeAvgTk;
  const monthlyTokensSaved = Math.round(monthlyInputTokensRaw * (effectiveSavingsPct / 100));
  const monthlyInputTokensAfter = monthlyInputTokensRaw - monthlyTokensSaved;

  const monthlyCostBeforeUsd = (monthlyInputTokensRaw / 1_000_000) * pricePer1M;
  const monthlyCostAfterUsd = (monthlyInputTokensAfter / 1_000_000) * pricePer1M;
  const monthlySavedUsd = monthlyCostBeforeUsd - monthlyCostAfterUsd;
  const annualSavedUsd = monthlySavedUsd * 12;

  return {
    usageSource: 'heuristic',
    language: resolvedLang,
    languageName: market.name,
    nativeName: market.nativeName,
    taxRange: market.taxRange,
    model,
    pricePer1MUsd: pricePer1M,
    currency: effectiveCurrency,
    assumptions: {
      teamSize: safeTeam,
      callsPerDevPerDay: safeCalls,
      avgInputTokensPerCall: safeAvgTk,
      workingDaysPerMonth: safeDays,
      savingsPct: Number(effectiveSavingsPct.toFixed(1)),
    },
    monthlyCalls,
    monthlyInputTokensRaw,
    monthlyInputTokensAfter,
    monthlyTokensSaved,
    monthlyCostBeforeUsd: Number(monthlyCostBeforeUsd.toFixed(2)),
    monthlyCostAfterUsd: Number(monthlyCostAfterUsd.toFixed(2)),
    monthlySavedUsd: Number(monthlySavedUsd.toFixed(2)),
    annualSavedUsd: Number(annualSavedUsd.toFixed(2)),
    formatted: {
      monthlyBefore: formatCurrency(monthlyCostBeforeUsd, effectiveCurrency),
      monthlyAfter: formatCurrency(monthlyCostAfterUsd, effectiveCurrency),
      monthlySaved: formatCurrency(monthlySavedUsd, effectiveCurrency),
      annualSaved: formatCurrency(annualSavedUsd, effectiveCurrency),
      annualSavedUsd: formatCurrency(annualSavedUsd, 'USD'),
    },
    measuredSample: measuredSample
      ? {
          originalTokens: measuredSample.originalTokens,
          compressedTokens: measuredSample.compressedTokens,
          compressionPct: measuredSample.compressionPct,
          engineVersion: measuredSample.engineVersion,
        }
      : null,
    shareSnippets: buildShareSnippets({
      languageName: market.name,
      nativeName: market.nativeName,
      teamSize: safeTeam,
      savingsPct: Number(effectiveSavingsPct.toFixed(1)),
      monthlySaved: formatCurrency(monthlySavedUsd, effectiveCurrency),
      annualSaved: formatCurrency(annualSavedUsd, effectiveCurrency),
      annualSavedUsd: formatCurrency(annualSavedUsd, 'USD'),
      model,
      taxRange: market.taxRange,
    }),
  };
}

function buildShareSnippets({
  languageName,
  nativeName,
  teamSize,
  savingsPct,
  monthlySaved,
  annualSaved,
  annualSavedUsd,
  model,
  taxRange,
}) {
  const xPost = [
    `Stop paying the ${languageName} (${nativeName}) AI Tokenizer Tax (${taxRange}).`,
    `Tested SuperAgent v3.1 + Token Manager v3.0-fast (Zero-GPU, 0.01-0.07 ms):`,
    `- Est. ${savingsPct}% fewer input tokens on ${model}`,
    `- Est. ${monthlySaved}/mo (${annualSaved}/yr · ${annualSavedUsd}/yr) saved for a ${teamSize}-dev team`,
    `#AIAgents #GeminiCLI #Antigravity #TokenOptimization`,
  ].join('\n');

  const markdownBadge = `> **SuperAgent v3.1 ROI Receipt (${languageName}, ${teamSize} devs, ${model}):** Est. **-${savingsPct}%** input tokens · **${monthlySaved}/mo** (**${annualSaved}/yr** / ${annualSavedUsd}/yr) saved · *heuristic estimate*`;

  const showHn = `Show HN: SuperAgent v3.1 – Zero-GPU sub-millisecond token booster & 100K atomic ledger for Antigravity/Gemini CLI (cuts ${languageName} prompt tokens ~${savingsPct}%, est. ${annualSavedUsd}/yr saved for ${teamSize} devs)`;

  return { xPost, markdownBadge, showHn };
}
