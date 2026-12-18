import { createFileRoute } from "@tanstack/react-router";

import { IssueAutomationPage } from "../components/issueAutomation/IssueAutomationPage";

export const Route = createFileRoute("/_chat/issue-automation")({
  validateSearch: (search: Record<string, unknown>): { task?: string; issue?: string } =>
    typeof search.task === "string" && typeof search.issue === "string"
      ? { task: search.task, issue: search.issue }
      : {},
  component: IssueAutomationRoute,
});

function IssueAutomationRoute() {
  const { task, issue } = Route.useSearch();
  return <IssueAutomationPage key={task} initialTaskId={task} initialQuery={issue} />;
}
