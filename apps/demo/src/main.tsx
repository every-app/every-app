import "./validation";
import { createRoot } from "react-dom/client";
import { Demo } from "./Demo";
import { startVisit } from "./usage";

startVisit();
createRoot(document.getElementById("root")!).render(<Demo />);
