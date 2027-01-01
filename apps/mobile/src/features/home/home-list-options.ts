import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import { createContext } from "react";

/** How the thread list groups copies of a project, as the user's settings say. */
export const ProjectGroupingModeContext = createContext<SidebarProjectGroupingMode>("repository");
