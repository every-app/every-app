import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { ReadingPage } from "@/components/reading";
import { DraftBadge, PostDate } from "@/components/blog-layout";
import { getBlogPosts } from "@/lib/content.functions";
import { buildPageSeo } from "@/lib/seo";

export const Route = createFileRoute("/blogs/")({
  head: () =>
    buildPageSeo({
      cardTitle: "From the team",
      title: "EveryApp Blog",
      description: "Posts from the team building EveryApp.",
      path: "/blogs",
    }),
  loader: async () => await getBlogPosts(),
  component: BlogIndex,
});

function BlogIndex() {
  const posts = Route.useLoaderData();

  return (
    <ReadingPage title="Blog">
      {posts.length === 0 && <p>No posts yet. Check back soon.</p>}
      {posts.map((post) => (
        <Link
          key={post.url}
          className="reading-row post-link"
          to="/blogs/$"
          params={{ _splat: post.slugs.join("/") }}
        >
          <span className="post-meta">
            <PostDate date={post.date} />
            {post.draft && <DraftBadge />}
          </span>
          <div>
            <h2>{post.title}</h2>
            {post.description && <p>{post.description}</p>}
          </div>
          <ArrowRight size={20} aria-hidden="true" />
        </Link>
      ))}
    </ReadingPage>
  );
}
