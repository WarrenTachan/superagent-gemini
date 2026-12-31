// One operator-selected local SQLite file and approved run per OS profile.
// Never derive a budget from the extension ID, plugin data directory or cwd.
import { closeSync, openSync, unlinkSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Denied } from '../../integrations/d1/ledger.mjs';

const validRun = id => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(id);
const validCap = n => Number.isSafeInteger(n) && n >= 1 && n <= 100_000;
const config = home => join(home, '.gemini', 'superagent-data', 'shared-run.json');
const fileId = path => {
  const s = statSync(path, { bigint: true });
  if (!s.isFile()) throw new Denied('expected local ledger file');
  return s.dev + ':' + s.ino;
};

function inspect(path, runId) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000;');
    db.prepare('SELECT run_id, request_id, state FROM sa_pilot_requests LIMIT 0').all();
    const row = db.prepare('SELECT cap FROM sa_pilot_runs WHERE run_id=?').get(runId);
    if (row) return { cap: row.cap, pending: false };
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sa_pending_budget'").get()) {
      const pending = db.prepare('SELECT cap FROM sa_pending_budget WHERE run_id=?').get(runId);
      if (pending) return { cap: pending.cap, pending: true };
    }
    throw new Denied('approved run missing');
  } finally {
    db.close();
  }
}

// Check known legacy defaults without selecting, merging or creating any file.
// Custom locations outside these directories still require an operator inventory.
function checkOtherLedgers(home, env, path, runId) {
  const dirs = new Set([dirname(config(home)), env.SUPERAGENT_DATA_DIR].filter(Boolean));
  const files = new Set([env.SA_LEDGER_PATH].filter(Boolean));
  for (const dir of dirs) {
    files.add(join(dir, 'pilot-ledger.sqlite'));
    files.add(join(dir, basename(path)));
  }
  for (const file of files) {
    if (!isAbsolute(file)) throw new Denied('legacy ledger path must be absolute');
    if (!statSync(file, { throwIfNoEntry: false })) continue;
    const other = realpathSync(file);
    if (other === path) continue;
    const db = new DatabaseSync(other, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=5000;');
      if (db.prepare('SELECT 1 FROM sa_pilot_runs WHERE run_id=?').get(runId)) {
        throw new Denied('another legacy ledger contains this run. Reconcile before use');
      }
    } finally {
      db.close();
    }
  }
}

// Local operator CLI only. Neither operation is exposed as an MCP tool.
export function configureBudget(mode, path, runId, cap, home = homedir()) {
  if (!isAbsolute(path) || !validRun(runId)) throw new Denied('absolute path and valid runId required');
  const conf = config(home);
  const env = home === homedir() ? process.env : {};
  if (env.SA_APPROVED_RUN && env.SA_APPROVED_RUN !== runId) throw new Denied('conflicting approved run');
  const canonical = mode === '--prepare' ? join(realpathSync(dirname(path)), basename(path)) : realpathSync(path);
  if (canonical === conf || canonical === conf + '.lock') throw new Denied('reserved path');
  if (env.SA_LEDGER_PATH && (!isAbsolute(env.SA_LEDGER_PATH) ||
      (mode === '--prepare' ? env.SA_LEDGER_PATH : realpathSync(env.SA_LEDGER_PATH)) !== canonical)) {
    throw new Denied('conflicting ledger path');
  }
  checkOtherLedgers(home, env, canonical, runId);
  mkdirSync(dirname(conf), { recursive: true, mode: 0o700 });
  const lock = conf + '.lock';
  const fd = openSync(lock, 'wx', 0o600);
  try {
    return bindLocked(mode, path, runId, cap, conf);
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

function bindLocked(mode, path, runId, cap, conf) {
  if (mode === '--prepare') {
    if (!validCap(cap)) throw new Denied('expected cap 1..100000');
    // Refuse to provision another file once this profile has a binding.
    if (statSync(conf, { throwIfNoEntry: false })) throw new Denied('profile already bound');
    writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
    const db = new DatabaseSync(path);
    try {
      db.exec(readFileSync(new URL('../../integrations/d1/schema.sql', import.meta.url), 'utf8'));
      db.exec(`CREATE TABLE sa_pending_budget(run_id TEXT PRIMARY KEY, cap INTEGER NOT NULL);
        CREATE TRIGGER sa_consume_approval AFTER INSERT ON sa_pilot_runs BEGIN
          DELETE FROM sa_pending_budget WHERE run_id=NEW.run_id;
        END;`);
      db.prepare('INSERT INTO sa_pending_budget VALUES(?,?)').run(runId, cap);
    } finally {
      db.close();
    }
  } else if (mode !== '--bind' || cap !== undefined) {
    throw new Denied('use --bind for an existing run or --prepare only for a newly approved budget');
  }
  const dbPath = realpathSync(path);
  const state = inspect(dbPath, runId);
  if (!validCap(state.cap) || state.pending !== (mode === '--prepare')) throw new Denied('invalid approval or cap');
  const binding = { dbPath, runId, cap: state.cap, fileId: fileId(dbPath) };
  // Exclusive create. Concurrent or repeated setup can never replace the winner.
  writeFileSync(conf, JSON.stringify(binding) + '\n', { flag: 'wx', mode: 0o600 });
  return { runId, cap: state.cap, pending: state.pending };
}

export function sharedBudget(args, env, optional = false) {
  if (env.SA_NO_SHARED_BUDGET === '1') {
    if (optional) return null;
    throw new Denied('shared budget disabled on this transport');
  }
  // The server supplies env. No home or file override is accepted from tool arguments.
  const home = process.platform === 'win32' ? env.USERPROFILE : env.HOME;
  const conf = config(home || homedir());
  try {
    if (optional && !statSync(conf, { throwIfNoEntry: false })) return null;
    const b = JSON.parse(readFileSync(conf, 'utf8'));
    const { dbPath, runId, cap } = b;
    if (!validRun(runId) || !validCap(cap) || !isAbsolute(dbPath) ||
        realpathSync(dbPath) !== dbPath || fileId(dbPath) !== b.fileId) throw new Denied('ledger identity changed');
    if ((args.runId !== undefined && args.runId !== runId) ||
        (env.SA_APPROVED_RUN && env.SA_APPROVED_RUN !== runId)) throw new Denied('unapproved runId');
    if (env.SA_LEDGER_PATH && (!isAbsolute(env.SA_LEDGER_PATH) ||
        realpathSync(env.SA_LEDGER_PATH) !== dbPath)) throw new Denied('conflicting ledger path');
    if (args.ledgerName !== undefined && (typeof args.ledgerName !== 'string' ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(args.ledgerName) ||
        basename(dbPath) !== args.ledgerName + '.sqlite')) throw new Denied('conflicting ledgerName');
    checkOtherLedgers(home || homedir(), env, dbPath, runId);
    const state = inspect(dbPath, runId);
    if (state.cap !== cap || (args.cap !== undefined && args.cap !== cap)) throw new Denied('immutable approved cap');
    return { dbPath, runId, cap, pending: state.pending };
  } catch (e) {
    if (e instanceof Denied) throw e;
    throw new Denied('shared budget unavailable. Check the operator binding');
  }
}
