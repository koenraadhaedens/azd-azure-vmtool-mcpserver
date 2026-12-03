# AZURE_ENV_NAME, AZURE_SUBSCRIPTION_ID and AZURE_RESOURCE_GROUP are injected
# directly as shell env vars by azd — do not use 'azd env get-value' for them.
$resourceGroup = if ($env:AZURE_RESOURCE_GROUP) { $env:AZURE_RESOURCE_GROUP } else { "rg-$env:AZURE_ENV_NAME" }

# Read FQDN from the most recent deployment output in the resource group.
$fqdn = az deployment group list `
  --subscription $env:AZURE_SUBSCRIPTION_ID `
  --resource-group $resourceGroup `
  --query "sort_by([],&properties.timestamp)[-1].properties.outputs.fqdn.value" `
  --output tsv 2>$null

Write-Host ""
Write-Host "=================================================" -ForegroundColor Cyan
Write-Host " MCP Server ready!" -ForegroundColor Green
Write-Host " Add this URL to your agent:" -ForegroundColor Green
Write-Host " https://$fqdn/mcp" -ForegroundColor Yellow
Write-Host ""
if ($env:MCP_AUTH_MODE -eq 'oauth') {
    Write-Host " Authentication: OAuth 2.0 (Microsoft Entra ID)" -ForegroundColor Green
    Write-Host " Connector setup: docs/oauth-setup.md" -ForegroundColor Green
} else {
    Write-Host " Set header:  x-api-key: <your MCP_API_KEY>" -ForegroundColor Green
}
Write-Host "=================================================" -ForegroundColor Cyan
Write-Host ""
