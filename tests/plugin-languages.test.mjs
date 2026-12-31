import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLocalLanguage, getInstalledLanguagePacks } from '../plugin/mcp/lang-boost.mjs';
import { pruneLanguagePacks } from '../plugin/scripts/install.mjs';

test('standalone CLI retains 10 language detectors and optional pack pruning', () => {
  const examples = { th:'ทดสอบภาษาไทย', en:'review this patch', ja:'こんにちは', zh:'中文测试', ko:'한국어',
    hi:'नमस्ते', ar:'مرحبا', ru:'Привет', id:'tolong periksa konfigurasi aplikasi', vi:'kiểm thử tiếng Việt' };
  for (const [code,text] of Object.entries(examples)) assert.equal(detectLocalLanguage(text).primary, code);
  const before = getInstalledLanguagePacks();
  const dry = pruneLanguagePacks({ explicitLang:'th', dryRun:true });
  assert.deepEqual(dry.keptPacks, before.filter(p => p === 'th'));
  assert.deepEqual(getInstalledLanguagePacks(), before);
});
