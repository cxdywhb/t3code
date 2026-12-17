import {
  GitCommandError,
  issueAutomationRepairPreviewRange,
  type IssueAutomationWorkspaceSync,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import type { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";

type RepairPublication = Pick<
  IssueAutomationWorkspaceSync,
  | "waitingOn"
  | "requiresConfirmation"
  | "confirmationHead"
  | "previewTree"
  | "committedHead"
  | "blocker"
> &
  ({ status: "pending" } | { status: "committed"; confirmationHead: string }) & {
    message: string;
    conflict?: { head: string; start: string; paths: readonly string[] };
  };

function containsPathOrAncestor(paths: ReadonlySet<string>, candidates: ReadonlySet<string>) {
  for (const path of paths) {
    if (candidates.has(path)) return true;
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      if (candidates.has(path.slice(0, slash))) return true;
    }
  }
  return false;
}

export const makeRepairWorkspace = (git: GitVcsDriver["Service"], fs: FileSystem.FileSystem) => {
  const run = (cwd: string, args: string[], allowNonZeroExit = false) =>
    git.execute({ operation: "repairWorkspace", cwd, args, allowNonZeroExit });
  const read = (cwd: string, args: string[]) =>
    run(cwd, args).pipe(Effect.map((r) => r.stdout.trimEnd()));
  const failure = (cwd: string, detail: string) =>
    new GitCommandError({ operation: "repairWorkspace", cwd, command: "git", detail });
  const resolveRepairBase = (cwd: string, ref: string) =>
    read(cwd, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
  const pending = (
    message: string,
    blocker: NonNullable<IssueAutomationWorkspaceSync["blocker"]> = "git_error",
  ) => ({ status: "pending" as const, message, blocker });

  const hasStagedChanges = Effect.fn(function* (cwd: string, head: string) {
    const staged = yield* run(
      cwd,
      ["diff-index", "--quiet", "--cached", "--ignore-submodules=none", head, "--"],
      true,
    );
    if (staged.exitCode === 0) return false;
    if (staged.exitCode === 1) return true;
    return yield* failure(cwd, "无法核实当前 Git 暂存区。");
  });

  const gitOperationBlocker = Effect.fn(function* (cwd: string) {
    const unfinished = "工作区有未完成的 Git 操作。请处理后重试。";
    const markers = [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-merge",
      "rebase-apply",
      "sequencer",
      "BISECT_START",
    ];
    const [refFormat, autoMergePath, ...paths] = (yield* read(cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--show-ref-format",
      "--git-path",
      "AUTO_MERGE",
      ...markers.flatMap((marker) => ["--git-path", marker]),
    ])).split("\n");
    const exists = (path: string) =>
      fs.exists(path).pipe(Effect.mapError(() => failure(cwd, "无法检查当前 Git 操作。")));
    for (const path of paths) {
      if (yield* exists(path)) return unfinished;
    }
    const rootRefs =
      refFormat === "reftable"
        ? (yield* read(cwd, [
            "for-each-ref",
            "--include-root-refs",
            "--format=%(refname)",
            "AUTO_MERGE",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
          ])).split("\n")
        : [];
    if (rootRefs.includes("CHERRY_PICK_HEAD") || rootRefs.includes("REVERT_HEAD"))
      return unfinished;
    if ((yield* read(cwd, ["ls-files", "--unmerged"])) !== "") return unfinished;
    const autoMerge =
      rootRefs.includes("AUTO_MERGE") ||
      (autoMergePath !== undefined && (yield* exists(autoMergePath)));
    if (!autoMerge || !(yield* hasStagedChanges(cwd, "HEAD"))) return null;
    // stash pop can leave AUTO_MERGE. A merge that installed nonempty changes has paths
    // from its result in the index, even if another writer has also staged unrelated files.
    const changedPaths = (command: string, ...revisions: string[]) =>
      git
        .execute({
          operation: "repairWorkspace",
          cwd,
          args: [
            command,
            "--name-only",
            "--no-renames",
            "--ignore-submodules=none",
            "-z",
            ...revisions,
            "--",
          ],
          appendTruncationMarker: true,
        })
        .pipe(
          Effect.map((result) =>
            result.stdoutTruncated || (result.stdout !== "" && !result.stdout.endsWith("\0"))
              ? null
              : new Set(result.stdout.split("\0").filter(Boolean)),
          ),
        );
    const incomplete =
      "工作区的 Git 文件列表不完整，无法核实暂存内容。请处理当前 Git 操作或暂存改动后重试。";
    const merged = yield* changedPaths("diff-tree", "-r", "--no-commit-id", "HEAD", "AUTO_MERGE");
    if (merged === null) return incomplete;
    if (merged.size === 0) return null;
    const staged = yield* changedPaths("diff-index", "--cached", "HEAD");
    if (staged === null) return incomplete;
    if (containsPathOrAncestor(merged, staged) || containsPathOrAncestor(staged, merged))
      return "工作区的暂存内容可能来自未完成的 Git 操作。请等待操作结束。如果已经结束，可先提交、搁置或取消暂存后重试。";
    return null;
  });

  const prepareWorkspaceRepair = Effect.fn("GitWorkflowService.prepareWorkspaceRepair")(function* (
    cwd: string,
    source: string,
    expectedBranch: string,
    base: string,
    message: string,
    checkOriginalPatch = true,
  ) {
    const dirs = ["rev-parse", "--path-format=absolute", "--git-common-dir", "--absolute-git-dir"];
    const [targetCommon, targetDir] = (yield* read(cwd, dirs)).split("\n");
    const [sourceCommon, sourceDir] = (yield* read(source, dirs)).split("\n");
    if (
      targetCommon !== sourceCommon ||
      targetDir === sourceDir ||
      (yield* read(source, ["symbolic-ref", "HEAD"])) !== `refs/heads/${expectedBranch}` ||
      (yield* run(source, ["merge-base", "--is-ancestor", base, "HEAD"], true)).exitCode !== 0
    ) {
      return yield* failure(cwd, "修复工作区或分支已改变，请在修复会话中核对改动。");
    }
    const sourceBlocker = yield* gitOperationBlocker(source);
    if (sourceBlocker) return yield* failure(source, `修复${sourceBlocker}`);
    // Anchor uncommitted fixes on their own branch so a later confirmation retries the exact repair.
    yield* run(source, ["add", "-A", "--", ":/"]);
    if (
      checkOriginalPatch &&
      (yield* run(source, ["diff", "--cached", "--check", base], true)).exitCode !== 0
    )
      return yield* failure(source, "原修复差异未通过 Git 检查，已保留在独立工作区。");
    const diff = yield* run(source, ["diff", "--cached", "--quiet", "HEAD"], true);
    if (diff.exitCode === 1) yield* run(source, ["commit", "-m", message]);
    else if (diff.exitCode !== 0) return yield* failure(source, "无法读取修复工作区的暂存内容。");
    const repair = yield* resolveRepairBase(source, "HEAD");
    const changed = yield* run(source, ["diff", "--quiet", base, repair], true);
    if (changed.exitCode > 1) return yield* failure(source, "无法读取修复差异。");
    return changed.exitCode === 0 ? null : repair;
  });

  const repairPathsBusy = Effect.fn("GitWorkflowService.repairPathsBusy")(function* (
    cwd: string,
    head: string,
    tree: string,
  ) {
    const changed = yield* run(
      cwd,
      ["diff", "--name-only", "--no-renames", "-z", head, tree],
      true,
    );
    if (changed.exitCode !== 0) {
      // An unreferenced merge tree may expire while a file stays dirty. Recompute it on retry.
      if ((yield* run(cwd, ["cat-file", "-e", tree], true)).exitCode !== 0) return false;
      return yield* failure(cwd, "无法检查修复涉及的文件。");
    }
    if (changed.stdoutTruncated)
      return yield* failure(cwd, "修复文件列表不完整，保留修复等待重试。");
    const paths = changed.stdout.split("\0").filter(Boolean);
    // Query only paths that obstructed the fast-forward. An unrelated edit can stay dirty indefinitely.
    for (let i = 0; i < paths.length; i += 64) {
      const status = yield* run(cwd, [
        "--literal-pathspecs",
        "status",
        "--porcelain=v1",
        "--untracked-files=normal",
        "--ignored=matching",
        "--",
        ...paths.slice(i, i + 64),
      ]);
      if (status.stdout.length > 0) return true;
    }
    return false;
  });
  const mergeRepairTree = (cwd: string, head: string, sync: IssueAutomationWorkspaceSync) =>
    run(
      cwd,
      [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        `--merge-base=${sync.base}`,
        head,
        sync.repair,
      ],
      true,
    );

  const containsWorkspaceRepair = Effect.fn("GitWorkflowService.containsWorkspaceRepair")(
    function* (cwd: string, sync: IssueAutomationWorkspaceSync) {
      const head = yield* resolveRepairBase(cwd, `refs/heads/${sync.branch}`);
      const merged = yield* mergeRepairTree(cwd, head, sync);
      return (
        merged.exitCode === 0 &&
        merged.stdout.split("\0")[0] === (yield* read(cwd, ["rev-parse", `${head}^{tree}`]))
      );
    },
  );
  const syncWorkspaceRepair = Effect.fn("GitWorkflowService.syncWorkspaceRepair")(function* (
    cwd: string,
    sync: IssueAutomationWorkspaceSync,
    message: string,
    confirmed: boolean,
    expectedHead?: string,
  ) {
    const root = yield* read(cwd, ["rev-parse", "--show-toplevel"]);
    return yield* withWorkspaceLease(
      root,
      Effect.gen(function* (): Effect.fn.Return<RepairPublication, GitCommandError> {
        const indexPath = yield* read(root, [
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "index",
        ]);
        const readIndex = fs
          .stat(indexPath)
          .pipe(Effect.mapError(() => failure(root, "无法检查当前 Git 索引。")));
        const initialIndex = yield* readIndex;
        const branchRef = `refs/heads/${sync.branch}`;
        const branchMatches = () =>
          run(root, ["symbolic-ref", "-q", "HEAD"], true).pipe(
            Effect.map((r) => r.exitCode === 0 && r.stdout.trimEnd() === branchRef),
          );
        if (!(yield* branchMatches()))
          return pending(`请切回任务开始时的分支 ${sync.branch}，再确认同步。`, "branch_changed");

        const head = yield* resolveRepairBase(root, "HEAD");
        const confirmAtHead = (
          message: string,
          previewTree: string | undefined,
          confirmationHead = head,
          blocker: "branch_changed" | "protected_branch" = "protected_branch",
        ) => ({
          ...pending(message, blocker),
          requiresConfirmation: true,
          confirmationHead,
          ...(confirmationHead !== sync.base && previewTree ? { previewTree } : {}),
        });
        const confirmChangedHead = Effect.fn("GitWorkflowService.confirmChangedHead")(function* (
          current: string,
          message: string,
        ) {
          const merged = yield* mergeRepairTree(root, current, sync);
          const tree = merged.exitCode === 0 ? merged.stdout.split("\0")[0] : undefined;
          return confirmAtHead(message, tree, current, "branch_changed");
        });
        if (expectedHead !== undefined && expectedHead !== head)
          return yield* confirmChangedHead(head, "目标分支已改变，请重新核对后确认同步。");
        if (!confirmed && sync.requireValidatedBase && head !== sync.base)
          return yield* confirmChangedHead(
            head,
            "目标分支已偏离修复验证时的基线，请重新核对后确认同步。",
          );
        const busy = (message: string) => ({
          ...pending(message, "git_busy"),
          confirmationHead: head,
        });
        if (
          yield* fs
            .exists(`${indexPath}.lock`)
            .pipe(Effect.mapError(() => failure(root, "无法检查 Git 索引锁。")))
        )
          return busy("Git 索引暂时被占用。");
        const initialBlocker = yield* gitOperationBlocker(root);
        if (initialBlocker) return busy(initialBlocker);
        const alreadyApplied =
          (yield* run(root, ["merge-base", "--is-ancestor", sync.repair, head], true)).exitCode ===
          0;
        // Compute the repair on the current tip without touching its real index or leaving conflict markers.
        const merged =
          head === sync.base
            ? {
                exitCode: 0,
                stdout: yield* read(root, ["rev-parse", `${sync.repair}^{tree}`]),
              }
            : yield* mergeRepairTree(root, head, sync);
        if ("stdoutTruncated" in merged && merged.stdoutTruncated)
          return yield* failure(root, "冲突文件列表不完整，保留修复等待重试。");
        const [tree, ...names] = merged.stdout.split("\0");
        if (
          alreadyApplied &&
          (merged.exitCode === 1 || tree !== (yield* read(root, ["rev-parse", `${head}^{tree}`])))
        )
          return pending("原修复提交的内容已被撤销或修改，请核实后重新修复。");
        if (merged.exitCode === 1 && tree) {
          const paths = names.filter(Boolean);
          if (!paths.length) return yield* failure(root, "Git 未提供冲突文件。");
          // Seed an isolated resolver with all clean merges and Git's conflict markers.
          const start = yield* read(root, [
            "commit-tree",
            tree,
            "-p",
            head,
            "-m",
            "Prepare workspace repair conflicts",
          ]);
          return {
            ...pending("正在准备自动处理修复冲突。", "conflict"),
            conflict: { head, start, paths },
          };
        }
        if (merged.exitCode !== 0 || !tree)
          return yield* failure(root, "无法计算修复差异，请检查 Git merge-tree 支持和仓库状态。");

        if (
          confirmed &&
          expectedHead &&
          head !== sync.base &&
          issueAutomationRepairPreviewRange(sync).head !== tree
        )
          return confirmAtHead(
            "合并结果已改变，请重新核对后确认同步。",
            tree,
            head,
            "branch_changed",
          );
        if (!confirmed) {
          const remotes = (yield* read(root, ["remote"])).split("\n").filter(Boolean);
          const remote = remotes.includes("origin") ? "origin" : remotes[0];
          const defaultBranch = remote ? yield* git.resolveDefaultBranchName(root, remote) : null;
          const initial = yield* run(root, ["config", "--get", "init.defaultBranch"], true);
          if (
            ["main", "master", "trunk", defaultBranch, initial.stdout.trim()].includes(sync.branch)
          )
            return confirmAtHead(`${sync.branch} 是主分支，等待确认后同步并提交。`, tree);
          if (remote && !defaultBranch)
            return confirmAtHead("无法确定远程仓库的默认分支，请确认目标分支后同步。", tree);
          if (!defaultBranch) {
            const candidates = ["main", "master", "trunk", initial.stdout.trim()].filter(Boolean);
            const refs = yield* read(root, [
              "for-each-ref",
              "--format=%(refname:short)",
              ...candidates.map((b) => `refs/heads/${b}`),
            ]);
            if (!refs) return confirmAtHead("无法确定仓库主分支，请确认目标分支后同步。", tree);
          }
        }
        if (tree === (yield* read(root, ["rev-parse", `${head}^{tree}`])))
          return {
            status: "committed" as const,
            confirmationHead: head,
            committedHead: head,
            message: `${sync.branch} 已包含该修复，无需重复提交。`,
          };
        const waitingOn = { head, tree, approved: confirmed };
        if (yield* repairPathsBusy(root, head, tree))
          return {
            status: "pending" as const,
            message: "修复涉及的文件有未提交的编辑，已保留。文件空闲后将自动重试同步。",
            waitingOn,
          };
        const commit = yield* read(root, ["commit-tree", tree, "-p", head, "-m", message]);
        const applied = yield* Effect.result(
          git.refreshCheckedOutBranch({
            cwd: root,
            branch: sync.branch,
            targetCommit: commit,
            fastForwardMerge: {
              from: head,
              checkWorktree: Effect.gen(function* () {
                const blocker = yield* gitOperationBlocker(root);
                if (blocker) return yield* failure(root, blocker);
                // Some merge strategies release index.lock before writing MERGE_HEAD.
                const current = yield* readIndex;
                if (
                  initialIndex.dev !== current.dev ||
                  Option.isNone(initialIndex.ino) ||
                  initialIndex.ino.value === 0n ||
                  initialIndex.ino.value !== Option.getOrUndefined(current.ino) ||
                  initialIndex.size !== current.size ||
                  Option.getOrUndefined(initialIndex.mtime)?.getTime() !==
                    Option.getOrUndefined(current.mtime)?.getTime()
                ) {
                  return yield* failure(
                    root,
                    "同步期间 Git 索引已改变或无法核实，请处理当前 Git 操作后重试。",
                  );
                }
                // A merge using the resolve strategy may have staged its tree before we arrived.
                // Git sets ORIG_HEAD to HEAD first and leaves no other marker until after the index write.
                if (!(yield* hasStagedChanges(root, head))) return;
                const orig = yield* run(root, ["rev-parse", "--verify", "-q", "ORIG_HEAD"], true);
                if (orig.exitCode === 1) return;
                if (orig.exitCode !== 0) return yield* failure(root, "无法核实当前 Git 操作。");
                if (orig.stdout.trimEnd() === head) {
                  return yield* failure(
                    root,
                    "当前暂存内容可能来自尚未写完的 Git 合并。请先完成 Git 操作。若由你手动暂存，可先提交、搁置或取消暂存后重试。",
                  );
                }
              }),
            },
          }),
        );
        if (applied._tag === "Failure" || !applied.success.onTarget) {
          if (!(yield* branchMatches()))
            return pending(`请切回任务开始时的分支 ${sync.branch}，再确认同步。`, "branch_changed");
          const current = yield* resolveRepairBase(root, branchRef);
          if (current !== head)
            return yield* confirmChangedHead(current, "目标分支已改变，请核对后重新确认同步。");
          if (yield* repairPathsBusy(root, head, tree))
            return {
              status: "pending",
              message: "同步期间检测到新的编辑，文件空闲后将自动重试。",
              waitingOn,
            };
          const detail = applied._tag === "Failure" ? applied.failure.detail : "";
          if (
            /\.lock\b|cannot lock ref|index is locked|another git process|Git 索引已改变|未完成的 Git 操作|尚未写完的 Git 合并/i.test(
              detail,
            )
          )
            return busy("Git 暂时被占用或索引发生变化。请先完成当前 Git 操作并检查暂存内容。");
          return pending(`Git 同步失败，可重试。${detail.slice(-400)}`);
        }
        return {
          status: "committed" as const,
          confirmationHead: head,
          committedHead: commit,
          message: `修复已同步到 ${sync.branch} 并提交 ${commit.slice(0, 12)}，合并由你决定。`,
        };
      }),
    );
  });
  const finishRepairResolution = Effect.fn("GitWorkflowService.finishRepairResolution")(function* (
    cwd: string,
    source: string,
    branch: string,
    conflict: { head: string; start: string; paths: readonly string[] },
    message: string,
  ) {
    const repair =
      (yield* prepareWorkspaceRepair(cwd, source, branch, conflict.start, message, false)) ??
      conflict.start;
    if (
      (yield* read(source, ["rev-parse", `${repair}^{tree}`])) ===
      (yield* read(source, ["rev-parse", `${conflict.head}^{tree}`]))
    )
      return yield* failure(source, "冲突处理丢弃了全部修复，请人工复核。");
    const changed = yield* run(source, [
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      conflict.start,
      repair,
    ]);
    const allowed = new Set(conflict.paths);
    if (
      changed.stdoutTruncated ||
      changed.stdout.split("\0").some((name) => name && !allowed.has(name))
    )
      return yield* failure(source, "冲突处理修改了范围外的文件，已保留结果待重试。");
    for (let i = 0; i < conflict.paths.length; i += 64) {
      const checked = yield* run(
        source,
        [
          "--literal-pathspecs",
          "diff",
          "--check",
          conflict.head,
          repair,
          "--",
          ...conflict.paths.slice(i, i + 64),
        ],
        true,
      );
      if (checked.exitCode !== 0)
        return yield* failure(source, "冲突处理结果仍有差异检查错误，已保留结果待重试。");
    }
    return repair;
  });
  return {
    resolveRepairBase,
    prepareWorkspaceRepair,
    syncWorkspaceRepair,
    finishRepairResolution,
    repairPathsBusy,
    containsWorkspaceRepair,
  };
};
