import { createFileRoute } from "@tanstack/react-router";

import { GroupChatsPage } from "../components/agentGroups/GroupChatsPage";

export const Route = createFileRoute("/_chat/group-chats")({ component: GroupChatsPage });
