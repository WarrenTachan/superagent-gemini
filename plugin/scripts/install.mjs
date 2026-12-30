#!/usr/bin/env node
/**
 * SuperAgent cross-host plugin validator & local link/installer.
 * Supports Antigravity (~/.gemini/config/plugins/superagent) and
 * Gemini CLI (~/.gemini/extensions/superagent).
 *
 * Usage:
 *   node plugin/scripts/install.mjs --validate
 *   node plugin/scripts/install.mjs --target both
 *   node plugin/scripts/install.mjs --target antigravity [--home /custom/home]
 *   node plugin/scripts/install.mjs --target gemini [--home /custom/home]
 *   node plugin/scripts/install.mjs --target both --uninstall
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(THIS_DIR, '../..');

const REQUIRED_FILES = [
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'rules/AGENTS.md',
  'assets/logo.svg',
  'gemini-extension.json',
  'GEMINI.md',
  'hooks/hooks.json',
  'policies/superagent.toml',
  'commands/superagent.toml',
  'plugin/mcp/server.mjs',
  'plugin/mcp/http-server.mjs',
  'plugin/mcp/tools.mjs',
  'plugin/mcp/orchestrator.mjs',
  'plugin/mcp/booster.mjs',
  'plugin/mcp/lang-boost.mjs',
  'plugin/mcp/reliability-sim.mjs',
  'plugin/scripts/guard-safety.mjs',
  'plugin/scripts/lifecycle-hooks.mjs',
];

const SUPPORTED_PACKS = ['th', 'zh', 'ja', 'ko', 'vi', 'id'];

export function detectSystemLanguage(env = process.env, explicitLang = null) {
  if (explicitLang && explicitLang !== 'auto') {
    const norm = String(explicitLang).trim().toLowerCase();
    if (norm === 'all') return { detectedLang: 'all', source: 'cli_override', keepPacks: [...SUPPORTED_PACKS] };
    const code = norm.split(/[-_.]/)[0];
    return {
      detectedLang: SUPPORTED_PACKS.includes(code) ? code : 'en',
      source: 'cli_override',
      keepPacks: SUPPORTED_PACKS.includes(code) ? [code] : [],
    };
  }

  const candidates = [
    ['LC_ALL', env.LC_ALL],
    ['LC_MESSAGES', env.LC_MESSAGES],
    ['LANG', env.LANG],
    ['LANGUAGE', env.LANGUAGE],
  ];
  for (const [source, raw] of candidates) {
    if (!raw || typeof raw !== 'string') continue;
    const first = raw.split(':')[0].trim().toLowerCase();
    if (!first || first === 'c' || first === 'posix') continue;
    const code = first.split(/[-_.@]/)[0];
    if (SUPPORTED_PACKS.includes(code)) {
      return { detectedLang: code, source, keepPacks: [code] };
    }
    if (code === 'en') {
      return { detectedLang: 'en', source, keepPacks: [] };
    }
  }

  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale || '';
    const code = intlLocale.toLowerCase().split(/[-_.]/)[0];
    if (SUPPORTED_PACKS.includes(code)) {
      return { detectedLang: code, source: 'intl_locale', keepPacks: [code] };
    }
  } catch {
    // ignore
  }

  return { detectedLang: 'en', source: 'default_fallback', keepPacks: [] };
}

/**
 * Safely prune unused modular language packs inside `targetDir/plugin/mcp/lang-packs/`
 * while preserving the detected local language (English core stays built-in).
 */
export function pruneLanguagePacks({
  targetDir = REPO_ROOT,
  keepLangs = null,
  explicitLang = null,
  env = process.env,
  dryRun = false,
} = {}) {
  const packsDir = resolve(targetDir, 'plugin/mcp/lang-packs');
  const detected = keepLangs
    ? { detectedLang: keepLangs[0] || 'en', source: 'explicit_keepLangs', keepPacks: keepLangs }
    : detectSystemLanguage(env, explicitLang);

  if (!existsSync(packsDir)) {
    return { ok: false, reason: 'lang-packs directory not found', packsDir, ...detected, keptPacks: [], removedPacks: [], bytesFreed: 0 };
  }

  const keepSet = new Set(detected.keepPacks);
  const files = readdirSync(packsDir).filter((f) => f.endsWith('.mjs')).sort();
  const keptPacks = [];
  const removedPacks = [];
  let bytesFreed = 0;

  for (const file of files) {
    const code = file.replace(/\.mjs$/, '');
    const full = join(packsDir, file);
    if (keepSet.has(code)) {
      keptPacks.push(code);
      continue;
    }
    const size = lstatSync(full).size;
    if (!dryRun) {
      unlinkSync(full);
    }
    removedPacks.push(code);
    bytesFreed += size;
  }

  const profile = {
    installedAt: new Date().toISOString(),
    detectedLang: detected.detectedLang,
    detectionSource: detected.source,
    keptPacks,
    removedPacks,
    bytesFreed,
    dryRun,
  };

  if (!dryRun) {
    writeFileSyncSafe(join(packsDir, 'lang-profile.json'), JSON.stringify(profile, null, 2));
  }

  return { ok: true, packsDir, ...profile };
}

function writeFileSyncSafe(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

export function validatePlugin(root = REPO_ROOT) {
  const errors = [];

  for (const rel of REQUIRED_FILES) {
    const full = resolve(root, rel);
    if (!existsSync(full)) {
      errors.push(`Missing required file: ${rel}`);
    }
  }

  const readJson = (rel) => {
    try {
      return JSON.parse(readFileSync(resolve(root, rel), 'utf8'));
    } catch (err) {
      errors.push(`Invalid JSON in ${rel}: ${err.message}`);
      return null;
    }
  };

  const agyManifest = readJson('plugin.json');
  if (agyManifest) {
    if (agyManifest.name !== 'superagent') errors.push('plugin.json name must be "superagent"');
    if (!agyManifest.displayName) errors.push('plugin.json missing displayName');
    if (agyManifest.logo && !existsSync(resolve(root, agyManifest.logo))) {
      errors.push(`plugin.json logo missing: ${agyManifest.logo}`);
    }
  }

  const mcpConfig = readJson('mcp_config.json');
  if (mcpConfig && !mcpConfig.mcpServers?.superagent?.command) {
    errors.push('mcp_config.json missing mcpServers.superagent.command');
  }

  const agyHooks = readJson('hooks.json');
  if (agyHooks && !agyHooks['superagent-safety-guard']?.PreToolUse?.length) {
    errors.push('hooks.json missing superagent-safety-guard.PreToolUse');
  }

  const geminiManifest = readJson('gemini-extension.json');
  if (geminiManifest) {
    if (geminiManifest.name !== 'superagent') errors.push('gemini-extension.json name must be "superagent"');
    if (!geminiManifest.version) errors.push('gemini-extension.json missing version');
    if (!geminiManifest.mcpServers?.superagent?.command) {
      errors.push('gemini-extension.json missing mcpServers.superagent.command');
    }
    if (geminiManifest.contextFileName && !existsSync(resolve(root, geminiManifest.contextFileName))) {
      errors.push(`gemini-extension.json contextFileName missing: ${geminiManifest.contextFileName}`);
    }
  }

  const geminiHooks = readJson('hooks/hooks.json');
  if (geminiHooks && !geminiHooks.hooks?.BeforeTool?.length) {
    errors.push('hooks/hooks.json missing hooks.BeforeTool');
  }

  const skillsDir = resolve(root, 'skills');
  if (existsSync(skillsDir)) {
    const skillDirs = readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    if (skillDirs.length === 0) errors.push('skills/ contains no skill directories');
    for (const d of skillDirs) {
      const skillFile = join(skillsDir, d.name, 'SKILL.md');
      if (!existsSync(skillFile)) {
        errors.push(`Missing SKILL.md in skills/${d.name}`);
        continue;
      }
      const content = readFileSync(skillFile, 'utf8');
      if (!content.startsWith('---\n') || !/\nname:\s+\S+/.test(content) || !/\ndescription:/.test(content)) {
        errors.push(`Invalid YAML frontmatter in skills/${d.name}/SKILL.md`);
      }
    }
  } else {
    errors.push('Missing skills/ directory');
  }

  const agentsDir = resolve(root, 'agents');
  if (existsSync(agentsDir)) {
    const agentFiles = readdirSync(agentsDir).filter((f) => f.endsWith('.md'));
    if (agentFiles.length === 0) errors.push('agents/ contains no agent definitions');
    for (const f of agentFiles) {
      const content = readFileSync(join(agentsDir, f), 'utf8');
      if (!content.startsWith('---\n') || !/\nname:\s+\S+/.test(content) || !/\ndescription:/.test(content)) {
        errors.push(`Invalid YAML frontmatter in agents/${f}`);
      }
    }
  } else {
    errors.push('Missing agents/ directory');
  }

  const commandsDir = resolve(root, 'commands/superagent');
  if (existsSync(commandsDir)) {
    const tomls = readdirSync(commandsDir).filter((f) => f.endsWith('.toml'));
    if (tomls.length === 0) errors.push('commands/superagent/ contains no .toml commands');
    for (const f of tomls) {
      const text = readFileSync(join(commandsDir, f), 'utf8');
      if (!/prompt\s*=/.test(text)) errors.push(`Missing prompt field in commands/superagent/${f}`);
    }
  } else {
    errors.push('Missing commands/superagent/ directory');
  }

  for (const ruleRel of ['rules/AGENTS.md', 'GEMINI.md']) {
    const full = resolve(root, ruleRel);
    if (existsSync(full) && Buffer.byteLength(readFileSync(full, 'utf8'), 'utf8') > 24_000) {
      errors.push(`${ruleRel} exceeds Antigravity 24 KB per-file rule limit`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function targetPaths(target, homeDir = homedir()) {
  const paths = [];
  if (target === 'antigravity' || target === 'both') {
    paths.push({ host: 'antigravity', dest: join(homeDir, '.gemini', 'config', 'plugins', 'superagent') });
  }
  if (target === 'gemini' || target === 'both') {
    paths.push({ host: 'gemini', dest: join(homeDir, '.gemini', 'extensions', 'superagent') });
  }
  return paths;
}

export function linkPlugin({ target = 'both', homeDir = homedir(), root = REPO_ROOT } = {}) {
  const results = [];
  for (const { host, dest } of targetPaths(target, homeDir)) {
    mkdirSync(dirname(dest), { recursive: true });
    if (existsSync(dest) || isSymlink(dest)) {
      const stat = lstatSync(dest);
      if (stat.isSymbolicLink() && resolve(readlinkSync(dest)) === resolve(root)) {
        results.push({ host, dest, status: 'already_linked' });
        continue;
      }
      throw new Error(`Destination already exists and is not linked to this repo: ${dest}`);
    }
    symlinkSync(resolve(root), dest, 'dir');
    results.push({ host, dest, status: 'linked' });
  }
  return results;
}

export function unlinkPlugin({ target = 'both', homeDir = homedir(), root = REPO_ROOT } = {}) {
  const results = [];
  for (const { host, dest } of targetPaths(target, homeDir)) {
    if (!isSymlink(dest)) {
      results.push({ host, dest, status: 'not_linked' });
      continue;
    }
    const pointsTo = resolve(readlinkSync(dest));
    if (pointsTo !== resolve(root)) {
      throw new Error(`Refusing to unlink symlink pointing elsewhere: ${dest} -> ${pointsTo}`);
    }
    unlinkSync(dest);
    results.push({ host, dest, status: 'unlinked' });
  }
  return results;
}

function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function parseCli(argv) {
  const opts = {
    validate: false,
    target: null,
    uninstall: false,
    homeDir: homedir(),
    lang: 'auto',
    pruneLangs: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--validate') opts.validate = true;
    else if (a === '--uninstall') opts.uninstall = true;
    else if (a === '--prune-langs') opts.pruneLangs = true;
    else if (a === '--keep-all-langs') opts.lang = 'all';
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--lang') opts.lang = argv[++i];
    else if (a.startsWith('--lang=')) opts.lang = a.slice('--lang='.length);
    else if (a === '--target') opts.target = argv[++i];
    else if (a.startsWith('--target=')) opts.target = a.slice('--target='.length);
    else if (a === '--home') opts.homeDir = resolve(argv[++i]);
    else if (a.startsWith('--home=')) opts.homeDir = resolve(a.slice('--home='.length));
  }
  return opts;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('plugin/scripts/install.mjs')) {
  const opts = parseCli(process.argv.slice(2));
  if (opts.pruneLangs) {
    const pruneRes = pruneLanguagePacks({
      targetDir: REPO_ROOT,
      explicitLang: opts.lang,
      dryRun: opts.dryRun,
    });
    console.log(JSON.stringify({ ok: pruneRes.ok, languagePrune: pruneRes }, null, 2));
    if (!pruneRes.ok) process.exit(1);
    if (!opts.target && !opts.validate) process.exit(0);
  }
  if (opts.validate || !opts.target) {
    const res = validatePlugin(REPO_ROOT);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    if (!opts.target) process.exit(0);
  }
  if (!['antigravity', 'gemini', 'both'].includes(opts.target)) {
    console.error('Invalid --target; expected antigravity, gemini, or both');
    process.exit(2);
  }
  const res = opts.uninstall
    ? unlinkPlugin({ target: opts.target, homeDir: opts.homeDir })
    : linkPlugin({ target: opts.target, homeDir: opts.homeDir });
  console.log(JSON.stringify({ ok: true, actions: res }, null, 2));
}
