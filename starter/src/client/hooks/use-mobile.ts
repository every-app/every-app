import * as React from "react";

// Tailwind's `md`, in rem like Tailwind's own: in pixels the two disagree when
// the browser's font size isn't 16px, and the sidebar and phone bar both hide.
const PHONE = "(width < 48rem)";

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(
    undefined,
  );

  React.useEffect(() => {
    const mql = window.matchMedia(PHONE);
    const onChange = () => {
      setIsMobile(mql.matches);
    };
    mql.addEventListener("change", onChange);
    onChange();
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return !!isMobile;
}
