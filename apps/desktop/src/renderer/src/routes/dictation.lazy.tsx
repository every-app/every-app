import { createLazyRoute } from "@tanstack/react-router";
import { DictationPage } from "../pages/Dictation";

export const dictationRoute = createLazyRoute("/dictation")({ component: DictationPage });
