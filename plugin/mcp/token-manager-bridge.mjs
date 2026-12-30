/**
 * One-way bridge: SuperAgent -> Token Manager (never the reverse).
 *
 * Allows SuperAgent to delegate token compression to an installed Token Manager
 * (`token-manager-plugin` / `token-manager-for-gemini-antigravity`) while
 * keeping Token Manager completely independent and standalone.
 *
 * If Token Manager is not present on disk, falls back seamlessly to
 * SuperAgent's built-in zero-dependency booster.
 */

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  runTokenBooster as localBoost,
  alignPrefixCache,
  recommendModelTier,
} from './booster.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const SUPERAGENT_ROOT = resolve(process.env.SUPERAGENT_ROOT || resolve(THIS_DIR, '../..'));

function candidateBoosterPaths(env = process.env) {
  if (env.TOKEN_MANAGER_ROOT) {
    return [resolve(env.TOKEN_MANAGER_ROOT, 'src/core/booster.mjs')];
  }
  return [
    resolve(SUPERAGENT_ROOT, '../token-manager-plugin/src/core/booster.mjs'),
    resolve(SUPERAGENT_ROOT, '../token-manager-for-gemini-antigravity/src/core/booster.mjs'),
  ];
}

let cachedLoader = null;

async function loadTokenManagerBooster(env = process.env) {
  if (cachedLoader && !env.TOKEN_MANAGER_ROOT) return cachedLoader;
  for (const fullPath of candidateBoosterPaths(env)) {
    if (existsSync(fullPath)) {
      try {
        const mod = await import(pathToFileURL(fullPath).href);
        if (typeof mod.runTokenBooster === 'function') {
          const loaded = { runTokenBooster: mod.runTokenBooster, path: fullPath };
          if (!env.TOKEN_MANAGER_ROOT) cachedLoader = loaded;
          return loaded;
        }
      } catch {
        // Fall through to next candidate or local fallback
      }
    }
  }
  return null;
}

export async function getTokenManagerBridgeStatus(env = process.env) {
  const tm = await loadTokenManagerBooster(env);
  if (tm) {
    return {
      connected: true,
      direction: 'superagent-to-token-manager',
      engine: 'token-manager',
      path: tm.path,
    };
  }
  return {
    connected: false,
    direction: 'superagent-to-token-manager',
    engine: 'superagent-fallback',
    path: null,
  };
}

/**
 * Compress context using Token Manager (one-way delegation) when available,
 * then apply SuperAgent's line-safe KV Prefix-Cache alignment and model tier router.
 */
export async function boostWithTokenManager({
  text = '',
  preset = 'turbo',
  contentType = 'auto',
  prefixCacheAlign = true,
  provider = 'gemini',
  model = null,
  env = process.env,
} = {}) {
  const tm = await loadTokenManagerBooster(env);
  if (tm) {
    const res = tm.runTokenBooster({
      text,
      preset,
      contentType,
      provider,
      model,
      // Disable TM's fixed-index prefix slice; use SuperAgent's line-safe alignPrefixCache below.
      options: { prefixCacheAlign: false },
    });
    let compressedText = res.compressedText;
    let prefixCacheScore = res.prefixCacheScore;
    if (prefixCacheAlign && preset !== 'off') {
      const aligned = alignPrefixCache(compressedText);
      compressedText = aligned.text;
      prefixCacheScore = aligned.prefixCacheScore;
    }
    const intelligenceRouter = recommendModelTier(
      compressedText,
      res.contentType,
      res.compressedTokens
    );
    return {
      ...res,
      compressedText,
      prefixCacheScore,
      usageSource: 'heuristic',
      boostProvider: 'token-manager',
      intelligenceRouter,
    };
  }

  const fallback = localBoost({
    text,
    preset,
    contentType,
    prefixCacheAlign,
  });
  return {
    ...fallback,
    boostProvider: 'superagent-fallback',
  };
}
