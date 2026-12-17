/**
 * @every-app/sdk/server — the server-side surface.
 *
 * There is intentionally no client-side export.
 */
export {
  ConfigurationError,
  everyApp,
  getEveryAppUser,
  hasScope,
  isAdmin,
  requireEveryAppUser,
  type EveryAppOptions,
  type EveryAppHandler,
  type EveryAppUser,
  type IdentityResult,
  type OrgRole,
} from "./everyApp.js";
export { AttributionError, type GatewayCallFor } from "./attribution.js";
export { gatewayUrl } from "./gatewayUrl.js";
export type { EveryAppEnv } from "./env.js";
/** The header a Gateway refusal carries its code in; `gatewayRefusal()` reads the rest. */
export { GATEWAY_ERROR_HEADER } from "../internal/protocol.js";
export {
  connectPath,
  appToolConsentUrl,
  connectUrl,
  type ConnectUrlOptions,
} from "./connectUrl.js";
export {
  createGatewayFetch,
  type CreateGatewayFetchOptions,
} from "./gatewayFetch.js";
export { aiBaseUrl, providerBaseUrl } from "./ai.js";
export {
  GatewayRefusalError,
  gatewayRefusal,
  refusalFromError,
  type GatewayRefusal,
  type SetupInfo,
} from "./refusal.js";
export {
  devAccessTokenName,
  integrationFetch,
  integrationStatus,
  type EmailIntegrationStatus,
  type IntegrationFetchOptions,
  type IntegrationStatus,
  type IntegrationStatusOf,
  type OAuthClientIntegrationStatus,
} from "./integrationFetch.js";
export {
  nodeServerHandler,
  type NodeServer,
  type NodeServerHandlerOptions,
} from "./nodeServer.js";
export { sendEmail, type SendEmailOptions } from "./sendEmail.js";
export { listMembers, type ListMembersOptions } from "./listMembers.js";
export {
  appToolPermissions,
  callAppTool,
  type CallAppToolOptions,
} from "./callAppTool.js";
export { emit, type EmitOptions } from "./emit.js";
export {
  WEBHOOK_MAX_BYTES_DEFAULT,
  verifyWebhook,
  type VerifyWebhookOptions,
  type WebhookProvider,
  type WebhookRefusalReason,
  type WebhookVerification,
} from "./webhooks.js";
export type {
  AppEvent,
  AppEventHandler,
  AppEventsOptions,
} from "./eventsEndpoint.js";
export type {
  ApiKeyCapabilityId,
  CapabilityId,
  OAuthPresetId,
  EmailAddressInput,
  EmailAttachmentInput,
  SendEmailMessage,
  SendEmailResult,
  ListMembersResult,
  OrganizationMember,
  OrganizationMemberRole,
  EmitEventResult,
} from "../internal/index.js";
export {
  ToolError,
  defineTools,
  toolResult,
  type DefineToolsOptions,
  type PlainToolSchema,
  type StandardSchemaWithJSON,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
  type ToolSchema,
  type ToolSet,
} from "./tools.js";
export type { ToolRisk, ToolCallResultV1 } from "../internal/index.js";
