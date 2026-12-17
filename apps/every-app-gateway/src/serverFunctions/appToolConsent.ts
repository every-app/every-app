import { createServerFn } from "@tanstack/react-start";
import { TOOL_NAME_PATTERN } from "@every-app/sdk/internal";
import { getRequest } from "@tanstack/react-start/server";
import { signedIn } from "@/server/oauth/flow";
import { z } from "zod";
import { organizationMemberMiddleware } from "@/middleware/auth";
import { publicErrorMiddleware } from "@/middleware/publicError";
import { AppToolGrantRepository } from "@/server/repositories/AppToolGrantRepository";
import { allowTools, previewConsent } from "@/server/toolbus/app-consent";

const app = z
  .string()
  .max(63)
  .regex(/^[a-z]([a-z0-9-]*[a-z0-9])?$/);
const tool = z.string().regex(TOOL_NAME_PATTERN);
const pair = z.object({ fromApp: app, toApp: app }).strict();
const preview = pair.extend({ tool: tool.optional() });
const approval = preview.extend({
  revision: z.string(),
});
const revocation = z.object({ id: z.string().uuid() }).strict();

export const listMyAppToolGrants = createServerFn()
  .middleware([publicErrorMiddleware, organizationMemberMiddleware])
  .handler(async ({ context }) => ({
    grants: await AppToolGrantRepository.list(context.org),
  }));

export const previewAppToolConsent = createServerFn({ method: "POST" })
  .middleware([publicErrorMiddleware])
  .validator((data: unknown) => preview.parse(data))
  .handler(async ({ data }) => {
    const person = await signedIn(getRequest());
    if (!person) return { signedOut: true as const };
    return previewConsent(person.org, data);
  });

export const allowAppTools = createServerFn({ method: "POST" })
  .middleware([publicErrorMiddleware, organizationMemberMiddleware])
  .validator((data: unknown) => approval.parse(data))
  .handler(async ({ context, data }) => {
    await allowTools(context.org, data);
    return { ok: true as const };
  });

export const revokeAppTool = createServerFn({ method: "POST" })
  .middleware([publicErrorMiddleware, organizationMemberMiddleware])
  .validator((data: unknown) => revocation.parse(data))
  .handler(async ({ context, data }) => {
    await AppToolGrantRepository.revoke(context.org, data.id);
    return { ok: true as const };
  });
