import { createFileRoute } from "@tanstack/react-router";
import { ArrowUpRightIcon, CompassIcon } from "@phosphor-icons/react";
import { EmptyState } from "@/client/components/EmptyState";
import { Page } from "@/client/components/PageHeader";
import { Button } from "@/client/components/ui/button";

export const Route = createFileRoute("/_app/directory")({
  component: DirectoryPage,
});

function DirectoryPage() {
  return (
    <Page title="App directory">
      <EmptyState
        icon={CompassIcon}
        size="lg"
        title="Explore apps and skills"
        description="Find apps for your Gateway and skills for your agent, or share your own."
        action={
          <Button
            nativeButton={false}
            render={
              <a
                href="https://everyapp.com/explore"
                target="_blank"
                rel="noreferrer"
              />
            }
          >
            Explore
            <ArrowUpRightIcon aria-hidden />
          </Button>
        }
      />
    </Page>
  );
}
