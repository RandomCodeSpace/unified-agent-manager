---
id: contributing/find-a-fault
kind: contributing
summary: From what a user sees to the code that did it, for a person who does not know the code. The log of one Thread, the way of a message, a table of faults, the locks and the parts of the big package.
status: current
topics: [contributing, architecture, log, faults, locks, tests]
covers:
  - internal/web/
  - internal/adapter/copilot/
  - internal/store/
  - internal/agentapi/
---

# Find a fault

Start with the log of the Thread. It names the decision and its reason. The
reason is a text of the source: search for it, and you are at the place.

```sh
git grep -n "the thread is busy" -- internal
```

If the log does not tell enough, use [the table](#what-the-user-sees).

## How to start

**The log of one Thread.** The address in the browser has the ID after `#task=`.

```sh
ls -tr ~/.cache/uam/uam.log* | xargs cat | jq -cR 'fromjson? | select((.thread // .session) == "ID")'
```

A normal turn gives about five lines:

```text
message sent       request, by=owner
turn started       turn, by=owner
permission asked   request, reason="the mode leaves it to the owner"
permission answered   request, by=owner, allowed=true
turn ended         turn, state=completed, duration_ms
```

`turn started` can stand before `message sent`: the agent can start before its answer
to the send is back.

| Field | What it is |
|---|---|
| `thread` | The ID of the Thread. In older lines it is `session` |
| `request` | The ID of a message, a command, a permission request or a question |
| `by` | Who sent it: `owner`, a part of UAM (`ci`, `gate`, `ship`, `retry`, `resume`, `wake`, `budget`, `routine`, `launch`), or another Thread (`peer`, `reply`, `creator`). Who answered: `owner`, `allow all`, `assisted review`, `ship`, or `the provider` |
| `reason` | Why: a text or a code of the source |
| `turn`, `project`, `conversation` | IDs. `conversation` is the ID that Copilot uses. Lines of the adapter have only this one: take it from the line `conversation opened` |
| `error` | What another program or the system answered |

The log never has the words of a message, a reply or a command.
[logThread](../../internal/web/thread_log.go#logThread) writes these lines. Set
`UAM_DEBUG=1` before the start for more lines, also from the adapter.

**Health.** Settings › Server › Health checks the disk, the sign-in, Git and the
service. Its report has the last log lines without IDs
([health.go](../../internal/web/health.go), [health_report.go](../../internal/web/health_report.go)).

**The saved state.** `~/.config/uam/sessions.json` has the settings, the Projects
and the Threads. Read it, but do not change it while UAM runs. The type of each part is
in [store.go](../../internal/store/store.go#WebState). The words of a conversation are
not there: Copilot keeps them.

**A second UAM for a test.** Give it its own folders and another port. It runs until
you press Ctrl+C:

```sh
D=$(mktemp -d)
UAM_CONFIG_DIR=$D/config UAM_CACHE_DIR=$D/cache UAM_SESSION_DIR=$D/run \
  uam __web --listen 127.0.0.1:8270
```

The access token is in `$D/config/web-token`. Do not use `uam web` for this: it
writes the boot service of your home folder again, with the port of the test. The
second UAM uses the same Copilot sign-in and the same Copilot sessions.

## The way of a message

| Step | Where |
|---|---|
| 1. The composer sends the text with a new request ID | [useSend](../../web/packages/ui/src/components/composer/useSend.ts#useSend), then `prompt` in [client-sessions.ts](../../web/packages/ui/src/api/client-sessions.ts) |
| 2. The route reads the request and checks it | [handlePrompt](../../internal/web/submit.go#handlePrompt), [checkPromptRequest](../../internal/web/submit.go#checkPromptRequest) |
| 3. UAM refuses it, or chooses its way: the queue, the running turn or a new turn | [submit](../../internal/web/submit.go#submit): [admitLocked](../../internal/web/submit.go#admitLocked) refuses, [chooseWayLocked](../../internal/web/submit.go#chooseWayLocked) chooses |
| 4a. It waits in the queue and goes later | [enqueueLocked](../../internal/web/queue.go#enqueueLocked), [drain](../../internal/web/queue_drain.go#drain) |
| 4b. It goes into the running turn | [steer](../../internal/web/send.go#steer) |
| 4c. It starts a turn. UAM opens the conversation and saves the request first | [send](../../internal/web/send.go#send), [openLocked](../../internal/web/open.go#openLocked), [reservePrompt](../../internal/web/prompt_outcome.go#reservePrompt) |
| 5. The adapter gives it to Copilot | [Send](../../internal/adapter/copilot/send.go#Send) |
| 6. Copilot sends events. The adapter makes them UAM's events | [onEvent](../../internal/adapter/copilot/events.go#onEvent), [emitLocked](../../internal/adapter/copilot/conversation.go#emitLocked) |
| 7. UAM takes each event under its lock | [handleEvent](../../internal/web/provider_events.go#handleEvent), [applyEventLocked](../../internal/web/provider_events.go#applyEventLocked) |
| 8. A reply or a tool call becomes an item; a question waits for its answer; a turn starts or ends | [upsertItemLocked](../../internal/web/items.go#upsertItemLocked), [applyDeltaLocked](../../internal/web/items.go#applyDeltaLocked), [upsertInteractionLocked](../../internal/web/interactions.go#upsertInteractionLocked), [applyTurnLocked](../../internal/web/provider_events.go#applyTurnLocked) |
| 9. The change is marked, and a loop saves it | [changedLocked](../../internal/web/persist.go#changedLocked), [flushParts](../../internal/web/persist.go#flushParts) |
| 10. Each open page gets a page event | [broadcastLocked](../../internal/web/events.go#broadcastLocked), [streamEvents](../../internal/web/events.go#streamEvents) |
| 11. The page puts it in its state and draws it | [useEventStream](../../web/packages/ui/src/lib/useEventStream.ts#useEventStream), [reducer](../../web/packages/ui/src/state.ts#reducer), for a reply [itemFrame](../../web/packages/ui/src/state/transcript.ts#itemFrame), [Transcript](../../web/packages/ui/src/components/Transcript.tsx#Transcript) |

Is the text wrong in the page, but right after a reload? Then look at steps 10 and
11. Is it wrong after a reload too? Then look at steps 6 to 8, or at the history.

## What the user sees

The log column has the start of the message. "-" means that the log has no line for
it: use the browser's console and the network list. "No" before a text means that this
line stands for the good case. If this line is missing, UAM did not do that work: the
places of the row say why.

### Messages and commands

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A message is refused and stays in the composer | [admitLocked](../../internal/web/submit.go#admitLocked) (the Thread), [chooseSettingsLocked](../../internal/web/submit.go#chooseSettingsLocked) (the model), [checkPromptRequest](../../internal/web/submit.go#checkPromptRequest) (the message and the sign-in) | `message refused` with the reason | [TestLogTellsTheStoryOfATurn](../../internal/web/thread_log_test.go#TestLogTellsTheStoryOfATurn) |
| "May or may not have received this", or a message goes two times | [notTaken](../../internal/web/send.go#notTaken) (what an error of the send means), [checkSent](../../internal/web/sent_prompt.go#checkSent) (after a restart), [findRequest](../../internal/web/prompt_outcome.go#findRequest) (the same request again) | `message sent, its arrival is not known`, `message came again` | [sent_prompt_test.go](../../internal/web/sent_prompt_test.go#TestAMessageCutOnItsWayIsSentOrBackInTheQueue) |
| The text of the composer is gone | [useKeptDraft](../../web/packages/ui/src/components/composer/useKeptDraft.ts#useKeptDraft) (keeps it), [staleDraftKeys](../../web/packages/ui/src/lib/drafts.ts#staleDraftKeys) (deletes it) | - | [composer-drafts.spec.ts](../../web/e2e/composer-drafts.spec.ts) |
| A file is refused as a person adds it | [checkUpload](../../web/packages/ui/src/lib/attachments.ts#checkUpload) (the page: count, size, model), [sniff](../../internal/web/attachments.go#sniff) (the service: the kind), [mediaAllowed](../../internal/web/attachments.go#mediaAllowed) (the service: the model) | - | [attachments.test.ts](../../web/packages/ui/tests/attachments.test.ts), [TestUploadSniffsTheBytesAndAppliesLimits](../../internal/web/attachments_test.go#TestUploadSniffsTheBytesAndAppliesLimits) |
| A message with an added file is refused | [checkUploadsForModelLocked](../../internal/web/attachments.go#checkUploadsForModelLocked) | `message refused` with the reason | [TestUploadsFollowTheModelGate](../../internal/web/attachments_test.go#TestUploadsFollowTheModelGate) |
| A message that names a project file with `@` is refused | [checkFile](../../internal/web/files.go#checkFile) (one file), [checkFiles](../../internal/web/files.go#checkFiles) (how many) | `message refused` with the reason | [TestPromptFilesAreCheckedInsideTheProject](../../internal/web/composer_test.go#TestPromptFilesAreCheckedInsideTheProject) |
| A command with `/` is refused | [offeredCommand](../../internal/web/commands.go#offeredCommand) (is it known), [admitCommand](../../internal/web/commands.go#admitCommand) (the turn, the budget, the arguments), [refuseCommandLocked](../../internal/web/commands.go#refuseCommandLocked) (the Thread) | `command refused` with the reason | [TestCommandRefusedBeforeItRunsKeepsNoOutcome](../../internal/web/command_runtime_test.go#TestCommandRefusedBeforeItRunsKeepsNoOutcome) |
| A command with `/` does nothing, or the agent does not take it | [ExecuteCommand](../../internal/adapter/copilot/commands.go#ExecuteCommand) of the adapter, [executeCommandLocked](../../internal/web/commands.go#executeCommandLocked) (the same request again does not run) | `command ran`, `command came again`, `command sent, its end is not known`, or `command refused`, reason `the agent did not take it` | [command_runtime_test.go](../../internal/web/command_runtime_test.go#TestCommandRuntimeDurableReservationReplayAndNoTurn) |
| Stop does nothing | [stopThread](../../internal/web/cancel.go#stopThread) (is there work to stop), then [Cancel](../../internal/adapter/copilot/stop.go#Cancel) and [stopUnconfirmed](../../internal/adapter/copilot/stop.go#stopUnconfirmed) of the adapter | `stop asked`, `stop failed` with the reason, `copilot did not end the turn after Stop` | [TestWebStopUnconfirmedDetachesOnlyThisConversation](../../internal/adapter/copilot/stop_test.go#TestWebStopUnconfirmedDetachesOnlyThisConversation) |
| The agent works again after a Stop | [turnStartedLocked](../../internal/web/provider_events.go#turnStartedLocked) (a turn that nobody asked for), [lastCheck](../../internal/web/send.go#lastCheck) (a message that was on its way), [headMayGoLocked](../../internal/web/queue_drain.go#headMayGoLocked) (the queue) | `turn started` with `by`. A turn that nobody asked for: `web stops a turn the provider started`. A message: `message refused` or `message back in the queue` with the reason | [TestStopOvertakesAPromptOnItsWay](../../internal/web/owner_stop_order_test.go#TestStopOvertakesAPromptOnItsWay) |
| A turn stands still for minutes | [checkStall](../../internal/adapter/copilot/stall.go#checkStall) | `copilot model request stalled` | [stall_test.go](../../internal/adapter/copilot/stall_test.go) |
| A failed turn is not tried again, or too often | [scheduleRetryLocked](../../internal/web/failure_retry.go#scheduleRetryLocked) (if and when), [sendRetry](../../internal/web/failure_retry.go#sendRetry) | `turn ended` with the kind of the error, then `message sent` by `retry` or `could not continue a failed turn` | [failure_retry_test.go](../../internal/web/failure_retry_test.go) |

### Queue and start

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A waiting message does not go | [queueHeldLocked](../../internal/web/queue_drain.go#queueHeldLocked) (the Thread), [headMayGoLocked](../../internal/web/queue_drain.go#headMayGoLocked) (the first message) | `message held` with the reason, `queue paused` | [queue_test.go](../../internal/web/queue_test.go#TestQueueDrainsInOrderAfterCompletedTurns) |
| Resume is pressed and nothing goes | [queueHeldLocked](../../internal/web/queue_drain.go#queueHeldLocked), then [endOpen](../../internal/web/open.go#endOpen): the queue goes on as the conversation is open | `queue resumed`, but no `message sent` | [TestRestoredQueueResumedWhileTheConversationOpensIsSent](../../internal/web/queue_restart_test.go#TestRestoredQueueResumedWhileTheConversationOpensIsSent) |
| Send now is refused | [sendNowRefusedLocked](../../internal/web/send_now.go#sendNowRefusedLocked) | `message not sent now` with the reason | [TestSendNowRefusals](../../internal/web/send_now_test.go#TestSendNowRefusals) |
| A Thread waits to start | [mayStartLocked](../../internal/web/thread_limit.go#mayStartLocked), [waitingLocked](../../internal/web/thread_limit.go#waitingLocked) | `message held`, reason `waits to start,` and `limit`, `thread`, `account` or `restart` | [TestThreadLimitHoldsNewTurnsInOrder](../../internal/web/thread_limit_test.go#TestThreadLimitHoldsNewTurnsInOrder) |

### Restart

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A cut turn does not go on after a restart | [notResumedLocked](../../internal/web/resume.go#notResumedLocked) (at the start), [resumeHeldLocked](../../internal/web/resume.go#resumeHeldLocked) (before the send) | `turn cut by the end of UAM` and `turn not resumed`, each with the reason | [TestResumeInterruptedCrash](../../internal/web/resume_test.go#TestResumeInterruptedCrash) |
| UAM waits and does not restart onto the new version | [tryRestart](../../internal/web/restart.go#tryRestart), [holdsRestartLocked](../../internal/web/restart.go#holdsRestartLocked) (which Thread holds it) | `installed uam binary changed`, but no `uam web restart begins` | [TestRestartWaitsForBusyTasks](../../internal/web/restart_test.go#TestRestartWaitsForBusyTasks) |
| UAM does not start | [runDaemon](../../internal/web/daemon.go#runDaemon), [lockFolder](../../internal/web/daemon.go#lockFolder) | `run exited with error` | [TestDaemonStartupRefusals](../../internal/web/daemon_test.go#TestDaemonStartupRefusals) |
| A Thread is gone after a start | [validateRecord](../../internal/store/store.go#validateRecord) (one Thread), [loadNoLock](../../internal/store/store.go#loadNoLock) (the complete file), [loadSaved](../../internal/web/session_load.go#loadSaved) (a part of a Thread) | `dropping invalid session record`, `config file could not be read`, `saved part of a web session not read` | [dropped_records_test.go](../../internal/store/dropped_records_test.go) |
| A setting is gone after a start | [clean](../../internal/store/store.go#clean) (one value), [setUnreadableAside](../../internal/store/unreadable.go#setUnreadableAside) (an entry of a list), [loadNoLock](../../internal/store/store.go#loadNoLock) (the complete file) | `clearing invalid stored`, `a saved entry cannot be used by this version`, `config file could not be read` | [web_load_clean_test.go](../../internal/store/web_load_clean_test.go), [TestWebModelSettingsLoadClean](../../internal/store/web_record_test.go#TestWebModelSettingsLoadClean) |

### Conversation and history

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| The start of a long Thread cannot be reached | [viewLocked](../../internal/web/archive.go#viewLocked) (can older items be read), [archiveFailure](../../internal/web/archive.go#archiveFailure) (a read that failed), [useTaskHistory](../../web/packages/ui/src/components/task/useTaskHistory.ts#useTaskHistory) (`loadEarlier`: the page) | `read web task record window failed` | [TestArchivePagingReachesTheRecordStartAcrossRestarts](../../internal/web/archive_test.go#TestArchivePagingReachesTheRecordStartAcrossRestarts) |
| The conversation does not load | [viewHistoryLocked](../../internal/web/history.go#viewHistoryLocked) (the text), [openExact](../../internal/web/open.go#openExact) (the conversation), then [ReadHistory](../../internal/adapter/copilot/history.go#ReadHistory) of the adapter | `read web task transcript failed`, `reopen web conversation failed` | [history_test.go](../../internal/web/history_test.go#TestFailedHistoryReadLeavesTheTaskAsItWas) |
| A long reply or a step is cut | [clampItem](../../internal/web/items.go#clampItem), [projectItem](../../internal/web/compact.go#projectItem) | - | [TestCompactShortenedMessageSendsItsShownStart](../../internal/web/compact_test.go#TestCompactShortenedMessageSendsItsShownStart) |
| Turns are hidden or missing in the page | [historyPageLocked](../../internal/web/archive.go#historyPageLocked) (what the service gives), [windowPage](../../web/packages/ui/src/lib/historyState.ts#windowPage) (how the page joins it), [boundItems](../../web/packages/ui/src/lib/historyWindow.ts#boundItems) (what the page drops) | - | [TestCompactForwardHistoryWalkAndLimits](../../internal/web/compact_test.go#TestCompactForwardHistoryWalkAndLimits), [history-paging.test.ts](../../web/packages/ui/tests/history-paging.test.ts) |
| An opened step stays empty | [itemBodyLocked](../../internal/web/archive.go#itemBodyLocked) (the service), [useItemBody](../../web/packages/ui/src/components/Details.tsx#useItemBody) (the page) | - | [TestSettledClippedToolIsSentWhole](../../internal/web/archive_test.go#TestSettledClippedToolIsSentWhole), [details.test.tsx](../../web/packages/ui/tests/dom/details.test.tsx) |
| The page is behind until a reload | [accepts](../../web/packages/ui/src/state/transcript.ts#accepts) (the page drops an event), [queueLocked](../../internal/web/events.go#queueLocked) (the service drops a slow page) | - | [event-stream.test.ts](../../web/packages/ui/tests/event-stream.test.ts), [state.test.ts](../../web/packages/ui/tests/state.test.ts) |
| A table or a list of a reply is drawn wrong | [remarkRich](../../web/packages/ui/src/lib/richMarkdown.ts#remarkRich) (what a list or a line becomes), [MarkdownTable](../../web/packages/ui/src/components/DataTable.tsx#MarkdownTable) (a table) | - | [rich-markdown.test.tsx](../../web/packages/ui/tests/dom/rich-markdown.test.tsx), [tables.test.tsx](../../web/packages/ui/tests/dom/tables.test.tsx) |
| A formula of a reply is drawn wrong, or a text is no formula | [texDelimiters](../../web/packages/ui/src/lib/math.ts#texDelimiters) (what is a formula), [displayMath](../../web/packages/ui/src/lib/math.ts#displayMath) (is it on its own line), [markdownKatex.tsx](../../web/packages/ui/src/components/common/markdownKatex.tsx) (the drawing) | - | [markdown-math.test.tsx](../../web/packages/ui/tests/dom/markdown-math.test.tsx) |
| A file name in a reply is no link, or opens the wrong file | [looksLikePath](../../web/packages/ui/src/lib/filePaths.ts#looksLikePath) (is the text a path), [resolveFiles](../../internal/web/file_resolver.go#resolveFiles) (is there a file), [findTargets](../../internal/web/file_resolver.go#findTargets) (which file a bare name means) | - | [TestResolveFilesTargetsTheOneFileABareNameMeans](../../internal/web/file_resolver_test.go#TestResolveFilesTargetsTheOneFileABareNameMeans) |
| A diagram is not drawn | [DiagramCard](../../web/packages/ui/src/components/Diagram.tsx#DiagramCard) (which view), [flowGraph](../../web/packages/ui/src/lib/flowGraph.ts#flowGraph) (reads a flowchart), [renderDiagram](../../web/packages/ui/src/lib/diagram.ts#renderDiagram) (the others) | - | [diagram.test.ts](../../web/packages/ui/tests/diagram.test.ts) |
| A chart is not drawn | [draw](../../internal/web/charts/charts.go#draw) (the data), [EChart](../../web/packages/ui/src/components/EChart.tsx#EChart) (the drawing) | `store a chart failed` | [charts.test.tsx](../../web/packages/ui/tests/dom/charts.test.tsx), [TestChartCall](../../internal/web/charts/charts_test.go#TestChartCall) |
| The page jumps while a person reads | [HistoryAnchor](../../web/packages/ui/src/components/HistoryAnchor.tsx#HistoryAnchor) (older turns come in), [useKeepPlace](../../web/packages/ui/src/components/task/useKeepPlace.ts#useKeepPlace) (the width changes) | - | [transcript-place.spec.ts](../../web/e2e/transcript-place.spec.ts) |

### Questions and permissions

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| UAM asks for a permission that the mode allows, or does not ask | [decideLocked](../../internal/web/mode.go#decideLocked). In a Ship: [judgeShipLocked](../../internal/web/ship_rules.go#judgeShipLocked) | `permission asked` with the reason, `permission answered` with `by` | [yolo_test.go](../../internal/web/yolo_test.go), [assisted_test.go](../../internal/web/assisted_test.go) |
| A permission request does not come to the page | [permissionRequestedLocked](../../internal/adapter/copilot/permission.go#permissionRequestedLocked) of the adapter (some are dropped), [upsertInteractionLocked](../../internal/web/interactions.go#upsertInteractionLocked) (is it answered at once), [public](../../internal/web/session.go#public) (what the page gets) | `permission answered` by `allow all`, `assisted review` or `ship`. No `permission asked` and no `permission answered`: the adapter | [TestYoloClaimedRequestNeverWaitsForTheUser](../../internal/web/yolo_test.go#TestYoloClaimedRequestNeverWaitsForTheUser), [TestHookResolvedPermissionLifecycle](../../internal/adapter/copilot/tool_hooks_test.go#TestHookResolvedPermissionLifecycle) |
| A call is refused before anybody was asked | [preToolUse](../../internal/web/pre_tool_use.go#preToolUse): the first rule that refuses, for Git [gitGuardToolUse](../../internal/web/git_guard.go#gitGuardToolUse) | `tool call refused before a permission request`. It has no reason: the step in the conversation shows it | [git_guard_test.go](../../internal/web/git_guard_test.go) |
| A question goes away without an answer | [withdrawLocked](../../internal/adapter/copilot/interaction.go#withdrawLocked) of the adapter and its callers (the provider withdrew it), [expirePendingLocked](../../internal/web/interactions.go#expirePendingLocked) and its callers (UAM did it) | `question withdrawn` with the reason. `the provider withdrew it`: the adapter | [TestLogTellsWhoAnswersAndWhatWaits](../../internal/web/thread_log_test.go#TestLogTellsWhoAnswersAndWhatWaits) |
| An answer is not taken | [interactionOpen](../../internal/web/answer.go#interactionOpen), [validateAnswer](../../internal/web/answer.go#validateAnswer), [respond](../../internal/web/answer.go#respond) (the agent) | `web interaction answer failed` | [elicitation_test.go](../../internal/web/elicitation_test.go) |

### Worktrees, branches and changes

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A new Thread gets no worktree | [makePlace](../../internal/web/worktrees.go#makePlace) (where it works), [addWorktree](../../internal/web/worktrees.go#addWorktree) (Git) | - | [worktrees_test.go](../../internal/web/worktrees_test.go) |
| A new worktree starts from an old commit | [worktreeSource](../../internal/web/worktree_start.go#worktreeSource) | `new worktree starts from the last copy of its base` | [TestWorktreeFromRemoteFetchesTheBase](../../internal/web/worktrees_test.go#TestWorktreeFromRemoteFetchesTheBase) |
| The worktree of a settled Thread stays | [takeWorktree](../../internal/web/branch_sweep.go#takeWorktree), [removeThreadWorktree](../../internal/web/worktree_cleanup.go#removeThreadWorktree) | `worktree kept` or `worktree and branch kept` with the reason | [TestSettleKeepsAWorktreeWithIgnoredFiles](../../internal/web/worktree_cleanup_test.go#TestSettleKeepsAWorktreeWithIgnoredFiles) |
| A merged branch is not deleted | [branchProof](../../internal/web/branch_merged.go#branchProof) (is it merged), [mergedWork](../../internal/web/branch_sweep.go#mergedWork) (who uses it) | `branch kept` with the reason | [TestHostProvesAMerge](../../internal/web/branch_merged_test.go#TestHostProvesAMerge) |
| The page shows an old branch name | [refreshBranches](../../internal/web/changes.go#refreshBranches) (when it is read), [applyBranchLocked](../../internal/web/place_notes.go#applyBranchLocked) | - | [TestProjectBranchRereadAtTurnEndChangesAndListing](../../internal/web/changes_test.go#TestProjectBranchRereadAtTurnEndChangesAndListing) |
| Changes misses a file, or shows one of another Thread | [editedPaths](../../internal/web/task_changes.go#editedPaths) (which call is an edit), [listTaskChanges](../../internal/web/task_changes.go#listTaskChanges) (which list a file is in) | `read session-tracked files at turn end failed` | [task_changes_test.go](../../internal/web/task_changes_test.go), [linked_paths_test.go](../../internal/web/linked_paths_test.go#TestTaskChangesThroughLinks) |
| Revert is refused or takes too much | [RevertChange](../../internal/web/revert.go#RevertChange) | - | [TestRevertKeepsWhatTheThreadDidNotWrite](../../internal/web/revert_test.go#TestRevertKeepsWhatTheThreadDidNotWrite) |
| Settle asks about work that is saved, or does not ask | [putAwayWork](../../internal/web/git_pending.go#putAwayWork) (the work), [strayed](../../internal/web/git_pending.go#strayed) (the branch) | `thread stage not changed`, reason `unsaved_work` or the text about the branch | [TestSettleAndArchiveAskFirstWithUnsavedWork](../../internal/web/git_pending_test.go#TestSettleAndArchiveAskFirstWithUnsavedWork) |

### Budget and usage

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A Thread stops too early or too late for its budget | [budgetOverLocked](../../internal/web/budget.go#budgetOverLocked) (is it reached), [atBudgetLocked](../../internal/web/session.go#atBudgetLocked) (what is next: a turn that runs first writes a handoff) | `budget reached` with the limit and what is next, then `stop asked` by `budget`; later messages: `message refused`, reason `budget_reached` | [TestLogSaysWhatHappensAtABudget](../../internal/web/thread_log_test.go#TestLogSaysWhatHappensAtABudget), [TestBudgetQuotaStartsAtTheFirstCurrentReading](../../internal/web/budget_test.go#TestBudgetQuotaStartsAtTheFirstCurrentReading) |
| The quota is old or missing | [pollQuota](../../internal/web/usage.go#pollQuota) (when it is read), [readQuotas](../../internal/web/usage.go#readQuotas) (the read), [quotaReporterLocked](../../internal/web/usage.go#quotaReporterLocked) (who has one) | `read web provider quota failed` | [TestAccountUsageFailedReadKeepsLastValueStale](../../internal/web/usage_test.go#TestAccountUsageFailedReadKeepsLastValueStale) |
| The usage of other tools is incomplete | [readHarnessUsage](../../internal/web/harness_usage.go#readHarnessUsage) | `harness usage collection incomplete` | [harness_usage_test.go](../../internal/web/harness_usage_test.go) |

### GitLab, GitHub and Ship

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| Ship stands still | [shipStep](../../internal/web/ship_step.go#shipStep): its last `switch` decides. Before there is a merge request: [shipWithoutRequest](../../internal/web/ship_step.go#shipWithoutRequest). The states: [updateShip](../../internal/web/ship.go#updateShip) | `ship changed` with the state and what it waits for. "the thread shows it": the thread page has the text | [TestShipWaitsForPeople](../../internal/web/ship_test.go#TestShipWaitsForPeople), [TestShipWithoutChecksAndRefusedMerge](../../internal/web/ship_test.go#TestShipWithoutChecksAndRefusedMerge) |
| The merge request or its pipeline is old or missing | [gitLabSelection](../../internal/web/gitlab_monitor.go#gitLabSelection) (which commit the page follows), [gitLabState](../../internal/web/gitlab_monitor.go#gitLabState) (what it gets), [planGitLab](../../internal/web/gitlab_watch.go#planGitLab) (when UAM asks GitLab again) | `record GitLab commit failed`, `GitLab monitor could not load the store` | [TestGitLabMonitorCommitScope](../../internal/web/gitlab_monitor_test.go#TestGitLabMonitorCommitScope), [gitlab_watch_test.go](../../internal/web/gitlab_watch_test.go#TestGitLabReadsOfAPipeline) |
| A failed pipeline is not sent back to the agent | [ciBlockedLocked](../../internal/web/ci_loop.go#ciBlockedLocked) (the Thread), [sendGitLabFailure](../../internal/web/ci_loop.go#sendGitLabFailure) or [gitHubCIRound](../../internal/web/ci_loop.go#gitHubCIRound) (the pipeline) | No `message queued` by `ci`. If UAM investigates failed pipelines by itself: `gitlab pipeline failed on runner infrastructure; not investigating` | [TestCIFixLoopGitLab](../../internal/web/ci_loop_test.go#TestCIFixLoopGitLab) |
| GitLab asks for a sign-in again | [resolve](../../internal/web/gitlab_auth.go#resolve) | - | [TestGitLabAuthChainOrderAndPinnedSource](../../internal/web/gitlab_auth_test.go#TestGitLabAuthChainOrderAndPinnedSource) |

### Sign-in and models

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| Copilot is not available, or asks for a sign-in | [Check](../../internal/adapter/copilot/web.go#Check) of the adapter, [answer](../../internal/web/providers.go#answer) (what UAM makes of it) | `web provider availability` | [TestRevokedSignInSaysToSignInAgain](../../internal/web/account_test.go#TestRevokedSignInSaysToSignInAgain) |
| A model is missing or cannot be chosen | [modelChoices](../../web/packages/ui/src/lib/models.ts#modelChoices) (hidden in Settings), [Models](../../internal/adapter/copilot/models.go#Models) of the adapter (Copilot does not give it), [validateSelectionLocked](../../internal/web/model.go#validateSelectionLocked) (refused) | `refresh web provider models failed`, `web model switch failed` | [TestModelCatalogValidationAndRefresh](../../internal/web/projects_test.go#TestModelCatalogValidationAndRefresh), [models.test.ts](../../web/packages/ui/tests/models.test.ts) |
| The browser has to sign in again | [verifySession](../../internal/web/auth.go#verifySession) (the cookie), [revoked](../../internal/web/revoked_sessions.go#revoked) (this browser signed out), [signOutOthers](../../internal/web/sign_ins.go#signOutOthers) (another browser signed it out) | `web signed out all other browsers`, `the browser kept at the last sign-out of all others has to sign in again` | [TestSessionCookieIsHostBoundAndExpires](../../internal/web/server_test.go#TestSessionCookieIsHostBoundAndExpires), [revoked_sessions_test.go](../../internal/web/revoked_sessions_test.go), [TestSignOutOthersKeepsOnlyTheBrowserThatAsked](../../internal/web/sign_out_others_test.go#TestSignOutOthersKeepsOnlyTheBrowserThatAsked) |
| The access token is refused | [handleLogin](../../internal/web/sign_ins.go#handleLogin) | `web login rejected`, `web login limited` | [sign-in.spec.ts](../../web/e2e/sign-in.spec.ts) |

### Work that UAM or an agent starts

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A Thread does not hear that the Thread it started has ended | [childEndLocked](../../internal/web/child_notes.go#childEndLocked) (is there a note), [wakeCreatorLocked](../../internal/web/child_notes.go#wakeCreatorLocked) (does it start a turn) | No `message queued` by `wake` | [TestChildWakesIdleCreator](../../internal/web/create_task_test.go#TestChildWakesIdleCreator) |
| A message to another Thread is refused | [messageRefusalLocked](../../internal/web/messages.go#messageRefusalLocked) (the permissions), [sendMessage](../../internal/web/messages.go#sendMessage), later [peerBlockedLocked](../../internal/web/messages.go#peerBlockedLocked) | `message to another thread refused` with the reason | [TestSendRefusals](../../internal/web/messages_test.go#TestSendRefusals) |
| A routine does not run | [checkRoutines](../../internal/web/routine_runs.go#checkRoutines) (is it due), [fireLocked](../../internal/web/routine_runs.go#fireLocked) (is it skipped), [startRun](../../internal/web/routine_runs.go#startRun) (does it fail) | `routine fired` with the outcome. No `routine fired`: it is off, it was not due, or a backup ran | [TestRoutineFiresOnSchedule](../../internal/web/routines_test.go#TestRoutineFiresOnSchedule) |
| A Thread has a bad title or none | [titlePlanLocked](../../internal/web/titles.go#titlePlanLocked) (does a model make it), [generatedTitle](../../internal/web/titles.go#generatedTitle) (what is refused), [fallbackTitle](../../internal/web/titles.go#fallbackTitle) (a title without a model) | `task title not generated`, `task title rejected` | [TestRejectedTitleIsAskedAgainWithTheReason](../../internal/web/titles_test.go#TestRejectedTitleIsAskedAgainWithTheReason) |
| No notification comes, or too many | [noticeLocked](../../internal/web/notify.go#noticeLocked) (is it news), [announceLocked](../../internal/web/notify.go#announceLocked) (who gets it), then [send](../../internal/web/alerts/alerts.go#send) of the alerts | `web push failed`, `alert not sent` | [TestNoticesFireOncePerTransition](../../internal/web/notify_test.go#TestNoticesFireOncePerTransition) |

### Sidebar, settings, backup and release

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A row has the wrong state or the wrong place | [taskStatus](../../web/packages/ui/src/lib/tasks.ts#taskStatus) (the words), [state](../../internal/web/session.go#state) (the state), [sidebarTasks](../../web/packages/ui/src/lib/tasks.ts#sidebarTasks) (the place) | - | [tasks.test.ts](../../web/packages/ui/tests/tasks.test.ts) |
| A setting is refused or comes back | [cleanSettings](../../internal/web/settings.go#cleanSettings) and [startSettingsChangeLocked](../../internal/web/settings.go#startSettingsChangeLocked) (refused), [saveSettings](../../internal/web/settings.go#saveSettings) (not saved) | - | [settings_test.go](../../internal/web/settings_test.go#TestSettingsRoutes), [settings-saving.spec.ts](../../web/e2e/settings-saving.spec.ts) |
| "Threads could not be saved" on the page | [noteSave](../../internal/web/persist.go#noteSave) (the notice), [flushParts](../../internal/web/persist.go#flushParts) (the write) | `persist web sessions failed` | [store_write_failure_test.go](../../internal/web/store_write_failure_test.go) |
| A backup fails | [startBackupJob](../../internal/web/backups_job.go#startBackupJob) (does not start), [collectBackup](../../internal/web/backups_make.go#collectBackup) (fails later) | `backup failed` | [TestFailedAndCancelledJobs](../../internal/web/backups_edges_test.go#TestFailedAndCancelledJobs) |
| A restore fails | [StartRestore](../../internal/web/backups_restore.go#StartRestore) (refused), [restore](../../internal/web/backups_restore.go#restore) (before the restart), [applyStaged](../../internal/backup/folder.go#applyStaged) (at the start) | Before the restart `backup failed`, at the start `run exited with error`. After `finish the applied restore failed` the data is restored: only its folder was not removed | [TestStartStopsOnAFailedRestore](../../internal/web/backups_review_test.go#TestStartStopsOnAFailedRestore), [TestApplyStagedRollsBackAFailureAtEachStep](../../internal/backup/review_test.go#TestApplyStagedRollsBackAFailureAtEachStep) |
| The Copilot CLI is not updated | [CLIRelease](../../internal/adapter/copilot/cli_update.go#CLIRelease) (is there a new one), [UpdateCLI](../../internal/adapter/copilot/cli_update.go#UpdateCLI) (the installation), [quiesceCLI](../../internal/web/cli_update.go#quiesceCLI) (the old one still runs) | `read web provider CLI releases failed`, `update web provider CLI failed` | [cli_update_test.go](../../internal/adapter/copilot/cli_update_test.go) of the adapter, [cli_update_test.go](../../internal/web/cli_update_test.go) of the service |
| A release has no files or the wrong version | [.goreleaser.yml](../../.goreleaser.yml) (the files and the version), [release.yml](../../.github/workflows/release.yml) (the steps), [[contributing/releasing]] | - | [test-release-packaging](../../scripts/test-release-packaging) |
| A build from source has the wrong version | [scripts/version](../../scripts/version), [String](../../internal/version/version.go#String) | - | [test-version](../../scripts/test-version) |

## The locks

A lock that stands higher in this list is taken first. Never take a higher one while
you hold a lower one.

| Lock | What it protects |
|---|---|
| `projectMu` in [Manager](../../internal/web/manager.go#Manager) | Changes of Projects, and the moment a new Thread is saved and listed |
| `op` in [webSession](../../internal/web/session.go#webSession), one for each Thread | One operation with the agent at a time: open, send, close. It can be held for minutes. More than one: in the order of their IDs |
| `worktrees.ops` in [worktreeState](../../internal/web/worktree_cleanup.go#worktreeState) | Remove a worktree and make it again. What UAM knows of their sizes is under `m.mu` |
| `settingsMu`, `branchMu`, `pendingMu`, `registerMu`, `artifactMu`, `imageMu`, and `mu` of the routines and of each feature | The order of one kind of work. Their comments say what. `settingsMu` comes before the lock of the terminal, `projectMu` before `registerMu` |
| `persistMu` | The order of the writes of `sessions.json` |
| `mu` of the adapter's [conversation](../../internal/adapter/copilot/conversation.go#conversation) | The state of one Copilot session. It is held while an event goes to UAM |
| `m.mu`, the `mu` of [Manager](../../internal/web/manager.go#Manager) | All that a page can see: Threads, queues, items, settings |
| `madeMu`, and `mu` of [threadLog](../../internal/web/thread_log.go#threadLog), of the updates of the CLI (`cli.mu`) and of [tempGrants](../../internal/web/temp_grants.go#tempGrants) | A small list each. `m.mu` can be held as one of them is taken, never the other way |

A function with a name that ends in `Locked` needs a lock that its caller holds. The
comment of the function names it. Without a word it is `m.mu`, and in the adapter the
`mu` of the conversation. Some need another lock, and take `m.mu` themselves:

- [openLocked](../../internal/web/open.go#openLocked),
  [executeCommandLocked](../../internal/web/commands.go#executeCommandLocked),
  [setModelLocked](../../internal/web/model.go#setModelLocked) and
  [startAutopilotLocked](../../internal/web/autopilot_start.go#startAutopilotLocked) need `op` of
  the Thread, and call the agent.
- [fireLocked](../../internal/web/routine_runs.go#fireLocked) needs `mu` of the routines.

Every event of every Thread waits for `m.mu`. So never do this while you hold it:

- Read or write a file, run git or another program, or use the network.
- Call the agent (`Conversation`, `Provider`). The adapter holds its own lock while it
  waits for `m.mu`: the two would wait for each other.
- Take one of the locks that stand higher in the list.
- Write to the log with `log.Info`. Use
  [logThread](../../internal/web/thread_log.go#logThread): it does not wait for the disk.
- Call a feature package ([[adr/0008-feature-packages]]).

Copy what you need, release `m.mu`, do the slow work, take `m.mu` again, and check that
the Thread is still as it was (`s.gen`, `s.conv`, `s.removed`, `m.closed`).

If all Threads stand still at the same time, something waits under `m.mu`. Send
`SIGQUIT` to the process: it prints what each goroutine waits for, and ends. This also
cuts the turns that run. The text goes to the terminal, or with the boot service to
`journalctl --user -u uam-web`.

## The parts of the big package

`internal/web` has these groups of files. `*` stands for the rest of the name.

| Group | Files |
|---|---|
| The service: start, stop, routes, log | `daemon`, `manager`, `start`, `shutdown`, `server`, `restart`, `health*`, `disk_low`, `features`, `thread_log`, `compression`, `upload_limits`, `routes`, `static`, `temp_files`, and the folder `feature`, which a feature uses |
| Sign-in of the browser | `auth`, `sign_ins`, `sign_in_limit`, `revoked_sessions` |
| A Thread and its record | `types`, `session`, `session_load`, `text`, `summary`, `persist`, `stage`, `create`, `new_thread_defaults`, `delete`, `rename`, `import`, `discover`, `export`, `scratch` |
| Projects | `projects`, `badge`, `project_*`, `directories`, `dirs`, `recent_workdirs` |
| Messages | `submit`, `send`, `prompt_outcome`, `sent_prompt`, `resend`, `queue*`, `send_now`, `thread_limit`, `commands`, `slash_commands`, `attachments`, `compact_first`, `plan`, `ask`, `aside` |
| A turn | `provider_events`, `turn_activity`, `turn_changes`, `turn_timing`, `turn_todos`, `cancel`, `resume`, `failure_retry`, `phase`, `background_*`, `subagent*`, `fusion` |
| The conversation with the agent | `open`, `close`, `reopen_prompt`, `model`, `mcp*`, `skills*`, the folder `skills`, `context`, `configuration*`, `memory`, `output_style`, `task_agent` |
| Items, history and page events | `items`, `item_*`, `tool_output`, `history*`, `archive`, `compact`, `detail_events`, `events`, `event_*`, `whole_page`, `time_split` |
| Permissions and questions | `interactions`, `answer`, `pre_tool_use`, `mode`, `allow_all_decide`, `autopilot*`, `owner_*`, `session_grants`, `secret_run`, `trusted_domains` |
| Rules for commands | `git_guard`, `git_rules`, `credential_files`, `own_api`, `path_resolve`, `spawn_path`, and the folder `shell`, which reads a command |
| Hints that the agent gets | `failure_hints`, `repeat_hints`, `check_digest`, `sibling_edits` |
| Git: folders, branches, changes | `place_*`, `worktree*`, `shared_folder`, `branch_*`, `remote_notice`, `checkout`, `changes`, `task_changes`, `trails`, `revert`, `rewind`, `fork*`, `git_actions`, `git_approval`, `git_pending`, `git_remote_delete` |
| GitLab, GitHub and Ship | `gitlab_*`, `glab*`, `gh`, `open_issues`, `ci_loop`, `review_*`, `ship*` |
| Threads that work together, or by themselves | `create_task`, `child_*`, `host_calls`, `messages`, `handoff`, `routine*`, `next_runs`, `check_gate`, `uam_ops*`, `uam_routines`, `settle_suggestion`, `auto_settle`, `spec_kit` |
| Small jobs of a cheap model | `utility`, `utility_jobs`, `titles`, `retitle`, `assist`, `decision` |
| Budget, usage and statistics | `budget`, `usage*`, `token_*`, `harness_*`, `session_stats`, `uam_counts`, and the folder `stats` |
| What an agent says and what it did | `turn_evidence`, `turn_checks`, `turn_claims`, `since_you_left`, `receipts` |
| Files that a page shows | `files`, `file_*`, `references`, `artifact*`, `declaration_files`, `temp_grant*`, `preview` |
| Settings, account and models | `settings`, `value_settings`, `account`, `providers`, `provider_settings`, `cli_update`, `model_*`, `custom_decision` |
| Notifications | `notify`, and the folder `alerts` |
| Backups | `backups*` |
| Features with their own package | the folders `charts`, `search`, `speckit`, `terminal` ([[adr/0008-feature-packages]]) |

The adapter for Copilot is [internal/adapter/copilot](../../internal/adapter/copilot),
the contract between the two is [agentapi.go](../../internal/agentapi/agentapi.go), and the
saved file is [internal/store](../../internal/store). The page is in
`web/packages/ui/src`: `components` draws, `lib` calculates, and `state.ts` with the folder
`state` keeps what the service sent.

## Keep this page correct

`./scripts/docs check` fails when a file of a link is gone, or when the file does not
declare the name after `#`. When you correct a fault that this page did not lead to, add
a row.
