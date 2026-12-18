import { createLazyRoute } from "@tanstack/react-router";
import { DictationSetupPage } from "../pages/DictationSetup";

export const dictationSetupRoute = createLazyRoute("/dictation/setup")({ component: DictationSetupPage });
