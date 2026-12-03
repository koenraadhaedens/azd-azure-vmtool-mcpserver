# Demo Guide: Deploy and Configure the Azure VM Tool MCP Server

This guide walks through deploying the MCP server using Azure Cloud Shell and then connecting it to a Microsoft Copilot Studio agent.

For **Microsoft 365 Copilot custom connectors with OAuth**, use the
[OAuth setup guide](oauth-setup.md) instead. This walkthrough uses API-key mode.

> Use the **HTTPS** URL provided by the deployment. The Caddy sidecar terminates TLS.

---

## Prerequisites

- Access to Microsoft Azure
- Azure Cloud Shell (PowerShell or Bash)
- Access to Microsoft Copilot Studio
- Permissions to create resources in an Azure subscription

---

## Part 1 – Deploy the MCP Server

---

## Step 1 – Clone the Repository

Run the following command in Azure Cloud Shell to download the project:

```bash
git clone https://github.com/koenraadhaedens/azd-azure-vmtool-mcpserver
```

---

## Step 2 – Navigate to the Project Folder

Change into the newly created directory:

```bash
cd ./azd-azure-vmtool-mcpserver/
```

---

## Step 3 – Start the Deployment

Initialize the AZD environment and configure API-key authentication before deploying.
Replace the example key with a long, randomly generated secret; do not commit it:

```bash
azd init
azd env set MCP_AUTH_MODE api-key
azd env set MCP_API_KEY "<your-random-api-key>"
azd up
```

> The screenshot below shows all three commands (① clone, ② cd, ③ azd up) entered in Cloud Shell.

![Cloud Shell – Clone, navigate and run azd up](../media/Screenshot-cloudshell1.jpg)

---

## Step 4 – Provide Deployment Inputs

During execution, AZD prompts for several values:

- Environment name (must be unique)
- Azure subscription selection
- Resource group creation
- Azure region (for example: North Europe)

The API key is supplied through `MCP_API_KEY`, configured in Step 3.

Example values visible in the screenshot:

- Environment: `vmmcpserver1`
- Resource group: `rg-vmmcpserver1`
- Region: `northeurope`

![Cloud Shell – Deployment Prompts](../media/Screenshot-cloudshell2.jpg)

---

## Step 5 – Deployment in Progress

AZD will:

- Download dependencies (for example Bicep)
- Provision Azure resources
- Deploy the MCP server to Azure Container Instance

No action is required during this phase.

---

## Step 6 – Deployment Complete

After successful deployment, the output confirms the MCP server is ready and displays the endpoint URL.

Copy the URL shown — you will need it in the next part.

![Cloud Shell – Deployment Complete with MCP Server URL](../media/Screenshot-cloudshell3.jpg)

---

## Part 2 – Create a Copilot Studio Agent and Add the MCP Server

---

## Step 7 – Create a New Agent in Copilot Studio

1. Open **Microsoft Copilot Studio**.
2. From the left navigation, select **Home** or **Agents**.
3. Choose to create a new **Agent**.
4. In the agent description box, describe what the agent should do. Example:

```text
An MCP-based agent lets you manage Azure virtual machines using natural language by connecting your AI assistant to Azure resources through a secure MCP server.
```

5. Continue with the agent creation flow.

![Copilot Studio – Create a new agent](../media/screenschot-agent1.jpg)

---

## Step 8 – Add a New MCP Tool

1. Open the newly created agent.
2. Go to the **Tools** section.
3. Select **Add tool**.
4. In the **Add tool** dialog, choose **Add new MCP**.

![Copilot Studio – Add tool dialog with Add new MCP highlighted](../media/screenschot-agent2.jpg)

---

## Step 9 – Configure the MCP Server

In the **Add a Model Context Protocol server** screen, fill in the following details:

| Field | Example value |
|---|---|
| Server name | `AZUREVMMCP` |
| Server description | `This MCP server has the skills to manage virtual machines in your Azure subscription.` |
| Server URL | The `https://` URL from the `azd` deployment output (Step 6) |
| Authentication | `API key` |
| Type | `Header` |
| Header name | `x-api-key` |

After entering all details, select **Create**.

![Copilot Studio – Configure the MCP server with URL and API key settings](../media/screenschot-agent3.jpg)

---

## Step 10 – Create a Connection

After the MCP server is saved, Copilot Studio asks you to set up a connection.

1. Open the **Connection** dropdown.
2. If no connection exists, select **Create new connection**.

![Copilot Studio – Create new connection for the MCP server](../media/screenschot-agent4.jpg)

---

## Step 11 – Enter the API Key

1. In the **Connect to AZUREVMMCP** screen, enter the `MCP_API_KEY` value you configured before deployment.
2. Select **Create**.

![Copilot Studio – Enter the API key to connect](../media/screenschot-agent5.jpg)

---

## Step 12 – Review and Enable MCP Tools

After the connection is established, Copilot Studio displays all tools exposed by the MCP server:

| Tool | Description |
|---|---|
| `get_vm_state` | Get the current power state of an Azure Virtual Machine |
| `list_vms` | List Virtual Machines in an Azure Resource Group |
| `start_vm` | Start a stopped or deallocated Virtual Machine |
| `stop_vm` | Stop/deallocate a Virtual Machine |
| `restart_vm` | Restart a running Virtual Machine |
| `list_all_vms` | List all Virtual Machines across all Resource Groups in the subscription |
| `list_vm_disks` | List disks attached to a Virtual Machine including performance tier |
| `change_disk_sku` | Change the performance tier/SKU of a managed disk |

Enable the tools you want to use. Select **Allow all** for the demo if appropriate.

![Copilot Studio – MCP tools available inside the agent](../media/screenschot-agent6.jpg)

---

## Step 13 – Test the Agent

Use the test pane in Copilot Studio to verify that the agent can call the MCP server.

Example prompt:

```text
list all vm
```

The agent will call the MCP server and return a table with all Virtual Machines in your subscription.

![Copilot Studio – Test the agent by listing virtual machines](../media/screenschot-agent7.jpg)

---

## Summary

```bash
git clone https://github.com/koenraadhaedens/azd-azure-vmtool-mcpserver
cd azd-azure-vmtool-mcpserver
azd init
azd env set MCP_AUTH_MODE api-key
azd env set MCP_API_KEY "<your-random-api-key>"
azd up
```

Follow the prompts, wait for provisioning, copy the MCP endpoint URL from the output, then configure it in Copilot Studio as described in Part 2.

---

## Demo Validation Checklist

- [ ] The agent is created in Copilot Studio
- [ ] The MCP server is added as a new tool
- [ ] The `https://` MCP endpoint from `azd` output is entered as the server URL
- [ ] Authentication is set to **API key** with header name `x-api-key`
- [ ] A new connection is created successfully
- [ ] MCP tools are visible in the agent
- [ ] At least one VM-related tool can be called from the test pane

---

## Quick Troubleshooting

| Issue | What to check |
|---|---|
| Server URL is not accepted | Make sure you paste the complete URL including the `/sse` path |
| Connection cannot be created | Verify the API key matches the `mcpApiKey` you set during deployment |
| Tools do not appear | Confirm the MCP server container is running in the Azure portal |
| Agent cannot execute a tool | Check permissions, authentication, and MCP server logs |
| Demo works locally but not from Copilot Studio | Verify the MCP server endpoint is publicly reachable |

---

## Production Reminder

This demo uses an **HTTP** endpoint to simplify the demonstration. For production use:

- HTTPS/TLS encrypted communication
- Secure API key or secret rotation
- Managed identities or enterprise identity controls
- Network controls such as private endpoints or restricted ingress
- Logging and monitoring
