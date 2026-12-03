# OAuth for Microsoft 365 Copilot custom connectors

This server can require Microsoft Entra ID OAuth 2.0 **delegated access tokens**.
Entra handles sign-in, authorization codes, consent, refresh tokens, and signing keys.
The MCP server validates signatures, expiry, tenant, issuer, API audience, and the
`access_as_user` scope. It does not issue tokens or store a client secret.

**Authorization model:** all permitted users run VM tools with the server's
existing managed identity and Azure permissions, including destructive tools.
The user's own Azure RBAC permissions are **not** applied. Restrict consent and
enterprise-app user assignment to approved operators, and stage the connector
rollout to those users. OAuth is not an on-behalf-of exchange with Azure.

## 1. Register the MCP API in Entra

In the [Entra admin center](https://entra.microsoft.com/), create a single-tenant
app registration named, for example, **Azure VM MCP API**.

1. Copy its **Directory (tenant) ID** and **Application (client) ID**.
2. Under **Expose an API**, set the Application ID URI to `api://<API-client-ID>`.
3. Add a delegated scope named **access_as_user**, restricted to admin consent.
   Describe the permission clearly: it permits VM administration using the
   MCP server's managed identity.
4. In the app manifest, set `api.requestedAccessTokenVersion` to `2`.
   The server accepts v2 access tokens, whose `aud` is the API's client-ID GUID.

## 2. Register the connector OAuth client

Create a **separate single-tenant app registration** named, for example,
**Azure VM Copilot Connector**.

1. Add a **Web** platform with redirect URI:
   `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect`.
2. Under **API permissions**, add **My APIs > Azure VM MCP API > Delegated
   permissions > access_as_user**, and grant tenant admin consent.
3. Create a client secret. Copy its **value** securely for the Teams Developer
   Portal registration; never put it in this repository, the MCP container, or
   AZD parameters. Track its expiry and rotate it.
4. Copy this app's client ID. This is the **connector client ID**, not the API
   client ID used by `OAUTH_CLIENT_ID`.
5. In **Enterprise applications**, restrict access to approved operators (for
   example, enable assignment required on the connector app and assign a test
   group). Admin consent alone is not a user allowlist.

## 3. Build and deploy this branch

The default container image in the template is prebuilt. It will **not**
automatically include this branch's changes. Build and push an OAuth-capable
image to an accessible registry first, for example with Azure Container Registry:

```powershell
az acr build --registry <your-registry> --image azure-vm-mcp-server:oauth .\mcp-server
azd init
azd env set MCP_CONTAINER_IMAGE "<your-registry>.azurecr.io/azure-vm-mcp-server:oauth"
azd env set MCP_AUTH_MODE oauth
azd env set OAUTH_TENANT_ID "<tenant-ID>"
azd env set OAUTH_CLIENT_ID "<API-client-ID>"
azd up
```

The existing ACI template requires an image it can pull without registry
credentials. Use a registry approved for your deployment with anonymous pull
enabled, or configure private image-pull credentials separately before deploying.
The existing Caddy image must also be pullable.

Bicep sets `MCP_PUBLIC_URL` to the public HTTPS origin and keeps the existing
managed identity and VM role assignments. No API key is required in OAuth mode,
and sending an API key cannot bypass OAuth.

For a direct Bicep deployment, set `authMode=oauth`, `oauthTenantId=<tenant-ID>`,
and `oauthClientId=<API-client-ID>`. For local HTTP testing, set these equivalent
environment variables along with `AZURE_SUBSCRIPTION_ID`:

| Variable | Value |
| --- | --- |
| `MCP_AUTH_MODE` | `oauth` |
| `OAUTH_TENANT_ID` | Tenant GUID, not `common` or `organizations` |
| `OAUTH_CLIENT_ID` | MCP API app's client-ID GUID |
| `MCP_PUBLIC_URL` | Public HTTPS origin, for example `https://vm-mcp.example.com` (no path) |
| `PORT` | Optional local listening port (default `80`) |

Use a trusted HTTPS tunnel or reverse proxy for remote local-development clients.
The implementation targets the Azure public cloud.

## 4. Register OAuth in Teams Developer Portal

Open [Teams Developer Portal](https://dev.teams.microsoft.com/) and select
**Tools > OAuth client registration > New OAuth connection**.

| Field | Value |
| --- | --- |
| Name | Azure VM MCP |
| Base URL, if requested | `https://<deployment-FQDN>/mcp` |
| Restrict usage by organization | My organization only |
| Restrict usage by app | Any Teams app (do not bind it to a particular Teams app ID) |
| Client ID | **Connector** app's client ID (Step 2) |
| Client secret | Connector app's secret value |
| Authorization endpoint | `https://login.microsoftonline.com/<tenant-ID>/oauth2/v2.0/authorize` |
| Token endpoint | `https://login.microsoftonline.com/<tenant-ID>/oauth2/v2.0/token` |
| Refresh endpoint | Same as token endpoint |
| Scopes | `api://<API-client-ID>/access_as_user offline_access` (space-separated) |
| PKCE | Enabled |

Save and copy the **OAuth client registration ID** generated by Teams. This ID
is different from both Entra app client IDs.

Entra ID does not support dynamic client registration (DCR). Use the explicit
client credentials above, not a connector option that requires DCR. Entra SSO
is a separate connector registration flow; these instructions use OAuth 2.0.

## 5. Add the custom connector

An appropriate Microsoft 365 administrator must create the connector before
users can enable it in Copilot:

1. Open [Microsoft 365 admin center](https://admin.microsoft.com/).
2. Select **Copilot > Connectors > Gallery > Created by your org >
   Create a new connector > Connect to MCP server**.
3. Enter a name, a description of the VM tools, and the **Base URL**
   `https://<deployment-FQDN>/mcp` from the deployment's `MCP_SERVER_URL` output.
4. Choose OAuth 2.0 and enter the **OAuth client registration ID** from Teams.
5. Save, enable, and stage the rollout to approved test users or groups.
6. In Microsoft 365 Copilot, enable the connector and complete the sign-in flow.
   First test `list_all_vms` before enabling or exercising VM-changing tools.

Labels and availability can vary by tenant rollout. See Microsoft's
[custom federated connector instructions](https://learn.microsoft.com/en-us/microsoft-365/copilot/connectors/set-up-custom-federated-connectors)
and [OAuth configuration](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/plugin-authentication-oauth).

## Verification and troubleshooting

- `GET /health` remains public and returns `{"status":"ok"}`.
- `POST /mcp` without a token returns **401** and a `WWW-Authenticate` header
  pointing at `/.well-known/oauth-protected-resource`.
- The public resource metadata lists the Entra authorization server and API scope.
  Entra publishes its OIDC discovery at
  `https://login.microsoftonline.com/<tenant-ID>/v2.0/.well-known/openid-configuration`.
- Send an **access token for this API**, not an ID token, Graph token, or ARM token,
  in `Authorization: Bearer <access-token>` on **every** MCP request.
- **401**: check expiry, v2 token configuration, issuer, tenant, and API audience.
- **403**: check delegated `access_as_user` permission and admin consent. Sessions
  also belong to the user who created them; another user cannot reuse their ID.
- **503**: signing-key validation is unavailable; check server logs and outbound
  access to Microsoft's signing-key endpoint.
- An API-key deployment still uses `MCP_AUTH_MODE=api-key` (the default) and requires
  `MCP_API_KEY`. Set it with `azd env set MCP_API_KEY "<random-secret>"` before deploying.
- Legacy clients can continue using `/sse` and `/messages` with the selected
  authentication mode; Streamable HTTP clients should use `/mcp`.
- `TRANSPORT=stdio` remains local and does not require HTTP authentication settings.

Run local automated checks from the `mcp-server` directory:

```powershell
npm ci
npm test
```

Tests use locally signed JWTs and an in-process MCP server, without Entra credentials
or Azure VM calls. A real tenant sign-in and connector call must still be verified
after deployment.
