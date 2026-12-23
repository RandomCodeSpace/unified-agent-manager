package web

import (
	"bytes"
	"cmp"
	"errors"
	"fmt"
	"go/ast"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
)

// The browser's types of the HTTP API (web/packages/ui/src/api/types-*.ts) are
// written by hand. TestTypeScriptFields compares them with the Go structs: the
// field names, whether a field can be absent or null, the kind of its value,
// and its words where Go has constants for them.

// goNames gives the Go struct of a TypeScript type when the name differs or is
// in more than one package. A type that is one of two structs names both.
var goNames = map[string]string{
	// Events that the code does not send as broadcastLocked("name", …, T{…}).
	"event:body_delta":      "web.bodyDeltaEvent",
	"event:body_output":     "web.bodyDeltaEvent",
	"event:detail_ready":    "web.detailBarrier",
	"event:detail_snapshot": "web.detailSnapshot",
	"event:detail_page":     "web.detailSnapshot",
	"event:surface":         "cards.surfaceEvent",

	"Alerts":               "alerts.View",
	"AlertsChange":         "alerts.Change",
	"AsideAnswer":          "web.AsideReply",
	"BackupItem":           "backup.Item",
	"BackupRestore":        "web.RestoreRequest",
	"BackupRun":            "web.BackupRunning",
	"Backups":              "web.BackupsView",
	"BackupsEvent":         "web.backupsEvent",
	"BodyData":             "web.itemBody",
	"ChangeFile":           "web.ChangedFile",
	"ChildEvent":           "store.WebChildEvent",
	"ChildThread":          "store.WebChildThread",
	"ContextUsage":         "agentapi.Context",
	"CustomModel":          "web.CustomModel+store.WebCustomModel",
	"DetailSnapshot":       "web.detailSnapshot+web.detailPage",
	"FileGrant":            "web.fileGrant",
	"FormField":            "agentapi.Field",
	"GitLabStatus":         "web.glabStatus",
	"Handoff":              "store.WebHandoff",
	"HandoffReport":        "store.WebHandoffReport",
	"HistoryPage":          "web.compactHistoryPage",
	"Item":                 "web.compactItem+agentapi.Item",
	"ItemDiffData":         "web.itemDiffBody",
	"McpServerStatus":      "agentapi.MCPServerStatus",
	"McpSignIn":            "web.MCPSignIn",
	"McpStatus":            "agentapi.MCPStatus+agentapi.MCPServerStatus",
	"McpStatusSnapshot":    "agentapi.MCPStatusSnapshot",
	"McpTool":              "agentapi.MCPTool",
	"MessagePair":          "store.WebMessagePair",
	"NativeFileEdit":       "agentapi.FileEdit",
	"OutlineItem":          "web.outlineItem",
	"OutputStyle":          "store.WebOutputStyle",
	"PeerMessage":          "store.WebPeerMessage",
	"Phase":                "web.Phase",
	"PreviousSession":      "web.PreviousConversation",
	"Project":              "web.Project",
	"ProviderAccount":      "web.AccountView",
	"Quota":                "web.Quota",
	"ResolvedFile":         "web.resolvedFile",
	"RewindPreview":        "web.RewindPreview",
	"RoutineRun":           "store.WebRoutineRun",
	"SearchResults":        "search.Results",
	"SearchTurn":           "search.Turn",
	"SessionDetail":        "web.compactSessionDetail+web.SessionDetail",
	"SettingsPatch":        "web.SettingsPatch+store.WebSwitches",
	"Ship":                 "web.ShipView",
	"SnapshotData":         "web.snapshotEvent",
	"SpecCommandSet":       "spectools.CommandSet",
	"SpecDelta":            "spectools.Delta",
	"SpecExtensionCatalog": "spectools.Catalog",
	"SpecExtensionResult":  "web.SpecSetupResult",
	"SpecFeature":          "spectools.Feature",
	"SpecHook":             "spectools.Hook",
	"SpecIssueRef":         "store.WebSpecIssue",
	"SpecNext":             "spectools.Next",
	"SpecOrgFile":          "spectools.OrgFile",
	"SpecPending":          "store.WebSpecPending",
	"SpecSetup":            "spectools.Setup",
	"SpecStep":             "spectools.Step",
	"SpecTaskGroup":        "spectools.TaskGroup",
	"SpecThread":           "store.WebSpec",
	"SpecToolStatus":       "spectools.Tool",
	"SpecWait":             "store.WebSpecWait",
	"SpecsRepoChoice":      "store.WebSpecsRepo",
	"Subagent":             "web.compactSubagent+agentapi.Subagent",
	"SubagentDetail":       "web.compactSubagentDetail",
	"SubagentPage":         "web.compactSubagentPage",
	"ThreadData":           "web.threadEvent",
	"ThreadPlace":          "web.PlaceRequest",
	"TokenPrice":           "store.WebTokenPrice",
	"ToolCall":             "web.compactTool+agentapi.ToolCall",
	"ToolImage":            "agentapi.Image",
	"TurnReceipts":         "web.Receipts",
}

// notCompared are the TypeScript types without a Go struct, each with why.
var notCompared = map[string]string{
	"BodyReference":       "the browser's own",
	"BranchLinkDetection": "Go writes it as a map (handleDetectBranchLink)",
	"CommandRun":          "the browser's own",
	"CommandRunEvent":     "one of the events of commandStream.send, each written in place",
	"McpTaskStatus":       "Go writes it as a map (handleTaskMCP)",
	"PromptExtras":        "the browser's own",
	"Representation":      "a part of other types, which are compared",
	"SurfaceComponent":    "its fields are the agent's (cards/validate.go)",
	"TaskSettings":        "the browser's own",
	"TokenPriceCatalog":   "Go writes its struct in place (handleTokenPrices)",
	"Upload":              "the browser's own",
}

// goWords gives the Go constants that a list of words in TypeScript stands
// for, by the list's name or its field. One constant stands for all of its
// const (…), several only for themselves. A field whose Go type has constants
// of its own needs no line.
var goWords = map[string]string{
	"AlertFormat":                     "alerts.formatJSON",
	"BackupItem.kind":                 "backup.KindExport",
	"BackupItem.secrets":              "backup.SecretsNone",
	"BackupPreview.kind":              "backup.KindExport",
	"BackupPreview.manifest.secrets":  "backup.SecretsNone",
	"BackupRun.phase":                 "web.backupCollect web.backupWrite web.backupCompress web.backupFirst web.backupVerify web.backupStage web.backupRestart web.backupFailed",
	"ChangeFile.committed":            "web.committedAll",
	"CheckKind":                       "web.checkTest",
	"Command.kind":                    "agentapi.CommandSkill",
	"CostTier":                        "agentapi.CostLow",
	"DeviceSignIn.state":              "web.deviceIdle",
	"DiskLow.state":                   "web.healthLook web.healthBroken",
	"Elicitation.mode":                "agentapi.ElicitationForm",
	"EvidenceCheck.outcome":           "web.outcomePass",
	"FormField.format":                "agentapi.FormatEmail",
	"FormField.type":                  "agentapi.FieldString",
	"FromProject":                     "web.worktreeRemoved",
	"GitLabStatus.auth_source":        "web.gitLabAuthPAT",
	"HealthCheck.state":               "web.healthOK",
	"Item.steer_status":               "agentapi.SteerAccepted",
	"MessagePair.state":               "store.PairPending",
	"PeerStatus":                      "web.peerHeld",
	"PermissionMode":                  "store.ModeYolo",
	"Phase.by":                        "web.PhaseBySubagent",
	"Phase.kind":                      "web.PhaseWaiting",
	"Project.no_git":                  "web.noGitInstalled",
	"ProviderAccount.source":          "agentapi.AccountStored",
	"ProviderCLI.state":               "web.cliIdle",
	"Quota.unit":                      "agentapi.QuotaUnitCredits",
	"Receipt.kind":                    "web.claimPath",
	"Reference.status":                "web.referenceResolved",
	"RewindMode":                      "agentapi.RewindConversation",
	"RewindReceipt.state":             "web.rewindPending web.rewindApplied web.rewindUncertain web.rewindDone",
	"RewindStatus.state":              "web.rewindPending web.rewindApplied web.rewindUncertain",
	"RoutineInput.mode":               "store.ModeYolo store.ModeSafe",
	"RoutineOutcome":                  "web.RunRunning",
	"RoutineSchedule.kind":            "store.ScheduleDaily",
	"Scope":                           "web.ScopeSession",
	"SecretRequest.input":             "agentapi.SecretInputSecret",
	"SendDefault":                     "store.WebSendSteer",
	"ServiceStatus.restart":           "web.restartNone",
	"SessionDetail.history":           "web.HistoryLoaded",
	"SessionState":                    "web.StateIdle",
	"SessionSummary.failure_kind":     "agentapi.ErrorAuthentication",
	"SessionSummary.settled_by":       "web.settledByAuto",
	"SessionSummary.stop_reason":      "web.stopOwner",
	"Ship.state":                      "web.shipOpening",
	"SpecOrgFile.origin":              "spectools.OriginFile",
	"SpecOrgFile.state":               "spectools.OrgAdd",
	"SpecOrgKind":                     "spectools.OrgConstitution",
	"SpecPending.held":                "web.specHeldRestart web.specHeldSent web.specHeldGuard",
	"SpecSetup.mode":                  "spectools.ModeInit",
	"SpecSetupResult.org_error.stage": "spectools.StageFetch",
	"SpecStepState":                   "spectools.StateDone",
	"SpecSuggestion.by":               "web.suggestByFacts",
	"SpecThread.mode":                 "web.specOffered",
	"SpecTool":                        "spectools.SpecKit",
	"SpecWait.kind":                   "web.specWaitHeld",
	"ThreadPlace.mode":                "web.placeCurrent web.placeBranch web.placeWorktree web.placeSwitch",
	"TodoStatus":                      "agentapi.TodoPending",
	"TurnTiming.spec_auto.mode":       "store.ModeYolo store.ModeAssisted",
	"UtilityCall.outcome":             "web.utilityOK web.utilityError web.utilitySkipped",
	"event:history.history":           "web.HistoryLoaded",
}

// onlySent are what the browser sends. Go reads a field that is left out as
// its zero value or as no change, so whether one can be absent says nothing.
var onlySent = []string{"AlertsChange", "BackupRestore", "GitLabHostPatch", "RoutineInput", "SettingsPatch", "SurfaceAction", "ThreadPlace"}

// The ways a field can differ. The others name a kind or a word.
const (
	notInTypeScript = "Go has it, TypeScript does not"
	notInGo         = "TypeScript has it, Go does not"
	goCanOmit       = "Go can leave it out, TypeScript has no ?"
	goCanSendNull   = "Go can send null, TypeScript has no | null"
	goAlwaysSends   = "TypeScript has a ?, Go always sends it"
)

// knownDifferences are the differences that are meant.
var knownDifferences = []struct{ how, why, fields string }{
	{notInTypeScript, "UAM keeps it with the record for itself", `
		Artifact.last MessagePair.held.call_id PeerMessage.allowance PeerMessage.call_id QueuedPrompt.ci
		QueuedPrompt.launch QueuedPrompt.routine RoutineInput.budget.from RoutineInput.budget.quota_from
		RoutineInput.budget.quota_from_pending RoutineInput.budget.reached RoutineInput.budget.wrap_up
		SpecPending.conv_total SpecPending.ran SpecPending.tasks_done SpecThread.agents SpecThread.conv_total
		SpecThread.converge_rounds SpecThread.converged SpecThread.last SpecThread.rerun_limit
		TurnTiming.origin`},
	{notInTypeScript, "the browser does not show or need it", `
		ConfigurationDefinition.managed_enabled DetailSnapshot.archive DetailSnapshot.history_truncated
		GitLabPipelineState.jobs.failure_reason ItemDiffData.seq McpTool.destructive McpTool.idempotent
		McpTool.open_world McpTool.read_only McpTool.title Model.custom_model Model.issues
		SpecFeature.convergence.groups SubagentDetail.archive`},
	{notInTypeScript, "the browser reads it with an api type of its own", `event:aside event:backups event:notify event:providers`},
	{notInTypeScript, "never set here: the Go struct has another use too", `
		Command.input_choices.group SearchResults.hits.source SpecExtensionResult.org_error`},
	{notInTypeScript, "the service turns the owner's choice into this value", `FormField.values`},
	{notInGo, "the browser sets it for itself", `
		ExecutionState.disconnected OutlineItem.tool.status SessionDetail.gitlab_version
		SessionDetail.history_after SessionDetail.history_index SessionDetail.recent_before
		SessionDetail.recent_items SessionDetail.surface_versions ToolCall.question_outcome`},
	{notInGo, "Go adds it outside the struct: Project.MarshalJSON, the compact snapshot, encodeFrame", `
		Badge.image Project.web_url Representation.epoch Representation.representation SnapshotData.sessions`},
	{notInGo, "only a snapshot and a Thread's detail have it", `Representation.detail_stream`},
	{notInGo, "Go reads it in SettingsPatch.decode", `
		SettingsPatch.sdd_first_reset SettingsPatch.sdd_openspec_first_existing SettingsPatch.sdd_openspec_first_new
		SettingsPatch.sdd_speckit_first_existing SettingsPatch.sdd_speckit_first_new`},
	{"Go has map, TypeScript object", "each component has its own keys, which the package cards checks", `Surface.components[]`},
	{goCanOmit, "Go sends no call without its day", `UtilityCall.day`},
	{goCanSendNull, "Go sends no price without both (WebTokenPrice.Valid)", `TokenPrice.input TokenPrice.output`},
	{goAlwaysSends, "the browser also sends it, and can leave it out then", `
		QueuedPrompt.settings RoutineSchedule.weekday`},
	{goAlwaysSends, "Go sends enabled alone while the workflow is off (SpecState.MarshalJSON)", `
		SpecState.extensions SpecState.setup_dismissed SpecState.tool SpecState.tools`},
	{goAlwaysSends, "only the compact form has it, and the type is for the whole form too", `
		Representation.epoch Representation.representation`},
	{goAlwaysSends, "a page an older version stored in the browser has none, which is not the same as empty", `HistoryPage.after`},
	{goAlwaysSends, "the browser hides the control until the snapshot has it (DEFAULT_SETTINGS)", `
		Settings.allow_all_launch Settings.openspec_enabled Settings.sdd_openspec_first_existing
		Settings.sdd_openspec_first_new Settings.sdd_speckit_first_existing Settings.sdd_speckit_first_new
		Settings.spec_auto_run Settings.speckit_enabled Settings.utility_daily_limit`},
	{`TypeScript has "paused", no Go code has it`, "a word of the Copilot SDK", `ExecutionState.objective.status`},
}

// apiTypes compares the two sides.
type apiTypes struct {
	*goSide
	ts       *tsReader
	compared int
	// found holds each difference as "Type.field: how".
	found []string
	// words are the lines of goWords that were used.
	used map[string]bool
}

func newAPITypes() *apiTypes {
	return &apiTypes{goSide: newGoSide(), ts: newTSReader(), used: map[string]bool{}}
}

func (a *apiTypes) differ(field, how string, args ...any) {
	if d := field + ": " + fmt.Sprintf(how, args...); !slices.Contains(a.found, d) {
		a.found = append(a.found, d)
	}
}

// partner are the names of the Go structs of the TypeScript type name.
func (a *apiTypes) partner(name string) ([]string, error) {
	var same []string
	for goName, t := range a.types {
		if _, n, _ := strings.Cut(goName, "."); n == name {
			if _, ok := t.Expr.(*ast.StructType); ok {
				same = append(same, goName)
			}
		}
	}
	slices.Sort(same)
	if to := goNames[name]; to != "" {
		if len(same) == 1 && same[0] == to {
			return nil, errors.New("its entry in goNames is no longer needed: remove it")
		}
		return strings.Split(to, "+"), nil
	}
	if len(same) > 1 {
		return nil, fmt.Errorf("%s have its name: name one in goNames", strings.Join(same, " and "))
	}
	return same, nil
}

func (a *apiTypes) compareNamed(name string, structs []string) error {
	var types []goType
	for _, goName := range structs {
		types = append(types, a.types[goName])
	}
	return a.compare(name, types, a.ts.types[name])
}

// compare compares typ with the structs that Go sends or reads for it.
func (a *apiTypes) compare(name string, structs []goType, typ *tsType) error {
	a.compared++
	goFields, sent := map[string]goField{}, map[string][]goType{}
	for i, st := range structs {
		more, err := a.fields(st)
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		// A field that one of two structs lacks can be absent.
		for key, f := range goFields {
			other, both := more[key]
			f.canOmit = f.canOmit || !both || other.canOmit
			f.canNull = f.canNull || other.canNull
			goFields[key] = f
		}
		for key, f := range more {
			sent[key] = append(sent[key], f.typ)
			if _, both := goFields[key]; !both {
				f.canOmit = f.canOmit || i > 0
				goFields[key] = f
			}
		}
	}
	tsFields, err := a.ts.fields(typ)
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	whole, _, _ := strings.Cut(name, ".")
	for _, key := range slices.Sorted(maps.Keys(goFields)) {
		g, field := goFields[key], a.ts.owner(name, key)+"."+key
		t, ok := tsFields[key]
		switch {
		case !ok:
			a.differ(field, notInTypeScript)
			continue
		case slices.Contains(onlySent, whole):
		case g.canOmit && !t.optional:
			a.differ(field, goCanOmit)
		case !g.canOmit && g.canNull && !t.typ.null():
			a.differ(field, goCanSendNull)
		case !g.canOmit && t.optional:
			a.differ(field, goAlwaysSends)
		}
		for _, st := range sent[key] {
			a.compareValue(field, st, t.typ)
		}
		// An object that TypeScript writes out in the field.
		if inline := t.typ.inline(); inline != nil {
			if err := a.compare(field, sent[key], inline); err != nil {
				return err
			}
		}
	}
	for _, key := range slices.Sorted(maps.Keys(tsFields)) {
		if _, ok := goFields[key]; !ok {
			a.differ(a.ts.owner(name, key)+"."+key, notInGo)
		}
	}
	return nil
}

// compareValue compares what JSON has for a field, and for its elements.
func (a *apiTypes) compareValue(field string, g goType, t *tsType) {
	kind, of := a.kind(g)
	kinds := a.ts.kinds(t)
	if _, anything := kinds[""]; anything || kind == "" {
		return
	}
	switch each, ok := kinds[kind]; {
	case !ok || len(kinds) > 1:
		a.differ(field, "Go has %s, TypeScript %s", kind, strings.Join(slices.Sorted(maps.Keys(kinds)), " or "))
	case kind == "object":
		a.compareObject(field, g, t)
	case each != nil && of.Expr != nil:
		a.compareValue(field+"[]", of, each)
	case kind == "string":
		a.compareWords(field, g, t)
	}
}

// compareObject compares the struct g with the object types that t names.
func (a *apiTypes) compareObject(field string, g goType, t *tsType) {
	names := a.ts.objects(t)
	if g.name() == "" || len(names) == 0 {
		return
	}
	for _, name := range names {
		if structs, _ := a.partner(name); slices.Contains(structs, a.origin(g)) || notCompared[name] != "" {
			return
		}
	}
	a.differ(field, "Go has %s, TypeScript %s", a.origin(g), strings.Join(names, " or "))
}

func (a *apiTypes) compareWords(field string, g goType, t *tsType) {
	list, words := a.ts.words(t)
	if len(words) == 0 {
		return
	}
	if list == "" {
		list = field
	}
	texts := a.textsOf(g.name())
	if len(texts) == 0 {
		constants := strings.Fields(goWords[list])
		if len(constants) == 0 {
			if first := a.block(words); first != "" && len(words) > 1 {
				a.differ(field, "the words of %s are constants, from %s on: name them in goWords", list, first)
			}
			for _, word := range words {
				if !a.texts[word] {
					a.differ(field, "TypeScript has %q, no Go code has it", word)
				}
			}
			return
		}
		a.used[list] = true
		texts = a.textsNamed(constants)
	}
	for _, text := range texts {
		if text != "" && !slices.Contains(words, text) {
			a.differ(field, "Go has %q, TypeScript does not", text)
		}
	}
	for _, word := range words {
		if word != "" && !slices.Contains(texts, word) {
			a.differ(field, "TypeScript has %q, Go does not", word)
		}
	}
}

// compareEvents compares each event of the browser's unions with what the
// code sends under its name.
func (a *apiTypes) compareEvents(unions ...string) error {
	forms := map[string][]*tsType{}
	for _, union := range unions {
		for event, more := range a.ts.events(union) {
			forms[event] = append(forms[event], more...)
		}
	}
	for _, event := range slices.Sorted(maps.Keys(a.events)) {
		if _, ok := forms[event]; !ok {
			a.differ("event:"+event, notInTypeScript)
		}
	}
	for _, event := range slices.Sorted(maps.Keys(forms)) {
		name, sent := "event:"+event, a.events[event]
		if to := goNames[name]; to != "" {
			sent = append(sent, a.types[to])
		}
		if len(sent) == 0 {
			return fmt.Errorf("no broadcast in the Go code has a struct for the event %s: name it in goNames as %q", event, name)
		}
		if forms[event][0].kind == "name" { // its fields are compared under its own name
			for _, st := range sent {
				a.compareValue(name, st, forms[event][0])
			}
			continue
		}
		if err := a.compare(name, sent, &tsType{kind: "union", parts: forms[event]}); err != nil {
			return err
		}
	}
	return nil
}

// readFiles gives one each file of a pattern, tests left out.
func readFiles(pattern string, one func(path string, src any) error) error {
	paths, err := filepath.Glob(filepath.FromSlash(pattern))
	if err != nil {
		return err
	}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if err := one(path, src); err != nil {
			return err
		}
	}
	return nil
}

func readTypeScript() (*tsReader, error) {
	ts := newTSReader()
	err := readFiles("../../web/packages/ui/src/api/types-*.ts", func(path string, src any) error {
		return ts.read(filepath.Base(path), string(src.([]byte)))
	})
	if err == nil && len(ts.types) == 0 {
		err = errors.New("no TypeScript types found")
	}
	return ts, err
}

func readAPITypes() (*apiTypes, error) {
	a := newAPITypes()
	// What the adapter says reaches the browser too.
	err := readFiles("../adapter/copilot/*.go", a.readTexts)
	// "*" is for the packages of features below this one.
	for _, dir := range []string{".", "*", "../agentapi", "../store", "../backup", "../spectools"} {
		err = cmp.Or(err, readFiles(dir+"/*.go", a.read))
	}
	if err == nil {
		a.ts, err = readTypeScript()
	}
	return a, err
}

var (
	// nullable are the fields that some type lets be null. TestMain asks for
	// them first, so that no test with a clock waits for the files.
	nullable = sync.OnceValues(func() (map[string]bool, error) {
		ts, err := readTypeScript()
		return ts.nullable(), err
	})
	nullField = regexp.MustCompile(`[{,]"(\w+)":null\b`)
)

// noNull is an error when data, an answer or an event for the browser, has null
// in a field that no TypeScript type lets be null. A list or map that is nil
// and has no omitempty gives that, which the types alone do not show. So every
// test that reads one with testServer.do or parseFrame checks it.
func noNull(from string, data []byte) error {
	if string(bytes.TrimSpace(data)) == "null" {
		return fmt.Errorf("%s is null: send an empty list or object", from)
	}
	for _, m := range nullField.FindAllSubmatch(data, -1) {
		if allowed, err := nullable(); err != nil || !allowed[string(m[1])] {
			return cmp.Or(err, fmt.Errorf("%s has null for %q, and no type in web/packages/ui/src/api lets it be null: send an empty list, or add | null there", from, m[1]))
		}
	}
	return nil
}

func TestTypeScriptFields(t *testing.T) {
	t.Parallel()
	a, err := readAPITypes()
	noErr(t, err)
	unions := []string{"UpdateData", "DetailFrame"}
	noErr(t, a.compareEvents(unions...))
	for _, name := range slices.Sorted(maps.Keys(a.ts.types)) {
		if notCompared[name] != "" || slices.Contains(unions, name) {
			continue
		}
		structs, err := a.partner(name)
		switch {
		case err != nil:
			t.Errorf("%s: %v", name, err)
		case len(structs) > 0:
			if err := a.compareNamed(name, structs); err != nil {
				t.Error(err)
			}
		default:
			// A type without fields, such as a union of texts, has no struct.
			if _, err := a.ts.fields(a.ts.types[name]); err == nil {
				t.Errorf("%s (%s) has no Go struct of its name: name the struct in goNames, or say in notCompared why there is none", name, a.ts.where[name])
			}
		}
	}

	for name := range goNames {
		if a.ts.types[name] == nil && !strings.HasPrefix(name, "event:") {
			t.Errorf("goNames has %s, which the api folder no longer has: remove it", name)
		}
	}
	for name := range notCompared {
		if a.ts.types[name] == nil {
			t.Errorf("notCompared has %s, which the api folder no longer has: remove it", name)
		}
	}
	for list := range goWords {
		if !a.used[list] {
			t.Errorf("goWords has %s, which no field uses: remove it", list)
		}
	}
	known, seen := map[string]bool{}, map[string]bool{}
	for _, d := range knownDifferences {
		for field := range strings.FieldsSeq(d.fields) {
			known[field+": "+d.how] = true
		}
	}
	for _, d := range a.found {
		if !known[d] {
			t.Errorf("%s. Correct one side, or add it to knownDifferences with the reason", d)
		}
		seen[d] = true
	}
	for _, d := range slices.Sorted(maps.Keys(known)) {
		if !seen[d] {
			t.Errorf("knownDifferences has %q, which is no longer so: remove it", d)
		}
	}
	t.Logf("compared %d object types", a.compared)
}

// The comparison itself: each kind of difference names its type and field.
func TestTypeScriptFieldsNamesTheField(t *testing.T) {
	t.Parallel()
	const goSide = "package web\n" +
		"type Base struct { ID string `json:\"id\"` }\n" +
		"type Part struct { Name string `json:\"name\"` }\ntype Same = web.Part\n" +
		"type State string\nconst (\n StateOn State = \"on\"\n StateOff State = \"off\"\n)\nconst (\n sizeBig = \"big\"\n sizeSmall = \"small\"\n)\n" +
		"type Thing struct {\n Base\n Note string `json:\"note,omitempty\"`\n Parts []Part `json:\"parts\"`\n Next *Part `json:\"next\"`\n" +
		" Count int `json:\"count\"`\n State State `json:\"state\"`\n Size string `json:\"size\"`\n Tags map[string][]string `json:\"tags\"` }\n" +
		"func send() { m.broadcastLocked(\"thing\", \"\", func(seq uint64) any { return struct { Thing Thing `json:\"thing\"` }{} }) }\n" +
		"func part() { m.broadcastLocked(\"part\", \"\", func(seq uint64) any { return Part{} }) }"
	const tsSide = "import type { A } from './a.ts';\r\n/** A thing. */\r\nexport interface Thing extends Pick<Base, 'id'> {\r\n  note?: string;\r\n" +
		"  parts: { name: string }[];\r\n  next: Part | null;\r\n  count: number;\r\n  state: State;\r\n  size: 'big' | 'small';\r\n  tags: Record<string, string[]>;\r\n}\r\n" +
		"export interface Base {\r\n  id: string;\r\n}\r\nexport interface Part {\r\n  name: string;\r\n}\r\nexport type State = 'on' | 'off';\r\n" +
		"export type Event = { name: 'thing'; thing: Thing } | ({ name: 'part' } & Part);"
	const unnamed = "Thing.size: the words of Thing.size are constants, from web.sizeBig on: name them in goWords"
	for name, tc := range map[string]struct{ inGo, goTo, inTS, tsTo, want string }{
		"same":               {},
		"gone in Go":         {inGo: " Note string `json:\"note,omitempty\"`\n", want: "Thing.note: " + notInGo},
		"gone in TypeScript": {inTS: "  note?: string;\r\n", want: "Thing.note: " + notInTypeScript},
		"always sent":        {inGo: "note,omitempty", goTo: "note", want: "Thing.note: " + goAlwaysSends},
		"can be absent":      {inTS: "note?:", tsTo: "note:", want: "Thing.note: " + goCanOmit},
		"can be null":        {inTS: " | null", want: "Thing.next: " + goCanSendNull},
		"alias":              {inGo: "[]Part", goTo: "[]Same", inTS: "{ name: string }[]", tsTo: "{ title: string }[]", want: "Thing.parts.name: " + notInTypeScript + ", Thing.parts.title: " + notInGo},
		"embedded":           {inGo: "`json:\"id\"`", goTo: "`json:\"key\"`", want: "Thing.key: " + notInTypeScript + ", Thing.id: " + notInGo},
		"in place":           {inTS: "{ name: string }[]", tsTo: "{ title: string }[]", want: "Thing.parts.name: " + notInTypeScript + ", Thing.parts.title: " + notInGo},
		"another kind":       {inGo: "Count int", goTo: "Count bool", want: "Thing.count: Go has boolean, TypeScript number"},
		"a list or not":      {inTS: "note?: string", tsTo: "note?: string[]", want: "Thing.note: Go has string, TypeScript array"},
		"kind of an element": {inGo: "[]string", goTo: "[]int", want: "Thing.tags[][]: Go has number, TypeScript string"},
		"one kind too many":  {inTS: "count: number", tsTo: "count: number | string", want: "Thing.count: Go has number, TypeScript number or string"},
		"another object":     {inTS: "Part | null", tsTo: "Base | null", want: "Thing.next: Go has web.Part, TypeScript Base"},
		"a map or not":       {inTS: "Record<string, string[]>", tsTo: "Part", want: "Thing.tags: Go has map, TypeScript object"},
		"word gone in Go":    {inGo: " StateOff State = \"off\"\n", want: `Thing.state: TypeScript has "off", Go does not`},
		"word of Go only":    {inTS: "'on' | 'off'", tsTo: "'on'", want: `Thing.state: Go has "off", TypeScript does not`},
		"word nowhere":       {inTS: "'small'", tsTo: "'tiny'", want: `Thing.size: TypeScript has "tiny", no Go code has it`},
		"event gone in Go":   {inGo: "broadcastLocked", goTo: "send", want: `no broadcast in the Go code has a struct for the event thing: name it in goNames as "event:thing"`},
		"event of Go only":   {inTS: "{ name: 'thing'; thing: Thing }", tsTo: "({ name: 'part' } & Part)", want: "event:thing: " + notInTypeScript},
		"field of an event":  {inTS: "thing: Thing }", tsTo: "thing: Thing; at: string }", want: "event:thing.at: " + notInGo},
		"event of two forms": {inGo: "func part()", goTo: "func again() { m.broadcastLocked(\"thing\", \"\", func(seq uint64) any { return struct { Thing int `json:\"thing\"` }{} }) }\nfunc part()", want: "event:thing.thing: Go has number, TypeScript object"},
		"event of a type":    {inGo: "return Part{}", goTo: "return Thing{}", want: "event:part: Go has web.Thing, TypeScript Part"},
		"unknown form":       {inTS: "string;", tsTo: "string extends A ? B : C;", want: `x.ts:4: found "extends" where this reader knows only ";"`},
	} {
		a := newAPITypes()
		noErr(t, a.read("x.go", strings.Replace(goSide, tc.inGo, tc.goTo, 1)))
		err := a.ts.read("x.ts", strings.Replace(tsSide, tc.inTS, tc.tsTo, 1))
		if err == nil {
			err = errors.Join(a.compareNamed("Thing", []string{"web.Thing"}), a.compareEvents("Event"))
		}
		a.found = slices.DeleteFunc(a.found, func(d string) bool { return d == unnamed })
		got := strings.Join(a.found, ", ")
		if err != nil {
			got = err.Error()
		}
		if got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}

func TestNoNullNamesTheField(t *testing.T) {
	t.Parallel()
	for data, bad := range map[string]bool{
		`{"seq":1,"items":null}`:            true,
		`{"items":[{"id":"a","todos":null}`: true,
		`{"seq":1,"session":null}`:          false,
		`{"text":"{\"items\":null}"}`:       false,
		`{"items":[]}`:                      false,
		"null\n":                            true,
	} {
		if err := noNull("GET /x", []byte(data)); (err != nil) != bad {
			t.Errorf("%s = %v", data, err)
		}
	}
}
