import { parseMarkdownWithMath } from "@t3tools/shared/markdownMath";
import { imageMimeType, imageMimeTypeFromBytes } from "@t3tools/shared/image";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as GitHubRest from "./GitHubRest.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const decodeRepository = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Int,
      permissions: Schema.optional(Schema.Struct({ push: Schema.Boolean })),
    }),
  ),
);
const decodeBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      body: Schema.NullOr(Schema.String),
    }),
  ),
);
const decodeAsset = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      url: Schema.String.check(
        Schema.isPattern(/^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/u),
      ),
    }),
  ),
);

const reasons = {
  host: "Screenshot uploads are only available on GitHub.com.",
  permission: "Uploading screenshots requires push access to the PR's base repository.",
  file: "Use a readable PNG, JPEG, GIF or WebP file with a matching extension.",
  size: "Screenshots must be at most 10 MiB each and 20 MiB combined.",
  reference:
    "Use ![alt](screenshot:1) for the first screenshot and so on. Do not put local paths in the PR title or body.",
  upload: "Upload failed.",
  update: "Could not confirm the PR update. Check the current body before retrying.",
  response: "GitHub returned an invalid screenshot or PR response.",
} as const;

export class GitHubScreenshotError extends Schema.TaggedError<GitHubScreenshotError>()(
  "GitHubScreenshotError",
  {
    reason: Schema.Literals([
      "host",
      "permission",
      "file",
      "size",
      "reference",
      "response",
      "upload",
      "update",
    ]),
    index: Schema.optional(Schema.Int),
    uploaded: Schema.optional(Schema.Array(Schema.String)),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return (
      (this.index === undefined ? "" : `Screenshot ${this.index}: `) +
      reasons[this.reason] +
      recovery(this.uploaded)
    );
  }
}

const invalidResponse = (cause: Schema.SchemaError) =>
  new GitHubScreenshotError({ reason: "response", cause });

export function recovery(urls?: readonly string[]) {
  return urls?.length
    ? ` Uploaded ${urls.length}. Reuse these links in order instead of uploading again: ${urls.join(" ")}`
    : "";
}

function containsLocalPath(text: string, paths: readonly string[]) {
  const decoded = text.replace(/(?:%[0-9a-f]{2})+/giu, (encoded) => {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  });
  const normalize = (value: string) => value.replaceAll("\\", "/");
  const sources = [normalize(text), normalize(decoded)];
  return paths.some((path) => {
    const file = normalize(path);
    return sources.some((source) =>
      /^[a-z]:\//iu.test(file)
        ? source.toLowerCase().includes(file.toLowerCase())
        : source.includes(file),
    );
  });
}

function placements(body: string) {
  const references: { start: number; end: number; index: number }[] = [];
  if (!body.includes("screenshot:")) return references;
  const root = parseMarkdownWithMath(body);
  const bom = body.startsWith("\uFEFF") ? 1 : 0;
  const visit = (node: typeof root | (typeof root.children)[number]) => {
    if ("children" in node) node.children.forEach(visit);
    if (node.type !== "image" || !/^screenshot:\d+$/u.test(node.url)) return;
    const offset = node.position?.end.offset;
    if (offset === undefined) return;
    const end = offset + bom - 1;
    const start = end - node.url.length;
    if (body.slice(start - 1, end + 1) === `(${node.url})`) {
      references.push({ start, end, index: Number(node.url.slice("screenshot:".length)) });
    }
  };
  visit(root);
  return references;
}

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const fs = yield* FileSystem.FileSystem;

  const read = Effect.fn("GitHubScreenshots.read")(
    function* (path: string, index: number, remaining: number) {
      const type = imageMimeType({ name: path, mimeType: "" });
      const stat = yield* fs.stat(path);
      if (!type || stat.type !== "File")
        return yield* new GitHubScreenshotError({ reason: "file", index });
      if (stat.size > Math.min(remaining, MAX_IMAGE_BYTES)) {
        return yield* new GitHubScreenshotError({ reason: "size", index });
      }
      // 只读入校验过的长度。上传使用同一份字节，避免校验后文件被替换。
      const file = yield* fs.open(path);
      const bytes = new Uint8Array(Number(stat.size));
      let offset = 0;
      while (offset < bytes.length) {
        const count = yield* file.read(bytes.subarray(offset));
        if (count === 0) return yield* new GitHubScreenshotError({ reason: "file", index });
        offset += count;
      }
      if (imageMimeTypeFromBytes(bytes) !== type)
        return yield* new GitHubScreenshotError({ reason: "file", index });
      return {
        bytes,
        contentType: type,
        name: `screenshot-${index}.${type.slice("image/".length)}`,
      };
    },
    Effect.scoped,
    (effect, _path, index) =>
      effect.pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            Effect.fail(new GitHubScreenshotError({ reason: "file", index, cause })),
        }),
      ),
  );

  return Effect.fn("GitHubScreenshots.attach")(function* (input: {
    readonly host: string;
    readonly owner: string;
    readonly name: string;
    readonly screenshots: readonly string[];
    readonly title?: string | undefined;
    readonly body?: string | undefined;
  }) {
    if (input.host !== "github.com") return yield* new GitHubScreenshotError({ reason: "host" });
    const repository = `repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}`;
    const get = (path: string) =>
      api.rest({ host: input.host, operation: "attachScreenshots", path, allowReserve: true });
    const body = input.body ?? "";
    const references = placements(body);
    if (
      containsLocalPath(`${input.title ?? ""}\n${body}`, input.screenshots) ||
      references.some(({ index }) => index < 1 || index > input.screenshots.length)
    ) {
      return yield* new GitHubScreenshotError({ reason: "reference" });
    }

    // 先检查整批文件，避免第二张无效时第一张已经公开。
    const images = [];
    let remaining = MAX_TOTAL_BYTES;
    for (const [i, path] of input.screenshots.entries()) {
      const image = yield* read(path, i + 1, remaining);
      images.push(image);
      remaining -= image.bytes.length;
    }
    const target = yield* decodeRepository((yield* get(repository)).body).pipe(
      Effect.mapError(invalidResponse),
    );
    if (!target.permissions?.push)
      return yield* new GitHubScreenshotError({ reason: "permission" });
    const urls: string[] = [];
    for (const image of images) {
      const asset = yield* api.uploadScreenshot({ repositoryId: target.id, ...image }).pipe(
        Effect.flatMap((response) =>
          decodeAsset(response.body).pipe(Effect.mapError(invalidResponse)),
        ),
        Effect.mapError((cause) =>
          urls.length === 0
            ? cause
            : new GitHubScreenshotError({
                reason: "upload",
                index: urls.length + 1,
                uploaded: urls,
                cause,
              }),
        ),
      );
      urls.push(asset.url);
    }

    const placed = new Set<number>();
    let description = "";
    let cursor = 0;
    for (const { start, end, index } of references) {
      placed.add(index);
      description += body.slice(cursor, start) + urls[index - 1];
      cursor = end;
    }
    description += body.slice(cursor);
    const rendered = [
      description,
      ...urls.flatMap((url, i) => (placed.has(i + 1) ? [] : [`![Screenshot ${i + 1}](${url})`])),
    ]
      .filter(Boolean)
      .join("\n\n");

    // 只追加时，由调用方在该 PR 的写锁内读取正文。
    const appendToCurrent = (number: number) =>
      get(`${repository}/pulls/${number}`).pipe(
        Effect.flatMap((response) =>
          decodeBody(response.body).pipe(Effect.mapError(invalidResponse)),
        ),
        Effect.map((current) => (current.body ? `${current.body}\n\n${rendered}` : rendered)),
      );
    return { urls, body: rendered, appendToCurrent };
  });
});
