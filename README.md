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
  <sub><b>Needs you.</b> The home page collects every question and permission request from all your projects. The sidebar shows each Thread's state at a glance: Working, Needs answer, Needs permission, or a tick when it finished.</sub>
</p>

## A tour

### Follow the work as it happens

<img src="docs/assets/screenshots/conversation.png" alt="A Thread with a question from the agent in the conversation, and its todo list, agents and changed files beside it" width="100%">

<sub>Copilot plans with a todo list and splits work across subagents. The
column beside the conversation shows both, with the files the Thread changed.
Here a Thread checks accessibility and asks how to install a missing
tool.</sub>

### Review every change

<img src="docs/assets/screenshots/changes.png" alt="The Changes panel with the files a Thread changed and the changed lines of one of them, beside the conversation" width="100%">

<sub>The Changes panel lists the files a Thread changed and shows the changed
lines. Comment on a line or revert a change before you ship it. Threads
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

## UAM beside the GitHub Copilot app

GitHub's own
[Copilot app](https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app)
is a desktop application for macOS, Linux and Windows. Both can run several
Copilot tasks at once in separate git worktrees, and both can run prompts on a
schedule.

- **UAM fits** when you work in a browser, for example through Citrix or on a
  phone, or when you use [GitLab](docs/guide/git-and-gitlab.md). It also fits
  when you want [fixed guards](docs/guide/approvals-and-safety.md#git-guard)
  for Git commands and
  [routines](docs/guide/agents-and-automation.md#routines) that run on your
  own Linux machine.
- **The Copilot app fits** when you work on GitHub from your own desktop. It
  has GitHub issues, pull requests and CI results built in, and it can run a
  task in a cloud sandbox.

## Get started

You need Linux with `curl` and `git`, and a GitHub account with Copilot.

1. **Install UAM.** Get the release file with the commands in
   [getting started](docs/guide/getting-started.md#2-install-uam), or install
   with Go:

   ```sh
   go install -tags copilot_no_inprocess github.com/RandomCodeSpace/unified-agent-manager/cmd/uam@latest
   export PATH="$HOME/go/bin:$PATH"
   ```

2. **Install the [GitHub Copilot CLI](https://github.com/github/copilot-cli).**
   If it is too old later, UAM shows the version you need.

   ```sh
   curl -fsSL https://gh.io/copilot-install | bash
   ```

3. **Start UAM.** Behind a company proxy,
   [set its variables first](docs/guide/getting-started.md#1-set-the-company-proxy).

   ```sh
   uam web
   ```

4. **Open the printed address** and sign in with the access token it shows.
   Add a Project, start a Thread and send your first message.

[Getting started](docs/guide/getting-started.md) has every step up to the first
answer, and shows how to use UAM from a phone.

UAM keeps running after you close the terminal or the browser. On systems with
systemd it also starts itself at boot, without root
([boot service](docs/guide/getting-started.md#boot-service)). On a remote
machine, use the SSH forwarding command `uam web` prints, or see
[running the service](docs/guide/running-the-service.md). Sign-in is always
required.

## Commands

| Command | What it does |
|---|---|
| `uam web` | Start UAM, or show where it is already running |
| `uam web status [--json]` | Show whether UAM is running |
| `uam web stop` | Stop UAM and the Copilot sessions it runs |
| `uam web service remove` | Stop UAM starting at boot |
| `uam web token set` | Set the access token from standard input |
| `uam thread --help` | [Start and follow Threads from a script](docs/guide/scripts.md) |
| `uam version` | Print the version |
| `uam help` | Show help |

`uam web` also accepts these flags:
[`--listen`](docs/guide/running-the-service.md#listen-beyond-loopback),
[`--public-origin`](docs/guide/running-the-service.md#same-host-https-reverse-proxy)
and [`--log-headers`](docs/guide/running-the-service.md#log-request-headers).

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
- [All documentation](docs/README.md)

## Build from source

Source builds need Git, make, Go 1.26.12 or newer, Node.js 22 or newer and
pnpm. `corepack enable` gives the pinned pnpm. Node.js 25 and newer and
Fedora's package have no Corepack: run `npm install -g corepack` first.

```sh
git clone https://github.com/RandomCodeSpace/unified-agent-manager.git
cd unified-agent-manager
make build      # build the UI and the uam binary
make test-e2e
make test-ui
```

Release archives are static builds made with `-tags copilot_no_inprocess`, as
in the `go install` command above. Published tags already contain the built
UI, so `go install` of a release does not need Node.js. See [testing](docs/testing/overview.md), [`web/README.md`](web/README.md) and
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
