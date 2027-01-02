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

**Health.** Settings › Health checks the disk, the sign-in, Git and the
service. Its report has the last log lines without IDs
([health.go](../../internal/web/health.go), [health_report.go](../../internal/web/health_report.go)).

**The saved state.** `~/.config/uam/uam.db` has the settings, the Projects
and the Threads. Use a read-only SQLite connection. The `threads` table holds one
JSON record per Thread. The `state` table holds settings, keyed collections and
usage totals. The `records` table holds histories and metadata. Each path matches
its name in the old file layout. The type of each part is
in [store.go](../../internal/store/store.go#WebState). The words of a conversation are
not there: Copilot keeps them.

**A second UAM for a test.** Give it its own folders and another port. It runs until
you press Ctrl+C:

```sh
D=$(mktemp -d)
UAM_CONFIG_DIR=$D/config UAM_CACHE_DIR=$D/cache UAM_SESSION_DIR=$D/run \
  uam __web --listen 127.0.0.1:8270
```

The access token is in `$D/config/web-token`. Do not use `uam web` for this: without
a boot service in your home folder, it makes one that starts the test. The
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
| 11. The page puts it in its state and draws it | [useEventStream](../../web/packages/ui/src/lib/useEventStream.ts#useEventStream), [reducer](../../web/packages/ui/src/state.ts#reducer), for a reply [textFrame](../../web/packages/ui/src/state/transcript.ts#textFrame) and [conversationEntries](../../web/packages/ui/src/state/entries.ts#conversationEntries), [Transcript](../../web/packages/ui/src/components/Transcript.tsx#Transcript) |

Is the text wrong in the page, but right after a reload? Then look at steps 10 and
11. Is it wrong after a reload too? Then look at steps 6 to 8, or at the history.

## What the user sees

The names of the files tell the place of most faults. Search them first, for example with
`git ls-files internal web | grep -i budget`. For some things the code has other words than
the page:

| The page says | The files and functions say |
|---|---|
| Thread | `task`, `session` |
| A Thread that an agent started | `child`, `spawn` |
| Waiting message | `queue`. "Waits to start": `thread_limit` |
| Stop | `cancel` |
| Settle, Archive | `stage`, `putAway` |
| Safe, Assisted, Allow all | `mode`, `yolo` |
| Earlier messages | `history`, `archive`, `compact` |
| Step | `item`, `tool` |
| Published page | `artifact` |
| Background AI, suggested reply | `utility`, `assist` |
| No Project | `scratch` |
| Save, "could not be saved" | `persist`, `store` |
| Usage of other tools | `harness` |

The tables below have only the faults that the names do not tell: the cause has an
unexpected name, it is in another part than the one that shows it, or two places decide
together. The first place decides first.

The log column has the start of the message. "-" means that the log has no line for
it: use the browser's console and the network list. "No" before a text means that this
line stands for the good case. If this line is missing, UAM did not do that work: the
places of the row say why.

If all Threads stand still at the same time, read [the locks](#the-locks).

### Messages, the queue and Stop

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A message is refused and stays in the composer | [admitLocked](../../internal/web/submit.go#admitLocked) (the Thread), [chooseSettingsLocked](../../internal/web/submit.go#chooseSettingsLocked) (the model), [checkPromptRequest](../../internal/web/submit.go#checkPromptRequest) (the message and the sign-in) | `message refused` with the reason | [TestLogTellsTheStoryOfATurn](../../internal/web/thread_log_test.go#TestLogTellsTheStoryOfATurn) |
| "May or may not have received this", or a message goes two times | [notTaken](../../internal/web/send.go#notTaken) (what an error of the send means), [checkSent](../../internal/web/sent_prompt.go#checkSent) (after a restart), [findRequest](../../internal/web/prompt_outcome.go#findRequest) (the same request again) | `message sent, its arrival is not known`, `message came again` | [sent_prompt_test.go](../../internal/web/sent_prompt_test.go#TestAMessageCutOnItsWayIsSentOrBackInTheQueue) |
| The text of the composer is gone, or a text that was sent comes back | [useKeptDraft](../../web/packages/ui/src/components/composer/useKeptDraft.ts#useKeptDraft) (keeps it), [readDraft](../../web/packages/ui/src/lib/drafts.ts#readDraft) (what a composer starts with), [staleDraftKeys](../../web/packages/ui/src/lib/drafts.ts#staleDraftKeys) (deletes it) | - | [composer-drafts.spec.ts](../../web/e2e/composer-drafts.spec.ts) |
| A file is refused as a person adds it, or with the message | [checkUpload](../../web/packages/ui/src/lib/attachments.ts#checkUpload) (the page: count, size, model), [sniff](../../internal/web/attachments.go#sniff) (the service: the kind), [checkUploadsForModelLocked](../../internal/web/attachments.go#checkUploadsForModelLocked) (with the message: the model) | With the message: `message refused` with the reason | [attachments.test.ts](../../web/packages/ui/tests/attachments.test.ts), [TestUploadsFollowTheModelGate](../../internal/web/attachments_test.go#TestUploadsFollowTheModelGate) |
| A waiting message does not go, also after Resume | [queueHeldLocked](../../internal/web/queue_drain.go#queueHeldLocked) (the Thread), [headMayGoLocked](../../internal/web/queue_drain.go#headMayGoLocked) (the first message), [endOpen](../../internal/web/open.go#endOpen) (the queue goes on as the conversation is open) | `message held` with the reason, `queue paused`, `queue resumed` | [queue_test.go](../../internal/web/queue_test.go#TestQueueDrainsInOrderAfterCompletedTurns), [TestRestoredQueueResumedWhileTheConversationOpensIsSent](../../internal/web/queue_restart_test.go#TestRestoredQueueResumedWhileTheConversationOpensIsSent) |
| Stop does nothing | [stopThread](../../internal/web/cancel.go#stopThread) (is there work to stop), then [Cancel](../../internal/adapter/copilot/stop.go#Cancel) and [stopUnconfirmed](../../internal/adapter/copilot/stop.go#stopUnconfirmed) of the adapter | `stop asked`, `stop failed` with the reason, `copilot did not end the turn after Stop` | [TestWebStopUnconfirmedDetachesOnlyThisConversation](../../internal/adapter/copilot/stop_test.go#TestWebStopUnconfirmedDetachesOnlyThisConversation) |
| The agent works again after a Stop | [turnStartedLocked](../../internal/web/provider_events.go#turnStartedLocked) (a turn that nobody asked for), [lastCheck](../../internal/web/send.go#lastCheck) (a message that was on its way), [headMayGoLocked](../../internal/web/queue_drain.go#headMayGoLocked) (the queue) | `turn started` with `by`. A turn that nobody asked for: `web stops a turn the provider started`. A message: `message refused` or `message back in the queue` with the reason | [TestStopOvertakesAPromptOnItsWay](../../internal/web/owner_stop_order_test.go#TestStopOvertakesAPromptOnItsWay) |
| A turn stands still for minutes, or UAM stops a subagent that works | [checkStall](../../internal/adapter/copilot/stall.go#checkStall) (the main agent), [checkSubagentStallsLocked](../../internal/adapter/copilot/stall.go#checkSubagentStallsLocked) (a subagent) | `copilot model request stalled`, `copilot subagent model request stalled` | [stall_test.go](../../internal/adapter/copilot/stall_test.go) |
| A Thread or a subagent stays at "Working" and nothing runs | [assistantIdleLocked](../../internal/adapter/copilot/turn.go#assistantIdleLocked) of the adapter (does the turn end), [apply](../../internal/adapter/copilot/subagents.go#apply) (does a subagent end), then [state](../../internal/web/session.go#state) (the state of the Thread) | No `turn ended` | [TestWebAutopilotTurnEndsWithoutAModeRead](../../internal/adapter/copilot/lifecycle_test.go#TestWebAutopilotTurnEndsWithoutAModeRead), [act-subagents.spec.ts](../../web/e2e/act-subagents.spec.ts) |

### Start and saved data

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| UAM does not start | [runDaemon](../../internal/web/daemon.go#runDaemon), [lockFolder](../../internal/web/daemon.go#lockFolder) | `run exited with error` | [TestDaemonStartupRefusals](../../internal/web/daemon_test.go#TestDaemonStartupRefusals) |
| UAM has no proxy, certificate or model key after the computer starts again | [writeBootEnv](../../internal/cli/boot_service.go#writeBootEnv) (what `uam web` saves for the boot service), [bootUnit](../../internal/cli/boot_service.go#bootUnit) | -. `uam web status` names what the boot service does not have | [TestBootServiceKeepsNetworkSettings](../../internal/cli/boot_service_test.go#TestBootServiceKeepsNetworkSettings) |
| A Thread is gone after a start | [validateRecord](../../internal/store/store.go#validateRecord) (one Thread), [readConfig](../../internal/store/sqlite.go#readConfig) (all Threads), [loadSaved](../../internal/web/session_load.go#loadSaved) (a part of a Thread) | `kept an invalid thread in the table invalid_threads`, `saved part of a web session not read` | [dropped_records_test.go](../../internal/store/dropped_records_test.go) |
| A setting is gone after a start | [clean](../../internal/store/store.go#clean) (one value), [setUnreadableAside](../../internal/store/unreadable.go#setUnreadableAside) (an entry of a list), [readConfig](../../internal/store/sqlite.go#readConfig) (all settings) | `clearing invalid stored`, `a saved entry cannot be used by this version` | [web_load_clean_test.go](../../internal/store/web_load_clean_test.go), [TestWebModelSettingsLoadClean](../../internal/store/web_record_test.go#TestWebModelSettingsLoadClean) |
| A restore fails | [StartRestore](../../internal/web/backups_restore.go#StartRestore) (refused), [restore](../../internal/web/backups_restore.go#restore) (before the restart), [applyStaged](../../internal/backup/folder.go#applyStaged) (at the start) | Before the restart `backup failed`, at the start `run exited with error`. After `finish the applied restore failed` the data is restored: only its folder was not removed | [TestStartStopsOnAFailedRestore](../../internal/web/backups_review_test.go#TestStartStopsOnAFailedRestore), [TestApplyStagedRollsBackAFailureAtEachStep](../../internal/backup/review_test.go#TestApplyStagedRollsBackAFailureAtEachStep) |

### The conversation

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| The conversation does not load | [viewHistoryLocked](../../internal/web/history.go#viewHistoryLocked) (the text), [openExact](../../internal/web/open.go#openExact) (the conversation), then [ReadHistory](../../internal/adapter/copilot/history.go#ReadHistory) of the adapter | `read web task transcript failed`, `reopen web conversation failed` | [history_test.go](../../internal/web/history_test.go#TestFailedHistoryReadLeavesTheTaskAsItWas) |
| The start of a long Thread cannot be reached, or only its last message shows | [viewLocked](../../internal/web/archive.go#viewLocked) (can older items be read), [useTaskHistory](../../web/packages/ui/src/components/task/useTaskHistory.ts#useTaskHistory) (`loadEarlier`: the page reads them), [archiveFailure](../../internal/web/archive.go#archiveFailure) (a read that failed) | `read web task record window failed` | [TestArchivePagingReachesTheRecordStartAcrossRestarts](../../internal/web/archive_test.go#TestArchivePagingReachesTheRecordStartAcrossRestarts), [task-history.test.tsx](../../web/packages/ui/tests/dom/task-history.test.tsx) |
| Turns are hidden or missing in the page | [historyPageLocked](../../internal/web/archive.go#historyPageLocked) (what the service gives), [windowPage](../../web/packages/ui/src/lib/historyState.ts#windowPage) (how the page joins it), [boundItems](../../web/packages/ui/src/lib/historyWindow.ts#boundItems) (what the page drops) | - | [TestCompactForwardHistoryWalkAndLimits](../../internal/web/compact_test.go#TestCompactForwardHistoryWalkAndLimits), [history-paging.test.ts](../../web/packages/ui/tests/history-paging.test.ts) |
| A long reply or a step is cut | [clampItem](../../internal/web/items.go#clampItem), [projectItem](../../internal/web/compact.go#projectItem) | - | [TestCompactShortenedMessageSendsItsShownStart](../../internal/web/compact_test.go#TestCompactShortenedMessageSendsItsShownStart) |
| An opened step stays empty | [itemBodyLocked](../../internal/web/archive.go#itemBodyLocked) (the service), [useItemBody](../../web/packages/ui/src/components/Details.tsx#useItemBody) (the page) | - | [TestSettledClippedToolIsSentWhole](../../internal/web/archive_test.go#TestSettledClippedToolIsSentWhole), [details.test.tsx](../../web/packages/ui/tests/dom/details.test.tsx) |
| A line stands in the conversation that nobody wrote, or a line of Copilot is missing | [item](../../internal/adapter/copilot/transcript.go#item) of the adapter (what an event of Copilot becomes), [noticeText](../../internal/adapter/copilot/activity.go#noticeText) (which notices show) | - | [TestUnflaggedAutopilotNudgeIsANotice](../../internal/adapter/copilot/completion_test.go#TestUnflaggedAutopilotNudgeIsANotice) |
| A Thread or a search result opens at the wrong place | [useTaskHistory](../../web/packages/ui/src/components/task/useTaskHistory.ts#useTaskHistory) (`goToTurn`, `locate`: the page goes there), [turnsOf](../../internal/web/search/search.go#turnsOf) (which turn has the words) | - | [search-turn.test.tsx](../../web/packages/ui/tests/dom/search-turn.test.tsx), [reading-place.test.tsx](../../web/packages/ui/tests/dom/reading-place.test.tsx) |
| The page jumps while a person reads | `Conversation` of Nodaic keeps the place of the reader; [conversationEntries](../../web/packages/ui/src/state/entries.ts#conversationEntries) (an entry that gets another ID loses its place) | - | [transcript-place.spec.ts](../../web/e2e/transcript-place.spec.ts) |
| The page is behind until a reload | [reducer](../../web/packages/ui/src/state.ts#reducer) (the page drops an event with an old number), [queueLocked](../../internal/web/events.go#queueLocked) (the service drops a slow page) | - | [event-stream.test.ts](../../web/packages/ui/tests/event-stream.test.ts), [state.test.ts](../../web/packages/ui/tests/state.test.ts) |

### A reply and the end of a turn

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A list, a line or a table of a reply becomes something else (tiles, a test result, steps) | [rules.tsx](../../web/packages/ui/src/components/common/rules.tsx) (what UAM gives to the Markdown of Nodaic), [ReplyTable](../../web/packages/ui/src/components/DataTable.tsx#ReplyTable) (a table) | - | [rich-markdown.test.tsx](../../web/packages/ui/tests/dom/rich-markdown.test.tsx), [tables.test.tsx](../../web/packages/ui/tests/dom/tables.test.tsx) |
| A file name in a reply is no link, or opens the wrong file | [looksLikePath](../../web/packages/ui/src/lib/filePaths.ts#looksLikePath) (is the text a path), [FileReferencesProvider](../../web/packages/ui/src/components/FileReferences.tsx#FileReferencesProvider) (when the page asks), [resolveFiles](../../internal/web/file_resolver.go#resolveFiles) (is there a file, and which) | - | [TestResolveFilesTargetsTheOneFileABareNameMeans](../../internal/web/file_resolver_test.go#TestResolveFilesTargetsTheOneFileABareNameMeans), [file-references.test.tsx](../../web/packages/ui/tests/dom/file-references.test.tsx) |
| A published page has no styles or pictures, or does not start | [wholePage](../../internal/web/whole_page.go#wholePage) (writes them into the page), [bundlePages](../../internal/web/artifact_bundle.go#bundlePages) (the modules, as the agent publishes), [startBundler](../../internal/web/bundle_process.go#startBundler) (the process that runs esbuild for both), [PageFrame](../../web/packages/ui/src/components/PageFrame.tsx#PageFrame) (says that the page does not start) | `store an artifact failed` | [TestWholePageWritesStyleSheets](../../internal/web/whole_page_test.go#TestWholePageWritesStyleSheets), [TestPublishLeavesUnbundlablePagesWithAWarning](../../internal/web/artifact_bundle_test.go#TestPublishLeavesUnbundlablePagesWithAWarning) |
| The line at the end of a turn has the wrong time, counts or files | [turnWithFollowUps](../../web/packages/ui/src/lib/transcript/blocks.ts#turnWithFollowUps) (the time), [callState](../../web/packages/ui/src/lib/transcript/timeline.ts#callState) (what failed), [captureTurnChanges](../../internal/web/turn_changes.go#captureTurnChanges) (the files) | - | [activity.test.ts](../../web/packages/ui/tests/activity.test.ts), [TestTurnChangesKeepFilesWrittenThroughALinkToTheFolder](../../internal/web/turn_changes_test.go#TestTurnChangesKeepFilesWrittenThroughALinkToTheFolder) |
| "Contradicted by the record", but the reply is right | [judge](../../internal/web/receipts.go#judge) (under the reply), [judgeClaims](../../internal/web/turn_claims.go#judgeClaims) (in the work column and the state of the Thread) | - | [TestReceiptsOfRealReplies](../../internal/web/receipts_test.go#TestReceiptsOfRealReplies), [TestClaimsAreJudgedAgainstTheWholeTurn](../../internal/web/turn_evidence_test.go#TestClaimsAreJudgedAgainstTheWholeTurn) |
| A failed turn names the wrong cause, or the wrong next step | [failureWords](../../web/packages/ui/src/lib/failureWords.ts#failureWords) (the words and the button), [turnFailure](../../internal/adapter/copilot/turn.go#turnFailure) of the adapter (the kind of the error) | `turn ended` with the kind of the error | [failed-cause.test.tsx](../../web/packages/ui/tests/dom/failed-cause.test.tsx) |

### Questions and permissions

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| UAM asks for a permission that the mode allows, or does not ask | [decideLocked](../../internal/web/mode.go#decideLocked) (the mode), [usesUAMLocked](../../internal/web/own_api.go#usesUAMLocked) (a command that uses UAM waits), [judgeShipLocked](../../internal/web/ship_rules.go#judgeShipLocked) (in a Ship) and [Allow](../../internal/web/ship/limits.go#Allow) (which commands) | `permission asked` with the reason, `permission answered` with `by` | [yolo_test.go](../../internal/web/yolo_test.go), [assisted_test.go](../../internal/web/assisted_test.go) |
| A permission request does not come to the page | [permissionRequestedLocked](../../internal/adapter/copilot/permission.go#permissionRequestedLocked) of the adapter (some are dropped), [upsertInteractionLocked](../../internal/web/interactions.go#upsertInteractionLocked) (is it answered at once), [public](../../internal/web/session.go#public) (what the page gets) | `permission answered` by `allow all`, `assisted review` or `ship`. No `permission asked` and no `permission answered`: the adapter | [TestYoloClaimedRequestNeverWaitsForTheUser](../../internal/web/yolo_test.go#TestYoloClaimedRequestNeverWaitsForTheUser), [TestHookResolvedPermissionLifecycle](../../internal/adapter/copilot/tool_hooks_test.go#TestHookResolvedPermissionLifecycle) |
| A call is refused before anybody was asked | [preToolUse](../../internal/web/pre_tool_use.go#preToolUse): the first rule that refuses, for Git [gitGuardToolUse](../../internal/web/git_guard.go#gitGuardToolUse) | `tool call refused before a permission request`. It has no reason: the step in the conversation shows it | [git_guard_test.go](../../internal/web/git_guard_test.go) |
| A question goes away without an answer | [withdrawLocked](../../internal/adapter/copilot/interaction.go#withdrawLocked) of the adapter and its callers (the provider withdrew it), [expirePendingLocked](../../internal/web/interactions.go#expirePendingLocked) and its callers (UAM did it) | `question withdrawn` with the reason. `the provider withdrew it`: the adapter | [TestLogTellsWhoAnswersAndWhatWaits](../../internal/web/thread_log_test.go#TestLogTellsWhoAnswersAndWhatWaits) |
| Enter answers a question that nobody read, or does nothing | [useArrivalGuard](../../web/packages/ui/src/lib/arrivalGuard.ts#useArrivalGuard) (a question that just came), [useAnswer](../../web/packages/ui/src/components/composer/useAnswer.ts#useAnswer) (a key that is still down, and the answer) | - | [questions.test.tsx](../../web/packages/ui/tests/dom/questions.test.tsx) |
| An answered question shows the wrong answer or none | [questionOf](../../web/packages/ui/src/lib/transcript/asked.ts#questionOf) (reads the answer from the step or from the request), [resolution](../../internal/web/answer.go#resolution) (what UAM keeps of it) | - | [answered-question.test.tsx](../../web/packages/ui/tests/dom/answered-question.test.tsx) |
| The agent does not follow a rule of UAM: it asks without a reason, or uses the wrong tool | [taskSystem](../../internal/adapter/copilot/open.go#taskSystem) of the adapter (the rules for each Thread), [ownSystemMessage](../../internal/adapter/copilot/own_prompt.go#ownSystemMessage) (what stays of Copilot's text while **Use the instructions of UAM** is on), [subagentSystem](../../internal/adapter/copilot/subagent_start.go#subagentSystem) (for a subagent), [askUser](../../internal/adapter/copilot/question.go#askUser) (sends a question without a reason back) | - | [TestTaskSystemCarriesTheAlwaysNeededRules](../../internal/adapter/copilot/composer_test.go#TestTaskSystemCarriesTheAlwaysNeededRules), [TestAimockOwnPrompt](../../internal/adapter/copilot/own_prompt_test.go#TestAimockOwnPrompt), [TestABareQuestionIsSentBackOnce](../../internal/adapter/copilot/question_test.go#TestABareQuestionIsSentBackOnce) |

### Git, GitLab and Ship

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| The worktree or the branch of a settled Thread stays, or goes with work in it | [takeWorktree](../../internal/web/branch_sweep.go#takeWorktree) (who uses the worktree), [removeWorktree](../../internal/web/worktree_cleanup.go#removeWorktree) (is work in it), [branchProof](../../internal/web/branch_merged.go#branchProof) (is the branch merged) | `worktree kept`, `worktree and branch kept` or `branch kept`, each with the reason | [TestSettleKeepsAWorktreeWithIgnoredFiles](../../internal/web/worktree_cleanup_test.go#TestSettleKeepsAWorktreeWithIgnoredFiles), [TestHostProvesAMerge](../../internal/web/branch_merged_test.go#TestHostProvesAMerge) |
| The page or the agent has the wrong branch | [refreshBranches](../../internal/web/changes.go#refreshBranches) (when it is read), [applyBranchLocked](../../internal/web/place_notes.go#applyBranchLocked) (what the Thread keeps), [takePromptNotes](../../internal/web/place_notes.go#takePromptNotes) (what the agent is told) | - | [TestProjectBranchRereadAtTurnEndChangesAndListing](../../internal/web/changes_test.go#TestProjectBranchRereadAtTurnEndChangesAndListing), [TestPromptNoteFollowsLiveBranchRead](../../internal/web/shared_folder_safety_test.go#TestPromptNoteFollowsLiveBranchRead) |
| Changes misses a file, or shows one of another Thread | [editedPaths](../../internal/web/task_changes.go#editedPaths) (which call is an edit), [listTaskChanges](../../internal/web/task_changes.go#listTaskChanges) (which list a file is in) | `read session-tracked files at turn end failed` | [task_changes_test.go](../../internal/web/task_changes_test.go), [linked_paths_test.go](../../internal/web/linked_paths_test.go#TestTaskChangesThroughLinks) |
| Settle asks about work that is saved, does not ask, or cannot be chosen | [putAwayWork](../../internal/web/git_pending.go#putAwayWork) (the work), [strayed](../../internal/web/git_pending.go#strayed) (the branch), [settleableLocked](../../internal/web/stage.go#settleableLocked) (what still runs) | `thread stage not changed`, reason `unsaved_work` or the text about the branch | [TestSettleAndArchiveAskFirstWithUnsavedWork](../../internal/web/git_pending_test.go#TestSettleAndArchiveAskFirstWithUnsavedWork) |
| Ship stands still | [Next](../../internal/web/ship/next.go#Next): the first case that is true decides. [shipStep](../../internal/web/ship_step.go#shipStep) does the step, and what comes before it: the branch, the comments, the review. The merge: [MergeNow](../../internal/web/ship/next.go#MergeNow). Before there is a merge request: [shipWithoutRequest](../../internal/web/ship_step.go#shipWithoutRequest). The states: [updateShip](../../internal/web/ship.go#updateShip). What the host said: [State](../../internal/web/codehost/state.go#State) | `ship changed` with the state and what it waits for. "the thread shows it": the thread page has the text | [TestNext](../../internal/web/ship/next_test.go#TestNext), [TestShipWaitsForPeople](../../internal/web/ship_test.go#TestShipWaitsForPeople), [TestShipWithoutChecksAndRefusedMerge](../../internal/web/ship_test.go#TestShipWithoutChecksAndRefusedMerge) |
| The merge request or its pipeline is old or missing | [gitLabSelection](../../internal/web/gitlab_monitor.go#gitLabSelection) (which commit the page follows), [gitLabState](../../internal/web/gitlab_monitor.go#gitLabState) (what it gets), [planGitLab](../../internal/web/gitlab_watch.go#planGitLab) (when UAM asks GitLab again) | `record GitLab commit failed`, `GitLab monitor could not load the store` | [TestGitLabMonitorCommitScope](../../internal/web/gitlab_monitor_test.go#TestGitLabMonitorCommitScope), [gitlab_watch_test.go](../../internal/web/gitlab_watch_test.go#TestGitLabReadsOfAPipeline) |
| A failed pipeline is not sent back to the agent, or too often | [ciBlockedLocked](../../internal/web/ci_loop.go#ciBlockedLocked) (the Thread), [sendGitLabFailure](../../internal/web/ci_loop.go#sendGitLabFailure) or [gitHubCIRound](../../internal/web/ci_loop.go#gitHubCIRound) (the pipeline), [Runs](../../internal/web/codehost/actions.go#Runs) (what GitHub says of the runs) | No `message queued` by `ci`. If UAM investigates failed pipelines by itself: `gitlab pipeline failed on runner infrastructure; not investigating` | [TestCIFixLoopGitLab](../../internal/web/ci_loop_test.go#TestCIFixLoopGitLab) |

### Sign-in, and work that UAM or an agent starts

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| Copilot is not available, or asks for a sign-in | [Check](../../internal/adapter/copilot/web.go#Check) of the adapter, [answer](../../internal/web/providers.go#answer) (what UAM makes of it), [applyAccount](../../internal/web/account.go#applyAccount) (after a sign-in or a sign-out) | `web provider availability` | [TestRevokedSignInSaysToSignInAgain](../../internal/web/account_test.go#TestRevokedSignInSaysToSignInAgain) |
| The browser has to sign in again, or the access token is refused | [verifySession](../../internal/web/auth.go#verifySession) (the cookie), [revoked](../../internal/web/revoked_sessions.go#revoked) (this browser was signed out), [handleLogin](../../internal/web/sign_ins.go#handleLogin) (the token) | `web signed out all other browsers`, `web login rejected`, `web login limited` | [TestSessionCookieIsHostBoundAndExpires](../../internal/web/server_test.go#TestSessionCookieIsHostBoundAndExpires), [revoked_sessions_test.go](../../internal/web/revoked_sessions_test.go) |
| A Thread does not hear that the Thread it started has ended | [childEndLocked](../../internal/web/child_notes.go#childEndLocked) (is there a note), [wakeCreatorLocked](../../internal/web/child_notes.go#wakeCreatorLocked) (does it start a turn) | No `message queued` by `wake` | [TestChildWakesIdleCreator](../../internal/web/create_task_test.go#TestChildWakesIdleCreator) |
| A Thread that an agent starts is refused, or has the wrong model or folder | [allowSpawn](../../internal/web/create_task.go#allowSpawn) (is it refused), [chooseModel](../../internal/web/create_task.go#chooseModel), [choosePlace](../../internal/web/create_task.go#choosePlace) | `uam_create_task did not create its task`. A refusal is the result of the step in the conversation | [TestCreateTaskInheritsTheCreatorsModel](../../internal/web/create_task_test.go#TestCreateTaskInheritsTheCreatorsModel) |
| No title, no suggested reply, or another small job of Background AI does not run | [utilityModelLocked](../../internal/web/titles.go#utilityModelLocked) (the model), [blockedLocked](../../internal/web/utility.go#blockedLocked) (the daily limit and the pause), [suggestableLocked](../../internal/web/assist.go#suggestableLocked) (a suggested reply) | `task title not generated`, `task title rejected`, `no reply suggested` | [TestUtilityCallsAreLoggedAndCapped](../../internal/web/utility_test.go#TestUtilityCallsAreLoggedAndCapped), [TestSuggestionSkipsAReplyThatAsksNothing](../../internal/web/assist_test.go#TestSuggestionSkipsAReplyThatAsksNothing) |

### The page around the conversation

| What the user sees | Open first | The log says | Test to start from |
|---|---|---|---|
| A row of the sidebar has the wrong state | [taskStatus](../../web/packages/ui/src/lib/tasks.ts#taskStatus) (the words), [state](../../internal/web/session.go#state) (the state) | - | [tasks.test.ts](../../web/packages/ui/tests/tasks.test.ts) |
| A row of the sidebar has the wrong time or the wrong place | [activity](../../internal/web/session.go#activity) (which changes count as work), [changedLocked](../../internal/web/persist.go#changedLocked) (sets the time), [sidebarTasks](../../web/packages/ui/src/lib/tasks.ts#sidebarTasks) (the place) | - | [tasks.test.ts](../../web/packages/ui/tests/tasks.test.ts) |
| A Thread stays marked as unread, or never is | [noteEndLocked](../../internal/web/notify.go#noteEndLocked) (which end is news), [markReadLocked](../../internal/web/notify.go#markReadLocked) (who saw it) | - | [TestWhichEndsAreUnread](../../internal/web/unread_test.go#TestWhichEndsAreUnread) |
| Back closes the wrong part, or an address opens the wrong view | [UamApp](../../web/packages/ui/src/UamApp.tsx) (`BackProvider` of Nodaic closes a panel or a menu), [useHashRoute](../../web/packages/ui/src/lib/useHashRoute.ts#useHashRoute) (a Thread or a page), [restoreLastView](../../web/packages/ui/src/lib/useHashRoute.ts#restoreLastView) (an address without a Thread) | - | [shell-back.spec.ts](../../web/e2e/shell-back.spec.ts) |
| A screen reader says nothing, or says the same again | [useCue](../../web/packages/ui/src/components/StatusLine.tsx#useCue) (all that it says of a turn) | - | [count-line.test.tsx](../../web/packages/ui/tests/dom/status-line.test.tsx), [control-access.spec.ts](../../web/e2e/control-access.spec.ts) |
| A column or a panel has the wrong width, or lies over the conversation | [PageFrame](../../web/packages/ui/src/components/app/PageFrame.tsx#PageFrame) (the sidebar), [ThreadFrame](../../web/packages/ui/src/components/task/ThreadFrame.tsx#ThreadFrame) (the conversation and the panel), [usePageSize](../../web/packages/ui/src/lib/usePageSize.ts#usePageSize) (from which width) | - | [layout-fit.spec.ts](../../web/e2e/layout-fit.spec.ts), [side-panel.test.tsx](../../web/packages/ui/tests/dom/side-panel.test.tsx) |

## The locks

A lock that stands higher in this list is taken first. Never take a higher one while
you hold a lower one.

| Lock | What it protects |
|---|---|
| `projectMu` in [Manager](../../internal/web/manager.go#Manager) | Changes of Projects, and the moment a new Thread is saved and listed |
| `op` in [webSession](../../internal/web/session.go#webSession), one for each Thread | One operation with the agent at a time: open, send, close. It can be held for minutes. More than one: in the order of their IDs |
| `worktrees.ops` in [worktreeState](../../internal/web/worktree_cleanup.go#worktreeState) | Remove a worktree and make it again. What UAM knows of their sizes is under `m.mu` |
| `settingsMu`, `branchMu`, `pendingMu`, `registerMu`, `artifactMu`, `imageMu`, and `mu` of each feature | The order of one kind of work. Their comments say what. `settingsMu` comes before the lock of the terminal, `projectMu` before `registerMu`, and `projectMu` and `op` before the lock of the routines |
| `persistMu` | The order of Thread and history writes to `uam.db` |
| `mu` of the adapter's [conversation](../../internal/adapter/copilot/conversation.go#conversation) | The state of one Copilot session. It is held while an event goes to UAM |
| `m.mu`, the `mu` of [Manager](../../internal/web/manager.go#Manager) | All that a page can see: Threads, queues, items, settings |
| `madeMu`, and `mu` of the [Client](../../internal/web/codehost/codehost.go#Client) that asks GitLab, of [threadLog](../../internal/web/thread_log.go#threadLog), of the updates of the CLI (`cli.mu`) and of [tempGrants](../../internal/web/temp_grants.go#tempGrants) | A small list each. `m.mu` can be held as one of them is taken, never the other way |

A function with a name that ends in `Locked` needs a lock that its caller holds. The
comment of the function names it. Without a word it is `m.mu`, and in the adapter the
`mu` of the conversation. Some need another lock, and take `m.mu` themselves:

- [openLocked](../../internal/web/open.go#openLocked),
  [executeCommandLocked](../../internal/web/commands.go#executeCommandLocked),
  [setModelLocked](../../internal/web/model.go#setModelLocked) and
  [startAutopilotLocked](../../internal/web/autopilot_start.go#startAutopilotLocked) need `op` of
  the Thread, and call the agent.

Every event of every Thread waits for `m.mu`. So never do this while you hold it:

- Read or write a file, run git or another program, or use the network.
- Read or write `uam.db`, or take a lock that is held during such a call (`writeMu` of the
  log of Background AI). The database has one connection, and a save holds it while it
  waits for `m.mu`: the two would wait for each other.
- Call the agent (`Conversation`, `Provider`). The adapter holds its own lock while it
  waits for `m.mu`: the two would wait for each other.
- Take one of the locks that stand higher in the list.
- Write to the log with `log.Info`. Use
  [logThread](../../internal/web/thread_log.go#logThread), or
  [logLater](../../internal/web/thread_log.go#logLater) for a line that is about no
  Thread: they do not wait for the disk.
- Call a feature package ([[adr/0008-feature-packages]]).

[features_lock_test.go](../../internal/web/features_lock_test.go) finds files, programs,
the network, the log and the feature packages: it follows the calls from each place that
takes `m.mu`. It does not follow a call through an interface, so it does not see the agent.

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
| A turn | `provider_events`, `turn_activity`, `turn_changes`, `turn_timing`, `turn_todos`, `cancel`, `resume`, `failure_retry`, `phase`, `doing`, `background_*`, `subagent*`, `fusion` |
| The conversation with the agent | `open`, `close`, `reopen_prompt`, `model`, `mcp*`, `skills*`, the folder `skills`, `context`, `configuration*`, `memory*`, `output_style`, `task_agent` |
| Items, history and page events | `items`, `item_*`, `tool_output`, `history*`, `archive`, `compact`, `detail_events`, `events`, `event_*`, `whole_page`, `time_split` |
| Permissions and questions | `interactions`, `answer`, `pre_tool_use`, `mode`, `allow_all_decide`, `autopilot*`, `owner_*`, `session_grants`, `secret_run`, `trusted_domains` |
| Rules for commands | `git_guard`, `git_rules`, `own_api`, `path_resolve`, `spawn_path`, and the folder `shell`, which reads a command. Which files hold credentials: `credentials` in the folder `feature` |
| Hints that the agent gets | `failure_hints`, `repeat_hints`, `check_digest`, `sibling_edits` |
| Git: folders, branches, changes | `place_*`, `worktree*`, `shared_folder`, `branch_*`, `remote_notice`, `checkout`, `changes`, `task_changes`, `repo_paths`, `trails`, `revert*`, `file_put`, `files_event`, `rewind`, `fork*`, `git_actions`, `git_approval`, `git_pending`, `git_remote_delete` |
| GitLab, GitHub and Ship | `gitlab_*`, `glab_status`, `open_issues`, `ci_loop`, `review_*`, `ship*`, the folder `codehost`, which asks the hosts (addresses, sign-in, limits, kept answers, requests with their reviews, issues, events, pipelines, runs of GitHub Actions, the status of a sign-in), and the folder `ship` (the commands a Ship allows, how its branch stands to the request, its next step, the diff for its review, its messages) |
| Threads that work together, or by themselves | `create_task`, `child_*`, `host_calls`, `messages`, `handoff`, `routine_core`, `next_runs`, `check_gate`, `uam_ops*`, `uam_routines`, `settle_suggestion`, `auto_settle`, `spec_kit` |
| Small jobs of a cheap model | `utility`, `utility_jobs`, `titles`, `retitle`, `assist`, `decision` |
| Budget, usage and statistics | `budget`, `usage*`, `token_*`, `harness_*`, `session_stats`, `uam_counts`, and the folder `stats` |
| What an agent says and what it did | `turn_evidence`, `turn_checks`, `turn_claims`, `since_you_left`, `receipts` |
| Files that a page shows | `files`, `file_*`, `references`, `artifact*`, `declaration_files`, `temp_grant*`, `preview` |
| Settings, account and models | `settings`, `value_settings`, `account`, `providers`, `provider_settings`, `cli_update`, `model_*`, `custom_decision` |
| Notifications | `notify`, and the folder `alerts` |
| Backups | `backups*` |
| Features with their own package | the folders `charts`, `routines`, `search`, `speckit`, `terminal` ([[adr/0008-feature-packages]]) |

The adapter for Copilot is [internal/adapter/copilot](../../internal/adapter/copilot),
the contract between the two is [agentapi.go](../../internal/agentapi/agentapi.go), and the
saved file is [internal/store](../../internal/store). The page is in
`web/packages/ui/src`: `components` draws, `lib` calculates, and `state.ts` with the folder
`state` keeps what the service sent.

## Keep this page correct

`./scripts/docs check` fails when a file of a link is gone, or when the file does not
declare the name after `#`. When you correct a fault, add a row only if the names of the
files did not lead to its place. Remove a row when they do.
