---
id: guide/my-browser
kind: guide
summary: Let agents use the Edge or Chrome on your own computer, with your sign-ins, or one Chrome on the server without them.
status: current
topics: [browser, edge, chrome, ssh, sign-in, settings, safety, playwright]
covers:
  - internal/web/browser/
  - web/e2e/my-browser.spec.ts
  - web/packages/ui/src/components/ComposerBrowser.tsx
  - web/packages/ui/src/components/CopyRow.tsx
  - web/packages/ui/src/components/settings/my-browser.tsx
  - web/packages/ui/src/components/workColumn/browser.tsx
---

# My browser

Part of [[guide/index]].

UAM runs on a server. The browser with your sign-ins is on your own computer. With
**My browser**, an agent can use pages that need your account: it opens a tab in your
Edge or Chrome, reads the page, fills in fields and presses buttons.

**Off by default. Read [[#Risks]] before you turn it on.**

For pages that do not need your sign-ins, agents can use a Chrome on the server. See
[[#Browser on the server]].

## Set it up

You need Edge or Chrome, version 144 or later, and an SSH connection from your computer
to the server.

1. Turn on **Settings → Features → My browser**.
2. On your computer, open this page in the browser that the agents must use. Copy the
   address and paste it in the address bar. A link to it does not work.
   - Edge: `edge://inspect/#remote-debugging`
   - Chrome: `chrome://inspect/#remote-debugging`
3. Select the box **Allow remote debugging for this browser instance**. The browser
   remembers this. If the box is not there, your company does not permit it.
4. Forward the port to the server. Add one of these to the SSH connection that you have:
   - in the command: `-R 9222:localhost:9222`
   - in the SSH config, below the host: `RemoteForward 9222 localhost:9222`

   VS Code with Remote-SSH uses the SSH config too. With the second line, the port is there
   when VS Code is connected, and you need no other SSH connection. Connect again after you
   change the file. The **Ports** view of VS Code forwards only in the other direction.
5. Open **Settings → Server → My browser** and press **Check again**.
6. The browser asks **Allow remote debugging?**. Press **Allow**.

The page then shows the name and the version of the browser.

You can use one browser for the agents and a different one for yourself. Select the box
only in the browser for the agents. For example, use Edge for the agents and Chrome for
your own work.

If port 9222 is not free on the server, use a different first number, for example
`-R 9333:localhost:9222`. Set the same number in **Settings → Server → My browser → Port**.

### What the checks mean

| UAM says | What to do |
|---|---|
| Port 9222 does not answer | Start the SSH connection with the forwarding. |
| Port 9222 is open, but no browser answers | Start the browser. Make sure that the box is selected. |
| A different program answers on port 9222 | Stop that program on the server, or use a different port. |
| Nobody pressed Allow | Press **Cancel** in the old question in the browser. Then press **Check again**. |

## Start the forwarding with Windows

This script is only an example. Change `you@server`. It starts Edge and connects again
when the connection stops.

```powershell
Start-Process msedge
while ($true) {
  ssh -N -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes -R 9222:localhost:9222 you@server
  Start-Sleep -Seconds 5
}
```

Save it as `my-browser.ps1`. To start it when you sign in, press Windows+R, type
`shell:startup`, and put a shortcut with this target in the folder that opens:

```text
powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\path\to\my-browser.ps1"
```

## Use it

Ask for the page in your message, for example: "Look in my mail when the engineer
comes." The agent opens its own tab in the background. Your tabs stay as they are.

If a part is missing, the thread shows **This thread needs your browser** and what to
do. UAM looks again every few seconds and continues when the browser is there. To
continue without the browser, press **Continue without it**. After 3 minutes the agent
continues without it.

One **Allow** is for all threads. It is valid until the connection ends.

| The agent can | The agent cannot |
|---|---|
| Open web addresses, go back, load a page again | Open files or the pages of the browser itself |
| Read a page, also frames and long lists | Run its own scripts in a page |
| Click, type, press keys, choose from a list, scroll | Read cookies, saved passwords or network traffic |
| Answer the questions that a page shows | Choose a file to upload |
| Look at a screenshot, if its model can read images | |
| Use a tab that you have open, if you ask for it | Use a tab of a different thread |
| Tidy up your tabs, if you ask for it | Move a tab, or make a group |

Only the main agent of a thread can use the browser. Subagents cannot.

**UAM does not ask for approval before each click. This applies to all permission
modes.**

A click can open a new tab, and the agent goes to it. Your browser can then show this tab
in front. The agent does not go to a tab that you open.

When something is not clear, the agent's step stops, and nothing is clicked or typed.
Examples: a button got a different name, something covers it, two buttons have the same
name, the page scales a frame, or the tab was closed.

### A tab of yours

The agent uses a tab of yours only if you ask for it. **In that tab, a click of the agent
can leave the page or close the tab, as your own click can.** UAM itself does not load
the page again or go back.

If you go to a different page in that tab, the agent's next call stops and does not read
that page. A tab that one thread uses is not in the list of the other threads.

### Tidy up your tabs

Ask for it, for example: "Close the double tabs", or "Open the three Azure pages in a new
window and close the old ones". The agent can list your tabs, close a tab, bring one to the
front, and open pages in a new window.

- A tab with text that was not saved stays open, and the agent tells you.
- A closed tab comes back with Ctrl+Shift+T.
- A page that the agent opens in a new window starts again: its earlier pages and the text
  that you typed there do not come with it.

The browser lets only an extension move tabs or make groups. Edge can make groups itself:
open the tab actions menu and choose **Organize tabs**, if your company permits it.

## Stop it

- **Disconnect** in the work column of the thread or in **Settings → Server → My
  browser** ends the connection and the work in the browser for all threads. The tabs
  stay open. The next time an agent wants the browser, UAM first tells it that you
  disconnected. A browser that does not ask for Allow connects again only
  after **Check again** in Settings.
- **Stop waiting** in the settings ends the question to the browser. Then press
  **Cancel** in the browser, or the question stays there.
- Close the browser, or stop the forwarding. This also ends the connection.
- **Stop** ends the work of the agent. The connection stays.
- Turn off **Settings → Features → My browser**.

When you settle, archive or delete a thread, UAM closes the tabs that it opened for the
thread. If the browser is not connected at that time, the tabs stay open.

## Risks

- **After Allow, the agents can use everything that this browser is signed in to**: your
  mail, your chats and the systems of your company. They act with your name.
- **A page can try to give the agent instructions.** UAM tells the agent that text on a
  page is not an instruction, but this is not a guarantee. Do not send an agent to pages
  that you do not trust.
- The agent sends the text of the pages that it reads to the model.
- UAM trusts the program that answers on the port. Make sure that it is your browser.
- Other users and programs on the server can possibly reach the forwarded port. The
  browser asks you for each new connection. Press **Allow** only when UAM waits for it.
  A browser that you start with `--remote-debugging-port` does not ask: do not use that
  on a server that you share.
- Follow the rules of your company.

To keep the risk small, use a browser or a browser profile that is signed in only to
what the agents need.

## Browser on the server

UAM can also run a Chrome on its own server. Use it for public pages and for the pages of
your project, for example `http://localhost:3000`. It has none of your sign-ins, and you
do not see a window. **Off by default.**

1. Install Google Chrome or Chromium on the server, if it is not there. UAM uses the one
   on `PATH`, or else the newest one that Playwright downloaded. UAM downloads nothing.
2. Turn on **Settings → Features → Browser on the server**.

The steps are the same as in [[#Use it]], and there is no question to you. When both
browsers are on, the agent uses the one on the server, and yours only for a page that needs
your sign-in.

- **There is one Chrome for all threads.** Each thread has its own tabs, sign-ins and
  storage in it. UAM starts it when an agent needs it. It ends after 10 minutes without
  use, and with UAM.
- The tabs of a thread close when you settle, archive or delete the thread, and after 30
  minutes without use.
- The profile is empty at each start. `uam_browser` puts no files on the server;
  `playwright-cli` can.
- **Settings → Server → My browser** shows the program and the number of tabs. **Close it**
  ends Chrome and the work in it for all threads. The next use starts it again.

### playwright-cli

For a step that UAM does not have, for example the upload of a file, an agent can use the
command `playwright-cli`, if it is installed. UAM tells the agent how: a session with the
name of the thread, in the same Chrome, with a tab and sign-ins of its own. The agent runs
the command in its shell, with the permission mode of the thread.

UAM does not close this session. If its tab is open, Chrome ends 60 minutes after the last
use of `uam_browser`. Your test suites start their own browsers, as before.

### If Chrome does not start

| UAM says | What to do |
|---|---|
| No Chrome or Chromium found | Install the package of Google Chrome or Chromium. |
| Chrome cannot make its sandbox | Do not run UAM as root. Install the package of Google Chrome, or ask the administrator to permit user namespaces for the program. If this is not possible, as in many containers, turn on **Start Chrome without its sandbox**. The switch is below the message, in **Settings → Server → My browser**. Read the risk first. |
| Chrome did not start | Read the text below it. A library can be missing. |

### Risks of the browser on the server

- An agent can open each address that the server can reach, also in the network of your
  company. Its shell can do this too.
- A page can try to give the agent instructions here too.
- Chrome opens a port on 127.0.0.1. Other users of the same server can possibly reach it,
  use the open tabs and read files of the user that runs UAM. Do not turn it on when you
  share the server with people that you do not trust.
- The sandbox keeps a page away from the server. With **Start Chrome without its sandbox**,
  a page that breaks out of Chrome has the rights of the user that runs UAM. UAM and the
  agents do not turn this on.
