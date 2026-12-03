import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The dispatched turn a scheduled run still waits on, so a restart can resume watching it.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(scheduled_tasks)`;
  if (!columns.some((column) => column.name === "pending_outcome_thread_id")) {
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN pending_outcome_thread_id TEXT`;
  }
  if (!columns.some((column) => column.name === "pending_outcome_message_id")) {
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN pending_outcome_message_id TEXT`;
  }
});
