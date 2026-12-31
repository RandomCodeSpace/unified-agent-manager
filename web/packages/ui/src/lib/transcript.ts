// Rules for the turn's rows (docs/reference/web-design-notes.md, "Tool calls, thinking and approvals in the turn"):
// what a tool row shows as its main argument, how a long run folds, which decided request
// sits on which tool row, and what a question asked and got. No DOM, so the unit tests
// run in node.

export {
  ASK_TOOL,
  DECLINED_ANSWER,
  DECLINED_OUTPUT,
  FORM_TOOL,
  SENT_BACK,
  questionOf,
  rememberFormAnswers,
  type AskedQuestion,
} from './transcript/asked.ts';

export { UAM_TOOL_WORDS, isUamCall, uamCallParts, uamCallText, uamToolWord } from './transcript/uamCalls.ts';

export {
  BUDGET_STOPPED,
  CHANGE_TOOLS,
  CHART_TOOL,
  callProduct,
  changePaths,
  completedChanges,
  firstErrorLine,
  firstLine,
  interruptedCall,
  isChartCall,
  isFileDeclaration,
  isPublishCall,
  isSubagentCall,
  mainArgument,
  patchPaths,
  peerText,
  readableInput,
  rerunRequest,
  rerunShown,
  rerunText,
  stepResult,
  subagentSummary,
  READ_TOOLS,
  doing,
  doingLine,
  stepWords,
  toolKind,
  toolLabel,
  type ActivityKind,
  type InterruptedCall,
  type StepResult,
} from './transcript/tools.ts';

export {
  ASSISTED_RESOLUTION,
  REVIEWED_RESOLUTION,
  STATE_TEXT,
  YOLO_RESOLUTION,
  approvalMark,
  askShown,
  askedOn,
  awaitsUser,
  isWork,
  linkInteractions,
  mergeByTime,
  sessionGrants,
  todoSql,
  transcriptWindowStart,
  windowInteractions,
  type Entry,
  type SessionGrant,
  type Links,
} from './transcript/interactions.ts';

export {
  changedFiles,
  completedDuration,
  currentStep,
  duration,
  editCounts,
  elapsedSince,
  foregroundItems,
  formatMs,
  shortMs,
  itemLive,
  localToolMs,
  promoted,
  scratchPlan,
  showTurnEnd,
  timingForTurn,
  turnElapsed,
  type ActivityContext,
  type Step,
} from './transcript/activity.ts';

export {
  answersBefore,
  blockOwners,
  promptBefore,
  turnMarks,
  turnRecords,
  turnWithFollowUps,
  type TurnRecord,
} from './transcript/blocks.ts';

export {
  GAP_MS,
  STEP_CAP,
  agentIdOf,
  callState,
  callWords,
  cappedRows,
  foldLabel,
  foldNames,
  saidResult,
  stepFailed,
  timelineRows,
  type StepIcon,
  type StepWords,
  type TimelineRow,
  type WordTone,
} from './transcript/timeline.ts';
export {
  endedSubagents,
  endsOf,
  joinEnds,
  readBefore,
  runBefore,
  threadArrival,
  unquote,
  type ThreadArrival,
} from './transcript/arrivals.ts';
export { firstRun, waitedWords, workFrom, workOf } from './transcript/work.ts';
