import { ArrowLeft } from "lucide-react";
import { ReadingPage } from "@/components/reading";

export function NotFound() {
  return (
    <ReadingPage
      title="Page not found"
      intro="We couldn’t find that page. It may have moved or been removed."
    >
      <a href="/" className="solid">
        <ArrowLeft size={16} /> Back to home
      </a>
    </ReadingPage>
  );
}
