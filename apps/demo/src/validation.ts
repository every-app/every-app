import { config } from "zod/v4/core";

// The Gateway forms use Zod. Configure it before any schema is constructed so
// it skips its dynamic-code probe under the static demo’s script policy.
config({ jitless: true });
