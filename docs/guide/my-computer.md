---
id: guide/my-computer
kind: guide
summary: Let agents run PowerShell commands on your own Windows computer, with a list of allowed commands and a history.
status: current
topics: [windows, powershell, commands, ssh, permissions, history, settings, safety]
covers:
  - internal/web/computer/
  - internal/web/my_computer_test.go
  - web/e2e/my-computer.spec.ts
  - web/packages/ui/src/components/ask/OtherBodies.tsx
  - web/packages/ui/src/components/settings/my-computer.tsx
  - web/packages/ui/src/components/workColumn/computer.tsx
---

# My computer

Part of [[guide/index]].

UAM runs on a server. With **My computer**, an agent can also run PowerShell commands on
your own Windows computer. For example, it opens the page of a dev server that runs on
the server, or it looks at a file that is only on your computer.

**Off by default. Read [[#Risks]] before you turn it on. On a company computer, ask your
IT before you use it.**

## Set it up

You need Windows PowerShell 5.1, which comes with Windows, and an SSH connection from your
computer to the server. You do not need administrator rights or an SSH server.

1. Turn on **Settings → Features → My computer**.
2. Open **Settings → Browser and computer**. Press **Copy the script** or **Download the
   script**. Read the script. Save it on your computer as `uam-windows.ps1`.
3. On your computer, start it in PowerShell: `.\uam-windows.ps1`. A window stays open while
   agents can use the computer. When it starts for the first time, it shows a key.
4. Paste the key in **Settings → Browser and computer → Key**. UAM keeps it encrypted and
   does not show it again.
5. Forward the port to the server. Add one of these to the SSH connection that you have:
   - in the command: `-R 9223:localhost:9223`
   - in the SSH config, below the host: `RemoteForward 9223 localhost:9223`
6. Press **Check again**. UAM shows the name of your computer.

The script changes no setting of Windows. If Windows does not permit scripts, ask your IT:
UAM does not go around this. Windows can block a file that you downloaded. If you trust the
script, select **Unblock** in the **Properties** of the file.

If port 9223 is not free on the server, use a different first number, for example
`-R 9333:localhost:9223`. Set the same number in **Port**. If it is not free on your
computer, start the script with `-Port 9334` and change the second number.

### What the check says

| UAM says | What to do |
|---|---|
| Port 9223 does not answer | Start the SSH connection with the forwarding. |
| Port 9223 is open, but the script does not answer | Start the script on your computer. |
| A different program answers on port 9223 | Stop that program on the server, or use a different port. |
| UAM needs its key, or the key is wrong | Paste the key. It is in `%LOCALAPPDATA%\UAM\key.txt` on your computer. |

To make a new key, close the window, delete `key.txt` and start the script again.

## Use it

Ask for it in your message, for example: "Start the dev server and open the page on my
computer." If the command is not on your list, the thread asks **Run this command on your
computer?** and shows the whole command:

| Button | What it does |
|---|---|
| **Run once** | Runs this command now. |
| **Always allow** | Puts the rule that the question shows on your list, and runs the command. |
| **Do not run** | Tells the agent not to run it, and not to try the same with other words. |

No key answers this question. UAM asks in all permission modes, also in **Allow all**. The
question waits until you answer it, or until you press **Stop**.

A command starts in your home folder. If the agent gives a folder, the command starts with
`Set-Location`, and you see this too. A command has 2 minutes, or up to 10 minutes if the
agent asks for that. UAM then stops it. **Stop** also stops it. Some commands do not stop:
the thread then says that the command can still run. To end it, close the window of the
script.

If a command writes errors of PowerShell and goes on, the thread says **Finished with
errors**. Of long output, the script sends the first and the last 100 KB. A program that must run
longer, such as an SSH tunnel, starts with `Start-Process` and has its own window.

Only the main agent of a thread can use the computer. Subagents cannot.

A run of a [[guide/agents-and-automation#Routines|routine]] can use it only if you turn on
**My computer** in that routine. Nobody watches a run, and it runs the commands on your list
without a question. Its other commands wait for you, and the time of the run goes on. An
automatic investigation of a failed pipeline can never use it.

## Allowed commands

A command runs without a question only if one rule on your list matches the whole command.
Large and small letters count.

| In a rule | Stands for |
|---|---|
| `*` | One argument: a word without spaces, or a text in quotes |
| `**` | Any text on one line, also options and more arguments |

| Rule | Allows | Asks you first |
|---|---|---|
| `Get-ChildItem *` | `Get-ChildItem "C:\My files"` | `Get-ChildItem x -Recurse` |
| `Start-Process http://localhost:*` | `Start-Process http://localhost:5173` | `Start-Process http://localhost:5173 -Verb RunAs` |
| `Get-Content C:\logs\*` | `Get-Content C:\logs\a.txt` | `Get-Content C:\logs\..\b.txt` |
| `npm run **` | `npm run dev -- --port 5173` | `npm run dev; npm test` |
| `Get-Date` | `Get-Date` | `Get-Date -Format u` |

- `*` and `**` never stand for `;`, `|`, `&`, `<`, `>`, a new line, a backtick, a bracket of
  the kinds `( ) { }`, or a comma outside quotes. So a rule cannot allow a second command.
- `*` never stands for an option (`-x` or `/x`). It takes a variable only at the start of a
  path, such as `$HOME\Documents`. When UAM is not sure, it asks you.
- In a word or in quotes, as in `C:\logs\**`, `**` is as strict as `*` there: UAM asks you
  when the command has `..`, an `@` or a variable that does not start a path.
- The first word of a rule must be the name of the program.
- A rule with `*` cannot have a comment, a backtick or a quote that is not closed. If UAM
  cannot surely read it, it allows only its own text. Put a space between an option and `*`.
- End the fixed part of an address or a folder with `/`, `\` or `:`.
  `http://localhost*` also allows `http://localhost.example.com`.
- A rule says which command can run, not what the program does. Do not allow a program that
  runs other commands, such as `powershell *`, `cmd /c **` or `ssh **`.
- A rule with **Only this text** has a `*` that is a character of the command.

## History

**Settings → Browser and computer → What ran** shows the newest 100 commands: the time, the
thread, the command, how it was decided, its exit code and its time. **Download** gives all
of them, one JSON line for each. UAM keeps 90 days and at most 5,000 commands. The history
does not have the output. The commands of a deleted thread stay.

UAM writes a command to the history before it runs. If UAM cannot write it, the command does
not run. "End not known" means that UAM or the connection ended first: the command can have
run to its end. "Can still run" means that the command did not stop.

If you change the port, the key or the list, or press **Stop**, before a command goes to
your computer, that counts: UAM looks again as the last step.

The window on your computer also shows each command, and `%LOCALAPPDATA%\UAM\commands.log`
keeps them.

## Stop it

- Close the window of the script, or press Ctrl+C in it. This ends the access.
- Stop the forwarding, or turn off **Settings → Features → My computer**. While a command
  runs, the switch says how many commands this ends.
- **Stop** in a thread ends its command.

A program that a command started with `Start-Process` goes on. Close its window yourself.

If you select text in the window of the script, Windows can pause the script. Press Esc to
continue.

## Risks

- **Commands run with your rights.** They can read, change and delete what you can, and they
  use your sign-ins. A command can also change the log on your computer.
- **An agent could go around the list.** Agents run on the server as the same user as UAM. An
  agent that looks for the key could send a command without UAM. UAM then does not ask, and
  its history does not have the command. The window and the log on your computer still show
  each command that came in.
- A page, a file or an issue can try to give the agent instructions. Read each command before
  you allow it.
- The agent sends the output of the commands to the model.
- Other users of the server can reach the forwarded port, but they need the key. A program
  that takes the port before your tunnel does gets the key from UAM. Do not use **My
  computer** on a server that you share with people that you do not trust.
- Follow the rules of your company.
