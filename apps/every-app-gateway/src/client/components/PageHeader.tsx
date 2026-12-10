import type { ReactNode } from "react";
import { PageFrame, PageHead } from "@/client/components/optic/PageFrame";

/**
 * The frame of every page in the app shell, Optic's workspace page: the page
 * head (a title, one line of description, actions on the title's line), the
 * page's tabs under it, then its panels, 16px apart. The page scrolls on its
 * own, under the head.
 */
export function Page({
  title,
  description,
  actions,
  nav,
  children,
}: {
  title?: ReactNode;
  /** One plain sentence on what this does, only for what's specific to the Gateway. */
  description?: ReactNode;
  actions?: ReactNode;
  /** The page's tabs (`PageTabStrip`). */
  nav?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="o-area-workspace o-ws-wide">
      <PageFrame
        head={
          title !== undefined ? (
            <div className="o-ws-top">
              <PageHead
                title={title}
                description={description}
                actions={actions}
              />
              {nav}
            </div>
          ) : undefined
        }
      >
        {children}
      </PageFrame>
    </div>
  );
}
