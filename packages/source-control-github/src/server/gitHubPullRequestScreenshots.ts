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
    "Use ![alt](screenshot:1) for the first screenshot and so on. Do not put local paths in the PR body.",
  response: "GitHub returned an invalid screenshot or PR response.",
} as const;

export class GitHubScreenshotError extends Schema.TaggedError<GitHubScreenshotError>()(
  "GitHubScreenshotError",
  {
    reason: Schema.Literals(["host", "permission", "file", "size", "reference", "response"]),
    index: Schema.optional(Schema.Int),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return (this.index === undefined ? "" : `Screenshot ${this.index}: `) + reasons[this.reason];
  }
}

const invalidResponse = (cause: Schema.SchemaError) =>
  new GitHubScreenshotError({ reason: "response", cause });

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

  return Effect.fn("GitHubScreenshots.attach")(function* (
    input: {
      readonly host: string;
      readonly owner: string;
      readonly name: string;
      readonly screenshots: readonly string[];
    } & ({ readonly body: string } | { readonly number: number }),
  ) {
    if (input.host !== "github.com") return yield* new GitHubScreenshotError({ reason: "host" });
    const repository = `repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}`;
    const get = (path: string) =>
      api.rest({ host: input.host, operation: "attachScreenshots", path, allowReserve: true });
    const placement = /(!\[[^\]\n]*\]\()screenshot:(\d+)\)/gu;
    const body = "body" in input ? input.body : undefined;
    if (
      body !== undefined &&
      (input.screenshots.some((path) => body.includes(path)) ||
        Array.from(body.matchAll(placement)).some(
          ([, , index]) => Number(index) < 1 || Number(index) > input.screenshots.length,
        ))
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
    const urls = yield* Effect.forEach(images, (image) =>
      api
        .uploadScreenshot({
          repositoryId: target.id,
          ...image,
        })
        .pipe(
          Effect.flatMap((response) =>
            decodeAsset(response.body).pipe(Effect.mapError(invalidResponse)),
          ),
          Effect.map((asset) => asset.url),
        ),
    );

    // 仅追加时，在上传完成后读取最新正文，不复用缓存或替换原正文中的占位符。
    const placed = new Set<number>();
    const description =
      "body" in input
        ? input.body.replace(placement, (_, prefix: string, index: string) => {
            placed.add(Number(index));
            return `${prefix}${urls[Number(index) - 1]})`;
          })
        : ((yield* decodeBody((yield* get(`${repository}/pulls/${input.number}`)).body).pipe(
            Effect.mapError(invalidResponse),
          )).body ?? "");
    return [
      description,
      ...urls.flatMap((url, i) => (placed.has(i + 1) ? [] : [`![Screenshot ${i + 1}](${url})`])),
    ]
      .filter(Boolean)
      .join("\n\n");
  });
});
