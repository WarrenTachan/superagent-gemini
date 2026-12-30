#!/usr/bin/env node
/**
 * SuperAgent Commercial ROI & Viral Share Card CLI.
 *
 * Usage:
 *   node plugin/scripts/roi.mjs --lang th --team 10 --calls 80 --model claude-sonnet
 *   node plugin/scripts/roi.mjs --lang ja --team 25 --format social
 *   node plugin/scripts/roi.mjs --text "สวัสดีครับ กรุณาช่วยตรวจ..." --format markdown
 */

import { calculateTeamRoi } from '../mcp/roi-report.mjs';

const args = process.argv.slice(2);
const opts = {
  lang: 'th',
  model: 'claude-sonnet',
  teamSize: 10,
  callsPerDevPerDay: 80,
  avgInputTokensPerCall: 3500,
  currency: null,
  sampleText: null,
  format: 'json',
};

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--lang') opts.lang = args[++i];
  else if (a === '--model') opts.model = args[++i];
  else if (a === '--team') opts.teamSize = Number(args[++i]);
  else if (a === '--calls') opts.callsPerDevPerDay = Number(args[++i]);
  else if (a === '--avg-tokens') opts.avgInputTokensPerCall = Number(args[++i]);
  else if (a === '--currency') opts.currency = args[++i].toUpperCase();
  else if (a === '--text') opts.sampleText = args[++i];
  else if (a === '--format') opts.format = args[++i];
}

const report = calculateTeamRoi(opts);

if (opts.format === 'social') {
  console.log('=== X / Twitter Post ===');
  console.log(report.shareSnippets.xPost);
  console.log('\n=== Show HN Title ===');
  console.log(report.shareSnippets.showHn);
  console.log('\n=== GitHub README Badge ===');
  console.log(report.shareSnippets.markdownBadge);
} else if (opts.format === 'markdown') {
  console.log([
    `# SuperAgent v3.1 Token-Tax & ROI Report (${report.languageName})`,
    '',
    `- **Tokenizer Tax Context**: ${report.taxRange}`,
    `- **Model**: \`${report.model}\` (\$${report.pricePer1MUsd}/1M input tk)`,
    `- **Team Size**: ${report.assumptions.teamSize} devs × ${report.assumptions.callsPerDevPerDay} calls/day × ${report.assumptions.avgInputTokensPerCall} tk`,
    `- **Estimated Savings**: **-${report.assumptions.savingsPct}%** (\`${report.monthlyTokensSaved.toLocaleString()}\` tk/month)`,
    `- **Before**: ${report.formatted.monthlyBefore}/mo → **After**: **${report.formatted.monthlyAfter}/mo**`,
    `- **Net Saved**: **${report.formatted.monthlySaved}/mo** (**${report.formatted.annualSaved}/yr** · ${report.formatted.annualSavedUsd}/yr)`,
    '',
    report.shareSnippets.markdownBadge,
    '',
    '*Disclaimer: heuristic estimate (`usageSource: "heuristic"`), not a provider invoice.*',
  ].join('\n'));
} else {
  console.log(JSON.stringify(report, null, 2));
}
