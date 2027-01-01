import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute, notFound } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { TopicProjectView } from "../components/topicProjects/TopicProjectView";

const isEnvironmentId = Schema.is(EnvironmentId);

export const Route = createFileRoute("/_chat/topic-projects/$environmentId/$slug")({
  beforeLoad: ({ params }) => {
    if (!isEnvironmentId(params.environmentId)) throw notFound();
  },
  component: function TopicProjectRoute() {
    const { environmentId, slug } = Route.useParams();
    return (
      <TopicProjectView
        // Another project starts with its own drafts, dialogs and open sections.
        key={`${environmentId}:${slug}`}
        environmentId={EnvironmentId.make(environmentId)}
        slug={slug}
      />
    );
  },
});
