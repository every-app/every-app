import { createFileRoute, Link } from "@tanstack/react-router";
import { DocsBody } from "fumadocs-ui/layouts/docs/page";
import { Suspense, use } from "react";
import { ArrowLeft } from "lucide-react";
import { PublicLayout } from "@/home/layout";
import { DraftBadge, PostDate } from "@/components/blog-layout";
import { mdxComponents } from "@/components/mdx";
import { getBlogPost } from "@/lib/content.functions";
import { buildPageSeo } from "@/lib/seo";
import { blog } from "@/lib/source";

export const Route = createFileRoute("/blogs/$")({
  loader: async ({ params }) => {
    const slugs = params._splat?.replace(/\/+$/, "").split("/") ?? [];
    const data = await getBlogPost({ data: slugs });
    await blog.getPage(data.path)?.preload();
    return data;
  },
  head: ({ loaderData }) =>
    buildPageSeo({
      cardTitle: loaderData?.title,
      title: loaderData?.metaTitle ?? loaderData?.title ?? "EveryApp Blog",
      description: loaderData?.metaDescription ?? loaderData?.description,
      path: loaderData?.url ?? "/blogs",
      titleSuffix: "EveryApp Blog",
      ogType: "article",
      noindex: loaderData?.draft,
    }),
  component: BlogPost,
});

// Keyed by the `author` name in a post's frontmatter.
const authorXUrls = new Map([["Ben Senescu", "https://x.com/bensenescu"]]);

function BlogPost() {
  const data = Route.useLoaderData();
  const entry = blog.getPage(data.path);
  if (!entry) throw new Error(`Unknown blog post: ${data.path}`);
  const authorUrl = authorXUrls.get(data.author);

  return (
    <PublicLayout>
      <article className="frame reading article">
        <header>
          <Link to="/blogs" className="text-link">
            <ArrowLeft size={16} /> Back to Blog
          </Link>
          <h1>{data.title}</h1>
          {data.description && <p>{data.description}</p>}
          <div className="author post-meta">
            <span>
              By{" "}
              {authorUrl ? (
                <a href={authorUrl} target="_blank" rel="noopener noreferrer">
                  {data.author}
                </a>
              ) : (
                data.author
              )}
            </span>
            <span aria-hidden="true">·</span>
            <PostDate date={data.date} />
            {data.draft && <DraftBadge />}
          </div>
        </header>
        <Suspense>
          <PostBody entry={entry} />
        </Suspense>
      </article>
    </PublicLayout>
  );
}

function PostBody({
  entry,
}: {
  entry: NonNullable<ReturnType<typeof blog.getPage>>;
}) {
  use(entry.load());
  const MDX = entry.body;
  return (
    <DocsBody>
      <MDX components={mdxComponents} />
    </DocsBody>
  );
}
