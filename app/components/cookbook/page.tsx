import clsx from "clsx";
import type { ReactNode } from "react";

export function CookbookPage({
  children,
  className,
  frameLayout,
}: {
  children: ReactNode;
  className?: string;
  frameLayout?: "shopping-sources";
}) {
  return (
    <div className={clsx("sj-page", className)}>
      <div className="sj-page-frame" data-layout={frameLayout}>{children}</div>
    </div>
  );
}
