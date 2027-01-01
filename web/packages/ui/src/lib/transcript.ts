// Rules for the turn's rows (docs/reference/web-design-notes.md, "Tool calls, thinking and approvals in the turn"):
// what a tool row shows as its main argument, how a long run folds, which decided request
// sits on which tool row, and what a question asked and got. No DOM, so the unit tests
// run in node.

export {
  ASK_TOOL,
  DECLINED_ANSWER,
  DECLINED_OUTPUT,
  SENT_BACK,
  questionOf,
  rememberFormAnswers,
  type AskedQuestion,
} from './transcript/asked.ts';

export { UAM_TOOL_WORDS, uamCallParts, uamCallText, uamToolWord } from './transcript/uamCalls.ts';

export {
  BUDGET_STOPPED,
  CHANGE_TOOLS,
  callProduct,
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
} from './transcript/tools.ts';

export {
  approvalMark,
  askedOn,
  awaitsUser,
  isWork,
  linkInteractions,
  mergeByTime,
  sessionGrants,
  transcriptWindowStart,
  windowInteractions,
  type Entry,
  type SessionGrant,
} from './transcript/interactions.ts';

export {
  changedFiles,
  completedDuration,
  currentStep,
  duration,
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
} from './transcript/activity.ts';

export { promptBefore, turnRecords, turnWithFollowUps } from './transcript/blocks.ts';

export {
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
} from './transcript/timeline.ts';
export { endsOf, type ThreadArrival } from './transcript/arrivals.ts';
export { firstRun, waitedWords, workFrom, workOf } from './transcript/work.ts';
