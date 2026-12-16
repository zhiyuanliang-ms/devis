# Devis

## Personal edition

This fork's `personal` branch builds **Devis Personal** separately from the original app. Run `npm ci` once, then `npm run personal`, or build the Windows installer with `npm run installer:personal`. The installer is under `out\personal-installer`. The commands in **Install** below install the original app, not this edition.

The window uses a fixed VS Code Dark Modern theme. **Ask Devis** stays on the right across Today, Projects and Inbox; the title bar shortcut focuses the composer. Open **Workspace notes** in the top toolbar to connect a local folder, or use the gear to choose your sources.

**Today** keeps your own picks until you change them. **Projects** holds ongoing work, backlog and completed tasks. **Inbox** groups requests, updates, sessions and miscellaneous items. No reply, merge or session event completes a task for you. Closing the window keeps monitoring in the tray; Quit stops it.

### Planning with Devis

In **Settings**, choose your workspace and enable **Plan my day automatically**. Alternatively, on Windows, start from source with `npm.cmd run personal '--' '--plan-workspace=C:\Dev'` in PowerShell, using your own workspace path. This saves the preference for subsequent launches. Changing or disconnecting the workspace turns it off.

On first open or focus each local day, Devis sends short `Knowledge` excerpts, open task titles and status, and available calendar times to your signed-in Copilot. It keeps your picks and fills up to three slots using existing tasks and the projects' next steps or open questions. It can bring a project into **Projects** without you tracking it first. Only Devis's own picks can rotate the next day. Automatic planning never edits your workspace.

Click a task to edit or delete it. The **×** on the row removes it from today only. In **Ask Devis**, type or dictate with Win+H, for example, “Put the review first and take the last item off today.” Refine the draft, then choose **Apply to Today**. Questions don't change your plan. This sends your request, recent turns, schedule, open tasks, recent updates and short workspace excerpts to Copilot, with tools disabled.

Use **Undo** after deleting a task or removing it from Today. For 30 days, **My plan → Recently removed** and “Restore my deleted plan” in **Ask Devis** let you restore individual items or a group removed together. Deleted tasks keep their original notes, priority, references, links and progress. Tasks only removed from Today keep any later edits. Automatic daily rotation doesn't fill the recovery list.

Plans, previews and tasks link back to relevant PRs, design notes and Knowledge. Devis resolves links from the source step, linked activity and task notes, not from model-generated destinations. It recognizes GitHub and Azure DevOps PR URLs, `owner/repo#123`, and unambiguous repository aliases from local Git origins. Relative Markdown links open only existing files inside the project's Knowledge folder.

**My plan → Update** focuses the chat on one task. Describe what changed, check the English entry, then choose **Save update**. This records your report on the task and in Project activity. For a linked project, it also updates `Last updated` and `## Progress` in `Knowledge\<project>\README.md`. A changed task or README requires a fresh draft. Unlinked updates stay in Devis. Reporting progress doesn't mark the task done or change the PR status.

**Delegate** prepares an assignment without running it. The chat also recognizes execution requests. Review the exact message and folder, then choose **Start in Copilot**. Open GitHub Copilot Desktop and add your workspace as a local folder project first. On Windows, Devis uses Desktop's `github.exe` CLI, not `gh` or a code-executing SDK session. Because `session new --repo` cannot target a folder, a Desktop launcher chat creates an empty session. Only after confirming the new session ID, project and folder does Devis send your message in interactive mode. Check Desktop for approval requests. If delivery is uncertain, check the session before retrying.

Enable **Track project progress and review my day** in Settings (or pass `--daily-review` with a connected workspace). Devis checks PRs on current tasks and next steps via the signed-in `gh` and Azure CLI every 30 minutes while running, separately from the PR inbox. **Projects → Project activity** shows the last verified PR status alongside dated Knowledge. A merged PR is not evidence of a rollout.

**Today → Daily check-in** keeps seven days of activity locally. After 18:00 local time, or with **Review now**, Copilot summarizes task, PR, session and note titles and statuses, not transcripts. Late work or a missed evening is picked up on the next day's check. **History** shows the underlying updates even if the summary is unavailable. Disconnecting the workspace clears its progress history.

### Other sources

In **Settings**, choose sources individually. Nothing is connected by default.

- Enter Azure DevOps organization names for assigned and authored PRs (`az login`). Teams, Outlook, calendar and S360 use your local Agency MCP servers. The planner doesn't run reviews, workers or pipelines.
- Connect a local folder with `Knowledge\<project>\README.md`, `NoobsGuide` and/or `ProjectContext`. Track projects through **Workspace notes**. Only a confirmed progress update writes to a linked README.
- **Follow Copilot activity** installs `devis-personal.json` under your Copilot user hooks directory. Start a new local session with a [compatible Copilot harness](https://code.visualstudio.com/docs/agent-customization/hooks). Hook availability depends on the client and policy. `agentStop` means a turn ended, not task completion. Turn this setting off before uninstalling.
- Activity uses local session names and read-only Copilot Desktop and VS Code (including Insiders) indexes. The arrow opens the original session when the client mapping is unambiguous. **Recent** means the client recorded workspace activity today, not that a turn finished. When no mapping is available, use **Session details and manual link** to paste a Desktop link.
- Reply previews are optional and local. For a matching local `events.jsonl`, **TL;DR with Copilot** sends the current reply only when clicked.
- Mail and Teams skip obvious social or personal messages before optional Copilot classification. Only work updates and requests become cards. Without summaries, Devis looks for explicit work signals. Sync cursors and hashed mail IDs prevent repeat reads.
- **Today → Needs you** shows the first three items, urgent requests first. **See all** opens the full queue. **Done** files the current request or clears the due follow-up without completing the linked task or changing the original message. New actionable updates can return. Keep your planner data private; it is stored in `%APPDATA%\Devis Personal`, not the repository.

`npm run check:personal` runs offline workflow and Electron tests. PRs targeting `personal` build an installer artifact. Pushes to `personal` publish a separate [fork prerelease](https://github.com/zhiyuanliang-ms/devis/releases) tagged `personal-v…`. **Settings → Check for updates** finds only personal installers. Installation is manual.

## Original edition

Devis is a desktop app for reviewing Azure DevOps pull requests with GitHub Copilot, with a Workspace where a lead agent and its workers take on domains.

## Install

You need Windows, the GitHub CLI, and access to this repository. Invites only work for personal GitHub accounts, so sign `gh` in with the one that was invited. Copilot can stay on your work account.

1. Install the GitHub CLI: `winget install GitHub.cli`. If that asks for admin, use the zip from [GitHub CLI releases](https://github.com/cli/cli/releases) and put `gh.exe` on your PATH.
2. Sign in: `gh auth login`.
3. In PowerShell, run:

   ```powershell
   gh release download -R kipackjeongMS/devis -p install.ps1 -O - | Out-String | iex
   ```

Setup installs Devis for you only, without admin, and opens it. The first run walks you through the rest: the Azure CLI and its sign-in, Agency, and the Azure DevOps orgs to watch. The same line upgrades or repairs an install.

- For the newest preview build, set `$env:DEVIS_CHANNEL = 'preview'` first.
- Releases aren't signed yet, so SmartScreen may ask the first time. The install checks the Setup's SHA-512 before it runs it.
- Your data stays in `%APPDATA%\ADO PR Ops`. Uninstalling or updating keeps it.

## Updates

Devis checks for a new release every 4 hours, through the GitHub CLI's sign-in. It installs once the workers are done, and goes back to the build before if the new one doesn't come up. Settings › Updates has the channel, Ask me, and Check now.

## Working on Devis

```powershell
npm ci
npm run build
npm run checks     # every scripts/*-harness.mjs; failures master already has don't count
npm start          # build and run from source
npm run deploy     # package and install this build for you
```

Pull requests run the same checks in GitHub Actions. A merge to master publishes a preview release, and a `v*` tag that matches `package.json`'s version publishes a stable one. [DESIGN.md](DESIGN.md) explains how it all fits together.

## Using Devis Core without the desktop app

`npm run build:core` builds the [Node entry point](src/core/index.mts) and TypeScript declarations in `out/core`. It uses the installed Copilot SDK, Agency for Microsoft 365 and the Azure CLI for Azure DevOps. No window, app database or background runner is needed.

```js
import { listAssignedPRs, readProfile, scanTeams, stopCopilotClient, summarize, withMcp } from "./out/core/index.mjs";

const me = await withMcp("m365-user", readProfile);
const chats = await withMcp("teams", client => scanTeams(client, me, () => null, Date.now()));
const prs = await listAssignedPRs("your-org");
try {
    const counts = { reviewRequests: chats.asks.length, activePRs: prs.length };
    console.log(await summarize(JSON.stringify(counts), "Describe these counts in one sentence."));
} finally {
    await stopCopilotClient();
}
```

Save `chats.cursors` after processing the results and pass `id => cursors.get(id) ?? null` on later scans. Check `errors`, `left` and `throttled` before treating a scan as complete. `summarize` disables all tools. The consumer chooses the prompts, polling schedule, storage and actions. Stop the shared client once, at shutdown.
