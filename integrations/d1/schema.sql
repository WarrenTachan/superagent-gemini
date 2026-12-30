-- ISOLATED PILOT ONLY. Not a migration for the existing production ledger.
CREATE TABLE IF NOT EXISTS sa_pilot_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  cap INTEGER NOT NULL CHECK(typeof(cap)='integer' AND cap BETWEEN 1 AND 1000000000)
);
CREATE TABLE IF NOT EXISTS sa_pilot_requests (
  run_id TEXT NOT NULL REFERENCES sa_pilot_runs(run_id),
  request_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('openai','gemini')),
  model TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest)=64),
  input_bound INTEGER NOT NULL CHECK(typeof(input_bound)='integer' AND input_bound BETWEEN 0 AND 1000000000),
  output_bound INTEGER NOT NULL CHECK(typeof(output_bound)='integer' AND output_bound BETWEEN 1 AND 1000000000),
  state TEXT NOT NULL CHECK(state IN ('held','sent','unknown','settled','released')),
  actual_input INTEGER CHECK(actual_input IS NULL OR (typeof(actual_input)='integer' AND actual_input BETWEEN 0 AND 1000000000)),
  actual_output INTEGER CHECK(actual_output IS NULL OR (typeof(actual_output)='integer' AND actual_output BETWEEN 0 AND 1000000000)),
  PRIMARY KEY(run_id,request_id),
  CHECK((state='settled' AND actual_input IS NOT NULL AND actual_output IS NOT NULL)
     OR (state<>'settled' AND actual_input IS NULL AND actual_output IS NULL))
);
