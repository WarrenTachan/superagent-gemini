import { configureBudget } from '../mcp/shared-budget.mjs';

const [mode, path, runId, cap, ...extra] = process.argv.slice(2);
try {
  if (!path || !runId || extra.length) throw new Error('invalid arguments');
  console.log(JSON.stringify(configureBudget(mode, path, runId, cap === undefined ? undefined : Number(cap))));
} catch (error) {
  console.error('Budget setup stopped:', error.message);
  process.exitCode = 1;
}
