import { expect, it, vi } from "vitest";
import { serveRequest, withOrganization } from "./context";
import {
  appToolConsentUrl,
  AttributionError,
  callAppTool,
  type EveryAppUser,
} from "./index";

const call = {
  app: "openmail",
  tool: "get_outreach",
  arguments: { outreachId: "draft_42" },
};
const request = new Request("https://signals.example.com/", {
  headers: { "x-everyapp-identity": "signed-user-identity", cookie: "private" },
});

it("links to the Gateway with only the installed app ids and optional tool", () => {
  const env = {
    GATEWAY_URL: "https://gateway.example.com/base",
    EVERYAPP_APP_ID: "signals",
  };
  expect(appToolConsentUrl({ env, ...call })).toBe(
    "https://gateway.example.com/oauth/app-tools?fromApp=signals&toApp=openmail&tool=get_outreach",
  );
  expect(appToolConsentUrl({ env, app: call.app })).toBe(
    "https://gateway.example.com/oauth/app-tools?fromApp=signals&toApp=openmail",
  );
});

it("forwards the current person's identity and returns the target's own result", async () => {
  const result = {
    isError: true,
    content: [{ type: "text", text: "No draft" }],
  };
  const fetch = vi.fn(async (_: Request) => Response.json(result));
  const env = { EVERY_APP_GATEWAY: { fetch } };
  const user = { id: "caller", orgId: "team" } as EveryAppUser;
  await expect(
    serveRequest({ request, user, expiresAt: null }, () =>
      callAppTool({ env, ...call }),
    ),
  ).resolves.toEqual(result);
  const sent = fetch.mock.calls[0]![0];
  expect(sent.url).toBe("http://every-app-gateway.internal/api/apps/call");
  expect(sent.method).toBe("POST");
  expect(sent.headers.get("x-everyapp-identity")).toBe("signed-user-identity");
  expect(sent.headers.has("cookie")).toBe(false);
  await expect(sent.json()).resolves.toEqual(call);
});

it("refuses requests without a person before talking to the Gateway", async () => {
  const fetch = vi.fn();
  const env = { EVERY_APP_GATEWAY: { fetch } };
  await expect(
    withOrganization("team", () => callAppTool({ env, ...call })),
  ).rejects.toThrow(AttributionError);
  await expect(
    callAppTool({ env, ...call, for: new Request(request.url) }),
  ).rejects.toThrow(AttributionError);
  expect(fetch).not.toHaveBeenCalled();
});

it("distinguishes Gateway refusals from tool errors", async () => {
  const fetch = async () =>
    Response.json(
      { message: "Tool not allowed." },
      {
        status: 403,
        headers: { "x-everyapp-error": "app_tool_not_allowed" },
      },
    );
  await expect(
    callAppTool({
      env: { EVERY_APP_GATEWAY: { fetch } },
      for: request,
      ...call,
    }),
  ).rejects.toMatchObject({
    name: "GatewayRefusalError",
    code: "app_tool_not_allowed",
    status: 403,
  });
});

it("does not use the linked-dev tunnel to call other apps", async () => {
  const env = {
    EVERYAPP_DEV: "1",
    EVERYAPP_LINKED_DEV_URL: "http://127.0.0.1:8787/__everyapp/gateway/",
    EVERYAPP_LINKED_DEV_NONCE: "run-nonce",
  };
  await expect(callAppTool({ env, ...call, for: request })).rejects.toThrow(
    "callAppTool needs the EVERY_APP_GATEWAY binding.",
  );
});
