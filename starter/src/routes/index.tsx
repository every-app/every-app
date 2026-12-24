import {
  createFileRoute,
  useLoaderData,
  useRouter,
} from "@tanstack/react-router";
import { Trash2Icon } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { CopyButton } from "@/client/components/CopyButton";
import { PageHeader } from "@/client/components/PageHeader";
import { Alert, AlertDescription } from "@/client/components/ui/alert";
import { Button } from "@/client/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/client/components/ui/card";
import { Checkbox } from "@/client/components/ui/checkbox";
import { Input } from "@/client/components/ui/input";
import { getHome } from "@/serverFunctions/home";
import {
  createTodo,
  deleteTodo,
  getTodos,
  updateTodo,
} from "@/serverFunctions/todos";

export const Route = createFileRoute("/")({
  loader: async () => {
    const [home, todos] = await Promise.all([getHome(), getTodos()]);
    return { home, todos };
  },
  component: Home,
});

function Home() {
  const { home, todos } = Route.useLoaderData();
  const { user, tools, members } = home;
  const { name } = useLoaderData({ from: "__root__" });
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);

  // A change goes to a server function; the loader then reads the list again.
  async function change(work: () => Promise<unknown>) {
    setError(null);
    try {
      await work();
      await router.invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That didn't work.");
    }
  }

  return (
    <>
      <PageHeader
        title={name}
        description={
          <>
            A todo list, for now.
            {typeof members === "number" && <> {whoCanOpen(members)}</>}
          </>
        }
      />

      <Section
        title="Make it something else"
        description="Open this app's folder in a coding agent (Claude Code, Codex or Cursor) and say what it should become:"
      >
        <div className="flex items-start justify-between gap-3 rounded-lg bg-muted p-3">
          <p className="min-w-0 py-1 font-medium">{PROMPT}</p>
          <CopyButton
            value={PROMPT}
            successMessage="Copied the prompt."
            className="shrink-0"
          />
        </div>
        <p className="mt-3 text-muted-foreground">
          The agent already knows EveryApp. The folder carries the{" "}
          <code>{BUILD_SKILL}</code> skill: how to build one, with patterns from
          real apps.
        </p>
      </Section>

      <Section
        title="You"
        description="You signed in at the Gateway. It tells this app who you are, signed so the app can trust it. The app has no login of its own."
      >
        <p className="font-medium">{user.email}</p>
        <p className="text-muted-foreground">
          {user.orgRole} of {user.orgId}
        </p>
      </Section>

      <Section
        title="What this app was allowed"
        description={
          <>
            Listed in <code>everyapp.config.ts</code>, which the Gateway keeps:
            its resources, public routes, providers, capabilities and secrets.
            The app gets only what that file lists; the Gateway refuses the
            rest.
          </>
        }
      >
        <dl className={`${rows} -mt-(--card-spacing)`}>
          <Allowed term="capabilities" items={["members (read)"]}>
            What the Gateway does for the app with keys it holds;{" "}
            {typeof members === "number" ? (
              <>
                <code>members</code> is how this page knows who can open it.
              </>
            ) : (
              <>
                the Gateway refused <code>listMembers()</code>:{" "}
                <code>{members.refused}</code>.
              </>
            )}
          </Allowed>
          <Allowed term="tools" items={tools}>
            What an AI assistant may do here, through your Gateway (
            <code>src/tools.ts</code>). Read-only connections get the read
            tools; the assistant asks before one that deletes.
          </Allowed>
        </dl>
      </Section>

      <Section title="Todos">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const next = title.trim();
            if (!next) return;
            setTitle("");
            void change(() => createTodo({ data: { title: next } }));
          }}
        >
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="New todo"
            aria-label="New todo"
          />
          <Button type="submit">Add</Button>
        </form>
        {error && (
          <Alert variant="destructive" className="mt-3">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {todos.length === 0 ? (
          <p className="mt-3 text-muted-foreground">
            Nothing yet. Add one above, or ask your AI client to.
          </p>
        ) : (
          <ul className={`${rows} mt-5 border-t`}>
            {todos.map((todo) => (
              <li key={todo.id} className="flex items-center gap-3 py-2">
                <Checkbox
                  checked={todo.completed}
                  aria-label={`Done: ${todo.title}`}
                  onCheckedChange={(completed) =>
                    change(() =>
                      updateTodo({ data: { id: todo.id, completed } }),
                    )
                  }
                />
                <span
                  className={
                    todo.completed
                      ? "min-w-0 flex-1 text-muted-foreground line-through"
                      : "min-w-0 flex-1"
                  }
                >
                  {todo.title}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete: ${todo.title}`}
                  className="-mr-1.5 hover:text-destructive"
                  onClick={() =>
                    change(() => deleteTodo({ data: { id: todo.id } }))
                  }
                >
                  <Trash2Icon />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

/** A panel of the page: what it is, a hairline, then its content. */
function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** One row of the Allowed panel: a manifest field, what it lists, and what that means. */
function Allowed({
  term,
  items,
  children,
}: {
  term: string;
  items: readonly string[];
  children: ReactNode;
}) {
  return (
    // One block on a phone; on wider screens the term sits beside the rest.
    <div className="flex flex-col gap-1 py-4 sm:flex-row sm:gap-6">
      <dt className="shrink-0 font-medium text-muted-foreground sm:w-28">
        {term}
      </dt>
      <dd className="min-w-0 space-y-0.5">
        <p>
          {items.length === 0 ? (
            <span className="text-muted-foreground">none</span>
          ) : (
            items.map((item) => (
              <Fragment key={item}>
                <code>{item}</code>{" "}
              </Fragment>
            ))
          )}
        </p>
        <p className="text-muted-foreground">{children}</p>
      </dd>
    </div>
  );
}

/** The members count as a sentence; `listMembers()` counts the signed-in person. */
function whoCanOpen(members: number): string {
  return members === 1
    ? "You alone can open it."
    : `${members} people can open it.`;
}

// The build skill `everyapp create` links into a new app, where coding agents
// look for it. A convention of the CLI (packages/cli/src/lib/app/skill.ts), not
// a manifest field, so the page names it as a constant; a test in the CLI
// (packages/cli/src/lib/app/starterSkills.test.ts) holds it to the skills the
// CLI ships.
const BUILD_SKILL = "build-every-app";

// What the page suggests saying to a coding agent.
const PROMPT =
  "Turn this into a shared todo list for my household, with separate lists for groceries and chores.";

// Rows with a hairline between them, down to the panel's bottom edge.
const rows = "divide-y -mb-(--card-spacing)";
