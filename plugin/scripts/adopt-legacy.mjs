// Local operator only. Recover the original owner on a pre-upgrade job once.
// No forced unlock, new task, new budget, release, or automatic retry.
import { DatabaseSync } from 'node:sqlite';
import { sharedBudget } from '../mcp/shared-budget.mjs';
import { coordinationSchema, acquire } from '../mcp/coordinator.mjs';

const [runId,taskId,workerId,host,...extra]=process.argv.slice(2);
if (extra.length || !workerId || !['chatgpt','gemini','antigravity'].includes(host)) {
  throw Error('Expected RUN TASK EXISTING_WORKER HOST');
}
const b=sharedBudget({runId},process.env);
const db=new DatabaseSync(b.dbPath);
try {
  db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');
  db.exec(coordinationSchema);
  const task=db.prepare(`SELECT t.* FROM sa_team_tasks t JOIN sa_pilot_requests r
    ON t.run_id=r.run_id AND r.request_id='task:'||t.task_id
    WHERE t.run_id=? AND t.task_id=? AND t.worker_id=?
    AND ((t.status='in_progress' AND r.state='held') OR
         (t.status='ambiguous' AND r.state='unknown'))`).get(runId,taskId,workerId);
  if (!task || db.prepare('SELECT 1 FROM sa_job_context_v2 WHERE run_id=? AND task_id=?').get(runId,taskId)) {
    throw Error('Only a verified legacy job can be adopted');
  }
  const claimToken=acquire(db,task,host,workerId,null);
  db.prepare('INSERT INTO sa_job_handoff_v2 VALUES(?,?,?,?,?,?,?)')
    .run(runId,taskId,'legacy',workerId,host,workerId,Date.now());
  db.exec('COMMIT');
  process.stdout.write(JSON.stringify({runId,taskId,workerId,claimToken})+'\n');
} finally { db.close(); }
