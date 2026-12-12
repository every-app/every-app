import type { ReactNode } from "react";
import { PublicLayout } from "@/home/layout";

export function ReadingPage({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PublicLayout>
      <div className="frame reading">
        <header>
          <h1>{title}</h1>
          {intro && <p>{intro}</p>}
        </header>
        {children}
      </div>
    </PublicLayout>
  );
}

export function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="reading-row">
      <h2>{title}</h2>
      <div>{children}</div>
    </section>
  );
}
