import type { PlatformIssueDetail } from "./plugin/IssuePlatformPlugin.ts";

type BuildDetail = Pick<PlatformIssueDetail, "openedBuild" | "availableBuilds">;

function parts(name: string) {
  return name.split(/[,，、]/u).map((part) => part.trim());
}

function affectedBuilds(detail: BuildDetail) {
  const byId = new Map(detail.availableBuilds.map((build) => [build.id, build.name]));
  const values = parts(detail.openedBuild);
  // ZenTao stores one or more IDs. Each ID can itself name a combined release.
  if (values.some((value) => byId.has(value) || /^\d+$/u.test(value) || value === "trunk"))
    return values.map((id) => parts(byId.get(id) ?? ""));
  return [values];
}

export function repairBuildInstructions(detail: BuildDetail) {
  const affected = affectedBuilds(detail).flat();
  return [
    "在「禅道评论」之前的验证结果中，根据实际改动和项目发版配置，说明涉及哪些发布端及依据。不要为了填单修改项目版本。",
    `当前影响版本的各项名称为 ${JSON.stringify(affected)}。每项各写一行「发布版本：原项名称 → 结果」，不要加列表符号。`,
    "项目已明确本次发版号时，结果填该端完整的新版本项名称，并在正文注明版本来源。项目仍沿用的旧号不能作为新发版号。涉及本次修复但尚未定版填 +1；确认不涉及填 =；涉及范围不明或版本依据相互矛盾填 待确认。",
  ].join("\n");
}

function incrementVersion(name: string) {
  const digits = /^\D*(?:\d+\.)*(\d+)$/u.exec(name)?.[1];
  if (!digits || !Number.isSafeInteger(Number(digits) + 1)) return null;
  return name.slice(0, -digits.length) + String(Number(digits) + 1).padStart(digits.length, "0");
}

function isNewerRelease(name: string, next: string) {
  const version = /^(\D*)(\d+(?:\.\d+)*)$/u;
  const before = version.exec(name);
  const after = version.exec(next);
  if (!before || !after || before[1] !== after[1]) return false;
  const previous = before[2]!.split(".").map(Number);
  const proposed = after[2]!.split(".").map(Number);
  if (
    previous.length !== proposed.length ||
    ![...previous, ...proposed].every(Number.isSafeInteger)
  )
    return false;
  const changed = previous.findIndex((part, i) => part !== proposed[i]);
  return changed !== -1 && proposed[changed]! > previous[changed]!;
}

export function resolveRepairBuild(detail: BuildDetail, report: string) {
  const groups = affectedBuilds(detail);
  const affected = groups.flat();
  const lines = report.split(/\r?\n/u).filter((line) => /^发布版本[：:]/u.test(line.trim()));
  if (
    lines.length !== affected.length ||
    affected.includes("") ||
    new Set(affected).size !== affected.length
  )
    return { error: "无法确认本次修复涉及的发布端。" };

  const versions = new Map<string, string>();
  for (const line of lines) {
    const match = /^发布版本[：:]\s*(.+?)\s*→\s*([^→]+)$/u.exec(line.trim());
    if (!match) return { error: "修复报告中的发布版本格式无法识别。" };
    versions.set(match[1]!.trim(), match[2]!.trim());
  }
  const target: string[] = [];
  for (const group of groups) {
    if (group.every((name) => versions.get(name) === "=")) continue;
    for (const name of group) {
      const value = versions.get(name);
      if (!value || value === "待确认") return { error: "无法确认本次修复涉及的发布端。" };
      const next = value === "+1" ? incrementVersion(name) : value === "=" ? name : value;
      if (!next || (value !== "=" && !isNewerRelease(name, next)))
        return { error: "无法确定修复后的版本号。" };
      target.push(next);
    }
  }
  if (!target.length) return { error: "修复报告未确认任何发布端。" };
  const openedIds = parts(detail.openedBuild);
  const matches = detail.availableBuilds.filter((build) => {
    const candidate = parts(build.name);
    return (
      build.id !== "trunk" &&
      !openedIds.includes(build.id) &&
      candidate.length === target.length &&
      candidate.every((part, i) => part === target[i])
    );
  });
  if (matches.length !== 1) {
    const name = target.join("，");
    return {
      error: matches.length ? `禅道中有多个同名版本「${name}」。` : `禅道中找不到版本「${name}」。`,
    };
  }
  return { build: matches[0]! };
}
