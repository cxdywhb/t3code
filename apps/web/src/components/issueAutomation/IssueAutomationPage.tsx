import {
  ISSUE_AUTOMATION_HISTORY_PAGE_SIZE,
  IssueAutomationStage,
  issueAutomationRepairTargetHead,
  issueAutomationRepairIntent,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  IssueAutomationActionMode,
  IssueAutomationBrowseFilter,
  IssueAutomationConnector,
  IssueAutomationListRemoteIssuesResult,
  IssueAutomationHistoryInput,
  IssueAutomationProfile,
  IssueAutomationScanProfileIssuesResult,
  IssueAutomationTask,
  IssueAutomationWorkspaceSync,
  ModelSelection,
  ThreadId,
} from "@t3tools/contracts";
import { issueAutomationWorkbenchTitleZh } from "@t3tools/shared/issueAutomationTitle";
import { useNavigate } from "@tanstack/react-router";
import { T, part, plural, useGT, useLocale, useMessages } from "gt-react";
import {
  ActivityIcon,
  BarChart3Icon,
  BotIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleDotIcon,
  ClockIcon,
  FolderGit2Icon,
  GitBranchIcon,
  LayersIcon,
  MessageSquareIcon,
  PanelRightIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Plug2Icon,
  Settings2Icon,
  UserRoundIcon,
  WorkflowIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  OfficialModelPicker,
  useOfficialModelCatalog,
} from "~/components/chat/OfficialModelPicker";
import { PullRequestListGhost } from "~/components/pullRequest/PullRequestGhosts";
import { PullRequestSearchInput } from "~/components/pullRequest/PullRequestListFilters";
import {
  PULL_REQUEST_ROW_CLASS,
  PULL_REQUEST_ROW_NUMBER_CLASS,
  PullRequestRowLines,
} from "~/components/pullRequest/PullRequestListRow";
import { PullRequestMetaLine } from "~/components/pullRequest/pullRequestPresentation";
import { RelativeTime } from "~/components/RelativeTime";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { WorkspaceInspectorDrawer } from "~/components/WorkspaceInspectorDrawer";
import {
  WORKSPACE_TAB_PANEL_CLASS,
  WorkspacePageHeader,
  WorkspacePageTitle,
} from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { openRepairDiff } from "./openRepairDiff";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useNowSecond } from "~/hooks/useNowSecond";
import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProjects } from "~/state/entities";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { issueAutomationEnvironment, useIssueAutomationLiveState } from "~/state/issueAutomation";
import { useDebouncedValue } from "~/state/queries";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetPopup } from "../ui/sheet";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  analyticsCutoff,
  computeIssueAutomationAnalytics,
  DEFAULT_WORKBENCH_PREFS,
  formatCompactDuration,
  groupIssueAutomationTasks,
  isStageRunning,
  IssueAutomationWorkbenchPrefsSchema,
  issueTaskKey,
  makeScopePrefKey,
  resolvePersistedModelSelection,
  resolvePersistedTarget,
  resolveTaskDurationMs,
  sortScopesByIdDesc,
  type AnalyticsScopeMode,
  type AnalyticsTimeRange,
  type RunStatusFilter,
  type WorkbenchTab,
} from "./issueAutomationAnalytics.logic";
import { IssueAutomationAnalyticsView } from "./IssueAutomationAnalyticsView";
import {
  ConnectorModal,
  ProfileModal,
  SearchableProjectMenu,
  SearchableScopeMenu,
  SELECTOR_SCROLL_LIST_STYLE,
  type SelectableProjectOption,
} from "./IssueAutomationConfigModals";
import {
  IssueAutomationInspectorContent,
  type InspectorSubTab,
  type ManualWriteBackPayload,
} from "./IssueAutomationInspector";
import {
  cleanIssueText,
  formatIssueNumber,
  isStageActive,
  isTaskCancellable,
  RemoteIssueStatusGlyph,
  SeverityIndicator,
  StageBadge,
  TaskStageGlyph,
  useActionModeLabel,
  WorkspaceSyncBadge,
} from "./issueAutomationPresentation";
import { IssueAutomationRulesView } from "./IssueAutomationRulesView";

const MIN_INSPECTOR_WIDTH = 440;
const MAX_INSPECTOR_WIDTH = 960;

function LiveRunningDuration({
  task,
  environmentId,
}: {
  readonly task: IssueAutomationTask;
  readonly environmentId: EnvironmentId | null;
}) {
  const nowMs = useNowSecond();
  const effectiveNowMs = environmentId !== null ? toServerClock(environmentId, nowMs) : nowMs;
  const durationMs = resolveTaskDurationMs(task, effectiveNowMs);
  return (
    <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap font-mono text-xs text-info tabular-nums">
      <ClockIcon className="size-3 shrink-0" />
      {formatCompactDuration(durationMs)}
    </span>
  );
}

function TaskDurationBadge({
  task,
  environmentId,
}: {
  readonly task: IssueAutomationTask;
  readonly environmentId: EnvironmentId | null;
}) {
  if (isStageRunning(task.stage)) {
    return <LiveRunningDuration task={task} environmentId={environmentId} />;
  }
  const durationMs = resolveTaskDurationMs(task, 0);
  if (durationMs === null) return null;
  return (
    <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
      <ClockIcon className="size-3 shrink-0 opacity-70" />
      {formatCompactDuration(durationMs)}
    </span>
  );
}

export function IssueAutomationPage({
  initialTaskId,
  initialQuery,
}: {
  initialTaskId?: string | undefined;
  initialQuery?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const pageTitle =
    locale === "zh" ? issueAutomationWorkbenchTitleZh : gt`ZenTao Issue Auto-Analysis`;
  const navigate = useNavigate();
  const actionModeLabel = useActionModeLabel();
  const isWideDesktop = useMediaQuery("(min-width: 1024px)");
  const environmentId = usePrimaryEnvironmentId();
  const capabilities = useEnvironment(environmentId)?.serverConfig?.environment.capabilities;
  const supportsRuleScan = capabilities?.issueAutomationRuleScan === true;
  const supportsRetry = capabilities?.issueAutomationRetry === true;
  const supportsRepair = capabilities?.issueAutomationRepair === true;
  const canStartRepair = useAtomValue(
    issueAutomationEnvironment.analyzeIssues.permissionAtom(environmentId),
  );
  const canConfirmRepair = useAtomValue(
    issueAutomationEnvironment.confirmRepair.permissionAtom(environmentId),
  );
  const canConfigureConnector = useAtomValue(
    issueAutomationEnvironment.startConnectorAuth.permissionAtom(environmentId),
  );
  const canWriteBack = useAtomValue(
    issueAutomationEnvironment.writeBack.permissionAtom(environmentId),
  );
  const { snapshot } = useIssueAutomationLiveState(environmentId);

  const storageKey = `t3code:issue-automation:prefs:v1:${environmentId ?? "default"}`;
  const [prefs, setPrefs] = useLocalStorage(
    storageKey,
    DEFAULT_WORKBENCH_PREFS,
    IssueAutomationWorkbenchPrefsSchema,
  );

  const allProjects = useProjects();
  const envProjects: ReadonlyArray<SelectableProjectOption> = allProjects
    .filter((p) => environmentId === null || p.environmentId === environmentId)
    .map((p) => ({
      id: p.id,
      title: p.title,
      workspaceRoot: p.workspaceRoot,
    }));

  const projectTitleById = new Map(envProjects.map((p) => [p.id as string, p.title]));

  const [historyPage, setHistoryPage] = useState(0);
  const [fromAnalytics, setFromAnalytics] = useState(false);
  const [fromChat, setFromChat] = useState(Boolean(initialTaskId));
  const activeTab = fromChat ? "runs" : prefs.activeTab;
  const setActiveTab = (next: WorkbenchTab) => {
    setFromChat(false);
    setFromAnalytics(false);
    setHistoryPage(0);
    setPrefs((prev) => ({ ...prev, activeTab: next }));
  };

  const activeConnector: IssueAutomationConnector | null =
    snapshot.connectors.find((c) => c.id === prefs.selectedConnectorId) ??
    snapshot.connectors[0] ??
    null;
  const activeConnectorHealthy = activeConnector !== null && activeConnector.status === "connected";

  const sortedConnectorScopes = activeConnector ? sortScopesByIdDesc(activeConnector.scopes) : [];

  const persistedScopeForConnector = activeConnector
    ? prefs.scopeByConnector[activeConnector.id]
    : undefined;
  const [keyword, setKeyword] = useState("");
  const issueKey = snapshot.supportsIssueKeyLookup
    ? /^#?([1-9]\d*)$/.exec(keyword.trim())?.[1]
    : undefined;
  const settledKey = useDebouncedValue(issueKey, 300);
  const lookup = useEnvironmentQuery(
    activeTab === "issues" &&
      environmentId &&
      activeConnectorHealthy &&
      issueKey &&
      settledKey === issueKey
      ? issueAutomationEnvironment.remoteIssues({
          environmentId,
          input: {
            connectorId: activeConnector.id,
            ...(activeConnector.instanceKey ? { instanceKey: activeConnector.instanceKey } : {}),
            issueKey,
          },
        })
      : null,
  );
  const foundIssue = lookup.data?.issues[0];
  const locatedScopeId = sortedConnectorScopes.find(
    (scope) => scope.id === foundIssue?.scopeId,
  )?.id;
  const connectorId = activeConnector?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist the product returned by ZenTao for subsequent browsing.
  useEffect(() => {
    if (!connectorId || !locatedScopeId || locatedScopeId === persistedScopeForConnector) return;
    setPrefs((prev) => ({
      ...prev,
      scopeByConnector: { ...prev.scopeByConnector, [connectorId]: locatedScopeId },
    }));
  }, [connectorId, locatedScopeId, persistedScopeForConnector, setPrefs]);
  const effectiveScopeId =
    locatedScopeId ??
    (persistedScopeForConnector &&
    sortedConnectorScopes.some((s) => s.id === persistedScopeForConnector)
      ? persistedScopeForConnector
      : (sortedConnectorScopes[0]?.id ?? ""));
  const effectiveScopeName =
    sortedConnectorScopes.find((s) => s.id === effectiveScopeId)?.name ?? effectiveScopeId;

  const browseType = issueKey ? "all" : prefs.browseType;
  const runFilter = fromChat ? "all" : prefs.runFilter;
  const analyticsRange = prefs.analyticsRange;
  const analyticsScopeMode = prefs.analyticsScopeMode;
  const inspectorWidth = Math.max(
    MIN_INSPECTOR_WIDTH,
    Math.min(MAX_INSPECTOR_WIDTH, prefs.inspectorWidth || DEFAULT_WORKBENCH_PREFS.inspectorWidth),
  );

  const [page, setPage] = useState(1);
  const [runQuery, setRunQuery] = useState(initialQuery ?? "");
  const [runProject, setRunProject] = useState<IssueAutomationHistoryInput["project"]>(undefined);
  const showAnalytics = activeTab === "analytics" || (activeTab === "runs" && fromAnalytics);
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  const cutoff = analyticsCutoff(analyticsRange, nowMs);
  const analyticsScope = {
    ...(cutoff === null ? {} : { since: new Date(cutoff).toISOString() }),
    ...(analyticsScopeMode === "current" && activeConnector && effectiveScopeId
      ? {
          connectorId: activeConnector.id,
          scopeId: effectiveScopeId,
          ...(activeConnector.instanceKey ? { instanceKey: activeConnector.instanceKey } : {}),
        }
      : {}),
  };
  const revision = snapshot.tasks[0]?.updatedAt ?? "";
  const largeHistory = snapshot.tasks.length >= 1000;
  const drillDown = fromAnalytics && activeTab === "runs" && largeHistory;
  const pageFilter = {
    index: historyPage,
    stages:
      runFilter === "all"
        ? []
        : runFilter === "active"
          ? IssueAutomationStage.literals.filter(isStageActive)
          : [runFilter],
  };
  const serverHistory = activeTab === "runs" && snapshot.supportsHistoryQuery;
  const historyScope = showAnalytics ? analyticsScope : {};
  const firstPass = useEnvironmentQuery(
    (showAnalytics || serverHistory) && environmentId && snapshot.supportsFirstPassQuery
      ? issueAutomationEnvironment.firstPass({
          environmentId,
          input: {
            revision,
            filter: {
              ...historyScope,
              ...((serverHistory || largeHistory) && snapshot.supportsHistoryQuery
                ? { includeHistoryProjects: true }
                : {}),
              ...(drillDown && !snapshot.supportsHistoryQuery ? { historyPage: pageFilter } : {}),
            },
          },
        })
      : null,
  );
  const historyFilter = {
    ...historyScope,
    ...(runQuery.trim() ? { keyword: runQuery.trim() } : {}),
    ...(runProject ? { project: runProject } : {}),
  };
  const history = useEnvironmentQuery(
    serverHistory && environmentId
      ? issueAutomationEnvironment.history({
          environmentId,
          input: { filter: { ...historyFilter, page: pageFilter }, revision },
        })
      : null,
  );
  const needsFilteredCounts = !!(runQuery.trim() || runProject) || !snapshot.supportsFirstPassQuery;
  const filteredCounts = useEnvironmentQuery(
    serverHistory && environmentId && needsFilteredCounts
      ? issueAutomationEnvironment.history({
          environmentId,
          input: { filter: historyFilter, revision },
        })
      : null,
  );
  const analyticsSummary = showAnalytics
    ? computeIssueAutomationAnalytics({
        tasks: snapshot.tasks,
        firstPass: snapshot.supportsFirstPassQuery ? (firstPass.data ?? undefined) : undefined,
        nowMs,
        range: analyticsRange,
        scopeMode: analyticsScopeMode,
        currentInstanceKey: activeConnector?.instanceKey,
        currentConnectorId: activeConnector?.id ?? null,
        currentScopeId: effectiveScopeId,
        projectTitleById,
      })
    : undefined;

  const runTasks = serverHistory
    ? (history.data?.tasks ?? [])
    : fromAnalytics && analyticsSummary
      ? (firstPass.data?.history ?? analyticsSummary.filteredTasks)
      : snapshot.tasks;
  const taskGroups = groupIssueAutomationTasks(runTasks);
  const runProjects = new Map<
    string,
    {
      key: string;
      name: string;
      updatedAt: string;
      groups: typeof taskGroups;
      filter: NonNullable<IssueAutomationHistoryInput["project"]>;
    }
  >();
  function projectGroup(
    filter: NonNullable<IssueAutomationHistoryInput["project"]>,
    scopeName: string,
    issueUrl: string,
  ) {
    const { connectorId, scopeId, instanceKey } = filter;
    const key = JSON.stringify([connectorId, instanceKey, scopeId]);
    const found = runProjects.get(key);
    if (found) return found;
    const connector = snapshot.connectors.find((item) => item.id === connectorId);
    let label = scopeName || scopeId;
    if (instanceKey && connector?.instanceKey && connector.instanceKey !== instanceKey) {
      label += ` · ${URL.parse(issueUrl)?.host ?? connectorId} (${instanceKey.slice(0, 8)})`;
    } else if (!instanceKey && snapshot.supportsHistoryQuery) {
      label += ` · ${gt`Unknown instance`}`;
    }
    const project = {
      key,
      filter,
      name:
        snapshot.connectors.length > 1
          ? `${label} · ${connector?.name ?? connectorId} #${scopeId}`
          : label,
      updatedAt: "",
      groups: [] as typeof taskGroups,
    };
    runProjects.set(key, project);
    return project;
  }
  if (serverHistory) {
    for (const { connectorId, scopeId, instanceKey, scopeName, issueUrl } of firstPass.data
      ?.projects ?? []) {
      projectGroup({ connectorId, scopeId, instanceKey }, scopeName, issueUrl);
    }
  }
  for (const group of taskGroups) {
    const { latest } = group;
    const project = projectGroup(
      {
        connectorId: latest.connectorId,
        scopeId: latest.scopeId,
        instanceKey: latest.execution?.instanceKey ?? latest.historicalInstanceKey ?? null,
      },
      latest.scopeName,
      latest.issueUrl,
    );
    project.groups.push(group);
    for (const attempt of group.attempts) {
      if (attempt.updatedAt > project.updatedAt) project.updatedAt = attempt.updatedAt;
    }
  }
  const selectedProject = runProject
    ? runProjects.get(
        JSON.stringify([runProject.connectorId, runProject.instanceKey, runProject.scopeId]),
      )
    : undefined;
  const selectedRunProject = selectedProject?.key ?? "all";
  const [scanningProfileId, setScanningProfileId] = useState<IssueAutomationProfile["id"] | null>(
    null,
  );
  const [scanSelection, setScanSelection] = useState<{
    environmentId: EnvironmentId;
    profileId: IssueAutomationProfile["id"];
  } | null>(null);

  const [selectedIssueKey, setSelectedIssueKey] = useState<string | null>(null);
  const [checkedIssues, setCheckedIssues] = useState<{
    scope: string;
    keys: ReadonlyArray<string>;
  } | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId ?? null);
  const [inspectorOpen, setInspectorOpen] = useState(Boolean(initialTaskId));
  const [inspectorTab, setInspectorTab] = useState<InspectorSubTab>(
    initialTaskId ? "trace" : "detail",
  );
  const [isDraggingInspector, setIsDraggingInspector] = useState(false);

  const [connectorModalOpen, setConnectorModalOpen] = useState(false);
  const [editingConnector, setEditingConnector] = useState<IssueAutomationConnector | null>(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<IssueAutomationProfile | null>(null);

  const scopePrefKey =
    (activeConnector?.bindingVersion ?? 0) > 0
      ? JSON.stringify([activeConnector?.id, activeConnector?.instanceKey, effectiveScopeId])
      : makeScopePrefKey(activeConnector?.id, effectiveScopeId);
  const issueSelectionScope = JSON.stringify([
    environmentId,
    activeConnector?.id,
    activeConnector?.instanceKey,
    effectiveScopeId,
  ]);
  const checkedIssueKeys = checkedIssues?.scope === issueSelectionScope ? checkedIssues.keys : [];
  const setCheckedIssueKeys = (
    next: ReadonlyArray<string> | ((previous: ReadonlyArray<string>) => ReadonlyArray<string>),
  ) => {
    setCheckedIssues((current) => ({
      scope: issueSelectionScope,
      keys:
        typeof next === "function"
          ? next(current?.scope === issueSelectionScope ? current.keys : [])
          : next,
    }));
  };

  const scannedProfile =
    scanSelection && scanSelection.environmentId === environmentId
      ? (snapshot.profiles.find(
          (profile) =>
            profile.id === scanSelection.profileId &&
            profile.connectorId === activeConnector?.id &&
            profile.scopeId === effectiveScopeId,
        ) ?? null)
      : null;
  const matchedScopeProfile =
    scannedProfile ??
    (activeConnector && effectiveScopeId
      ? (snapshot.profiles.find(
          (p) => p.connectorId === activeConnector.id && p.scopeId === effectiveScopeId,
        ) ?? null)
      : null);

  const validProjectIds = envProjects.map((p) => p.id);

  const resolvedTargets = resolvePersistedTarget({
    prefs,
    scopeKey: scopePrefKey,
    profilePrimaryProjectId: matchedScopeProfile?.repositories.primaryProjectId,
    profilePrimaryModelKey: "",
    profileActionMode: matchedScopeProfile?.policy.actionMode,
    validProjectIds,
    validModelKeys: [],
  });

  const diagnosisOnly = resolvedTargets.actionMode === "diagnose_only";
  const catalog = useOfficialModelCatalog(environmentId, diagnosisOnly);
  const resolvedProjectId = resolvedTargets.projectId;
  const listRepositoryPicker = useRef<HTMLButtonElement>(null);
  const batchRepositoryPicker = useRef<HTMLButtonElement>(null);
  const resolvedModelSelection = resolvePersistedModelSelection({
    prefs,
    scopeKey: scopePrefKey,
    profilePrimaryModel: matchedScopeProfile?.models.primaryModel,
    ...(diagnosisOnly || catalog.pickableEntries.length > 0
      ? { isSelectionAvailable: catalog.isSelectionAvailable }
      : {}),
    fallbackSelection: catalog.firstAvailableSelection,
  });
  const resolvedActionMode = resolvedTargets.actionMode;

  const clearIssueSelection = () => {
    setSelectedIssueKey(null);
    setSelectedTaskId(null);
    setCheckedIssueKeys([]);
    setPage(1);
  };

  const clearScan = () => {
    setScanSelection(null);
    clearIssueSelection();
  };

  const handleSelectConnector = (nextConnectorId: string) => {
    if (issueKey) setKeyword("");
    setPrefs((prev) => ({
      ...prev,
      selectedConnectorId: nextConnectorId,
    }));
    clearScan();
  };

  const handleSelectScope = (nextScopeId: string) => {
    if (!activeConnector) return;
    if (issueKey) setKeyword("");
    setPrefs((prev) => ({
      ...prev,
      selectedConnectorId: activeConnector.id,
      scopeByConnector: {
        ...prev.scopeByConnector,
        [activeConnector.id]: nextScopeId,
      },
    }));
    clearScan();
  };

  const handleSelectBrowseType = (nextBrowseType: IssueAutomationBrowseFilter) => {
    setPrefs((prev) => ({ ...prev, browseType: nextBrowseType }));
    setPage(1);
  };

  const handleSelectProject = (nextProjectId: string) => {
    if (!scopePrefKey) return;
    setPrefs((prev) => ({
      ...prev,
      projectByScope: { ...prev.projectByScope, [scopePrefKey]: nextProjectId },
    }));
  };

  const handleSelectModel = (nextModelSelection: ModelSelection) => {
    const nextModelKey = `${nextModelSelection.instanceId}::${nextModelSelection.model}`;
    setPrefs((prev) => ({
      ...prev,
      lastModelKey: nextModelKey,
      lastModelSelection: nextModelSelection,
      ...(scopePrefKey
        ? {
            modelByScope: {
              ...prev.modelByScope,
              [scopePrefKey]: nextModelKey,
            },
            modelSelectionByScope: {
              ...prev.modelSelectionByScope,
              [scopePrefKey]: nextModelSelection,
            },
          }
        : {}),
    }));
  };

  const handleSelectActionMode = (nextMode: IssueAutomationActionMode) => {
    setPrefs((prev) => ({
      ...prev,
      lastMode: nextMode,
      ...(scopePrefKey
        ? {
            modeByScope: {
              ...prev.modeByScope,
              [scopePrefKey]: nextMode,
            },
          }
        : {}),
    }));
  };

  const handleRunSearch = (value: string) => {
    setRunQuery(value);
    setHistoryPage(0);
  };

  const handleSelectRunFilter = (nextFilter: RunStatusFilter) => {
    setHistoryPage(0);
    setFromChat(false);
    setPrefs((prev) => ({ ...prev, activeTab: "runs", runFilter: nextFilter }));
  };

  const handleSelectAnalyticsRange = (nextRange: AnalyticsTimeRange) => {
    setPrefs((prev) => ({ ...prev, analyticsRange: nextRange }));
  };

  const handleSelectAnalyticsScopeMode = (nextMode: AnalyticsScopeMode) => {
    setPrefs((prev) => ({ ...prev, analyticsScopeMode: nextMode }));
  };

  const handleIssueSearch = (next: string) => {
    if (next === keyword) return;
    setKeyword(next);
    clearIssueSelection();
  };

  const scopedIssuesQuery = useEnvironmentQuery<
    IssueAutomationListRemoteIssuesResult | IssueAutomationScanProfileIssuesResult,
    unknown
  >(
    environmentId !== null &&
      activeConnector !== null &&
      activeConnector.status !== "disconnected" &&
      effectiveScopeId.length > 0 &&
      !issueKey
      ? scannedProfile
        ? issueAutomationEnvironment.scanProfileIssues({
            environmentId,
            profile: scannedProfile,
            page,
            supportsRuleScan,
          })
        : issueAutomationEnvironment.remoteIssues({
            environmentId,
            input: {
              connectorId: activeConnector.id,
              ...(activeConnector.instanceKey ? { instanceKey: activeConnector.instanceKey } : {}),
              scopeId: effectiveScopeId,
              browseType,
              ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
              page,
              pageSize: 20,
            },
          })
      : null,
  );

  const remoteIssuesQuery = issueKey ? lookup : scopedIssuesQuery;
  const loadingIssues =
    remoteIssuesQuery.isPending || (issueKey !== settledKey && Boolean(issueKey));
  const issues = issueKey && !locatedScopeId ? [] : (remoteIssuesQuery.data?.issues ?? []);
  const selectedIssueSummary = issues.find((issue) => issue.key === selectedIssueKey) ?? null;
  const activeTask: IssueAutomationTask | null =
    selectedTaskId !== null
      ? (runTasks.find((t) => t.id === selectedTaskId) ??
        snapshot.tasks.find((t) => t.id === selectedTaskId) ??
        null)
      : (snapshot.tasks.find((task) => task.id === selectedIssueSummary?.latestTaskId) ?? null);
  const inspectingRun = selectedTaskId !== null;
  const detailIssueKey = inspectingRun ? activeTask?.issueKey : selectedIssueKey;
  const detailConnectorId = inspectingRun ? activeTask?.connectorId : activeConnector?.id;
  const detailScopeId = inspectingRun ? (activeTask?.scopeId ?? "") : effectiveScopeId;
  const remoteDetailQuery = useEnvironmentQuery(
    environmentId !== null &&
      detailConnectorId !== undefined &&
      detailScopeId.length > 0 &&
      detailIssueKey != null &&
      inspectorOpen
      ? issueAutomationEnvironment.remoteIssueDetail({
          environmentId,
          input: {
            ...(inspectingRun && activeTask ? { taskId: activeTask.id } : {}),
            ...(!inspectingRun && activeConnector?.instanceKey
              ? { instanceKey: activeConnector.instanceKey }
              : {}),
            connectorId: detailConnectorId,
            scopeId: detailScopeId,
            issueKey: detailIssueKey,
          },
        })
      : null,
  );

  const analyzeIssuesCmd = useAtomCommand(issueAutomationEnvironment.analyzeIssues, {
    reportFailure: false,
  });
  const cancelTaskCmd = useAtomCommand(issueAutomationEnvironment.cancelTask, {
    reportFailure: false,
  });
  const confirmRepairCmd = useAtomCommand(issueAutomationEnvironment.confirmRepair, {
    reportFailure: false,
  });
  const writeBackCmd = useAtomCommand(issueAutomationEnvironment.writeBack, {
    reportFailure: false,
  });
  const refreshScopesCmd = useAtomCommand(issueAutomationEnvironment.refreshScopes, {
    reportFailure: false,
  });
  const deleteConnectorCmd = useAtomCommand(issueAutomationEnvironment.deleteConnector, {
    reportFailure: false,
  });
  const setProfileEnabledCmd = useAtomCommand(issueAutomationEnvironment.setProfileEnabled);
  const deleteProfileCmd = useAtomCommand(issueAutomationEnvironment.deleteProfile, {
    reportFailure: false,
  });
  const [dispatching, setDispatching] = useState(false);
  const [writingBack, setWritingBack] = useState(false);

  const issuePage = remoteIssuesQuery.data;
  const hasNextIssuesPage =
    issuePage &&
    ("hasNextPage" in issuePage
      ? issuePage.hasNextPage
      : issuePage.page * issuePage.pageSize < issuePage.total);
  const changeIssuePage = (next: number) => {
    if (scannedProfile !== null && environmentId !== null) {
      const query = issueAutomationEnvironment.scanProfileIssues({
        environmentId,
        profile: scannedProfile,
        page: next,
        supportsRuleScan,
      });
      const cached = query.initialValueTarget ?? query;
      if (appAtomRegistry.getNodes().has(cached) && !appAtomRegistry.get(cached).waiting) {
        appAtomRegistry.refresh(query);
      }
    }
    setPage(next);
  };

  const selectedDetail = remoteDetailQuery.data;

  const latestTask =
    activeTask &&
    taskGroups.find(({ latest }) => issueTaskKey(latest) === issueTaskKey(activeTask))?.latest;
  const canRetryRepair =
    activeTask?.repairOfTaskId !== undefined &&
    (activeTask.stage === "cancelled" || activeTask.stage === "failed");
  const repairSource =
    activeTask?.id === latestTask?.id
      ? canRetryRepair
        ? snapshot.tasks.find((task) => task.id === activeTask?.repairOfTaskId)
        : activeTask
      : null;

  const hasSelection = selectedIssueKey !== null || activeTask !== null;
  const inspectorActive =
    inspectorOpen &&
    hasSelection &&
    (activeTab === "issues" || activeTab === "runs") &&
    environmentId !== null;
  const desktopInspectorVisible = inspectorActive && isWideDesktop;

  const openThread = (threadId: ThreadId, sync?: IssueAutomationWorkspaceSync) => {
    if (!environmentId) return;
    const ref = scopeThreadRef(environmentId, threadId);
    if (sync) openRepairDiff(ref, sync);
    const params = buildThreadRouteParams(ref);
    void navigate({
      to: "/$environmentId/$threadId",
      params,
    });
  };

  const selectIssue = (issueKey: string) => {
    setSelectedIssueKey(issueKey);
    setSelectedTaskId(null);
    setInspectorTab("detail");
    setInspectorOpen(true);
  };

  const selectRun = (task: IssueAutomationTask) => {
    setSelectedTaskId(task.id);
    setSelectedIssueKey(task.issueKey);
    setInspectorTab("trace");
    setInspectorOpen(true);
  };

  const startResizeInspector = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingInspector(true);
    const startX = event.clientX;
    const startWidth = inspectorWidth;
    let latestWidth = startWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX;
      const maxAllowed = Math.min(MAX_INSPECTOR_WIDTH, Math.round(window.innerWidth * 0.62));
      latestWidth = Math.max(MIN_INSPECTOR_WIDTH, Math.min(maxAllowed, startWidth + delta));
      setPrefs((prev) => ({ ...prev, inspectorWidth: latestWidth }));
    };
    const onUp = () => {
      setIsDraggingInspector(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleScanProfile = async (profile: IssueAutomationProfile) => {
    if (!environmentId || scanningProfileId !== null) return;
    setScanningProfileId(profile.id);
    const query = issueAutomationEnvironment.scanProfileIssues({
      environmentId,
      profile,
      page: 1,
      supportsRuleScan,
    });
    const result = await executeAtomQuery(appAtomRegistry, query, {
      refresh: appAtomRegistry.getNodes().has(query.initialValueTarget ?? query),
      reportFailure: false,
    });
    setScanningProfileId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not scan issues`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }

    clearIssueSelection();
    setSelectedTaskId(null);
    setInspectorOpen(false);
    setKeyword("");
    setScanSelection({ environmentId, profileId: profile.id });
    setPrefs((prev) => ({
      ...prev,
      activeTab: "issues",
      selectedConnectorId: profile.connectorId,
      scopeByConnector: { ...prev.scopeByConnector, [profile.connectorId]: profile.scopeId },
    }));
  };

  const handleInspectorSplitterKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.shiftKey ? 64 : 24;
    const delta = event.key === "ArrowLeft" ? step : -step;
    const maxAllowed = Math.min(MAX_INSPECTOR_WIDTH, Math.round(window.innerWidth * 0.62));
    const nextWidth = Math.max(MIN_INSPECTOR_WIDTH, Math.min(maxAllowed, inspectorWidth + delta));
    setPrefs((prev) => ({ ...prev, inspectorWidth: nextWidth }));
  };

  const handleDispatchIssues = async (
    keysToRun: ReadonlyArray<string>,
    picker: HTMLButtonElement | null,
  ) => {
    if (!environmentId || !activeConnector || !effectiveScopeId || keysToRun.length === 0) return;
    const chosenProjectId = envProjects.find((project) => project.id === resolvedProjectId)?.id;
    if (!chosenProjectId) {
      toastManager.add({
        type: "error",
        title: envProjects.length
          ? gt`Link a repository to product ${{ product: effectiveScopeId }} first.`
          : gt`Add a local repository first.`,
      });
      if (envProjects.length) picker?.click();
      return;
    }
    const chosenModel =
      resolvedModelSelection ??
      (diagnosisOnly ? null : matchedScopeProfile?.models.primaryModel) ??
      catalog.firstAvailableSelection ??
      null;

    if (!chosenModel) {
      toastManager.add({
        type: "error",
        title: gt`Select an AI model`,
      });
      return;
    }

    const baseLinkedIds = matchedScopeProfile?.repositories.linkedProjectIds ?? [];
    const mergedLinkedIds = baseLinkedIds.includes(chosenProjectId)
      ? baseLinkedIds
      : [chosenProjectId, ...baseLinkedIds];
    const profileModels = matchedScopeProfile?.models;
    const availableOverride = (selection: ModelSelection | null | undefined) =>
      diagnosisOnly && !catalog.isSelectionAvailable(selection) ? null : (selection ?? null);

    setDispatching(true);
    const res = await analyzeIssuesCmd({
      environmentId,
      input: {
        connectorId: activeConnector.id,
        ...(activeConnector.instanceKey ? { instanceKey: activeConnector.instanceKey } : {}),
        scopeId: effectiveScopeId,
        scopeName: effectiveScopeName,
        issueKeys: [...keysToRun],
        ...(matchedScopeProfile ? { profileId: matchedScopeProfile.id } : {}),
        overrideRepositories: {
          primaryProjectId: chosenProjectId,
          linkedProjectIds: [...mergedLinkedIds],
          moduleMappings: matchedScopeProfile?.repositories.moduleMappings ?? [],
        },
        overrideModels: {
          primaryModel: chosenModel,
          highSeverityModel: availableOverride(profileModels?.highSeverityModel),
          triageModel: profileModels?.triageModel ?? null,
          reviewModel: profileModels?.reviewModel ?? null,
          fallbackModel: availableOverride(profileModels?.fallbackModel),
        },
        overridePolicy: {
          actionMode: resolvedActionMode,
          autoWriteComment: matchedScopeProfile?.policy.autoWriteComment ?? true,
          baseBranch: matchedScopeProfile?.policy.baseBranch ?? null,
          customPromptInstructions: matchedScopeProfile?.policy.customPromptInstructions ?? null,
        },
      },
    });
    setDispatching(false);

    if (res._tag === "Failure") {
      const err = squashAtomCommandFailure(res);
      toastManager.add({
        type: "error",
        title: gt`Failed to start analysis`,
        description: err instanceof Error ? err.message : gt`Dispatch failed.`,
      });
      return;
    }

    setCheckedIssueKeys([]);
    const launched = res.value.tasks[0];
    if (launched) {
      setSelectedTaskId(launched.id);
      setSelectedIssueKey(launched.issueKey);
      setInspectorTab("trace");
      setInspectorOpen(true);
    }
  };

  const handleRunFromTask = async (task: IssueAutomationTask, kind: "retry" | "repair") => {
    if (
      !environmentId ||
      dispatching ||
      (kind === "repair" ? !supportsRepair || !canStartRepair : !supportsRetry)
    )
      return;
    setDispatching(true);
    const result = await analyzeIssuesCmd({
      environmentId,
      input: {
        connectorId: task.connectorId,
        ...(task.execution ? { instanceKey: task.execution.instanceKey } : {}),
        scopeId: task.scopeId,
        scopeName: task.scopeName,
        issueKeys: [task.issueKey],
        ...(task.profileId ? { profileId: task.profileId } : {}),
        ...(kind === "repair" ? { repairFromTaskId: task.id } : { retryTaskId: task.id }),
      },
    });
    setDispatching(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: kind === "repair" ? gt`Failed to start repair` : gt`Failed to start analysis`,
        description: error instanceof Error ? error.message : gt`Dispatch failed.`,
      });
      return;
    }
    const attempt = result.value.tasks[0];
    if (attempt) selectRun(attempt);
  };

  const handleConfirmRepair = async (task: IssueAutomationTask) => {
    if (!environmentId || dispatching || !canConfirmRepair) return;
    setDispatching(true);
    const result = await confirmRepairCmd({
      environmentId,
      input: {
        taskId: task.id,
        intent: issueAutomationRepairIntent(task.workspaceSync),
        ...(task.workspaceSync
          ? {
              workspaceBranch: task.workspaceSync.branch,
              repairCommit: task.workspaceSync.repair,
              targetHead: issueAutomationRepairTargetHead(task.workspaceSync),
            }
          : {}),
      },
    });
    setDispatching(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not confirm repair`,
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
  };

  const handleCancelTask = async (taskId: IssueAutomationTask["id"]) => {
    if (!environmentId) return;
    const result = await cancelTaskCmd({ environmentId, input: { taskId } });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not cancel diagnosis`,
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
  };

  const handleManualWriteBack = async (action: ManualWriteBackPayload): Promise<boolean> => {
    if (!environmentId || !detailConnectorId || writingBack) return false;
    setWritingBack(true);
    const res = await writeBackCmd({
      environmentId,
      input: {
        connectorId: detailConnectorId,
        ...(!inspectingRun && activeConnector?.instanceKey
          ? { instanceKey: activeConnector.instanceKey }
          : {}),
        action: inspectingRun && activeTask ? { ...action, taskId: activeTask.id } : action,
      },
    });
    setWritingBack(false);
    if (res._tag === "Failure") {
      const err = squashAtomCommandFailure(res);
      toastManager.add({
        type: "error",
        title: gt`ZenTao write-back failed`,
        description: err instanceof Error ? err.message : gt`The platform rejected the write.`,
      });
      return false;
    }
    remoteDetailQuery.refresh();
    remoteIssuesQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Synced to ZenTao`,
    });
    return true;
  };

  const browseFilterLabel = (filter: IssueAutomationBrowseFilter): string => {
    switch (filter) {
      case "unresolved":
        return gt`Unresolved`;
      case "unclosed":
        return gt`Unclosed`;
      case "assigntome":
        return gt`Assigned to me`;
      case "openedbyme":
        return gt`Opened by me`;
      case "all":
        return gt`All issues`;
    }
  };

  const groupCounts = {
    all: 0,
    cancelled: 0,
    active: 0,
    paused: 0,
    needs_human: 0,
    completed: 0,
    failed: 0,
  };
  const pagedHistory = serverHistory || (fromAnalytics && firstPass.data?.history !== undefined);
  if (serverHistory) {
    const counts = needsFilteredCounts
      ? filteredCounts.data?.stageCounts
      : firstPass.data?.stageCounts;
    for (const { stage, count } of counts ?? []) {
      groupCounts.all += count;
      groupCounts[isStageActive(stage) ? "active" : stage] += count;
    }
  } else if (pagedHistory && analyticsSummary)
    Object.assign(groupCounts, {
      all: analyticsSummary.totalRunsCount,
      completed: analyticsSummary.completedCount,
      active: analyticsSummary.activeCount,
      cancelled: analyticsSummary.cancelledCount,
      paused: analyticsSummary.pausedCount,
      needs_human: analyticsSummary.needsHumanCount,
      failed: analyticsSummary.failedCount,
    });

  const query = runQuery.trim().toLowerCase();
  const visibleProjects = selectedProject
    ? [selectedProject]
    : [...runProjects.values()].toSorted(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name),
      );
  const sections = visibleProjects
    .map((project) => ({
      ...project,
      groups: project.groups.flatMap(({ key, attempts }) => {
        const matching = attempts.filter((task) => {
          const filter = isStageActive(task.stage) ? "active" : task.stage;
          if (!pagedHistory) {
            groupCounts.all += 1;
            groupCounts[filter] += 1;
          }
          return (
            (runFilter === "all" || runFilter === filter) &&
            (serverHistory ||
              !query ||
              [task.displayKey, task.issueTitle, task.assignedModelLabel].some((value) =>
                value.toLowerCase().includes(query),
              ))
          );
        });
        return matching[0] ? [{ key, latest: matching[0], attempts: matching }] : [];
      }),
    }))
    .filter((project) => project.groups.length > 0);

  const checkedKeys = new Set(checkedIssueKeys);
  const visibleCheckedCount = issues.filter((issue) => checkedKeys.has(issue.key)).length;
  const allVisibleChecked = issues.length > 0 && visibleCheckedCount === issues.length;

  const inspectorBody =
    environmentId !== null ? (
      <IssueAutomationInspectorContent
        environmentId={environmentId}
        connector={activeConnector}
        issueSummary={inspectingRun ? null : selectedIssueSummary}
        issueDetail={selectedDetail}
        detailLoading={remoteDetailQuery.isPending}
        detailError={remoteDetailQuery.error}
        onRefreshDetail={remoteDetailQuery.refresh}
        activeTask={activeTask}
        inspectorTab={inspectorTab}
        onInspectorTabChange={(tab) => {
          if (tab === "trace" && activeTask) setSelectedTaskId(activeTask.id);
          if (
            tab === "detail" &&
            activeTask &&
            (activeTask.connectorId !== activeConnector?.id ||
              activeTask.scopeId !== effectiveScopeId)
          ) {
            setScanSelection(null);
            setPage(1);
            setPrefs((prev) => ({
              ...prev,
              selectedConnectorId: activeTask.connectorId,
              scopeByConnector: {
                ...prev.scopeByConnector,
                [activeTask.connectorId]: activeTask.scopeId,
              },
            }));
          }
          setInspectorTab(tab);
        }}
        projects={envProjects}
        matchedProfile={matchedScopeProfile}
        adhocProjectId={resolvedProjectId}
        onAdhocProjectIdChange={handleSelectProject}
        adhocModelSelection={resolvedModelSelection}
        onAdhocModelSelectionChange={handleSelectModel}
        adhocMode={resolvedActionMode}
        onAdhocModeChange={handleSelectActionMode}
        dispatching={dispatching}
        onDispatchIssue={(key, picker) => void handleDispatchIssues([key], picker)}
        onStartRepair={
          supportsRepair &&
          canStartRepair &&
          repairSource?.actionMode === "diagnose_only" &&
          repairSource.stage === "completed" &&
          repairSource.diagnosisReport &&
          repairSource.targetProjectId
            ? () => void handleRunFromTask(repairSource, "repair")
            : undefined
        }
        onConfirmRepair={canConfirmRepair ? handleConfirmRepair : undefined}
        canWriteBack={canWriteBack}
        resolveAfterCommit={capabilities?.issueAutomationResolveAfterCommit === true}
        writingBack={writingBack}
        onManualWriteBack={handleManualWriteBack}
        onCancelTask={(taskId) => void handleCancelTask(taskId)}
        onOpenThread={openThread}
        onEditConnector={
          activeConnector
            ? () => {
                setEditingConnector(activeConnector);
                setConnectorModalOpen(true);
              }
            : undefined
        }
        onClose={() => setInspectorOpen(false)}
      />
    ) : null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="relative flex min-h-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <WorkspacePageHeader
            data-chat-header
            electron={isElectron}
            reserveNativeControls={!desktopInspectorVisible}
            className="relative bg-background"
          >
            <WorkspacePageTitle ariaLabel={pageTitle}>{pageTitle}</WorkspacePageTitle>
            <div className="min-w-0 flex-1" />

            <div
              className="flex items-center gap-2 [-webkit-app-region:no-drag]"
              data-workspace-titlebar-controls
            >
              {activeConnector?.status === "disconnected" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canConfigureConnector}
                  onClick={() => {
                    setEditingConnector(activeConnector);
                    setConnectorModalOpen(true);
                  }}
                >
                  <Plug2Icon className="size-3.5" />
                  <T>Authorize MCP</T>
                </Button>
              ) : activeConnector ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={gt`Edit connection settings`}
                        onClick={() => {
                          setEditingConnector(activeConnector);
                          setConnectorModalOpen(true);
                        }}
                      />
                    }
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        activeConnectorHealthy ? "bg-success" : "bg-warning",
                      )}
                    />
                    <span className="max-w-24 truncate sm:max-w-40">{activeConnector.name}</span>
                    <PencilIcon className="size-3 shrink-0 opacity-70" />
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">{gt`Edit connection settings`}</TooltipPopup>
                </Tooltip>
              ) : null}

              {activeTab === "issues" || activeTab === "runs" ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant={inspectorActive ? "secondary" : "ghost"}
                        disabled={!hasSelection}
                        aria-label={gt`Toggle detail inspector`}
                        onClick={() => setInspectorOpen((open) => !open)}
                      />
                    }
                  >
                    <PanelRightIcon className="size-4" />
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">
                    {hasSelection ? gt`Toggle detail panel` : gt`Select an issue or run first`}
                  </TooltipPopup>
                </Tooltip>
              ) : null}
            </div>
          </WorkspacePageHeader>

          {snapshot.connectors.length > 0 ? (
            <div className="shrink-0 border-b border-border/60 bg-background px-5 py-2 sm:px-7">
              <ToggleGroup
                variant="segmented"
                size="segmented"
                className="max-w-full flex-wrap"
                aria-label={pageTitle}
                value={[activeTab]}
                onValueChange={(next) => {
                  const picked = next[0] as WorkbenchTab | undefined;
                  if (picked) setActiveTab(picked);
                }}
              >
                <Toggle value="issues">
                  <CircleDotIcon className="size-3.5" />
                  <T>Issue list</T>
                </Toggle>
                <Toggle value="runs">
                  {snapshot.activeRunCount > 0 ? (
                    <Spinner size="xs" />
                  ) : (
                    <WorkflowIcon className="size-3.5" />
                  )}
                  <T>Runs</T> (
                  {serverHistory && firstPass.data?.stageCounts
                    ? firstPass.data.stageCounts.reduce((total, row) => total + row.count, 0)
                    : fromAnalytics && analyticsSummary
                      ? analyticsSummary.totalRunsCount
                      : snapshot.tasks.length}
                  )
                </Toggle>
                <Toggle value="analytics">
                  <BarChart3Icon className="size-3.5" />
                  <T>Analytics</T>
                </Toggle>
                <Toggle value="rules">
                  <Settings2Icon className="size-3.5" />
                  <T>Automation</T>
                </Toggle>
              </ToggleGroup>
            </div>
          ) : null}

          {snapshot.connectors.length === 0 ? (
            <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 py-12">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <BotIcon />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Connect ZenTao</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Browse issues and run diagnoses from this workspace.</T>
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    disabled={!canConfigureConnector}
                    onClick={() => {
                      setEditingConnector(null);
                      setConnectorModalOpen(true);
                    }}
                  >
                    <Plug2Icon className="size-4" />
                    <T>Add connection</T>
                  </Button>
                </EmptyContent>
              </Empty>
            </div>
          ) : activeTab === "issues" ? (
            <div
              key="issues"
              className={cn("flex min-h-0 flex-1 flex-col", WORKSPACE_TAB_PANEL_CLASS)}
            >
              <div className="shrink-0 space-y-2 border-b border-border/50 px-4 py-2.5 sm:px-6">
                <div className="flex flex-wrap items-center gap-2">
                  {scannedProfile ? (
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="min-w-0 wrap-anywhere text-sm">{scannedProfile.name}</span>
                      <Button size="xs" variant="ghost" onClick={clearScan}>
                        <XIcon className="size-3" />
                        <T>Clear rule filter</T>
                      </Button>
                    </div>
                  ) : (
                    <div className="min-w-32 max-w-64 flex-1">
                      <PullRequestSearchInput
                        value={keyword}
                        busy={loadingIssues && keyword.trim().length > 0}
                        label={gt`Search issues`}
                        placeholder={gt`Search bug ID, title, or module…`}
                        onChange={handleIssueSearch}
                        onSubmit={handleIssueSearch}
                      />
                    </div>
                  )}

                  {snapshot.connectors.length > 1 ? (
                    <Menu>
                      <MenuTrigger
                        aria-label={gt`Select platform connection`}
                        render={<Button variant="outline" />}
                      >
                        <Plug2Icon className="size-3.5" />
                        <span className="max-w-36 truncate">{activeConnector?.name}</span>
                        <ChevronDownIcon className="size-3.5 opacity-70" />
                      </MenuTrigger>
                      <MenuPopup align="start">
                        <div
                          className="overflow-y-auto overscroll-contain"
                          style={SELECTOR_SCROLL_LIST_STYLE}
                        >
                          <MenuRadioGroup
                            value={activeConnector?.id ?? ""}
                            onValueChange={(next) => {
                              if (next) handleSelectConnector(next);
                            }}
                          >
                            {snapshot.connectors.map((c) => (
                              <MenuRadioItem key={c.id} value={c.id}>
                                <span className="flex items-center gap-2">
                                  <span className="truncate">{c.name}</span>
                                  <MenuRadioItemIndicator />
                                </span>
                              </MenuRadioItem>
                            ))}
                          </MenuRadioGroup>
                        </div>
                      </MenuPopup>
                    </Menu>
                  ) : null}

                  <SearchableScopeMenu
                    scopes={sortedConnectorScopes}
                    value={effectiveScopeId}
                    onChange={handleSelectScope}
                    ariaLabel={gt`Select ZenTao product`}
                    className="max-w-60"
                  />

                  {scannedProfile === null && (
                    <Menu>
                      <MenuTrigger
                        disabled={Boolean(issueKey)}
                        aria-label={gt`Filter issues`}
                        render={<Button variant="outline" />}
                      >
                        {browseType === "assigntome" || browseType === "openedbyme" ? (
                          <UserRoundIcon className="size-3.5 text-muted-foreground" />
                        ) : browseType === "all" ? (
                          <LayersIcon className="size-3.5 text-muted-foreground" />
                        ) : (
                          <CircleDotIcon className="size-3.5 text-muted-foreground" />
                        )}
                        <span>{browseFilterLabel(browseType)}</span>
                        <ChevronDownIcon className="size-3.5 opacity-70" />
                      </MenuTrigger>
                      <MenuPopup align="start">
                        <MenuRadioGroup
                          value={browseType}
                          onValueChange={(next) => {
                            if (next) handleSelectBrowseType(next as IssueAutomationBrowseFilter);
                          }}
                        >
                          {(
                            ["unresolved", "unclosed", "assigntome", "openedbyme", "all"] as const
                          ).map((opt) => (
                            <MenuRadioItem key={opt} value={opt} closeOnClick>
                              <span className="flex items-center gap-2">
                                <span className="flex-1">{browseFilterLabel(opt)}</span>
                                <MenuRadioItemIndicator />
                              </span>
                            </MenuRadioItem>
                          ))}
                        </MenuRadioGroup>
                      </MenuPopup>
                    </Menu>
                  )}

                  <SearchableProjectMenu
                    triggerRef={listRepositoryPicker}
                    placeholder={gt`No linked repository`}
                    projects={envProjects}
                    value={resolvedProjectId}
                    onChange={handleSelectProject}
                    ariaLabel={gt`Default target repository`}
                    size="default"
                    triggerVariant="outline"
                    leadingIcon={
                      <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    }
                    className={cn(
                      "min-w-0",
                      !resolvedProjectId
                        ? "max-w-full"
                        : desktopInspectorVisible
                          ? "hidden w-36 xl:inline-flex"
                          : "hidden w-44 lg:inline-flex",
                    )}
                  />

                  {environmentId && catalog.pickableEntries.length > 0 ? (
                    <OfficialModelPicker
                      diagnosisOnly={diagnosisOnly}
                      environmentId={environmentId}
                      value={resolvedModelSelection}
                      onChange={(next) => {
                        if (next) handleSelectModel(next);
                      }}
                      ariaLabel={gt`Default AI model`}
                      size="sm"
                      popupSide="bottom"
                      popupAlign="end"
                      triggerClassName={cn(
                        "h-8 min-w-0 text-left",
                        desktopInspectorVisible
                          ? "hidden w-36 2xl:inline-flex"
                          : "hidden w-40 xl:inline-flex",
                      )}
                    />
                  ) : null}

                  <Button
                    size="icon"
                    variant="outline"
                    aria-label={gt`Refresh issues`}
                    disabled={remoteIssuesQuery.isPending}
                    onClick={remoteIssuesQuery.refresh}
                  >
                    <RefreshIcon size="md" refreshing={remoteIssuesQuery.isPending} />
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                  <div className="flex items-center gap-2.5">
                    <Checkbox
                      checked={allVisibleChecked}
                      indeterminate={visibleCheckedCount > 0 && !allVisibleChecked}
                      disabled={issues.length === 0}
                      aria-label={gt`Select all issues on this page`}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          setCheckedIssueKeys(issues.map((i) => i.key));
                        } else {
                          setCheckedIssueKeys([]);
                        }
                      }}
                    />
                    <span className="tabular-nums">
                      {scannedProfile ? (
                        <>
                          {gt`Matches on this page`} {issues.length}
                        </>
                      ) : issuePage && "total" in issuePage ? (
                        <>
                          <T>Total</T> {issuePage.total}
                        </>
                      ) : null}
                    </span>
                    {activeConnector && activeConnector.status !== "disconnected" ? (
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => {
                          setEditingProfile(matchedScopeProfile);
                          setProfileModalOpen(true);
                        }}
                      >
                        <Settings2Icon className="size-3.5" />
                        {matchedScopeProfile?.enabled ? (
                          <T>Unattended polling active</T>
                        ) : matchedScopeProfile ? (
                          <T>Rule paused</T>
                        ) : (
                          <T>Unattended rule</T>
                        )}
                      </Button>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Previous page`}
                      disabled={page <= 1 || remoteIssuesQuery.isPending}
                      onClick={() => changeIssuePage(page - 1)}
                    >
                      <ChevronLeftIcon className="size-3.5" />
                    </Button>
                    <span className="px-1.5 font-mono tabular-nums">
                      <T>Page</T> {page}
                    </span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Next page`}
                      disabled={!hasNextIssuesPage || remoteIssuesQuery.isPending}
                      onClick={() => changeIssuePage(page + 1)}
                    >
                      <ChevronRightIcon className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </div>

              <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-2 sm:px-6">
                {loadingIssues && issues.length === 0 ? (
                  <PullRequestListGhost rows={6} />
                ) : remoteIssuesQuery.error !== null && issues.length === 0 ? (
                  <div className="pt-3">
                    <Alert variant="error">
                      <AlertTitle>{gt`Could not load issues from ZenTao`}</AlertTitle>
                      <AlertDescription>{remoteIssuesQuery.error}</AlertDescription>
                      {activeConnector ? (
                        <AlertAction>
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              setEditingConnector(activeConnector);
                              setConnectorModalOpen(true);
                            }}
                          >
                            <PencilIcon className="size-3.5" />
                            <T>Edit connection</T>
                          </Button>
                        </AlertAction>
                      ) : null}
                    </Alert>
                  </div>
                ) : issues.length === 0 ? (
                  <Empty size="compact" className="my-12">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <CircleDotIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        <T>No matching issues</T>
                      </EmptyTitle>
                      <EmptyDescription>
                        {scannedProfile ? (
                          <T>
                            Check the rule filters or clear the rule filter to see other issues.
                          </T>
                        ) : (
                          <T>Try switching the product or status filter above.</T>
                        )}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {issues.map((issue) => {
                      const checked = checkedKeys.has(issue.key);
                      const selected = inspectorActive && selectedIssueKey === issue.key;
                      return (
                        <div
                          key={issue.key}
                          className={cn(
                            "group/issue-row flex items-center gap-2.5 rounded-lg border border-transparent px-3 py-1.5 transition-all duration-150",
                            selected || checked
                              ? "border-border/60 bg-accent text-accent-foreground shadow-xs"
                              : "hover:border-border/40 hover:bg-accent/50",
                          )}
                        >
                          <Checkbox
                            checked={checked}
                            aria-label={gt`Select ${{ issue: issue.displayKey }}`}
                            onCheckedChange={(next) =>
                              setCheckedIssueKeys((prev) =>
                                next ? [...prev, issue.key] : prev.filter((k) => k !== issue.key),
                              )
                            }
                          />

                          <button
                            type="button"
                            aria-current={selected ? "true" : undefined}
                            onClick={() => selectIssue(issue.key)}
                            className={cn(PULL_REQUEST_ROW_CLASS, "min-w-0 flex-1 py-1.5")}
                          >
                            <RemoteIssueStatusGlyph
                              status={issue.status}
                              statusLabel={issue.statusLabel}
                            />
                            <PullRequestRowLines
                              number={
                                <span className={PULL_REQUEST_ROW_NUMBER_CLASS}>
                                  {formatIssueNumber(issue.displayKey, issue.key)}
                                </span>
                              }
                              title={cleanIssueText(issue.title)}
                              signals={
                                <>
                                  <SeverityIndicator severity={issue.severity} />
                                  {issue.latestStage ? (
                                    <StageBadge stage={issue.latestStage} />
                                  ) : null}
                                </>
                              }
                              meta={
                                <PullRequestMetaLine className="min-w-0 truncate">
                                  <span>{issue.statusLabel}</span>
                                  {issue.moduleName ? (
                                    <span className="truncate">
                                      {cleanIssueText(issue.moduleName)}
                                    </span>
                                  ) : null}
                                  {issue.assignee ? (
                                    <span className="truncate">{issue.assignee}</span>
                                  ) : null}
                                  <span className="font-mono tabular-nums">{issue.updatedAt}</span>
                                </PullRequestMetaLine>
                              }
                            />
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {issue.latestTaskId ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => {
                                  setSelectedIssueKey(issue.key);
                                  setSelectedTaskId(issue.latestTaskId);
                                  setInspectorTab("trace");
                                  setInspectorOpen(true);
                                }}
                              >
                                <T>Trace</T>
                              </Button>
                            ) : null}
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={dispatching}
                              onClick={() =>
                                void handleDispatchIssues([issue.key], listRepositoryPicker.current)
                              }
                            >
                              <PlayIcon className="size-3" />
                              <T>Diagnose</T>
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              {checkedIssueKeys.length > 0 ? (
                <div className="sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-3 shrink-0 border-t border-border/80 bg-background/95 backdrop-blur-md px-4 py-2.5 sm:px-6 shadow-md transition-all">
                  <div className="flex items-center gap-2">
                    <span
                      role="status"
                      className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary tabular-nums"
                    >
                      {gt`${{ count: checkedIssueKeys.length }} selected`}
                    </span>
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      aria-label={gt`Clear selection`}
                      onClick={() => setCheckedIssueKeys([])}
                    >
                      <XIcon className="size-3" />
                      <T>Clear selection</T>
                    </Button>
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <SearchableProjectMenu
                      projects={envProjects}
                      value={resolvedProjectId}
                      onChange={handleSelectProject}
                      triggerRef={batchRepositoryPicker}
                      placeholder={gt`No linked repository`}
                      ariaLabel={gt`Batch target repository`}
                      size="compact"
                      className="w-36 min-w-0"
                    />

                    {environmentId ? (
                      <OfficialModelPicker
                        diagnosisOnly={diagnosisOnly}
                        environmentId={environmentId}
                        value={resolvedModelSelection}
                        onChange={(next) => {
                          if (next) handleSelectModel(next);
                        }}
                        ariaLabel={gt`Batch AI model`}
                        size="xs"
                        popupSide="top"
                        triggerClassName="w-40 min-w-0"
                      />
                    ) : null}

                    <Select
                      value={resolvedActionMode}
                      onValueChange={(next) => {
                        if (next) handleSelectActionMode(next as IssueAutomationActionMode);
                      }}
                    >
                      <SelectTrigger
                        size="compact"
                        className="w-40 min-w-0"
                        aria-label={gt`Batch execution mode`}
                      >
                        <SelectValue>{actionModeLabel(resolvedActionMode)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="fix_worktree_review">
                          {actionModeLabel("fix_worktree_review")}
                        </SelectItem>
                        <SelectItem value="diagnose_only">
                          {actionModeLabel("diagnose_only")}
                        </SelectItem>
                        <SelectItem value="auto_resolve">
                          {actionModeLabel("auto_resolve")}
                        </SelectItem>
                      </SelectPopup>
                    </Select>

                    <Button
                      size="xs"
                      disabled={dispatching}
                      onClick={() =>
                        void handleDispatchIssues(checkedIssueKeys, batchRepositoryPicker.current)
                      }
                    >
                      {dispatching ? <Spinner size="xs" /> : <PlayIcon className="size-3" />}
                      <T>Run batch</T>
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : activeTab === "runs" ? (
            <div
              key="runs"
              className={cn("flex min-h-0 flex-1 flex-col", WORKSPACE_TAB_PANEL_CLASS)}
            >
              <div className="shrink-0 border-b border-border/50 px-4 py-2.5 sm:px-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <ToggleGroup
                    variant="segmented"
                    size="segmented"
                    className="max-w-full flex-wrap"
                    value={[runFilter]}
                    onValueChange={(next) => {
                      const picked = next[0] as RunStatusFilter | undefined;
                      if (picked) handleSelectRunFilter(picked);
                    }}
                  >
                    <Toggle value="all">
                      <span className="inline-flex items-center gap-1.5">
                        <LayersIcon />
                        <T>All</T>
                        <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                          {groupCounts.all}
                        </span>
                      </span>
                    </Toggle>
                    <Toggle value="active">
                      <span className="inline-flex items-center gap-1.5">
                        <ActivityIcon />
                        <T>Running</T>
                        {groupCounts.active > 0 ? (
                          <span className="font-mono text-2xs text-info tabular-nums">
                            {groupCounts.active}
                          </span>
                        ) : null}
                      </span>
                    </Toggle>
                    {groupCounts.paused > 0 || runFilter === "paused" ? (
                      <Toggle value="paused">
                        <span className="inline-flex items-center gap-1.5">
                          <PauseIcon />
                          <T context="run status">Paused</T>
                          <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                            {groupCounts.paused}
                          </span>
                        </span>
                      </Toggle>
                    ) : null}
                    <Toggle value="needs_human">
                      <span className="inline-flex items-center gap-1.5">
                        <CircleAlertIcon />
                        <T>Needs review</T>
                        {groupCounts.needs_human > 0 ? (
                          <span className="font-mono text-2xs text-warning tabular-nums">
                            {groupCounts.needs_human}
                          </span>
                        ) : null}
                      </span>
                    </Toggle>
                    <Toggle value="completed">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2Icon />
                        <T>Completed</T>
                        <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                          {groupCounts.completed}
                        </span>
                      </span>
                    </Toggle>
                    {groupCounts.cancelled > 0 || runFilter === "cancelled" ? (
                      <Toggle value="cancelled">
                        <T>Stopped</T> {groupCounts.cancelled}
                      </Toggle>
                    ) : null}
                    <Toggle value="failed">
                      <span className="inline-flex items-center gap-1.5">
                        <XCircleIcon />
                        <T>Failed</T>
                        {groupCounts.failed > 0 ? (
                          <span className="font-mono text-2xs text-destructive tabular-nums">
                            {groupCounts.failed}
                          </span>
                        ) : null}
                      </span>
                    </Toggle>
                  </ToggleGroup>

                  <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                    {pagedHistory &&
                      (historyPage > 0 ||
                        groupCounts[runFilter] > ISSUE_AUTOMATION_HISTORY_PAGE_SIZE) && (
                        <>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Previous page`}
                            disabled={historyPage === 0}
                            onClick={() => setHistoryPage(historyPage - 1)}
                          >
                            <ChevronLeftIcon />
                          </Button>
                          <span>
                            <T>Page</T> {historyPage + 1}
                          </span>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Next page`}
                            disabled={
                              (historyPage + 1) * ISSUE_AUTOMATION_HISTORY_PAGE_SIZE >=
                              groupCounts[runFilter]
                            }
                            onClick={() => setHistoryPage(historyPage + 1)}
                          >
                            <ChevronRightIcon />
                          </Button>
                        </>
                      )}
                    {fromAnalytics && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setFromAnalytics(false);
                          setHistoryPage(0);
                        }}
                      >
                        <T>Clear analytics scope</T>
                      </Button>
                    )}
                    <Select
                      value={selectedRunProject}
                      onValueChange={(next) => {
                        if (next) {
                          setRunProject(runProjects.get(next)?.filter);
                          setHistoryPage(0);
                          setInspectorOpen(false);
                        }
                      }}
                    >
                      <SelectTrigger size="sm" className="max-w-48" aria-label={gt`Project scope`}>
                        <SelectValue>{selectedProject?.name ?? gt`All projects`}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="all">{gt`All projects`}</SelectItem>
                        {[...runProjects.values()]
                          .toSorted((a, b) => a.name.localeCompare(b.name))
                          .map(({ key, name }) => (
                            <SelectItem key={key} value={key}>
                              {name}
                            </SelectItem>
                          ))}
                      </SelectPopup>
                    </Select>
                    <div className="min-w-48 flex-1 sm:max-w-sm">
                      <PullRequestSearchInput
                        value={runQuery}
                        label={gt`Search automation runs`}
                        placeholder={gt`Filter runs by bug, title, or model…`}
                        onChange={handleRunSearch}
                        onSubmit={handleRunSearch}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Independent Scrollable Run Rows */}
              <div className="@container/runs topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-16 sm:px-7">
                {serverHistory && history.isPending && !history.data ? (
                  <Spinner className="mx-auto my-12" />
                ) : serverHistory && (history.error || filteredCounts.error || firstPass.error) ? (
                  <Alert variant="error">
                    <AlertDescription>
                      {history.error ?? filteredCounts.error ?? firstPass.error}
                    </AlertDescription>
                  </Alert>
                ) : sections.length === 0 ? (
                  <Empty size="compact" className="my-12">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <BotIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        {taskGroups.length || runQuery.trim() || runProject ? (
                          gt`No results found.`
                        ) : (
                          <T>No automation runs</T>
                        )}
                      </EmptyTitle>
                      {taskGroups.length === 0 && !runQuery.trim() && !runProject && (
                        <EmptyDescription>
                          <T>
                            Select any issue in the Issues view to start diagnosis, or enable an
                            unattended polling rule.
                          </T>
                        </EmptyDescription>
                      )}
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <div className="flex flex-col gap-2">
                    {sections.map((section) => (
                      <Collapsible key={section.key} defaultOpen>
                        <h2>
                          <CollapsibleTrigger className="flex w-full items-center gap-2 border-b border-border/50 px-1 py-2 text-left text-sm font-medium hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-panel-open:[&_svg]:rotate-90">
                            <ChevronRightIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                            <span className="truncate">{section.name}</span>
                            <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
                              {gt`${plural({ count: section.groups.length }, { one: part`${{ count: section.groups.length }} item`, other: part`${{ count: section.groups.length }} items` })}`}
                            </span>
                          </CollapsibleTrigger>
                        </h2>
                        <CollapsiblePanel animate={false}>
                          <div className="flex flex-col gap-0.5">
                            {section.groups.map(({ key, latest: task, attempts }) => {
                              const selected = inspectorActive && activeTask?.id === task.id;
                              const repoTitle =
                                envProjects.find((p) => p.id === task.targetProjectId)?.title ??
                                null;
                              const hasHistory = attempts.length > 1;
                              const canCancel = isTaskCancellable(task);
                              return (
                                <Collapsible key={key}>
                                  <div
                                    className={cn(
                                      "flex flex-col items-stretch gap-1 rounded-md px-3 py-1 transition-colors @min-[52rem]/runs:flex-row @min-[52rem]/runs:items-center @min-[52rem]/runs:gap-2",
                                      selected
                                        ? "bg-accent text-accent-foreground"
                                        : "hover:bg-accent/60",
                                    )}
                                  >
                                    <button
                                      type="button"
                                      aria-current={selected ? "true" : undefined}
                                      onClick={() => selectRun(task)}
                                      className={cn(PULL_REQUEST_ROW_CLASS, "min-w-0 flex-1 py-2")}
                                    >
                                      <TaskStageGlyph stage={task.stage} />
                                      <PullRequestRowLines
                                        number={
                                          <span className={PULL_REQUEST_ROW_NUMBER_CLASS}>
                                            {formatIssueNumber(task.displayKey, task.issueKey)}
                                          </span>
                                        }
                                        title={cleanIssueText(task.issueTitle)}
                                        signals={<SeverityIndicator severity={task.severity} />}
                                        metaClassName="flex-wrap gap-y-1"
                                        meta={
                                          <>
                                            <StageBadge stage={task.stage} task={task} />
                                            <WorkspaceSyncBadge task={task} />
                                            {task.commentSyncedAt || task.stateSyncedAt ? (
                                              <Badge variant="outline" size="sm">
                                                <T>Synced to ZenTao</T>
                                              </Badge>
                                            ) : null}
                                            <PullRequestMetaLine className="min-w-0 max-w-full truncate">
                                              {repoTitle ? (
                                                <span className="inline-flex shrink-0 items-center gap-1">
                                                  <FolderGit2Icon className="size-3" />
                                                  {repoTitle}
                                                </span>
                                              ) : null}
                                              <span className="truncate font-mono">
                                                {task.assignedModelLabel}
                                              </span>
                                              {task.worktreeBranch ? (
                                                <span className="inline-flex shrink-0 items-center gap-1 font-mono">
                                                  <GitBranchIcon className="size-3" />
                                                  {task.worktreeBranch}
                                                </span>
                                              ) : null}
                                            </PullRequestMetaLine>
                                          </>
                                        }
                                      />
                                    </button>

                                    <div className="flex min-w-0 flex-wrap items-center gap-2 @min-[52rem]/runs:max-w-[55%] @min-[52rem]/runs:justify-end @min-[52rem]/runs:gap-3">
                                      {hasHistory ? (
                                        <CollapsibleTrigger
                                          render={<Button variant="ghost-muted" size="xs" />}
                                        >
                                          <ChevronDownIcon className="size-3.5" />
                                          {gt`Execution history · ${{ count: attempts.length }} runs`}
                                        </CollapsibleTrigger>
                                      ) : null}
                                      <div className="flex items-center @min-[52rem]/runs:min-w-16 @min-[52rem]/runs:justify-end">
                                        <TaskDurationBadge
                                          task={task}
                                          environmentId={environmentId}
                                        />
                                      </div>
                                      <span className="shrink-0 whitespace-nowrap text-right text-xs text-muted-foreground tabular-nums @min-[52rem]/runs:w-16">
                                        <RelativeTime timestamp={task.updatedAt} />
                                      </span>
                                      <div className="ms-auto flex shrink-0 items-center justify-end @min-[52rem]/runs:min-w-22">
                                        {task.repairOfTaskId !== undefined ? (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            onClick={() => selectRun(task)}
                                          >
                                            {task.stage === "needs_human" ? (
                                              <T>Review repair</T>
                                            ) : isStageActive(task.stage) ? (
                                              <T>View progress</T>
                                            ) : (
                                              <T>View repair</T>
                                            )}
                                          </Button>
                                        ) : canCancel && environmentId ? (
                                          <Button
                                            size="xs"
                                            variant="ghost-destructive"
                                            className="shrink-0"
                                            onClick={() => void handleCancelTask(task.id)}
                                          >
                                            <XIcon className="size-3.5" />
                                            {task.stage === "cancelling" ? (
                                              <T>Retry cancellation</T>
                                            ) : (
                                              <T>Cancel</T>
                                            )}
                                          </Button>
                                        ) : supportsRetry &&
                                          task.stage === "cancelled" &&
                                          task.actionMode === "diagnose_only" ? (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            className="shrink-0"
                                            disabled={dispatching}
                                            onClick={() => void handleRunFromTask(task, "retry")}
                                          >
                                            <PlayIcon className="size-3.5" />
                                            <T>Run diagnosis again</T>
                                          </Button>
                                        ) : task.stage === "completed" &&
                                          task.actionMode === "diagnose_only" &&
                                          task.diagnosisReport ? (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            onClick={() => selectRun(task)}
                                          >
                                            <T>View diagnosis</T>
                                          </Button>
                                        ) : task.primaryThreadId ? (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            className="shrink-0"
                                            onClick={() => openThread(task.primaryThreadId!)}
                                          >
                                            <MessageSquareIcon className="size-3.5" />
                                            <T>Open Thread</T>
                                          </Button>
                                        ) : null}
                                      </div>
                                    </div>
                                  </div>
                                  {hasHistory ? (
                                    <CollapsiblePanel animate={false}>
                                      <div className="my-1 ms-5 flex flex-col gap-1 border-s border-border/60 ps-3">
                                        {attempts.map((attempt, index) => (
                                          <div
                                            key={attempt.id}
                                            className="flex flex-wrap items-center gap-2 py-1 pe-3 text-xs"
                                          >
                                            <span className="text-muted-foreground">
                                              {gt`Run ${{ number: attempts.length - index }}`}
                                            </span>
                                            <StageBadge stage={attempt.stage} task={attempt} />
                                            <WorkspaceSyncBadge task={attempt} />
                                            <RelativeTime timestamp={attempt.createdAt} />
                                            <Button
                                              size="xs"
                                              variant="ghost-muted"
                                              onClick={() => selectRun(attempt)}
                                            >
                                              {attempt.diagnosisReport !== null ? (
                                                <T>View result</T>
                                              ) : (
                                                <T>View logs</T>
                                              )}
                                            </Button>
                                          </div>
                                        ))}
                                      </div>
                                    </CollapsiblePanel>
                                  ) : null}
                                </Collapsible>
                              );
                            })}
                          </div>
                        </CollapsiblePanel>
                      </Collapsible>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : activeTab === "analytics" ? (
            <div
              key="analytics"
              className={cn("flex min-h-0 flex-1 flex-col", WORKSPACE_TAB_PANEL_CLASS)}
            >
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 px-4 py-2.5 sm:px-6">
                <div className="flex flex-wrap items-center gap-2">
                  <ToggleGroup
                    variant="segmented"
                    size="segmented"
                    value={[analyticsScopeMode]}
                    onValueChange={(next) => {
                      const picked = next[0] as AnalyticsScopeMode | undefined;
                      if (picked) handleSelectAnalyticsScopeMode(picked);
                    }}
                  >
                    <Toggle value="all">
                      <LayersIcon />
                      <T>All products</T>
                    </Toggle>
                    <Toggle value="current">
                      <FolderGit2Icon />
                      <T>Current product</T>
                    </Toggle>
                  </ToggleGroup>

                  {analyticsScopeMode === "current" ? (
                    <SearchableScopeMenu
                      scopes={sortedConnectorScopes}
                      value={effectiveScopeId}
                      onChange={handleSelectScope}
                      ariaLabel={gt`Switch product for analytics`}
                      className="max-w-56"
                    />
                  ) : null}
                </div>

                <ToggleGroup
                  variant="segmented"
                  size="segmented"
                  value={[analyticsRange]}
                  onValueChange={(next) => {
                    const picked = next[0] as AnalyticsTimeRange | undefined;
                    if (picked) handleSelectAnalyticsRange(picked);
                  }}
                >
                  <Toggle value="today">
                    <T>Today</T>
                  </Toggle>
                  <Toggle value="7d">
                    <T>Last 7 days</T>
                  </Toggle>
                  <Toggle value="30d">
                    <T>Last 30 days</T>
                  </Toggle>
                  <Toggle value="all">
                    <T>All time</T>
                  </Toggle>
                </ToggleGroup>
              </div>

              <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 pt-4 sm:px-6">
                {analyticsSummary && (
                  <IssueAutomationAnalyticsView
                    summary={analyticsSummary}
                    onJumpToRuns={(targetFilter) => {
                      setHistoryPage(0);
                      setFromAnalytics(true);
                      setRunProject(undefined);
                      setRunQuery("");
                      setInspectorOpen(false);
                      setPrefs((prev) => ({
                        ...prev,
                        activeTab: "runs",
                        runFilter: targetFilter,
                      }));
                    }}
                  />
                )}
              </div>
            </div>
          ) : (
            <div
              key="rules"
              className={cn(
                "topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 pt-4 sm:px-6",
                WORKSPACE_TAB_PANEL_CLASS,
              )}
            >
              <IssueAutomationRulesView
                environmentId={environmentId}
                canConfigureConnector={canConfigureConnector}
                connectors={snapshot.connectors}
                profiles={snapshot.profiles}
                projects={envProjects}
                onAddConnector={() => {
                  setEditingConnector(null);
                  setConnectorModalOpen(true);
                }}
                onEditConnector={(conn) => {
                  setEditingConnector(conn);
                  setConnectorModalOpen(true);
                }}
                onRefreshScopes={(connectorId) => {
                  if (!environmentId) return;
                  void refreshScopesCmd({ environmentId, input: { connectorId } });
                }}
                onDeleteConnector={(connectorId) => {
                  if (!environmentId) return;
                  void deleteConnectorCmd({ environmentId, input: { connectorId } });
                }}
                onAddProfile={() => {
                  setEditingProfile(null);
                  setProfileModalOpen(true);
                }}
                onEditProfile={(prof) => {
                  setEditingProfile(prof);
                  setProfileModalOpen(true);
                }}
                onToggleProfile={(profileId, enabled) => {
                  if (!environmentId) return;
                  void setProfileEnabledCmd({
                    environmentId,
                    input: { profileId, enabled },
                  });
                }}
                onScanProfile={(profile) => void handleScanProfile(profile)}
                scanningProfileId={scanningProfileId}
                onDeleteProfile={(profileId) => {
                  if (!environmentId) return;
                  void deleteProfileCmd({ environmentId, input: { profileId } });
                }}
              />
            </div>
          )}
        </div>

        <WorkspaceInspectorDrawer
          open={desktopInspectorVisible}
          scopeKey={environmentId}
          width={inspectorWidth}
          isResizing={isDraggingInspector}
          resizeLabel={gt`Resize detail inspector`}
          onResizePointerDown={startResizeInspector}
          onResizeKeyDown={handleInspectorSplitterKeyDown}
          onResizeDoubleClick={() =>
            setPrefs((prev) => ({
              ...prev,
              inspectorWidth: DEFAULT_WORKBENCH_PREFS.inspectorWidth,
            }))
          }
        >
          {inspectorBody}
        </WorkspaceInspectorDrawer>

        {!isWideDesktop && inspectorActive ? (
          <Sheet open={inspectorActive} onOpenChange={setInspectorOpen}>
            <SheetPopup side="right" showCloseButton={false} className="max-w-xl">
              {inspectorBody}
            </SheetPopup>
          </Sheet>
        ) : null}
      </div>

      {environmentId && connectorModalOpen ? (
        <ConnectorModal
          key={editingConnector?.id ?? "new"}
          open={connectorModalOpen}
          onOpenChange={setConnectorModalOpen}
          environmentId={environmentId}
          platforms={snapshot.platforms}
          initial={editingConnector}
          onSaved={(saved, pausedRuleCount) => {
            if (pausedRuleCount > 0) {
              toastManager.add({
                type: "warning",
                title: gt`Connected to ZenTao`,
                description: gt`Rules paused because their products are inaccessible: ${{ count: pausedRuleCount }}.`,
                actionProps: { children: gt`View rules`, onClick: () => setActiveTab("rules") },
              });
            }
            if (!editingConnector) {
              handleSelectConnector(saved.id);
            } else if (saved.id === activeConnector?.id) {
              remoteIssuesQuery.refresh();
              remoteDetailQuery.refresh();
            }
          }}
        />
      ) : null}

      {environmentId && profileModalOpen ? (
        <ProfileModal
          open={profileModalOpen}
          onOpenChange={setProfileModalOpen}
          environmentId={environmentId}
          connectors={snapshot.connectors}
          projects={envProjects}
          initial={editingProfile}
          defaultConnectorId={activeConnector?.id}
          defaultScopeId={effectiveScopeId}
        />
      ) : null}
    </SidebarInset>
  );
}
