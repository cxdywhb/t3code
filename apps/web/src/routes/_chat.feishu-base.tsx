import { createFileRoute } from "@tanstack/react-router";
import { FeishuBasePage } from "../components/feishuBase/FeishuBasePage";

export const Route = createFileRoute("/_chat/feishu-base")({ component: FeishuBasePage });
