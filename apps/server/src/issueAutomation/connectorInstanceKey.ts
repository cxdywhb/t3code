// oxlint-disable effecttsgo/node-builtin-import -- Node crypto derives the persistent connector identifier.
import * as NodeCrypto from "node:crypto";

export function connectorInstanceKey(connector: {
  readonly platform: string;
  readonly mcpUrl: string | null;
  readonly baseUrl: string;
}) {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([connector.platform, connector.mcpUrl, connector.baseUrl]))
    .digest("hex");
}
