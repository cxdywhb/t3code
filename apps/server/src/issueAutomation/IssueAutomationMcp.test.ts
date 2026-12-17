import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { assert, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import type { PlatformCredentials } from "./plugin/IssuePlatformPlugin.ts";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import {
  automaticMcpCallback,
  McpAuthorization,
  McpConnectionError,
  parseMcpCallback,
  parseMcpUrl,
  readStoredOAuth,
} from "./IssueAutomationMcp.ts";
import { makeZenTaoPlatformPlugin } from "./connectors/zentao/ZenTaoPlatformPlugin.ts";
import { IssueAutomationError } from "@t3tools/contracts";

it.effect(
  "authorizes a user-supplied service, uses ZenTao tools and refreshes a persisted grant",
  () =>
    Effect.gen(function* () {
      const endpoint = parseMcpUrl("https://mcp.example.test/zentao/mcp");
      const nonce = "authorization-state";
      let challenge = "";
      let grant = "first-token";
      let pageLimit = 20;
      const toolsCalled: string[] = [];
      const grants: string[] = [];

      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.origin, endpoint.origin);
        if ((init?.method ?? "GET") !== "GET" || !url.pathname.includes("/.well-known/")) {
          assert.equal(init?.redirect, "error");
        }
        switch (url.pathname) {
          case "/.well-known/oauth-protected-resource/zentao/mcp":
            return Response.json({
              resource: endpoint.href,
              authorization_servers: [`${endpoint.origin}/zentao`],
            });
          case "/.well-known/oauth-authorization-server/zentao":
            if (init?.redirect === "error")
              throw new TypeError("fetch failed: unexpected redirect");
            return new Response(null, {
              status: 302,
              headers: { location: "/zentao/.well-known/oauth-authorization-server" },
            });
          case "/zentao/.well-known/oauth-authorization-server":
            return Response.json({
              issuer: `${endpoint.origin}/zentao`,
              authorization_endpoint: `${endpoint.origin}/authorize`,
              token_endpoint: `${endpoint.origin}/token`,
              registration_endpoint: `${endpoint.origin}/register`,
              response_types_supported: ["code"],
              code_challenge_methods_supported: ["S256"],
              token_endpoint_auth_methods_supported: ["none"],
            });
          case "/signed-asset":
            assert.equal(new Headers(init?.headers).has("authorization"), false);
            return new Response("record missing");
          case "/register":
            return Response.json({
              ...JSON.parse(String(init?.body)),
              client_id: "registered-client",
            });
          case "/token": {
            const form = new URLSearchParams(String(init?.body));
            const type = form.get("grant_type");
            grants.push(type ?? "");
            if (type === "authorization_code") {
              assert.equal(form.get("code"), "user-approved");
              const verifier = new TextEncoder().encode(form.get("code_verifier") ?? "");
              const digest = await crypto.subtle.digest("SHA-256", verifier);
              assert.equal(Buffer.from(digest).toString("base64url"), challenge);
            } else {
              assert.equal(form.get("refresh_token"), "refresh-token");
            }
            return Response.json({
              access_token: grant,
              token_type: "Bearer",
              refresh_token: "refresh-token",
            });
          }
          case "/zentao/mcp": {
            if (new Headers(init?.headers).get("authorization") !== `Bearer ${grant}`) {
              return new Response(null, {
                status: 401,
                headers: {
                  "www-authenticate": `Bearer resource_metadata="${endpoint.origin}/.well-known/oauth-protected-resource/zentao/mcp"`,
                },
              });
            }
            if (init?.method !== "POST") return new Response(null, { status: 405 });
            const request = JSON.parse(String(init?.body));
            if (request.id === undefined) return new Response(null, { status: 202 });
            let result: unknown;
            switch (request.method) {
              case "initialize":
                result = {
                  protocolVersion: request.params.protocolVersion,
                  capabilities: { tools: {} },
                  serverInfo: { name: "ZenTao fixture", version: "1" },
                };
                break;
              case "tools/list":
                result = {
                  tools: ["list_products", "search_bugs", "get_bug", "add_bug_comment"].map(
                    (name) => ({
                      name,
                      inputSchema: { type: "object" },
                    }),
                  ),
                };
                break;
              case "tools/call": {
                const { name, arguments: args } = request.params;
                toolsCalled.push(name);
                if (
                  (name === "list_products" || name === "search_bugs") &&
                  args.pageSize > pageLimit
                ) {
                  result = {
                    isError: true,
                    content: [{ type: "text", text: `pageSize 必须在 1 到 ${pageLimit} 之间` }],
                  };
                  break;
                }
                if (name === "search_bugs") expect([5, 60]).toContain(args.productID);
                if (name === "search_bugs" && args.productID === 60) {
                  const offset = (args.page - 1) * args.pageSize;
                  result = {
                    content: [],
                    structuredContent: {
                      total: 60,
                      bugs: Array.from({ length: args.pageSize }, (_, i) => ({
                        id: 60 - offset - i,
                        product: 60,
                      })),
                    },
                  };
                  break;
                }
                const data =
                  name === "list_products"
                    ? {
                        products: args.page === 1 ? { 5: "App" } : { 60: "Newer product" },
                        pager: { pageTotal: 2 },
                      }
                    : name === "get_bug"
                      ? {
                          bug: {
                            id: "9",
                            product: "5",
                            steps: "Refresh",
                            files: { "7": { title: "session.log" }, "8": { title: "clip.mp4" } },
                          },
                          actions: [
                            { action: "edited", date: "2026-11-25 14:00:00" },
                            { action: "Activated", date: "2026-11-25 13:00:00" },
                            { action: "activated", date: "2026-11-25T04:30:00Z" },
                          ],
                          imageDownloads: {
                            steps: [
                              { fileId: "9", downloadUrl: endpoint.origin + "/signed-asset" },
                            ],
                          },
                        }
                      : name === "bug_file_download"
                        ? { downloadUrl: endpoint.origin + "/signed-asset" }
                        : {
                            bugs: Array.from({ length: 20 }, (_, index) => ({
                              id: String(89 - (args.page - 1) * 20 - index),
                              product: "5",
                              title: "Something broke",
                              status: "active",
                              activatedDate: "2026-11-25 13:00:00",
                            })),
                            productName: "App",
                          };
                result = {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        source: "fixture",
                        data,
                        total: name === "search_bugs" ? 80 : undefined,
                      }),
                    },
                  ],
                };
                break;
              }
              default:
                throw new Error("Unexpected MCP method");
            }
            return Response.json({ jsonrpc: "2.0", id: request.id, result });
          }
          default:
            throw new Error("Unexpected OAuth route");
        }
      });

      const redirectUri = automaticMcpCallback("http://127.0.0.1:5734");
      if (!redirectUri) throw new Error("Missing test callback URI");
      const session = new McpAuthorization(endpoint, nonce, undefined, redirectUri);
      const signal = yield* Effect.abortSignal;
      yield* Effect.promise(() =>
        expect(session.withClient(signal, (client) => client.listTools())).rejects.toThrow(),
      );
      assert.isDefined(session.authorizationUrl);
      const authorization = new URL(session.authorizationUrl!);
      assert.equal(authorization.pathname, "/authorize");
      assert.equal(authorization.searchParams.get("state"), nonce);
      challenge = authorization.searchParams.get("code_challenge") ?? "";
      assert.notEqual(challenge, "");
      const callback = new URL(authorization.searchParams.get("redirect_uri")!);
      assert.equal(callback.href, redirectUri.href);
      callback.searchParams.set("code", "user-approved");
      callback.searchParams.set("state", "wrong");
      assert.throws(() => parseMcpCallback(callback.href, nonce, redirectUri.href));
      callback.searchParams.set("state", nonce);
      const code = parseMcpCallback(callback.href, nonce, redirectUri.href);
      if (code === null) throw new Error("Missing test authorization code");

      const adapter = makeZenTaoPlatformPlugin();
      const baseUrl = "https://bugs.example.test/zentao";
      const probe = yield* adapter.probeAndListScopes({
        baseUrl,
        withClient: (operation, run) =>
          Effect.tryPromise({
            try: (signal) => session.withClient(signal, run, code),
            catch: (cause) => new IssueAutomationError({ operation, detail: String(cause) }),
          }),
      });
      assert.isUndefined(session.authorizationUrl);
      assert.deepEqual(
        probe.scopes.map((scope) => scope.id),
        ["60", "5"],
      );
      assert.deepEqual(probe.writeActions, ["comment"]);

      const serialized = JSON.stringify({ mcpUrl: endpoint.href, ...session.credentials });
      assert.isUndefined(readStoredOAuth(serialized, "https://other.example.test/mcp"));
      const stored = readStoredOAuth(serialized, endpoint.href);
      assert.equal(stored?.tokens.issuer, `${endpoint.origin}/zentao`);
      assert.equal(stored?.redirectUri, redirectUri.href);
      grant = "renewed-token";
      const renewedSession = new McpAuthorization(endpoint, "new-state", stored);
      const credentials: PlatformCredentials = {
        mcpUrl: endpoint.href,
        baseUrl,
        withClient: (operation, run) =>
          Effect.tryPromise({
            try: (signal) => renewedSession.withClient(signal, run),
            catch: (cause) => new IssueAutomationError({ operation, detail: String(cause) }),
          }),
      };
      const page = yield* adapter.listIssues({
        scopeId: "5",
        browseType: "all",
        page: 2,
        pageSize: 25,
        credentials,
      });
      assert.equal(page.items[0]?.url, `${baseUrl}/bug-view-64.html`);
      assert.equal(page.total, 80);
      assert.deepEqual(
        page.items.map((issue) => issue.key),
        Array.from({ length: 25 }, (_, i) => String(64 - i)),
      );
      assert.deepEqual(grants, ["authorization_code", "refresh_token"]);
      assert.deepEqual(toolsCalled, [
        "list_products",
        "list_products",
        "search_bugs",
        "search_bugs",
      ]);
      expect(page.items[0]?.reactivatedAt).toBe("2026-11-25T13:00:00+08:00");
      const nextPage = yield* adapter.listIssues({
        scopeId: "60",
        browseType: "all",
        page: 2,
        pageSize: 25,
        credentials,
      });
      expect(nextPage.items.map((item) => item.key)).toEqual(
        Array.from({ length: 25 }, (_, i) => String(35 - i)),
      );
      expect(nextPage.total).toBe(60);
      pageLimit = 10;
      const failure = yield* adapter.probeAndListScopes(credentials).pipe(Effect.flip);
      expect(failure.detail).toContain("pageSize 必须在 1 到 10 之间");
      const located = yield* adapter.findIssueByKey({ credentials, issueKey: "9" });
      expect(located).toMatchObject({ key: "9", scopeId: "5" });
      const detail = yield* adapter.getIssueDetail({ credentials, issueKey: "9", scopeId: "5" });
      expect(detail.reactivatedAt).toBe("2026-11-25T13:00:00+08:00");
      expect(detail.comments.map((entry) => entry.createdAt)).toEqual([
        "2026-11-25T13:00:00+08:00",
        "2026-11-25T04:30:00Z",
      ]);
      expect(detail.evidenceFiles?.map((f) => [f.id, f.kind])).toEqual([
        ["7", "log"],
        ["8", "video"],
        ["9", "image"],
      ]);
      const fs = yield* FileSystem.FileSystem;
      const destination = (yield* fs.makeTempDirectoryScoped()) + "/fixture.log";
      yield* adapter.downloadAttachment!({
        credentials,
        issueKey: "9",
        file: detail.evidenceFiles![0]!,
        destination,
      });
      expect(yield* fs.readFileString(destination)).toBe("record missing");
      const capped = destination + ".limited";
      expect(
        (yield* Effect.result(
          adapter.downloadAttachment!({
            credentials,
            issueKey: "9",
            file: detail.evidenceFiles![0]!,
            destination: capped,
            maxBytes: 4,
          }),
        ))._tag,
      ).toBe("Failure");
      expect(yield* fs.exists(capped)).toBe(false);
      expect(yield* fs.exists(capped + ".part")).toBe(false);
      expect(toolsCalled.at(-1)).toBe("bug_file_download");
      assert.equal(renewedSession.credentials?.tokens.access_token, "renewed-token");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("accepts a full HTTPS endpoint without exposing credentials in its URL", () => {
  assert.equal(parseMcpUrl("https://example.test/nested/mcp/").pathname, "/nested/mcp/");
  for (const url of [
    "http://example.test/mcp",
    "https://name:password@example.test/mcp",
    "https://example.test/mcp?token=secret",
    "https://example.test/mcp#fragment",
  ]) {
    assert.throws(() => parseMcpUrl(url));
  }
});

it("uses automatic callbacks for HTTPS and loopback, with manual callbacks for plain remote HTTP", () => {
  assert.equal(
    automaticMcpCallback("https://t3.example.test/")?.href,
    "https://t3.example.test/oauth/issue-automation/callback",
  );
  assert.isUndefined(automaticMcpCallback("http://192.168.1.10:3773"));
  assert.equal(
    parseMcpCallback(
      "127.0.0.1:37139/issue-automation/oauth/callback?state=fixture&code=manual",
      "fixture",
    ),
    "manual",
  );
});

it.effect(
  "handles ZenTao pagination totals, out-of-range clamping, missing totals and object bug maps",
  () =>
    Effect.gen(function* () {
      const adapter = makeZenTaoPlatformPlugin();
      const baseUrl = "https://bugs.example.test/zentao";
      const makeCredentials = (
        callTool: (name: string, args: Record<string, unknown>) => Record<string, unknown>,
      ): PlatformCredentials => ({
        mcpUrl: "https://mcp.example.test/zentao/mcp",
        baseUrl,
        withClient: (operation, run) =>
          Effect.tryPromise({
            try: () =>
              run({
                listTools: async () => ({
                  tools: ["list_products", "search_bugs", "get_bug"].map((name) => ({ name })),
                }),
                callTool: async ({
                  name,
                  arguments: args,
                }: {
                  name: string;
                  arguments?: Record<string, unknown>;
                }) => ({
                  content: [{ type: "text", text: JSON.stringify(callTool(name, args ?? {})) }],
                }),
              } as unknown as Client),
            catch: (cause) => new IssueAutomationError({ operation, detail: String(cause) }),
          }),
      });

      // 顶层 total 计算产品分页，以及 total 为 null 时回退 pager.pageTotal，空页提前止损
      const productPages: number[] = [];
      const topTotalProbe = yield* adapter.probeAndListScopes({
        baseUrl,
        withClient: makeCredentials((name, args) => {
          assert.equal(name, "list_products");
          const page = Number(args.page);
          productPages.push(page);
          return {
            total: 35,
            data: { products: page === 1 ? { 5: "App" } : { 60: "Newer product" } },
          };
        }).withClient,
      });
      assert.deepEqual(productPages, [1, 2]);
      assert.deepEqual(
        topTotalProbe.scopes.map((scope) => scope.id),
        ["60", "5"],
      );

      const noCountProbe = yield* adapter.probeAndListScopes({
        baseUrl,
        withClient: makeCredentials((_, args) => ({
          data: {
            products:
              args.page === 1
                ? Object.fromEntries(Array.from({ length: 20 }, (_, i) => [String(i + 1), "App"]))
                : { "21": "Last" },
          },
        })).withClient,
      });
      assert.equal(noCountProbe.scopes.length, 21);

      const fallbackPages: number[] = [];
      const nullTotalProbe = yield* adapter.probeAndListScopes({
        baseUrl,
        withClient: makeCredentials((name, args) => {
          assert.equal(name, "list_products");
          const page = Number(args.page);
          fallbackPages.push(page);
          return {
            total: null,
            data: {
              products: page === 1 ? { 5: "App" } : {},
              pager: { pageTotal: 5 },
            },
          };
        }).withClient,
      });
      assert.deepEqual(fallbackPages, [1, 2]);
      assert.deepEqual(
        nullTotalProbe.scopes.map((scope) => scope.id),
        ["5"],
      );

      // 越界页码即使禅道钳位返回末页数据，也应返回空列表而不重复输出
      const clampedPages: number[] = [];
      const clamped = yield* adapter.listIssues({
        scopeId: "5",
        browseType: "all",
        page: 5,
        pageSize: 25,
        credentials: makeCredentials((name, args) => {
          assert.equal(name, "search_bugs");
          clampedPages.push(Number(args.page));
          return {
            total: 100,
            data: {
              bugs: Array.from({ length: 20 }, (_, index) => ({
                id: String(20 - index),
                product: "5",
                title: "Clamped last page",
                status: "active",
              })),
            },
          };
        }),
      });
      assert.deepEqual(clampedPages, [6]);
      assert.deepEqual(clamped.items, []);
      assert.equal(clamped.total, 100);

      // 响应缺失 total 与 pager.recTotal 时，满页继续拉取，短页提前结束
      const missingTotalPages: number[] = [];
      const missingTotal = yield* adapter.listIssues({
        scopeId: "5",
        browseType: "all",
        page: 2,
        pageSize: 25,
        credentials: makeCredentials((name, args) => {
          assert.equal(name, "search_bugs");
          const page = Number(args.page);
          missingTotalPages.push(page);
          return {
            data: {
              bugs: Array.from({ length: 20 }, (_, index) => ({
                id: String(89 - (page - 1) * 20 - index),
                product: "5",
                title: "No total",
                status: "active",
              })),
            },
          };
        }),
      });
      assert.deepEqual(missingTotalPages, [2, 3]);
      assert.deepEqual(
        missingTotal.items.map((issue) => issue.key),
        Array.from({ length: 25 }, (_, i) => String(64 - i)),
      );

      const aligned = yield* adapter.listIssues({
        scopeId: "5",
        browseType: "all",
        page: 1,
        pageSize: 20,
        credentials: makeCredentials((_, args) => ({
          data: {
            bugs: Array.from({ length: args.page === 1 ? 20 : 1 }, (_, i) => ({
              id: String(41 - Number(args.page) * 20 - i),
              product: "5",
            })),
          },
        })),
      });
      assert.equal(aligned.items.length, 20);
      assert.isAbove(aligned.total, 20);

      // 空字符串 total 回退 pager.recTotal；对象形式 bugs 按 ID 降序切片且跨页去重
      const objectBugs = yield* adapter.listIssues({
        scopeId: "5",
        browseType: "all",
        page: 1,
        pageSize: 30,
        credentials: makeCredentials((name, args) => {
          assert.equal(name, "search_bugs");
          const page = Number(args.page);
          const startId = page === 1 ? 80 : 60;
          const bugs: Record<string, unknown> = {};
          for (let index = 0; index < 20; index += 1) {
            const id = String(startId - index);
            bugs[id] = { id, product: "5", title: `Bug ${id}`, status: "active" };
          }
          return {
            total: "",
            data: {
              bugs,
              pager: { recTotal: 80 },
            },
          };
        }),
      });
      assert.equal(objectBugs.total, 80);
      assert.deepEqual(
        objectBugs.items.map((issue) => issue.key),
        Array.from({ length: 30 }, (_, i) => String(80 - i)),
      );
    }),
);

it.effect("preserves non-auth tool errors after exchanging an authorization code", () =>
  Effect.gen(function* () {
    const endpoint = parseMcpUrl("https://mcp.example.test/zentao/mcp");
    const nonce = "exchange-error-state";
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      switch (url.pathname) {
        case "/.well-known/oauth-protected-resource/zentao/mcp":
          return Response.json({
            resource: endpoint.href,
            authorization_servers: [`${endpoint.origin}/zentao`],
          });
        case "/.well-known/oauth-authorization-server/zentao":
        case "/zentao/.well-known/oauth-authorization-server":
          return Response.json({
            issuer: `${endpoint.origin}/zentao`,
            authorization_endpoint: `${endpoint.origin}/authorize`,
            token_endpoint: `${endpoint.origin}/token`,
            registration_endpoint: `${endpoint.origin}/register`,
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
          });
        case "/register":
          return Response.json({
            ...JSON.parse(String(init?.body)),
            client_id: "registered-client",
          });
        case "/token":
          return Response.json({
            access_token: "fresh-token",
            token_type: "Bearer",
            refresh_token: "refresh-token",
          });
        case "/zentao/mcp": {
          if (new Headers(init?.headers).get("authorization") !== "Bearer fresh-token") {
            return new Response(null, {
              status: 401,
              headers: {
                "www-authenticate": `Bearer resource_metadata="${endpoint.origin}/.well-known/oauth-protected-resource/zentao/mcp"`,
              },
            });
          }
          const request = JSON.parse(String(init?.body));
          if (request.id === undefined) return new Response(null, { status: 202 });
          const result =
            request.method === "initialize"
              ? {
                  protocolVersion: request.params.protocolVersion,
                  capabilities: { tools: {} },
                  serverInfo: { name: "ZenTao fixture", version: "1" },
                }
              : request.method === "tools/list"
                ? {
                    tools: ["list_products", "search_bugs", "get_bug"].map((name) => ({
                      name,
                      inputSchema: { type: "object" },
                    })),
                  }
                : {
                    isError: true,
                    content: [{ type: "text", text: JSON.stringify({ ok: false }) }],
                  };
          return Response.json({ jsonrpc: "2.0", id: request.id, result });
        }
        default:
          throw new Error(`Unexpected route: ${url.pathname}`);
      }
    });

    const redirectUri = automaticMcpCallback("http://127.0.0.1:5734");
    if (!redirectUri) throw new Error("Missing test callback URI");
    const session = new McpAuthorization(endpoint, nonce, undefined, redirectUri);
    const signal = yield* Effect.abortSignal;
    yield* Effect.promise(() =>
      expect(session.withClient(signal, (client) => client.listTools())).rejects.toThrow(),
    );
    assert.isDefined(session.authorizationUrl);

    const adapter = makeZenTaoPlatformPlugin();
    let capturedCause: unknown;
    const outcome = yield* Effect.result(
      adapter.probeAndListScopes({
        baseUrl: "https://bugs.example.test/zentao",
        withClient: (operation, run) =>
          Effect.tryPromise({
            try: (abortSignal) => session.withClient(abortSignal, run, "user-approved"),
            catch: (cause) => {
              capturedCause = cause;
              return new IssueAutomationError({ operation, detail: String(cause) });
            },
          }),
      }),
    );
    assert.equal(outcome._tag, "Failure");
    assert.isUndefined(session.authorizationUrl);
    assert.instanceOf(capturedCause, McpConnectionError);
    assert.equal(capturedCause.needsAuthorization, false);
    assert.include(capturedCause.message, "list_products");
  }),
);
