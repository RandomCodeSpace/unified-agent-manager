<div align="center">

<img src="docs/assets/logo.svg" alt="UAM logo" width="96">
<br>
<br>
<p>
  <a href="https://github.com/RandomCodeSpace/unified-agent-manager/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/RandomCodeSpace/unified-agent-manager/ci.yml?branch=main&label=ci&style=for-the-badge&logo=githubactions&logoColor=white"></a>
  <a href="https://github.com/RandomCodeSpace/unified-agent-manager/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/RandomCodeSpace/unified-agent-manager?style=for-the-badge&logo=github"></a>
  <a href="https://github.com/RandomCodeSpace/unified-agent-manager/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/RandomCodeSpace/unified-agent-manager/total?style=for-the-badge&logo=github&label=downloads"></a>
  <img alt="Linux" src="https://img.shields.io/badge/Linux-supported-0ea5e9?style=for-the-badge&logo=terminal&logoColor=white">
</p>
<br>
<img src="docs/assets/banner.svg" alt="UAM, a browser workspace for GitHub Copilot" width="100%">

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

## A tour

### Follow the work as it happens

<img src="docs/assets/screenshots/conversation.png" alt="A Thread showing its todo list, a question from the agent, and five subagents working in parallel" width="100%">

<sub>Copilot plans with a todo list, splits work across subagents, and shows
every command it runs. Here a Thread checks accessibility with five subagents
while it asks how to install a missing tool.</sub>

### Review every change

<img src="docs/assets/screenshots/changes.png" alt="The Changes panel listing uncommitted and committed files a Thread changed, beside the conversation" width="100%">

<sub>The Changes panel lists the files a Thread changed, split into committed
and not yet committed, so you can read each one before you ship it. Threads
can also work on their own branch or git worktree. See
[Git and GitLab](docs/guide/git-and-gitlab.md).</sub>

### And more

- **Approvals** show exactly what Copilot wants to run; allow it once, for the
  Thread, or deny it.
  ([Approvals and safety](docs/guide/approvals-and-safety.md))
- **Charts and diagrams** are drawn in the reply; pinned charts refresh
  without a model call.
  ([Charts](docs/guide/agents-and-automation.md#charts))
- **Your own setup**: default models and modes, custom models (including
  Ollama), agents, skills, hooks and MCP servers.
  ([Settings](docs/guide/settings.md), [Copilot](docs/guide/copilot.md))
- **Light, dark, or your phone**, installable as an app.
  ([Install as an app](docs/guide/getting-started.md#install-as-an-app))
- **Routines** run a prompt on a schedule.
  ([Routines](docs/guide/agents-and-automation.md#routines))
- **Budgets** tell UAM when to stop a Thread. Work already in progress
  and the final handoff can take spending over the limit.
  ([Budget](docs/guide/usage-and-budgets.md#budget))
- **Notifications** tell you when a Thread needs you or finishes.
  ([Notifications](docs/guide/running-the-service.md#notifications))
- **Since you left** sums up what happened while you were away.
  ([Since you left](docs/guide/threads.md#since-you-left))

## Get started

You need Linux, Node.js, and a current
[GitHub Copilot CLI](https://github.com/github/copilot-cli) signed in to
your Copilot account. If your CLI is too old, UAM shows the minimum
version you need.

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
the [web guide](docs/guide/index.md).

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

- [Web guide](docs/guide/index.md): one page per topic, from getting started to
  budgets and GitLab
- [Commands a Thread accepts](docs/reference/web-commands.md)
- [Agents, skills, hooks and instructions](docs/reference/settings-management.md)
- [All documentation](docs/README.md)

## Build from source

Source builds need Go 1.26.12 or newer, Node.js and pnpm (`corepack enable`
gives the pinned version).

```sh
make build      # build the UI and the uam binary
make test-e2e
make test-ui
```

Release archives are static builds made with `-tags copilot_no_inprocess`;
add that tag to `go install` for the same binary. Published tags already
contain the built UI, so `go install` of a release does not need Node.js.
See [testing](docs/testing/overview.md), [`web/README.md`](web/README.md) and
[release preparation](docs/contributing/releasing.md).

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

Nightly alpha releases are signed by the same workflow called from `main`: use
`'^https://github.com/RandomCodeSpace/unified-agent-manager/.github/workflows/release.yml@refs/heads/main$'`
as the identity for those.

</details>
