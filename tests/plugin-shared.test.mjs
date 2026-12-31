import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { callTool } from '../plugin/mcp/tools.mjs';
import { configureBudget } from '../plugin/mcp/shared-budget.mjs';
import { linkPlugin, unlinkPlugin, validatePlugin } from '../plugin/scripts/install.mjs';
import { evaluate } from '../plugin/scripts/guard-safety.mjs';

const runId = 'legacy-42';
const gemini = JSON.parse(readFileSync('gemini-extension.json')).name === 'superagent-gemini';
const task = { taskId: 'one', role: 'worker', scope: 'a.js', title: 'T', doneWhen: 'test passes', inputBound: 50, outputBound: 50 };
const team = { runId, goal: 'test', brief: 'test', tasks: [task] };

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'sa shared '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, USERPROFILE: home, SUPERAGENT_DATA_DIR: join(home, 'ignored') };
  const path = join(home, 'legacy.sqlite');
  const call = (tool, args = { runId }) => callTool('superagent_' + tool, args, env);
  return { home, path, env, call };
}

test('host link, repeat, foreign CLI conflict and safe unlink', t => {
  const { home: homeDir } = fixture(t);
  assert.deepEqual(validatePlugin().errors, []);
  const host = gemini ? 'gemini' : 'antigravity';
  const [{ dest, status }] = linkPlugin({ homeDir });
  assert.equal(status, 'linked');
  assert.equal(linkPlugin({ homeDir })[0].host, host);
  assert.equal(linkPlugin({ homeDir })[0].status, 'already_linked');
  assert.equal(unlinkPlugin({ homeDir })[0].status, 'unlinked');
  assert.equal(existsSync(dest), false);
  const other = join(homeDir, '.gemini', 'extensions', gemini ? 'superagent' : 'superagent-gemini');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'keep'), 'legacy');
  assert.throws(() => linkPlugin({ homeDir, target: gemini ? 'gemini' : 'both' }), /Conflicting/);
  assert.equal(existsSync(dest), false);
  assert.equal(readFileSync(join(other, 'keep'), 'utf8'), 'legacy');
  if (gemini) assert.throws(() => linkPlugin({ homeDir, target: 'antigravity' }));
});

test('policy and hook guard the active MCP ID and unchanged tool names', () => {
  const { name, mcpServers } = JSON.parse(readFileSync('gemini-extension.json'));
  assert.deepEqual(Object.keys(mcpServers), [name]);
  const rules = readFileSync('policies/superagent.toml', 'utf8').split('[[rule]]').slice(1);
  assert.ok(rules.length >= 5 && rules.every(r => r.includes('mcpName = "' + name + '"') && r.includes('decision = "ask_user"')));
  const tool_name = 'mcp_' + name + '_superagent_ledger_init';
  assert.equal(evaluate({ tool_name, tool_input: { cap: 100001 } }, 'gemini').decision, 'deny');
});

test('unbound installs and invalid approvals cannot create a ledger or a team', async t => {
  const { call, home, path, env } = fixture(t);
  await assert.rejects(call('ledger_init'));
  await assert.rejects(call('team_start', team));
  assert.throws(() => configureBudget('--prepare', path, runId, 100001, home));
  assert.throws(() => configureBudget('--bind', path, runId, undefined, home));
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(env.SUPERAGENT_DATA_DIR), false);
});

test('one authorized init only, cap, path, name, run and file identity pinned', async t => {
  const { call, home, path, env } = fixture(t);
  configureBudget('--prepare', path, runId, 400, home);
  for (const change of [{ runId: 'another' }, { cap: 100001 }, { cap: 401 }, { ledgerName: 'new' }, { ledgerName: '../legacy' }]) {
    await assert.rejects(call('ledger_init', { runId, ...change }));
    await assert.rejects(call('team_start', { ...team, ...change }));
  }
  assert.equal((await call('ledger_init', { runId, ledgerName: 'legacy' })).ledger.remaining, 400);
  await assert.rejects(call('ledger_init'));
  assert.throws(() => configureBudget('--prepare', join(home, 'extra.sqlite'), runId, 400, home));
  assert.equal(existsSync(join(home, 'extra.sqlite')), false);
  env.SA_APPROVED_RUN = 'wrong';
  await assert.rejects(call('ledger_status'));
  env.SA_APPROVED_RUN = runId;
  env.SA_LEDGER_PATH = join(home, 'extra.sqlite');
  await assert.rejects(call('ledger_status'));
  env.SA_LEDGER_PATH = path;
  assert.equal((await call('team_start', team)).ledger.cap, 400);
  await assert.rejects(call('team_start', team));
  renameSync(path, path + '.bak');
  await assert.rejects(call('ledger_init'));
  assert.equal(existsSync(path), false);
  writeFileSync(path, '');
  await assert.rejects(call('ledger_init'));
  assert.equal(readFileSync(path).length, 0);
});

test('legacy SQLite binding keeps spent, held, unknown freeze and smaller cap', async t => {
  const { call, home, path } = fixture(t);
  const db = new DatabaseSync(path);
  db.exec(readFileSync('integrations/d1/schema.sql', 'utf8'));
  db.prepare('INSERT INTO sa_pilot_runs VALUES(?,?)').run(runId, 300);
  const add = db.prepare("INSERT INTO sa_pilot_requests VALUES(?,?,'gemini','gemini-pro',?,100,50,?,?,?)");
  add.run(runId, 'old', 'a'.repeat(64), 'settled', 60, 40);
  add.run(runId, 'maybe', 'b'.repeat(64), 'unknown', null, null);
  db.close();
  const bytes = readFileSync(path);
  configureBudget('--bind', path, runId, undefined, home);
  assert.deepEqual(readFileSync(path), bytes);
  const status = (await call('ledger_status')).ledger;
  assert.deepEqual({ ...status }, { cap: 300, spent: 100, held: 150, remaining: 50, blocked: true });
  await assert.rejects(call('team_start', team));
  await assert.rejects(call('ledger_init'));
  await call('ledger_settle', { runId, requestId: 'maybe', actualInput: 80, actualOutput: 40 });
  const attached = await call('team_start', team);
  assert.equal(attached.ledger.remaining, 80);
  assert.equal(attached.withinBudget, false);
  await assert.rejects(call('team_claim', { runId, taskId: 'one', workerId: 'worker' }));
});

test('oversized historical run is never reset or authorized', async t => {
  const { path, home, call } = fixture(t);
  const db = new DatabaseSync(path);
  db.exec(readFileSync('integrations/d1/schema.sql', 'utf8'));
  db.prepare('INSERT INTO sa_pilot_runs VALUES(?,?)').run(runId, 100001);
  db.close();
  const old = readFileSync(path);
  assert.throws(() => configureBudget('--bind', path, runId, undefined, home));
  assert.throws(() => configureBudget('--prepare', path, runId, 100000, home));
  await assert.rejects(call('ledger_init'));
  assert.deepEqual(readFileSync(path), old);
  const check = await call('preflight_budget', {cap:100001, used:0, held:0, incoming:1, commandLimit:1, incomplete:false});
  assert.equal(check.allowed, false);
});

test('unconfigured HTTP transport cannot inherit the local budget', async t => {
  const { home, path, env, call } = fixture(t);
  configureBudget('--prepare', path, runId, 100, home);
  await call('ledger_init');
  const { createHttpMcpServer } = await import('../plugin/mcp/http-server.mjs');
  const server = createHttpMcpServer(env);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const res = await fetch('http://127.0.0.1:' + server.address().port + '/mcp', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'superagent_ledger_status', arguments:{runId}}})
  });
  assert.equal((await res.json()).result.isError, true);
  assert.equal((await call('ledger_status')).ledger.remaining, 100);
});

test('all resource URIs resolve and the approved tool schemas stop at 100000', async () => {
  const { RESOURCE_DEFINITIONS, TOOL_DEFINITIONS, readResource } = await import('../plugin/mcp/tools.mjs');
  for (const {uri} of RESOURCE_DEFINITIONS) assert.ok(readResource(uri).text.length);
  for (const name of ['superagent_ledger_init', 'superagent_team_start', 'superagent_preflight_budget']) {
    assert.equal(TOOL_DEFINITIONS.find(t => t.name === name).inputSchema.properties.cap.maximum, 100000);
  }
});

test('another legacy default with the same run stops setup and runtime without merging', async t => {
  const { path, home, call, env } = fixture(t);
  const legacy = join(home, '.gemini', 'superagent-data');
  mkdirSync(legacy, { recursive: true });
  const other = join(legacy, 'pilot-ledger.sqlite');
  const db = new DatabaseSync(other);
  db.exec(readFileSync('integrations/d1/schema.sql','utf8'));
  db.prepare('INSERT INTO sa_pilot_runs VALUES(?,?)').run(runId, 100);
  db.close();
  assert.throws(() => configureBudget('--prepare', path, runId, 100, home), /another legacy/);
  assert.equal(existsSync(path), false);
  configureBudget('--bind', other, runId, undefined, home);
  assert.equal((await call('ledger_status')).ledger.remaining, 100);
  mkdirSync(env.SUPERAGENT_DATA_DIR);
  const second = join(env.SUPERAGENT_DATA_DIR, 'pilot-ledger.sqlite');
  const duplicate = new DatabaseSync(second);
  duplicate.exec(readFileSync('integrations/d1/schema.sql','utf8'));
  duplicate.prepare('INSERT INTO sa_pilot_runs VALUES(?,?)').run(runId, 200);
  duplicate.close();
  await assert.rejects(call('ledger_status'), /another legacy/);
  await assert.rejects(call('team_start', team), /another legacy/);
});
