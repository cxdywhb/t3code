import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Upstream registered the same schema at 121. Verify both objects before adopting it.
export const hasAgentFeedbackErrorCode = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql`SELECT 1 FROM pragma_table_info('agent_feedback')
    WHERE name = 'error_code' AND upper(type) = 'TEXT' AND "notnull" = 0 AND dflt_value IS NULL AND pk = 0`;
  const indexes = yield* sql`SELECT 1 FROM pragma_index_list('agent_feedback')
    WHERE name = 'agent_feedback_problem_idx' AND "unique" = 0 AND partial = 0`;
  const keys = yield* sql<{
    name: string;
  }>`SELECT name FROM pragma_index_xinfo('agent_feedback_problem_idx')
    WHERE key = 1 ORDER BY seqno`;
  return (
    columns.length === 1 &&
    indexes.length === 1 &&
    keys.length === 2 &&
    keys[0]?.name === "subject" &&
    keys[1]?.name === "created_at"
  );
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (yield* hasAgentFeedbackErrorCode) return;
  // The failed tool call an unprompted report follows. With the subject it names the problem, so
  // a repeat of one is found here and kept on this machine.
  yield* sql`ALTER TABLE agent_feedback ADD COLUMN error_code TEXT`;
  yield* sql`CREATE INDEX agent_feedback_problem_idx ON agent_feedback(subject, created_at)`;
});
