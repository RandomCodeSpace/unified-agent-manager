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

These steps take you from nothing to the first answer. You need a Linux
machine and a GitHub account with Copilot. Your organisation must allow
Copilot CLI. Do the steps in order. Use one shell, as your own user.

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
shell that starts UAM. The boot service keeps these variables after a
reboot. Add the lines to `~/.profile` to have them in later shells.

## 2. Install UAM

The commands need `curl`. Debian and Ubuntu can be without it. Install
`git` too, because UAM needs it for changes and branches.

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

UAM runs in the background. It prints its address and your access token.
**Keep the access token private.** Run `uam web` again to see both again.
`uam web status` shows the address and version without the token.

If another program uses the port, UAM prints the command that takes the next
one. This can occur on a computer that you share. Then use that port in the
steps below.

## 5. Open UAM and sign in

On the same machine, also through Citrix, open `http://127.0.0.1:8260/`.
Enter the access token. This browser stays signed in for 30 days.

Too many wrong tokens block sign-in for up to ten minutes. Wait a few
minutes, then try again.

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
2. Select the folder of your repository. Choose **Continue**.
3. Check the name. Choose **Add project**.

To try UAM without a repository, choose **Start without a project**.

## 8. Start the first Thread

A Thread is one conversation with Copilot in a Project.

1. Choose **New thread**. Select your Project.
2. Keep the model. Keep **Default · Safe**.
3. Type "Explain what this project does" and press Enter.

The answer appears in the conversation. You can close the browser while
Copilot works. If Copilot asks for permission, read the request. Then
choose **Allow once** or **Deny**.

The mode decides what Copilot does without you.

- **Safe** asks you before risky actions. New Threads start in it.
- **Assisted** lets a reviewer model allow some requests. The rest ask you.
- **Allow all** approves requests by itself. Use it only if you trust the
  agent with your Linux account.
- **Plan** proposes a plan first. Start a message with `/plan` to use it.
- **Autopilot** continues across turns by itself. It is off by default.

See [[guide/approvals-and-safety]] before you leave Safe, and
[[guide/index]] for what to do next.

## Use UAM from a phone

The phone needs an HTTPS address for UAM. Over plain HTTP you cannot
install the app or get notifications.

This example uses [Caddy](https://caddyserver.com/docs/install) on the
same machine. `uam.example.com` stands for a name that points to it.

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

Open UAM from its new icon and sign in there. To turn on alerts, see
[[guide/running-the-service#Notifications]].

The app needs a connection to UAM. After an update it reloads by itself
when that is safe. If it shows **Reload**, finish or save your work first.

## Update UAM

UAM does not look for its own new releases. To update, run the commands of
step 2 again. They replace `~/.local/bin/uam`. Then choose
**Settings → Server → UAM and access → Restart onto \<version\>**.
[[guide/running-the-service#Restart UAM]] explains what happens to busy
Threads.

Update the Copilot CLI in **Settings → Accounts → GitHub Copilot**.

## Boot service

With a systemd user manager, `uam web` also enables `uam-web.service`. UAM
then starts at boot with the binary and flags you used. UAM asks systemd to
keep it running without a login (lingering). If the system refuses, UAM
starts at login and stops at the last logout. UAM then prints the command
with which an administrator changes that. Without a user manager, run `uam web` after each
reboot. `uam web status` shows which case applies. See also
[[guide/limitations]].

The boot service keeps the proxy and certificate variables of step 1. For
custom models it also needs their `UAM_BYOM_*` variables. Set those in the
shell before you start UAM. UAM writes them to the owner-only file
`boot-service.env` beside the token. If one is missing at a later start,
UAM removes it from the file, and its models can fail after a reboot.

UAM keeps `UAM_BYOM_*` variables to itself. Agents, repository hooks and
the commands UAM runs don't get them. When an agent starts UAM from its
shell, UAM takes the missing ones from that file.

If `uam-web.service` exists and UAM did not write it, UAM leaves it as it
is.

`uam web service remove` disables and removes the unit and its key file. The
running service and lingering stay. To install the unit again, remove
`boot-service-removed` beside the token and start UAM. Use
`loginctl disable-linger` only if no other user service needs it.

## Remove UAM

1. Stop UAM and remove its boot service. If you turned on lingering only
   for UAM, turn it off with `loginctl disable-linger`.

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
