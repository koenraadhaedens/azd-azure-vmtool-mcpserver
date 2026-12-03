@description('Azure region for all resources.')
param location string = resourceGroup().location

@description('Name prefix for all resources (lowercase alphanumeric, max 12 chars).')
@maxLength(12)
param resourcePrefix string = 'mcpvm'

@description('Public container image, e.g. myacr.azurecr.io/azure-vm-mcp-server:latest')
param containerImage string = 'acrdefcontainer.azurecr.io/azure-vm-mcp-server:latest'

@description('Caddy image mirrored into an approved registry, e.g. myacr.azurecr.io/caddy:2.11.4-alpine.')
@minLength(1)
param caddyImage string = 'acrdefcontainer.azurecr.io/caddy:2.11.4-alpine'

@description('Azure Subscription ID that the MCP server will manage VMs in. Defaults to the deployment subscription.')
param azureSubscriptionId string = subscription().subscriptionId

@secure()
@description('Required in api-key mode. Ignored in oauth mode.')
param mcpApiKey string = ''

@allowed([
  'api-key'
  'oauth'
])
@description('HTTP authentication mode. OAuth uses single-tenant Microsoft Entra ID delegated access tokens.')
param authMode string = 'api-key'

@description('Microsoft Entra tenant ID used to issue OAuth tokens.')
param oauthTenantId string = tenant().tenantId

@description('Application (client) ID of the MCP API registration, not the connector OAuth client registration.')
param oauthClientId string = ''

// ─── Azure Container Instance ─────────────────────────────────────────────────
// System-assigned managed identity is created automatically by ACI.
// No user-assigned identity or client secret needed.

var dnsLabel = '${resourcePrefix}-mcp-${uniqueString(resourceGroup().id)}'
var fqdn = '${dnsLabel}.${location}.azurecontainer.io'

resource aci 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: '${resourcePrefix}-mcp'
  location: location
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    sku: 'Standard'
    osType: 'Linux'
    restartPolicy: 'OnFailure'
    ipAddress: {
      type: 'Public'
      dnsNameLabel: dnsLabel
      ports: [
        { port: 80, protocol: 'TCP' }
        { port: 443, protocol: 'TCP' }
      ]
    }
    containers: [
      {
        name: 'mcp-vm-server'
        properties: {
          image: containerImage
          resources: {
            requests: {
              cpu: 1
              memoryInGB: json('1.5')
            }
          }
          ports: [
            { port: 8080, protocol: 'TCP' }
          ]
          environmentVariables: [
            { name: 'AZURE_SUBSCRIPTION_ID', value: azureSubscriptionId }
            { name: 'AZURE_RESOURCE_GROUP',  value: resourceGroup().name }
            { name: 'MCP_API_KEY',           secureValue: mcpApiKey }
            { name: 'MCP_AUTH_MODE',         value: authMode }
            { name: 'OAUTH_TENANT_ID',        value: oauthTenantId }
            { name: 'OAUTH_CLIENT_ID',        value: oauthClientId }
            { name: 'MCP_PUBLIC_URL',         value: 'https://${fqdn}' }
            { name: 'PORT',                  value: '8080' }
          ]
        }
      }
      {
        name: 'caddy'
        properties: {
          image: caddyImage
          command: [
            'caddy'
            'reverse-proxy'
            '--from'
            fqdn
            '--to'
            'localhost:8080'
          ]
          resources: {
            requests: {
              cpu: json('0.5')
              memoryInGB: json('0.5')
            }
          }
          ports: [
            { port: 80, protocol: 'TCP' }
            { port: 443, protocol: 'TCP' }
          ]
          volumeMounts: [
            {
              name: 'caddy-data'
              mountPath: '/data'
            }
          ]
        }
      }
    ]
    volumes: [
      {
        name: 'caddy-data'
        emptyDir: {}
      }
    ]
  }
}

// Assign the custom VM operator role to the system-assigned identity.
// Deployed after ACI so the principalId is available.
module rbac 'modules/rbac.bicep' = {
  name: 'rbac-${resourcePrefix}-${uniqueString(resourceGroup().id)}'
  scope: subscription()
  params: {
    principalId: aci.identity.principalId
    resourcePrefix: resourcePrefix
  }
}

// ─── Outputs ──────────────────────────────────────────────────────────────────

@description('Public FQDN of the container instance.')
output fqdn string = aci.properties.ipAddress.fqdn

@description('MCP server endpoint to use when adding this server to an agent.')
output MCP_SERVER_URL string = 'https://${aci.properties.ipAddress.fqdn}/mcp'

@description('Instructions for adding the MCP server to an agent.')
output MCP_AGENT_INSTRUCTIONS string = authMode == 'oauth'
  ? 'Connect to https://${aci.properties.ipAddress.fqdn}/mcp using OAuth 2.0. See docs/oauth-setup.md for the Entra and Teams Developer Portal registrations.'
  : 'Connect to https://${aci.properties.ipAddress.fqdn}/mcp and set the x-api-key header to the value of mcpApiKey.'

output MCP_AUTH_MODE string = authMode

@description('MCP server SSE endpoint for Copilot Studio.')
output mcpSseUrl string = 'https://${aci.properties.ipAddress.fqdn}/sse'

@description('Health check URL.')
output healthUrl string = 'https://${aci.properties.ipAddress.fqdn}/health'
