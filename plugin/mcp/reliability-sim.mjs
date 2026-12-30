/**
 * Pure Node.js deterministic fallback of reliability/simulator.py
 * for environments without Python (such as Cloud Run --base-image=nodejs22).
 *
 * Zero external dependencies, zero network calls, zero real token usage.
 * All six provider labels are synthetic simulation names only.
 */

const PROVIDERS = ['GPT', 'Antigravity', 'Gemini', 'Claude', 'DeepSeek', 'Qwen'];
const CAP = 100_000;
const INPUT = 600;
const OUTPUT = 400;

export const SCENARIOS = {
  normal: {},
  two_down: { outages: { GPT: [[1, 5]], Claude: [[1, 5]] } },
  two_down_pinned: {
    outages: { GPT: [[1, 5]], Claude: [[1, 5]] },
    allowed: Object.fromEntries(Array.from({ length: 12 }, (_, idx) => [idx + 1, [PROVIDERS[Math.floor(idx / 2)]]])),
  },
  five_down: { outages: Object.fromEntries(PROVIDERS.slice(0, -1).map((p) => [p, [[0, 5]]])) },
  all_down_recover: { outages: Object.fromEntries(PROVIDERS.map((p) => [p, [[0, 4]]])) },
  all_down: { outages: Object.fromEntries(PROVIDERS.map((p) => [p, [[0, 40]]])) },
  ambiguous_dispatch: { ambiguous: [1, 2] },
  budget_cap: { cap: 10_000 },
  incompatible: { outages: { GPT: [[0, 40]] }, allowed: { 1: ['GPT'], 2: ['GPT'] } },
};

export function simulateScenario({ outages = {}, ambiguous = null, cap = CAP, maxTicks = 40, allowed = null } = {}) {
  const agents = Array.from({ length: 12 }, (_, idx) => {
    const id = idx + 1;
    const home = PROVIDERS[Math.floor(idx / 2)];
    return { id, home, provider: home, completed: 0, status: 'queued', moves: 0 };
  });

  let spent = 0;
  let held = 0;
  let frozen = false;
  let requests = 0;
  let moves = 0;
  let skipped = 0;
  let unknown = false;
  let ticks = 0;

  let wasDown = Object.fromEntries(PROVIDERS.map((p) => [p, false]));

  for (let tick = 0; tick < maxTicks; tick++) {
    ticks++;
    const down = Object.fromEntries(
      PROVIDERS.map((p) => [p, (outages[p] || []).some(([lo, hi]) => lo <= tick && tick < hi)])
    );
    const halfOpen = Object.fromEntries(PROVIDERS.map((p) => [p, wasDown[p] && !down[p]]));
    const available = Object.fromEntries(PROVIDERS.map((p) => [p, down[p] ? 0 : halfOpen[p] ? 1 : 2]));
    const used = Object.fromEntries(PROVIDERS.map((p) => [p, 0]));
    wasDown = { ...down };

    for (const a of agents) {
      if (a.completed === 3) {
        a.status = 'completed';
        continue;
      }
      if (frozen) {
        a.status = a.status === 'unknown' ? 'unknown' : 'paused';
        continue;
      }
      const eligible = new Set(allowed && allowed[a.id] ? allowed[a.id] : PROVIDERS);
      const choices = PROVIDERS.filter((p) => eligible.has(p) && used[p] < available[p]);
      if (choices.length === 0) {
        a.status = 'waiting';
        skipped++;
        continue;
      }
      const preferred = a.provider;
      const p = choices.includes(preferred)
        ? preferred
        : choices.reduce((best, cand) => {
            if (used[cand] !== used[best]) return used[cand] < used[best] ? cand : best;
            return PROVIDERS.indexOf(cand) < PROVIDERS.indexOf(best) ? cand : best;
          });
      const step = a.completed + 1;
      const remaining = Math.max(0, cap - spent - held);
      if (INPUT + OUTPUT > remaining) {
        a.status = 'budget_wait';
        continue;
      }
      held += INPUT + OUTPUT;
      requests++;
      used[p]++;
      if (p !== preferred) {
        a.provider = p;
        a.moves++;
        moves++;
      }
      if (ambiguous && ambiguous[0] === a.id && ambiguous[1] === step) {
        frozen = true;
        a.status = 'unknown';
        unknown = true;
        continue;
      }
      held -= INPUT + OUTPUT;
      spent += INPUT + OUTPUT;
      a.completed++;
      a.status = a.completed === 3 ? 'completed' : 'running';
    }

    if (agents.every((a) => a.completed === 3) || frozen) {
      break;
    }
  }

  return {
    completed: agents.filter((a) => a.completed === 3).length,
    steps: agents.reduce((sum, a) => sum + a.completed, 0),
    ticks,
    requests,
    migrations: moves,
    waitEvents: skipped,
    unknown,
    ledger: {
      cap,
      spent,
      held,
      remaining: Math.max(0, cap - spent - held),
      frozen,
    },
    apiCalls: 0,
  };
}

export function runSuiteJS() {
  return Object.fromEntries(Object.entries(SCENARIOS).map(([k, v]) => [k, simulateScenario(v)]));
}
