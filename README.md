<div align="center">

<img src="docs/assets/banner.svg" alt="UAM, a browser workspace for GitHub Copilot" width="100%">

<p>
  <a href="https://github.com/RandomCodeSpace/unified-agent-manager/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/RandomCodeSpace/unified-agent-manager/ci.yml?branch=main&label=ci&style=for-the-badge&logo=githubactions&logoColor=white"></a>
  <a href="https://github.com/RandomCodeSpace/unified-agent-manager/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/RandomCodeSpace/unified-agent-manager?style=for-the-badge&logo=github"></a>
  <a href="https://github.com/RandomCodeSpace/unified-agent-manager/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/RandomCodeSpace/unified-agent-manager/total?style=for-the-badge&logo=github&label=downloads"></a>
  <img alt="Linux and macOS" src="https://img.shields.io/badge/Linux%20%7C%20macOS-supported-0ea5e9?style=for-the-badge&logo=terminal&logoColor=white">
</p>

</div>

UAM gives GitHub Copilot a home in your browser. Start a coding task, close
the tab, and come back later: the work keeps going on your machine, and UAM
tells you when Copilot has a question, needs your permission, or is done.

Run several tasks across your projects at once. Each one is a **Thread**: a
conversation with Copilot in a project folder, with its own model, branch
and history.

<p align="center">
  <img src="docs/assets/screenshots/needs-you.png" alt="The UAM home page listing Threads that need an answer or a permission, with every Thread and its state in the sidebar" width="100%">
  <br>
  <sub><b>Needs you.</b> The home page collects every question and permission request from all your projects. The sidebar shows each Thread's state at a glance: Working, Needs answer, Needs permission or Finished.</sub>
</p>

## Why UAM

- **Leave and come back.** Threads run on the machine where UAM is installed,
  not in your browser. Close the laptop; the work and the conversation are
  still there when you return.
- **Many tasks, one place.** Group Threads by project, run them side by side,
  and see which ones are waiting on you.
- **You approve what matters.** Copilot asks before it runs commands or writes
  files, unless you choose otherwise for a Thread.
- **See every change.** Review the files a Thread touched before you commit.
- **Use it anywhere.** Works on a desktop, a laptop over SSH, or your phone,
  in light or dark.

## A tour

### Follow the work as it happens

<img src="docs/assets/screenshots/conversation.png" alt="A Thread showing its todo list, a question from the agent, and five subagents working in parallel" width="100%">

<sub>Copilot plans with a todo list, splits work across subagents, and shows
every command it runs. Here a Thread checks accessibility with five subagents
while it asks how to install a missing tool.</sub>

### Stay in control

<img src="docs/assets/screenshots/permission.png" alt="A permission card asking to run a shell command outside the project, with Deny, Allow for this thread and Allow once buttons" width="100%">

<sub>When Copilot wants to do something that needs your say, a card shows
exactly what it will run. Allow it once, allow it for the rest of the Thread,
or deny it. See [approvals and safety](docs/guide/approvals-and-safety.md).</sub>

### Review every change

<img src="docs/assets/screenshots/changes.png" alt="The Changes panel listing uncommitted and committed files a Thread changed, beside the conversation" width="100%">

<sub>The Changes panel lists the files a Thread changed, split into committed
and not yet committed, so you can read each one before you ship it. Threads
can also work on their own branch or git worktree. See
[Git and GitLab](docs/guide/git-and-gitlab.md).</sub>

### Charts and diagrams in the conversation

<img src="docs/assets/screenshots/charts.png" alt="Diagrams rendered in the conversation and two pinned charts in a side panel" width="100%">

<sub>Ask for a chart or a diagram and it is drawn in the reply. Pin charts to
a project and refresh them later without spending a model call. See
[charts](docs/guide/agents-and-automation.md#charts).</sub>

### Make it yours

<img src="docs/assets/screenshots/settings.png" alt="The Settings page with defaults for new Threads: model, effort, context size and mode" width="100%">

<sub>Pick default models, effort and permission mode for new Threads. Add your
own models (including Ollama), agents, skills, hooks, instructions and MCP
servers. See [settings](docs/guide/settings.md) and
[Copilot](docs/guide/copilot.md).</sub>

### Light, dark, and on your phone

<table>
  <tr>
    <td width="72%"><img src="docs/assets/screenshots/dark.png" alt="UAM in the dark theme"></td>
    <td width="28%"><img src="docs/assets/screenshots/phone.png" alt="A Thread on a phone-sized screen"></td>
  </tr>
</table>

<sub>Light, dark, or match your system. On a phone, add UAM to your home
screen to get it as an app with notifications. See
[install as an app](docs/guide/getting-started.md#install-as-an-app).</sub>

### And more

- **Routines** run a prompt on a schedule.
  ([Routines](docs/guide/agents-and-automation.md#routines))
- **Budgets** stop a Thread before it spends more than you set.
  ([Budget](docs/guide/usage-and-budgets.md#budget))
- **Notifications** tell you when a Thread needs you or finishes.
  ([Notifications](docs/guide/running-the-service.md#notifications))
- **Since you left** sums up what happened while you were away.
  ([Since you left](docs/guide/threads.md#since-you-left))
- **Connected instances** show Threads from your other machines in one list.
  ([web guide](docs/web.md))

## Get started

You need Linux or macOS, Node.js, and
[GitHub Copilot CLI](https://github.com/github/copilot-cli) 1.0.113 or newer,
signed in to your Copilot account.

1. **Install UAM.** Download an archive from
   [Releases](https://github.com/RandomCodeSpace/unified-agent-manager/releases),
   or install with Go:

   ```sh
   go install github.com/RandomCodeSpace/unified-agent-manager/cmd/uam@latest
   ```

2. **Start it.**

   ```sh
   uam web
   ```

3. **Open the printed address** and sign in with the access token it shows.
   Add a project folder, start a Thread, pick a model, and send your first
   message.

UAM keeps running after you close the terminal or the browser. On systems with
systemd it also starts itself at boot, without root
([boot service](docs/guide/getting-started.md#boot-service)). On a remote
machine, use the SSH forwarding command `uam web` prints, or see
[running the service](docs/guide/running-the-service.md). Sign-in is always
required.

The full walk-through is in [getting started](docs/guide/getting-started.md).

## Commands

| Command | What it does |
|---|---|
| `uam web` | Start UAM, or show where it is already running |
| `uam web status [--json]` | Show whether UAM is running |
| `uam web stop` | Stop UAM and the Copilot sessions it runs |
| `uam web service remove` | Stop UAM starting at boot |
| `uam web token set` | Set the access token from standard input |
| `uam version` | Print the version |
| `uam help` | Show help |

`uam web` also accepts `--listen`, `--public-origin` and `--log-headers`; see
the [web guide](docs/web.md).

## Good to know

- **Permissions are not a sandbox.** A Thread can do what your user account
  can do, within the permission mode you pick. Threads in the same folder can
  edit the same files; give them separate branches or worktrees when they
  need to stay apart.
- **Copilot only.** UAM works with GitHub Copilot through its SDK. Custom
  models, including Ollama, go through the same Copilot integration.
- **Upgrading from an older version?** Earlier releases had a terminal
  dashboard and support for other agents. Those are gone; their commands now
  return an error, and old records stay on disk untouched. Previous Copilot
  conversations can be imported in the browser. Stop old terminal sessions
  with the old binary before you upgrade. See
  [limitations](docs/guide/limitations.md).

## Documentation

- [Web guide](docs/web.md): one page per topic, from getting started to
  budgets and GitLab
- [Commands a Thread accepts](docs/web-commands.md)
- [Agents, skills, hooks and instructions](docs/settings-management.md)
- [All documentation](docs/README.md)

## Build from source

Source builds need Go 1.26.6 or newer, Node.js and pnpm (`corepack enable`
gives the pinned version).

```sh
make build      # build the UI and the uam binary
make test-e2e
make test-ui
```

Release archives are static builds made with `-tags copilot_no_inprocess`;
add that tag to `go install` for the same binary. Published tags already
contain the built UI, so `go install` of a release does not need Node.js.
See [testing](docs/testing.md), [`web/README.md`](web/README.md) and
[release preparation](docs/releasing.md).

<details>
<summary>Verify a release</summary>

`SHA256SUMS` is signed with [cosign](https://github.com/sigstore/cosign)
keyless signing from the release workflow. Download the archive,
`SHA256SUMS`, `SHA256SUMS.sig` and `SHA256SUMS.pem` from the release, then
check the signature before trusting the checksums:

```sh
cosign verify-blob --certificate SHA256SUMS.pem --signature SHA256SUMS.sig \
  --certificate-identity-regexp '^https://github.com/RandomCodeSpace/unified-agent-manager/.github/workflows/release.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
```

</details>
