import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type * as Effect from "effect/Effect";
import type {
  IssueAutomationBrowseFilter,
  IssueAutomationError,
  IssueAutomationPlatformDescriptor,
  IssueAutomationPlatformKind,
  IssueAutomationRemoteComment,
  IssueAutomationRemoteScope,
  IssueAutomationWriteBackAction,
  IssueAutomationWriteKind,
  IssueAutomationWriteBackResult,
} from "@t3tools/contracts";

export interface PlatformCredentials {
  readonly baseUrl: string;
  readonly mcpUrl?: string;
  readonly withClient: <A>(
    operation: string,
    run: (client: Client) => Promise<A>,
  ) => Effect.Effect<A, IssueAutomationError>;
}

export interface PlatformProbeResult {
  readonly writeActions: ReadonlyArray<IssueAutomationWriteKind>;
  readonly scopes: ReadonlyArray<IssueAutomationRemoteScope>;
}

export interface PlatformIssueSummary {
  readonly key: string;
  readonly displayKey: string;
  readonly scopeId: string;
  readonly scopeName: string;
  readonly title: string;
  readonly url: string;
  readonly moduleId: string | null;
  readonly moduleName: string | null;
  readonly severity: number | null;
  readonly priority: number | null;
  readonly status: string;
  readonly statusLabel: string;
  readonly confirmed: boolean;
  readonly author: string | null;
  readonly assignee: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Null if never reactivated, absent if the platform omits activation history. */
  readonly reactivatedAt?: string | null;
}

export interface PlatformIssuePage {
  readonly items: ReadonlyArray<PlatformIssueSummary>;
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface PlatformIssueDetail extends PlatformIssueSummary {
  readonly stepsHtml: string;
  readonly stepsMarkdown: string;
  readonly imageUrls: ReadonlyArray<string>;
  readonly evidenceFiles?: ReadonlyArray<{
    id: string;
    kind: "image" | "log" | "video";
    filename: string;
    url: string | null;
  }>;
  readonly openedBuild: string;
  readonly availableBuilds: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly availableUsers: ReadonlyArray<{ readonly account: string; readonly name: string }>;
  readonly comments: ReadonlyArray<IssueAutomationRemoteComment>;
}

/**
 * Pluggable Enterprise Issue Platform adapter contract.
 * Implementing this interface for ZenTao, Jira, TAPD, etc. plugs into the entire
 * multi-repo, multi-model unattended automation engine without touching orchestration code.
 */
export interface IssuePlatformPlugin {
  readonly kind: IssueAutomationPlatformKind;
  readonly descriptor: IssueAutomationPlatformDescriptor;

  readonly normalizeBaseUrl: (rawUrl: string) => string;

  readonly probeAndListScopes: (
    credentials: PlatformCredentials,
  ) => Effect.Effect<PlatformProbeResult, IssueAutomationError>;

  readonly listIssues: (input: {
    readonly credentials: PlatformCredentials;
    readonly scopeId: string;
    readonly browseType: IssueAutomationBrowseFilter;
    readonly keyword?: string | undefined;
    readonly page: number;
    readonly pageSize: number;
  }) => Effect.Effect<PlatformIssuePage, IssueAutomationError>;

  readonly findIssueByKey: (input: {
    readonly credentials: PlatformCredentials;
    readonly issueKey: string;
  }) => Effect.Effect<PlatformIssueSummary | null, IssueAutomationError>;

  readonly getIssueDetail: (input: {
    readonly credentials: PlatformCredentials;
    readonly scopeId: string;
    readonly issueKey: string;
  }) => Effect.Effect<PlatformIssueDetail, IssueAutomationError>;

  readonly downloadAttachment?: (input: {
    readonly credentials: PlatformCredentials;
    readonly file: NonNullable<PlatformIssueDetail["evidenceFiles"]>[number];
    readonly issueKey: string;
    readonly destination: string;
    readonly maxBytes?: number;
  }) => Effect.Effect<number, IssueAutomationError>;

  readonly writeBack: (input: {
    readonly credentials: PlatformCredentials;
    readonly action: IssueAutomationWriteBackAction;
  }) => Effect.Effect<IssueAutomationWriteBackResult, IssueAutomationError>;
}
