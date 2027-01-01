---
id: guide/getting-started
kind: guide
summary: From nothing to the first answer in eight steps, then a phone, updates and the boot service.
status: current
topics: [getting-started, install, copilot-cli, proxy, sign-in, phone, pwa, update, boot-service]
covers:
  - internal/cli/web.go
  - internal/cli/boot_service.go
  - .goreleaser.yml
  - web/e2e/sign-in.spec.ts
  - web/e2e/first-thread.spec.ts
---

# Getting started

Part of [[guide/index]].

These steps take you from nothing to the first answer.

You need:

- a Linux machine;
- a GitHub account with Copilot. Your organisation must allow Copilot CLI.

Do the steps in order. Use one shell, as your own user. You do not need root,
except to install `curl` and `git`.

## 1. Set the company proxy

Skip this step if your machine reaches the internet directly.

Replace the example values with those of your company.

```sh
export HTTPS_PROXY=http://proxy.example.com:8080
export HTTP_PROXY=http://proxy.example.com:8080
export NO_PROXY=localhost,127.0.0.1,.example.com
export NODE_EXTRA_CA_CERTS=/path/to/company-ca.pem
```

- `HTTPS_PROXY` and `HTTP_PROXY` name the proxy.
- `NO_PROXY` lists the hosts to reach without it, such as your GitLab.
- `NODE_EXTRA_CA_CERTS` names a PEM file with the certificate of your
  company. You need it when the proxy opens encrypted traffic.

Set them before `uam web`. UAM and Copilot use the environment of the
shell that starts UAM. Add the lines to `~/.profile` to have them in later
shells. [[guide/running-the-service#Proxy and certificates]] lists all
variables and tells how to change them later.

## 2. Install UAM

Install `curl` for the download and `git` for changes and branches.

```sh
sudo apt install curl git   # Fedora: sudo dnf install git
```

Copy these commands. They get the newest release and put `uam` in
`~/.local/bin`.

```sh
VERSION=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/RandomCodeSpace/unified-agent-manager/releases/latest | sed 's|.*/v||')
ARCH=$(uname -m | sed 's/x86_64/amd64/; s/aarch64/arm64/')
curl -fLO "https://github.com/RandomCodeSpace/unified-agent-manager/releases/download/v$VERSION/uam_${VERSION}_linux_$ARCH.tar.gz"
tar -xzf "uam_${VERSION}_linux_$ARCH.tar.gz" uam
install -D -m 755 uam ~/.local/bin/uam
export PATH="$HOME/.local/bin:$PATH"
uam version
```

The last command prints the version. If a new shell does not find `uam`,
add the `export PATH` line to `~/.profile`.

You can also download the file in a browser from
[Releases](https://github.com/RandomCodeSpace/unified-agent-manager/releases).
Take `linux_amd64` for Intel and AMD, or `linux_arm64` for ARM. Then run
the commands from `tar` on.

With Go installed, you can use these commands instead. They put `uam` in
`~/go/bin`.

```sh
go install -tags copilot_no_inprocess github.com/RandomCodeSpace/unified-agent-manager/cmd/uam@latest
export PATH="$HOME/go/bin:$PATH"
```

## 3. Install the Copilot CLI

GitHub's script puts `copilot` in `~/.local/bin`. It needs no Node.js.

```sh
curl -fsSL https://gh.io/copilot-install | bash
copilot --version
```

You can use npm instead. The package needs
[Node.js](https://nodejs.org/en/download) 22 or newer. Check it with
`node --version`.

```sh
npm install -g @github/copilot
```

If npm reports `EACCES`, let it install in your home folder. Then run the
command again.

```sh
npm config set prefix ~/.local
```

GitHub lists [other ways to install it](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli).

## 4. Start UAM

```sh
uam web
```

UAM runs in the background. You can close the shell. UAM prints its address
and your access token. **Keep the access token private.**

- To see the address and the token again, run `uam web` again.
- To see the address and the version without the token, run
  `uam web status`.
- To stop UAM, run `uam web stop`.

If the Copilot CLI is missing or too old, UAM prints the commands that correct
it. If another program uses the port, UAM prints the command that takes the
next one. Then use that port in the steps below.

## 5. Open UAM and sign in

On the same machine, also through Citrix, open `http://127.0.0.1:8260/`.
Enter the access token. The **i** beside the field tells how to see it again. This browser
stays signed in for 30 days.

Too many wrong tokens block sign-in for up to ten minutes. Wait a few
minutes, then try again.

If UAM says that the token is not the one of the computer, run `uam web` there again and
copy the token that it prints.

### Connect from Windows

UAM listens only on its own machine. From another computer, use an SSH
tunnel. In PowerShell, put in your Linux user name and host.

```powershell
ssh -N -L 127.0.0.1:8260:127.0.0.1:8260 you@linux-host
```

Leave the window open. Browse to `http://127.0.0.1:8260/`. If the port is
busy on your computer, change the first `8260` to `18260` and open
`http://127.0.0.1:18260/`.

For access without a tunnel, see
[[guide/running-the-service#Listen beyond loopback]].

## 6. Sign in to Copilot

UAM uses the sign-in of the Copilot CLI. If you already use `copilot` on
this machine, go to step 7.

1. Open **Settings → Accounts → GitHub Copilot**.
2. Choose **Sign in with GitHub**. A GitHub page opens.
3. Enter the code that UAM shows.
4. Approve Copilot CLI.

See [[guide/copilot#GitHub Copilot sign-in]] for a token or a problem.

## 7. Add a Project

A Project is one folder on the Linux machine.

1. Close Settings. On the first page, choose **Open a project**.
2. Select the folder of your repository.
3. Check the name. Choose **Add project**.

To try UAM without a repository, choose **Start** beside **Work without a project**. UAM
then gives the Thread an empty folder of its own.

## 8. Start the first Thread

A Thread is one conversation with Copilot in a Project.

1. Choose **New thread**. The name of your Project is at the top.
2. Keep the model and **Safe**.
3. Type "Explain what this project does" and press Enter.

The answer appears in the conversation. You can close the browser while
Copilot works. If Copilot asks for permission, read the request. Then
choose **Allow once** or **Deny**.

**Safe** is the permission mode. It asks you before risky actions.
Read [[guide/approvals-and-safety]] before you choose another mode. To see a
plan before Copilot changes a file, start the message with `/plan`.

[[guide/index]] shows what to do next.

## Use UAM from a phone

The phone needs an HTTPS address for UAM. Over plain HTTP you cannot
install the app or get notifications.

This example uses [Caddy](https://caddyserver.com/docs/install) on the
same machine. Replace `uam.example.com` with a name that points to it.

1. Put this in `/etc/caddy/Caddyfile`.

   ```caddyfile
   uam.example.com {
       reverse_proxy 127.0.0.1:8260 {
           flush_interval -1
       }
   }
   ```

2. Run `sudo systemctl reload caddy`.
3. On the phone, open `https://uam.example.com/` and sign in.

Caddy gets a certificate by itself when the internet can reach the name.
Inside a company network, add `tls /path/to/cert.pem /path/to/key.pem` as
the first line of the block. The phone must trust that certificate.

A public address shows UAM's sign-in page to everyone. See
[[guide/running-the-service#Same-host HTTPS reverse proxy]] for other
proxies and what they must forward.

### Install as an app

- iPhone or iPad: in Safari choose **Share → Add to Home Screen**.
- Chrome or Edge: choose **Install UAM** or **Install app**.

Open UAM from its new icon and sign in there. Then turn on
[[guide/running-the-service#Notifications|notifications]].

The app needs a connection to UAM. After an update it reloads by itself
when that is safe. If it shows **Reload**, finish or save your work first.

## Update UAM

UAM does not look for its own new releases.

1. Run the commands of [step 2](#2-install-uam) again. They replace
   `~/.local/bin/uam`.
2. Choose **Settings → Health → Restart onto \<version\>**. [[guide/running-the-service#Restart UAM]] tells what
   happens to Threads that work.

**After an update from a version before 0.24.40**, also run `uam web stop` one time, and
then `uam web` with the flags that you use. A restart from Settings keeps the old
[boot service](#boot-service). Only `uam web` writes the new one, which keeps your proxy
and certificate variables for a start at boot. `uam web stop` interrupts Threads that
work, so wait until none does.

Update the Copilot CLI in **Settings → Accounts → GitHub Copilot**.

## Boot service

On a machine with a systemd user manager, `uam web` also makes UAM start at
boot. It enables the user unit `uam-web.service` with the binary and the flags
you used. `uam web status` tells if this works on your machine.

- UAM asks systemd to keep it running without a login (lingering). If the
  system refuses, UAM starts at login and stops at your last logout. UAM then
  prints the command with which an administrator changes that.
- Without a user manager, run `uam web` after each reboot.
- If `uam-web.service` exists and UAM did not write it, or wrote it for
  [[guide/running-the-service#One service per settings folder|another settings folder]],
  UAM does not change it.

The boot service gets the proxy and certificate variables of
[step 1](#1-set-the-company-proxy) and the `UAM_BYOM_*` variables of
[[guide/copilot#Custom models (bring your own model)|custom models]]. Set them
in the shell before you start UAM. UAM keeps them in `boot-service.env` beside
the token, readable only by you. If a `UAM_BYOM_*` variable is missing at a
later start, UAM removes it from the file. Its models can then fail after a
reboot. Agents, repository hooks and the commands that UAM runs do not get
these model keys.

To stop UAM from starting at boot, run `uam web service remove`. UAM itself
keeps running, and lingering stays on. To install the unit again, delete
`boot-service-removed` beside the token and start UAM.

## Remove UAM

1. Remove the boot service and stop UAM. If no other user service needs
   lingering, turn it off with `loginctl disable-linger`.

   ```sh
   uam web service remove
   uam web stop
   ```

2. Delete the program, `~/.local/bin/uam` or `~/go/bin/uam`.
3. **This deletes your Threads, settings and backups.** To delete the data
   too, remove `~/.config/uam`, `~/.cache/uam` and the folder `uam-<user id>`
   in `/tmp`. Threads without a Project have their files in
   `~/.config/uam/scratch`.

The Copilot CLI stays, with its sign-in and conversations in `~/.copilot`.
