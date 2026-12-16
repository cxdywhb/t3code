// Runs before dependency installation. Play's build number lives in EAS, not app.config.ts.
function androidVersion(assetNames, release, run, attempt) {
  let upstreamMajor = -1;
  let upstreamCode = 0;
  for (const name of assetNames) {
    if (!name.startsWith("t3code-android-") || !name.endsWith(".apk")) continue;
    const match = /^t3code-android-(?:internal|beta)-(\d+)\.\d+(?:\.\d+)?-(\d+)\.apk$/.exec(name);
    if (!match) throw new Error(`无法识别上游 APK 版本：${name}`);
    upstreamMajor = Math.max(upstreamMajor, Number(match[1]));
    upstreamCode = Math.max(upstreamCode, Number(match[2]));
  }
  if (upstreamCode < 1 || !Number.isSafeInteger(upstreamMajor)) {
    throw new Error("未获取到上游公开 Android 版本，停止打包");
  }
  if (!/^\d+\.\d+\.\d+$/.test(release)) throw new Error("X Code 版本应为 X.Y.Z");
  if (
    !Number.isSafeInteger(run) ||
    run < 1 ||
    !Number.isInteger(attempt) ||
    attempt < 1 ||
    attempt > 99
  ) {
    throw new Error("无效的 Actions 构建序号或重试次数");
  }
  const [major, minor, patch] = release.split(".").map(Number);
  const versionName = `${upstreamMajor + 1 + major}.${minor}.${patch}`;
  // Reserve two digits for reruns of the same workflow dispatch.
  const versionCode = Math.max(1_000_000, upstreamCode) + run * 100 + attempt;
  if (versionCode > 2_100_000_000 || versionCode <= upstreamCode) {
    throw new Error("Android 版本码超出可用范围");
  }
  return { versionName, versionCode, upstreamCode };
}

if (require.main === module) {
  const { readFileSync } = require("node:fs");
  const { XCODE_VERSION, GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT } = process.env;
  const result = androidVersion(
    readFileSync(0, "utf8").split(/\r?\n/),
    XCODE_VERSION,
    Number(GITHUB_RUN_NUMBER),
    Number(GITHUB_RUN_ATTEMPT),
  );
  console.log(`T3CODE_MOBILE_VERSION=${result.versionName}`);
  console.log(`XCODE_ANDROID_VERSION_CODE=${result.versionCode}`);
  console.log(`UPSTREAM_ANDROID_VERSION_CODE=${result.upstreamCode}`);
}

module.exports = { androidVersion };
