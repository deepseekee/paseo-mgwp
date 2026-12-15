# MGWP 0.1.0 — Make Gemini Work in Paseo

[한국어](README.md) · **English**

[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

MGWP is a Windows plugin for Paseo that connects Gemini Web and MCP so Gemini can read, search, and edit project files, run approved PowerShell commands, and delegate tasks to sub-agents.

[Key Features](#key-features) · [Commands](#commands) · [First-Time Install](#first-time-installation) · [MCP Setup](#preparing-gemini-mcp) · [First Chat Test](#verifying-with-your-first-chat) · [Troubleshooting](#troubleshooting) · [User Guide (KO)](GUIDE.md)

## Key Features

- **Project File Tools via MCP:** Automatically runs a local MCP server (default port `3316`) providing 5 tools: `list_project`, `read_file`, `search_project`, `create_file`, and `edit_file`.
- **Approval-Based Editing & Commands:** Every file edit (**Apply**) and Windows PowerShell command (**Run**, 120s timeout) requires explicit approval in Paseo. Up to **10** changes to different files (within 64 KiB) can be batched into a single approval card.
- **Sub-Agent Delegation & Session Policies:** Delegate tasks to other Paseo profiles with `!mgwp team` and share context via `handoff` / `takeover`. Supports 3 permission modes (**Delegate after approval**, **Auto-delegate**, **Read-only**), 3 Gemini conversation modes (**Continue chat**, **Always new chat**, **Shared chat**), mid-turn steering, and image attachments.
- **Usage Tracking & Command Autocomplete:** Pin MGWP’s 5-hour (`5h`) and weekly (`wk`) limits in Paseo’s usage menu (cached for 5 minutes), and run `/mgwp-usage` for account usage plus estimated session input. In existing conversations, select MGWP in the model picker first, then type `/mgwp` for suggestions (`/mgwp-sta` + Tab → `/mgwp-status`). If you allow the MGWP client plugin in Paseo, typing `/mgwp` or `!mgwp` also shows a command picker in the composer toolbar (fills input without sending).
- **Guided Installer & Manager (`MGWP-Install.cmd`):** Walks you through installing Node.js 24+, Chrome, Paseo Desktop 0.21.1+, Tailscale/ngrok, signing in to dedicated Chrome, and managing project access.
- **MCP Auto-Recovery & Diagnostics:** Checks local MCP tool health and retries once automatically when safe, plus local diagnostic commands for Chrome and MCP status.

## Commands

`/mgwp-<command>` and `!mgwp <command>` are equivalent (for example, `/mgwp-status` = `!mgwp status`). Plain-text `/mgwp-*` commands are also recognized after switching providers in an existing conversation.

| Category | Commands | Description |
| --- | --- | --- |
| **Status & Diagnostics** | `usage`, `status`, `models`, `mcp`, `doctor [web]` | Subscription quota & session input, Chrome/tab status, model refresh, MCP server check, connection diagnostics |
| **Team & Delegation** | `team <request>`, `agents`, `followup <ID> <request>`, `revoke` | Delegate tasks to sub-agents, check worker status, send follow-ups, revoke auto-delegation grants |
| **Handoff** | `handoff`, `takeover [instruction]` | Inspect handoff context locally or pass it to Gemini after approval |
| **History & Cleanup** | `last`, `chats`, `find <query>`, `pin <number>`, `clean`, `retry` | View/search/reconnect saved chats and replies, clean idle tabs, retry failed requests |

## Quick Start

1. Follow [First-Time Installation](#first-time-installation) to extract the ZIP, register the plugin via `MGWP-Install.cmd`, and sign in to Gemini.
2. Follow [Preparing Gemini MCP](#preparing-gemini-mcp) to create a public HTTPS URL with Tailscale Funnel or ngrok, then complete [Registering MCP in Gemini](#registering-mcp-in-gemini).
3. Run the `hello.txt` read test in [Verifying with Your First Chat](#verifying-with-your-first-chat) to confirm the connection.

## First-Time Installation

### Requirements

- A Windows PC with internet access, a Google account that can sign in to [Gemini Web](https://gemini.google.com/), and `mgwp-0.1.0.zip`
- [Node.js](https://nodejs.org/) 24+, [Chrome](https://www.google.com/chrome/), and [Paseo Desktop](https://paseo.sh/) 0.21.1+ can be installed automatically during setup.

### 1. Extract the ZIP

1. Right-click `mgwp-0.1.0.zip` in File Explorer and choose **Extract All**.
2. Open the extracted `mgwp` folder and double-click **`MGWP-Install.cmd`**. Do not move or delete this folder after installation. (If file extensions are hidden, it appears as **MGWP-Install**.)

### 2. Register in Paseo

The installer runs in Korean. Match the prompts below to the screens you see.

| Screen | What to do |
| --- | --- |
| **Node.js 24+ required** | Press **Y** to install Node.js LTS via WinGet. This may change your existing Node.js version. |
| **필요한 프로그램 설치** (Install required programs) | Review the list, type **Y**, and press **Enter**. If a separate Paseo installer window opens, complete it. |
| **Paseo 플러그인 설치** (Install the Paseo plugin) | Open **Paseo** from the Start menu and turn on **Settings → Plugins → Enable plugins**. Keep Paseo open, return to the installer window, verify the folder path, and press **Y**. |

### 3. Sign in to Gemini

1. In the **Gemini 로그인** (Gemini sign-in) step, sign in with a single Google account in the dedicated Chrome window that opens. (Its login state is separate from your regular Chrome.)
2. Once the Gemini input box and model menu appear, **keep Chrome open and press Enter in the installer window**.
3. Complete [Tunnel Setup & Connection](#tunnel-setup-and-connection) and register MGWP in Gemini, then verify with [Your First Chat](#verifying-with-your-first-chat).

## Preparing Gemini MCP

MCP requires a Google account with access to Gemini Developer Mode and a public HTTPS URL. Create a URL using either [Tailscale Funnel](#setting-up-tailscale-funnel) or [ngrok](#setting-up-ngrok), then [register it in Gemini](#registering-mcp-in-gemini).

- **First-time install:** Finish [First-Time Installation](#first-time-installation) first, then continue with tunnel setup below.
- **Already installed:** Open **MGWP-Install.cmd → M → 4** to launch the MCP connection screen.

## Tunnel Setup and Connection

Choose one of the two options in the **MCP 연결** (MCP connection) screen. If the tool is not installed, press **Y** to install it via WinGet, or download it manually from the official links below.

> **Important**
> - **Keep the installer window open until Gemini registration is finished.** When no existing server is running, this window hosts a temporary MCP server.
> - The default MCP port is `3316`. If you changed it, use your custom port in the commands below.
> - **Never expose Chrome control port `9222` to the internet.**

### Setting Up Tailscale Funnel

1. Select **1 or Enter** on the **MCP Connection** screen.
   - Manual install: Download [Tailscale for Windows](https://tailscale.com/download/windows) or run in PowerShell:

```powershell
winget install --id Tailscale.Tailscale --exact
```

2. Sign in to Tailscale and check the [Tailscale Funnel requirements](https://tailscale.com/docs/features/tailscale-funnel).
3. Proceed based on your existing Funnel configuration:
   - If an existing Funnel rule already points to `http://127.0.0.1:3316`, verify the URL and press **Enter**.
   - If Funnel is empty, press **Y** only if you consent to exposing port `3316` to the internet, then open the approval link shown.
   - Do not overwrite Funnel/Serve rules used by other services.
4. If the URL is not detected automatically, see [Manual Tailscale Funnel Setup (KO)](CLEAN-INSTALL.md#tailscale-funnel-수동-설정).

### Setting Up ngrok

1. Select **2** on the **MCP Connection** screen.
   - Manual install: Install [ngrok for Windows](https://ngrok.com/download) or run in PowerShell, then open a new PowerShell window:

```powershell
winget install --id Ngrok.Ngrok --exact
```

2. For first-time use, add your [ngrok authtoken](https://dashboard.ngrok.com/get-started/your-authtoken). Replace `YOUR_AUTHTOKEN` with your own token and never share it:

```powershell
ngrok config add-authtoken YOUR_AUTHTOKEN
```

3. In the same PowerShell window, start the [ngrok HTTP tunnel](https://ngrok.com/docs/gateway/agent/cli) and keep the window open:

```powershell
ngrok http http://127.0.0.1:3316 --inspect=false
```

4. Return to the installer window and paste only the HTTPS URL shown next to `Forwarding`. Press **Ctrl+C** in the ngrok window when you want to stop the tunnel.

## Registering MCP in Gemini

1. Open [Gemini Developer Mode](https://gemini.google.com/devmode) in the dedicated Chrome window using the same Google account, then click **+ Create new**.
2. Paste the **full HTTPS URL** from the installer window (including the secret path after the domain) into **MCP Server URL** and click **Next**. **This URL contains a secret key — never share it in chats, screenshots, or repositories.**
3. Review the permissions and data-sharing notice, click **Connect**, enter `MGWP` as the name, verify that `read_file` and other tools appear under **Available actions**, and click **Connect** to save.
4. Press **Enter** in the installer window, check the completion screen, and close the installer window. If you use ngrok, keep the ngrok window open. Verify the setup in [Your First Chat](#verifying-with-your-first-chat).

## Verifying with Your First Chat

### 1. Read Test

Open a test folder in Paseo that contains no secrets and create a short `hello.txt` file. In a new MGWP chat, ask:

> Use MGWP tools to read hello.txt and tell me the first line.

- Review the folder path and request details, then approve. In Gemini, **Allow** permits the tool call and **Deny** rejects it.
- Compare the reply with the actual first line of `hello.txt`. Note that the completion message in the installer only confirms that you pressed Enter — this chat test verifies the live connection.

### 2. File Edits and Approval Rules

- **Permission mode:** Switch to **Delegate after approval** (승인 후 위임) to edit files.
- **Execution approval:** File edits proceed only when you click **Apply**, and PowerShell commands only when you click **Run**. Click **Reject** to cancel.
- **MCP batch approval:** Consecutive changes to different files arriving within 120 ms share one approval card, up to **10** files and **64 KiB** of encoded JSON per batch.
- **MCP call limit:** Each Gemini web request allows up to **64** tool calls across reads and writes.
- **Approval timeout:** Respond to Paseo approval cards within **45 seconds**. Requests expire **55 seconds** after the server receives them (including queueing and saving), so longer wait times reduce the remaining approval window.

### 3. MCP Auto-Recovery

When Paseo loads the plugin, the local MCP server starts automatically. If Gemini replies that file tools are unavailable, MGWP checks whether all 5 tools are registered on the local server:

- **No tool calls recorded:** If all 5 tools are ready, MGWP automatically retries once in a new Gemini conversation via MCP.
- **Edit requested, but only read calls succeeded:** MGWP reports the number of read calls and notes that no edit request arrived. It does not edit files or resend automatically.

> **Auto-recovery exceptions:** MGWP never resends automatically if an approval dialog opened, a file edit was attempted, or attachments were included. Local health checks also cannot verify external tunnel reachability from Gemini.

### 4. Checking Logs When a Response Stalls

If a response appears stuck, check the plugin logs in PowerShell. Each request shares an **8-character identifier**:

```powershell
& "$env:LOCALAPPDATA\Programs\Paseo\resources\bin\paseo.cmd" plugin logs paseo-mgwp
```

| Log entry | Meaning |
| --- | --- |
| `reply.details` | Checking approval details |
| `reply.connecting` | Gemini is connecting |
| `mcp.read.received` / `mcp.read.ok` | Local MCP server received and completed a read request |
| `reply.complete` | MGWP finished collecting the reply |

> Before resending any file-edit request, always check the actual state of the file first.

## Troubleshooting

| Symptom | Solution |
| --- | --- |
| Missing installer files | Re-extract the entire ZIP into an empty folder. |
| Automatic install error | Follow [Manual Setup (KO)](CLEAN-INSTALL.md#1-준비-사항), then reopen `MGWP-Install.cmd`. |
| Registration failed | Make sure Paseo is running and **Enable plugins** is turned on, then press **R** in the installer window. |
| Not listed after registration | Turn on **MGWP** under **Settings → Plugins** and start a new chat. |
| Model check failed or **남은 설정** (Remaining setup) shown | Sign in and press **Enter** to retry. If you already closed the installer, open [Dedicated Chrome](GUIDE.md#모델-선택) via `MGWP-Install.cmd` → **M → 2**, sign in, then send `!mgwp models` in Paseo. |
| Repeated abnormal Gemini replies | Check whether files were already modified. If this happens only in headless mode, switch the [Dedicated Chrome launch mode (KO)](CLEAN-INSTALL.md#전용-chrome-실행-방식). |
| HTTP 502 on MCP call | Run `!mgwp mcp` in a Paseo MGWP chat to start the local server. Verify your tunnel points to the same port and re-register if the URL or key changed. |

> **Tip:** Preparing the input box can take up to 60 seconds. Before resending, check Chrome status with `!mgwp status` and estimated input usage with `!mgwp usage`.

---

[User Guide (KO)](GUIDE.md) · [Installation Help (KO)](CLEAN-INSTALL.md)

## License

MGWP is distributed under the [MIT License](LICENSE).

Copyright © 2026 deepseekee
