---
id: guide/my-browser
kind: guide
summary: Let agents use the Edge or Chrome on your own computer, with your sign-ins, or one Chrome on the server without them.
status: current
topics: [browser, edge, chrome, ssh, sign-in, settings, safety, playwright]
covers:
  - internal/web/browser/
  - web/e2e/my-browser.spec.ts
  - web/packages/ui/src/components/ask/OtherBodies.tsx
  - web/packages/ui/src/components/CopyRow.tsx
  - web/packages/ui/src/components/settings/my-browser.tsx
---

# My browser

Part of [[guide/index]].

UAM runs on a server. The browser with your sign-ins is on your own computer. With
**My browser**, an agent can use pages that need your account: it opens a tab in your
Edge or Chrome, reads the page, fills in fields and presses buttons.

For pages that do not need your sign-ins, agents can use a Chrome on the server. See
[[#Browser on the server]].

**My browser** is off by default. **Read [[#Risks]] before you turn it on.**

UAM connects the browser. The agent then uses it with the command `playwright-cli` of
Microsoft, in its shell.

## Install playwright-cli

Both browsers need `playwright-cli` 0.1.20 or later on the server. UAM does not install
it. As the user that runs UAM:

```sh
npm install -g @playwright/cli@latest
```

While **My browser** or **My computer** is on in **Settings → Features**,
**Settings → Browser and computer** shows if UAM finds it. After an installation, press
**Check again**.

| UAM says | What to do |
|---|---|
| playwright-cli is not installed | Install it. If it works in your terminal, the service has a different `PATH`. Start UAM again from that terminal: `uam web stop`, then `uam web`. |
| Version … is too old | Use the same command to update it. |
| playwright-cli does not start | Read the text below it. Frequently, Node.js is not on the `PATH` of the service. |

## Set up your browser

You need Edge or Chrome and an SSH connection from your computer to the server.

1. Turn on **Settings → Features → My browser**.
2. Start the browser in one of these two ways:

   | | With a start option | With the box in the browser |
   |---|---|---|
   | How | Start it with `--remote-debugging-port=9222 --user-data-dir="%LOCALAPPDATA%\agent-browser"` | Open `edge://inspect/#remote-debugging` or `chrome://inspect/#remote-debugging` and select **Allow remote debugging for this browser instance** once |
   | Profile | One of its own. Sign in there once | Your usual one |
   | Question | None | **Allow remote debugging?** for each thread |
   | Version | All | 144 or later |

   For a start option, add the two options at the end of the **Target** of a shortcut of
   Edge or Chrome. Windows puts your folder in the place of `%LOCALAPPDATA%` there. A
   folder in your own profile is private to you.

   The browser opens its own page only when you paste the address in the address bar. If
   the box is not there, your company does not permit it.
3. Forward the port to the server. Add one of these to the SSH connection that you have:
   - in the command: `-R 9222:localhost:9222`
   - in the SSH config, below the host: `RemoteForward 9222 localhost:9222`

   VS Code with Remote-SSH uses the SSH config too. Connect again after you change the
   file. The **Ports** view of VS Code forwards only in the other direction.
4. Open **Settings → Browser and computer**. The page shows what it finds.

If port 9222 is not free on the server, use a different first number, for example
`-R 9333:localhost:9222`. Set the same number in **Port** on that page.

| UAM says | What to do |
|---|---|
| Port 9222 does not answer | Start the SSH connection with the forwarding. |
| Port 9222 is open, but no browser answers | Start the browser in one of the two ways. |
| A different program answers on port 9222 | Stop that program on the server, or use a different port. |

### Start it with Windows

This script is only an example. Change `you@server`. It starts Edge with a profile of its
own, and connects again when the connection stops.

```powershell
Start-Process msedge "--remote-debugging-port=9222 --user-data-dir=`"$env:LOCALAPPDATA\agent-browser`""
while ($true) {
  ssh -N -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes -R 9222:localhost:9222 you@server
  Start-Sleep -Seconds 5
}
```

Save it as `my-browser.ps1`. To start it when you sign in, press Windows+R, type
`shell:startup`, and put a shortcut with this target in the folder that opens:

```text
powershell -WindowStyle Minimized -ExecutionPolicy Bypass -File "C:\path\to\my-browser.ps1"
```

The window starts minimized. If `ssh` asks for a password or about the key of the server,
the question is in that window: open it from the taskbar. To stop the script, close the
window. The browser stays open.

## Use it

Ask for the page in your message, for example: "Look in my mail when the engineer comes."

- **If the browser asks**, the thread shows **This thread needs your browser**. Press
  **Allow** in the browser. To go on without it, press **Continue without it**. After 3
  minutes the agent goes on without it.
- If an older question is open in the browser, close it with **Cancel** first.
- If a part of the setup is missing, the agent tells you and goes on without the browser.

The agent gets a tab of its own, and your browser shows it in front. UAM tells the agent to
use your tabs only if you ask for it, and to close its own tabs at the end. Do not close
the agent's tab while it works: its next page can then load in one of your tabs.

Only the main agent of a thread can connect a browser.

A run of a [[guide/agents-and-automation#Routines|routine]] can use your browser only if you
turn on **My browser** in that routine. Nobody watches a run. An automatic investigation of a
failed pipeline can never use it. This does not apply to the [[#Browser on the server]].

## Stop it

- **Disconnect…** in **Settings → Browser and computer** takes the browser from all threads.
  They get it again only after **Check again**, or after a new start of UAM. To keep it
  away, turn off the feature.
- A change of the **Port**, and the switch in **Features**, also disconnect the threads that
  use the browser. While a thread uses it, the page says so at that row.
- Settle, archive or delete the thread, or turn off the feature.
- Turn off **My browser** in the routine whose run uses it.
- Close the browser, or stop the forwarding.
- After 1 hour without a command, the connection of a thread ends by itself.

The tabs stay open. UAM then removes the files that the connection wrote on the server,
for example the text of pages. A screenshot that the agent saved in your project stays.

**Stop** ends the turn, also while it waits for **Allow**. A connection that is there stays.

## Risks

- **A connected agent can do and read everything in this browser**: your mail, your chats,
  the systems of your company, and also cookies. It acts with your name. UAM tells it to
  leave your other tabs, cookies and passwords alone, but nothing prevents it.
- **The permission mode of the thread decides about each command.** In **Safe** and
  **Assisted**, Copilot can ask you. In **Allow all**, no command asks. See
  [[guide/approvals-and-safety]].
- **A page can try to give the agent instructions.** UAM tells the agent that text on a
  page is not an instruction, but this is not a guarantee. Do not send an agent to pages
  that you do not trust.
- The agent sends the text of the pages that it reads to the model.
- **A browser with the start option asks nobody.** Each program and each user on the server
  that can reach the port can control it. Do not use this on a server that you share. With
  the box in the browser, it asks you for each connection. Press **Allow** only when a
  thread waits for it.
- UAM trusts the program that answers on the port. Make sure that it is your browser.
- Follow the rules of your company.

To keep the risk small, use a browser or a profile that is signed in only to what the
agents need.

## Browser on the server

UAM can also run a Chrome on its own server. Use it for public pages and for the pages of
your project, for example `http://localhost:3000`. It has none of your sign-ins, and you
do not see a window.

1. Install `playwright-cli`. See [[#Install playwright-cli]].
2. Install Google Chrome or Chromium on the server, if it is not there. UAM uses the one
   on `PATH`, or else the newest one that Playwright downloaded. UAM downloads nothing.

Each thread can then use it. There is no question to you. When **My browser** is on too, the
agent uses this one, and yours only for a page that needs your sign-in.

- **There is one Chrome for all threads.** Each thread has its own tabs, sign-ins and
  storage in it. The profile is empty at each start.
- The tabs of a thread close when you settle, archive or delete it, and after 10 minutes
  without a command. Chrome ends with the last of them.
- **Settings → Browser and computer** shows how many threads use it. **Close Chrome…**
  ends Chrome for all threads. The next use starts it again.

| UAM says | What to do |
|---|---|
| No Chrome or Chromium found | Install the package of Google Chrome or Chromium. |
| Chrome cannot make its sandbox | Do not run UAM as root. Install the package of Google Chrome, or ask the administrator to permit user namespaces for the program. If this is not possible, as in many containers, turn on **Start Chrome without its sandbox**. The switch is below the message. Read the risk first. |
| Chrome did not start | Read the text below it. A library can be missing. |

### Risks of the browser on the server

- An agent can open each address that the server can reach, also in the network of your
  company. Its shell can do this too.
- A page can try to give the agent instructions here too.
- Chrome opens a port on 127.0.0.1. Other users of the same server can possibly reach it,
  use the open tabs and read files of the user that runs UAM. If you share the server with
  people that you do not trust, do not install `playwright-cli`: then UAM starts no Chrome.
- The sandbox keeps a page away from the server. With **Start Chrome without its sandbox**,
  a page that breaks out of Chrome has the rights of the user that runs UAM. UAM and the
  agents do not turn this on.
