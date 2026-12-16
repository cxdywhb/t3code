// oxlint-disable effecttsgo/node-builtin-import -- This adapter stores evidence in the local filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { lock } from "proper-lockfile";
import { IssueAutomationError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

export const retainedLogSize = Effect.fn("IssueAutomationService.retainedLogSize")(function* (
  path: string,
) {
  const stat = yield* Effect.promise(() => NodeFSP.lstat(path).catch(() => null));
  return stat?.isFile() ? stat.size : 0;
});

export const makeEvidenceInputs = (stateDir: string, taskId: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const parent = NodePath.join(stateDir, "issue-automation-assets", taskId);
        await NodeFSP.mkdir(parent, { recursive: true, mode: 0o700 });
        return NodeFSP.mkdtemp(NodePath.join(parent, "inputs-"));
      },
      catch: () =>
        new IssueAutomationError({
          operation: "collectEvidence",
          detail: "待补证：无法创建本地材料目录。",
        }),
    }),
    (dir, exit) =>
      Exit.isFailure(exit)
        ? Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })).pipe(
            Effect.ignoreCause({ log: true }),
          )
        : Effect.void,
  );

// Older servers stored export receipts alongside the downloads that still need to expire.
const feedbackExportReceipt = Schema.Struct({
  taskId: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  submitted: Schema.optionalKey(Schema.String),
  file: Schema.optionalKey(Schema.String),
  downloadDirectory: Schema.optionalKey(Schema.String),
  verifiedModel: Schema.optionalKey(Schema.String),
});
const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(feedbackExportReceipt));

export async function pruneIssueEvidence(
  stateDir: string,
  protectedDirs: ReadonlySet<string>,
  now: number,
) {
  const root = NodePath.join(stateDir, "issue-automation-assets");
  const cutoff = now - 7 * 24 * 60 * 60 * 1000;
  const directories = async (dir: string) => {
    try {
      return (await NodeFSP.readdir(dir, { withFileTypes: true })).filter((entry) =>
        entry.isDirectory(),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  };
  const expired = async (dir: string) =>
    !protectedDirs.has(dir) && (await NodeFSP.lstat(dir)).mtimeMs < cutoff;
  for (const entry of await directories(root)) {
    if (!/^[a-f0-9-]{36}$/i.test(entry.name)) continue;
    const dir = NodePath.join(root, entry.name);
    if (await expired(dir)) await NodeFSP.rm(dir, { recursive: true, force: true });
  }
  const feedback = NodePath.join(root, "feedback");
  for (const entry of await directories(feedback)) {
    if (!/^[a-f0-9]{64}$/.test(entry.name)) continue;
    const dir = NodePath.join(feedback, entry.name);
    if (!(await expired(dir))) continue;
    let release;
    try {
      release = await lock(dir, { stale: 120_000, update: 10_000 });
    } catch (error) {
      if (["ELOCKED", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
      throw error;
    }
    try {
      if (!(await expired(dir))) continue;
      const journal = NodePath.join(dir, "export.json");
      const receipt = await NodeFSP.readFile(journal, "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        },
      );
      if (receipt !== null) {
        const parsed = decodeReceipt(receipt);
        if (parsed._tag === "None") continue;
        const { file, downloadDirectory: _downloadDirectory, ...selector } = parsed.value;
        if (!file || selector.taskId || (selector.name && selector.submitted)) {
          if (file) {
            const temp = journal + ".prune";
            await NodeFSP.writeFile(temp, JSON.stringify(selector), { mode: 0o600 });
            await NodeFSP.rename(temp, journal);
          }
          for (const name of await NodeFSP.readdir(dir)) {
            if (name !== "export.json")
              await NodeFSP.rm(NodePath.join(dir, name), { recursive: true, force: true });
          }
          continue;
        }
      }
      await NodeFSP.rm(dir, { recursive: true, force: true });
    } finally {
      await release();
    }
  }
}
