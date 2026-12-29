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

UAM runs GitHub Copilot on your Linux machine and shows the work in your
browser. Start a coding task and close the tab: the work continues. UAM tells
you when Copilot has a question, needs a permission or is done.

It is for developers who give Copilot several tasks at the same time, or who
work from a browser, a remote machine or a phone. Each task is a **Thread**: a
conversation with Copilot in a project folder, with its own model, branch and
history.

<p align="center">
  <img src="docs/assets/screenshots/needs-you.png" alt="The UAM home page listing Threads that need an answer or a permission, with every Thread and its state in the sidebar" width="100%">
  <br>
  <sub><b>Needs you.</b> The home page collects the questions and permission requests of all your projects. The sidebar shows the state of each Thread: a ring while it works, Answer or Permission when it needs you, and the time when it is done.</sub>
</p>

## Get started

You need a Linux machine with `curl` and `git`, and a GitHub account with
Copilot. You do not need root.

Behind a company proxy?
[Set it first](docs/guide/getting-started.md#1-set-the-company-proxy), in the same
shell.

1. **Install UAM.** These commands put the newest release in `~/.local/bin`.

   ```sh
   VERSION=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/RandomCodeSpace/unified-agent-manager/releases/latest | sed 's|.*/v||')
   ARCH=$(uname -m | sed 's/x86_64/amd64/; s/aarch64/arm64/')
   curl -fLO "https://github.com/RandomCodeSpace/unified-agent-manager/releases/download/v$VERSION/uam_${VERSION}_linux_$ARCH.tar.gz"
   tar -xzf "uam_${VERSION}_linux_$ARCH.tar.gz" uam
   install -D -m 755 uam ~/.local/bin/uam
   export PATH="$HOME/.local/bin:$PATH"
   ```

   If a new shell does not find `uam`, add the `export PATH` line to `~/.profile`.

2. **Install the [GitHub Copilot CLI](https://github.com/github/copilot-cli).**

   ```sh
   curl -fsSL https://gh.io/copilot-install | bash
   ```

3. **Start UAM.** It runs in the background and prints its address and your
   access token.

   ```sh
   uam web
   ```

4. **Open the address** and enter the token. If Copilot is not signed in yet,
   sign in at **Settings → Accounts → GitHub Copilot**. Then add a Project and
   send your first message.

[Getting started](docs/guide/getting-started.md) explains each step, and also an
SSH tunnel to a remote machine, a phone, an installation with Go or npm, and
updates. On systems with systemd, UAM also
[starts at boot](docs/guide/getting-started.md#boot-service).

## A tour

### Follow the work as it happens

<img src="docs/assets/screenshots/conversation.png" alt="A Thread with a question from the agent in the conversation, and its todo list, agents and changed files beside it" width="100%">

<sub>Copilot plans with a todo list and splits work across subagents. The
column beside the conversation shows both, with the files that the Thread
changed. Here a Thread checks accessibility and asks how to install a missing
tool.</sub>

### Review every change

<img src="docs/assets/screenshots/changes.png" alt="The Changes panel with the files a Thread changed and the changed lines of one of them, beside the conversation" width="100%">

<sub>The Changes panel shows the files and lines that a Thread changed. Comment
on a line, or revert a change before you ship it. A new Thread starts in its own
git worktree, so Threads do not disturb each other. See
[Git and GitLab](docs/guide/git-and-gitlab.md).</sub>

### And more

- **[Approvals](docs/guide/approvals-and-safety.md)** show exactly what Copilot
  wants to run. You allow it once, allow it for the Thread, or deny it.
- **[Budgets](docs/guide/usage-and-budgets.md#budget)** tell UAM when to stop a
  Thread. Work in progress and the final handoff can take the cost over the
  limit.
- **[Notifications](docs/guide/running-the-service.md#notifications)** reach
  your browser or phone.
  [Alerts](docs/guide/running-the-service.md#alerts-to-a-web-address) reach a
  web address, such as a team chat.
- **[Routines](docs/guide/agents-and-automation.md#routines)** run a prompt on a
  schedule, or once at a set time. **[Scripts](docs/guide/scripts.md)** start
  Threads from a shell, cron or CI.
- **[Ship](docs/guide/git-and-gitlab.md#ship)** takes the work of a Thread to a merged
  pull request or merge request with one click.
- **[Spec Kit](docs/guide/spec-tools.md)** builds a larger feature from one message:
  the specification, the plan, the tasks and the code.
- **[Issues](docs/guide/git-and-gitlab.md#threads-from-open-issues)** of the
  repository can each start a Thread.
- **[Charts](docs/guide/agents-and-automation.md#charts) and diagrams** are drawn
  in the reply.
- **[Your own setup](docs/guide/copilot.md)**: custom models (also with Ollama),
  agents, skills, hooks and MCP servers.
- **[Since you left](docs/guide/threads.md#since-you-left)** sums up what
  happened while you were away.
- **[Install it as an app](docs/guide/getting-started.md#install-as-an-app)** on
  a computer or phone, in light or dark.

## Good to know

- **Permissions are not a sandbox.** A Thread can do what your user account can
  do, within the permission mode that you choose. Threads that you start in the
  project folder can edit the same files. In worktrees they stay apart.
- **Copilot only.** UAM uses GitHub Copilot through its SDK. Custom models also
  go through Copilot.
- **Sign-in is always required.** UAM listens only on its own machine until
  [you change that](docs/guide/running-the-service.md#listen-beyond-loopback).
- **Upgrading from an old version with a terminal dashboard?** Stop its
  sessions with the old binary first. See
  [limitations](docs/guide/limitations.md).

## UAM beside the GitHub Copilot app

GitHub's own
[Copilot app](https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app)
is a desktop application for macOS, Linux and Windows. Both can run several
Copilot tasks at once in separate git worktrees, and both can run prompts on a
schedule.

- **UAM fits** when you work in a browser, for example through Citrix or on a
  phone, or when you use [GitLab](docs/guide/git-and-gitlab.md). It also fits
  when you want [fixed guards](docs/guide/approvals-and-safety.md#git-guard)
  for Git commands, and routines that run on your own Linux machine.
- **The Copilot app fits** when you work on GitHub from your own desktop. It
  has GitHub issues, pull requests and CI results built in, and it can run a
  task in a cloud sandbox.

## Commands

| Command | What it does |
|---|---|
| `uam web` | Start UAM, or show the address and the token of the running UAM |
| `uam web status [--json]` | Show whether UAM is running |
| `uam web stop` | Stop UAM and the Copilot sessions it runs |
| `uam web service remove` | Stop UAM starting at boot |
| `uam web token set` | Set the access token from standard input |
| `uam thread --help` | [Start and follow Threads from a script](docs/guide/scripts.md) |
| `uam source <dir>` | Write the source of this build into a folder |
| `uam version` | Print the version |
| `uam help` | Show help |

`uam web` also accepts these flags:
[`--listen`](docs/guide/running-the-service.md#listen-beyond-loopback),
[`--public-origin`](docs/guide/running-the-service.md#same-host-https-reverse-proxy)
and [`--log-headers`](docs/guide/running-the-service.md#log-request-headers).

## Documentation

- [Web guide](docs/guide/index.md): one page for each topic
- [Commands a Thread accepts](docs/reference/web-commands.md)
- [All documentation](docs/README.md)

## Build from source

Source builds need Git, make, Go 1.26.12 or newer, Node.js 22.12 or newer and
pnpm. `corepack enable` gives the pinned pnpm. Node.js 25 and newer and
Fedora's package have no Corepack: run `npm install -g corepack` first.

```sh
git clone https://github.com/RandomCodeSpace/unified-agent-manager.git
cd unified-agent-manager
make build      # build the UI and the uam binary
make test-e2e
make test-ui
```

Release archives are static builds made with `-tags copilot_no_inprocess`.
Published tags already contain the built UI, so
[`go install`](docs/guide/getting-started.md#2-install-uam) of a release does not
need Node.js. See [testing](docs/testing/overview.md), [`web/README.md`](web/README.md) and
[release preparation](docs/contributing/releasing.md).

To correct a fault, start with [find a fault](docs/contributing/find-a-fault.md): it leads
from what you see to the place in the code.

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
