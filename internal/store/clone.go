package store

import (
	"maps"
	"slices"
)

// cloneConfig returns a copy of cfg that shares nothing a caller can change
// with it: every pointer, slice and map reachable through exported fields is
// copied. Unexported fields (the unknown-field maps, time.Time) are shared;
// nothing changes them once decoded.
//
// It names every such field: TestCloneConfigCopiesEveryField fails for a new
// one that is not copied here.
func cloneConfig(cfg Config) Config {
	cfg.Sessions = cloneMap(cfg.Sessions, cloneSessionRecord)
	cfg.WebProjects = cloneMap(cfg.WebProjects, cloneWebProject)
	cloneWebSettings(&cfg.WebSettings)
	cfg.WebRoutines = cloneMap(cfg.WebRoutines, cloneWebRoutine)
	cfg.WebAccountLinks = maps.Clone(cfg.WebAccountLinks)
	cfg.WebForks = cloneMap(cfg.WebForks, cloneWebFork)
	cfg.WebGitLab = cloneMap(cfg.WebGitLab, func(c *WebGitLabCommit) {
		c.Investigations = maps.Clone(c.Investigations)
		c.Failures = maps.Clone(c.Failures)
	})
	cfg.WebMessagePairs = cloneMap(cfg.WebMessagePairs, func(p *WebMessagePair) {
		p.Held = clonePtr(p.Held)
		p.Messages = slices.Clone(p.Messages)
	})
	cfg.WebBranches = cloneMap(cfg.WebBranches, cloneStrings)
	cfg.WebRemoteBranches = slices.Clone(cfg.WebRemoteBranches)
	return cfg
}

// The functions below take a value that is already a copy, and replace each
// pointer, slice and map in it with a copy.

func cloneSessionRecord(r *SessionRecord) {
	r.LastExitCode = clonePtr(r.LastExitCode)
	r.Web = cloneDeep(r.Web, cloneWebState)
}

func cloneWebState(w *WebState) {
	w.ListCache = cloneDeep(w.ListCache, func(c *WebListCache) {
		c.Usage = clonePtr(c.Usage)
		c.ModelsUsed = slices.Clone(c.ModelsUsed)
		c.Diff = clonePtr(c.Diff)
	})
	w.Directories = slices.Clone(w.Directories)
	var changes []TurnChangeCounts // one allocation for the change counts of every turn
	turns := len(w.TurnTimings)
	w.TurnTimings = cloneSlice(w.TurnTimings, func(t *TurnTiming) {
		if t.Changes != nil {
			if changes == nil {
				changes = make([]TurnChangeCounts, 0, turns)
			}
			changes = append(changes, *t.Changes)
			t.Changes = &changes[len(changes)-1]
		}
		t.Peer = clonePtr(t.Peer)
		t.Woke = slices.Clone(t.Woke)
		t.CI = cloneDeep(t.CI, func(c *TurnCI) { c.Jobs = slices.Clone(c.Jobs) })
	})
	w.CommandResult = slices.Clone(w.CommandResult)
	w.CommandSubmissions = slices.Clone(w.CommandSubmissions)
	w.Skills = cloneDeep(w.Skills, cloneStrings)
	w.SteeredPeers = slices.Clone(w.SteeredPeers)
	w.Tagged = slices.Clone(w.Tagged)
	w.ChildNotes = cloneSlice(w.ChildNotes, func(n *WebChildNote) { n.Answers = slices.Clone(n.Answers) })
	w.ChildThreads = cloneSlice(w.ChildThreads, func(c *WebChildThread) { c.Events = cloneSlice(c.Events, CloneChildEvent) })
	w.CILoop = cloneDeep(w.CILoop, func(c *WebCILoop) { c.Sent = slices.Clone(c.Sent) })
	w.Review = cloneDeep(w.Review, func(r *WebReviewLoop) { r.Seen = slices.Clone(r.Seen) })
	w.Ship = cloneDeep(w.Ship, func(s *WebShip) { s.Updated, s.Files = slices.Clone(s.Updated), slices.Clone(s.Files) })
	w.ShipReview = cloneDeep(w.ShipReview, func(r *WebShipReview) { r.Faults, r.Left = slices.Clone(r.Faults), slices.Clone(r.Left) })
	w.Fork = cloneDeep(w.Fork, cloneForkLineage)
	w.Rewind = cloneDeep(w.Rewind, func(r *WebRewind) {
		r.Discarded = slices.Clone(r.Discarded)
		r.Result = slices.Clone(r.Result)
	})
	w.Suggestions = cloneDeep(w.Suggestions, func(s *WebSuggestions) { s.Replies = slices.Clone(s.Replies) })
	w.SettleVerdict = clonePtr(w.SettleVerdict)
	w.SubagentLabels = maps.Clone(w.SubagentLabels)
	w.SubagentModes = maps.Clone(w.SubagentModes)
	w.OwnerStop = clonePtr(w.OwnerStop)
	w.RunningWork = cloneDeep(w.RunningWork, func(k *WebWork) {
		k.Agents = slices.Clone(k.Agents)
		k.Commands = slices.Clone(k.Commands)
	})
	w.SentPrompt = slices.Clone(w.SentPrompt)
	w.Retry = clonePtr(w.Retry)
	w.StartAfter = clonePtr(w.StartAfter)
	w.Budget = cloneDeep(w.Budget, cloneBudget)
	w.Handoff = clonePtr(w.Handoff)
	w.MemoryNotes = slices.Clone(w.MemoryNotes)
	w.Place = cloneDeep(w.Place, cloneWebPlace)
	w.Context = clonePtr(w.Context)
	w.NativePaths = cloneDeep(w.NativePaths, func(p *WebNativePaths) { p.Paths = slices.Clone(p.Paths) })
	w.SentMessages = slices.Clone(w.SentMessages)
	w.Queue = slices.Clone(w.Queue)
}

func cloneBudget(b *Budget) { b.QuotaFrom = clonePtr(b.QuotaFrom) }

func cloneForkLineage(l *ForkLineage) {
	l.Wakes = cloneSlice(l.Wakes, func(w *ForkWake) { w.Woke = slices.Clone(w.Woke) })
}

func cloneWebProject(p *WebProject) {
	p.Directories = slices.Clone(p.Directories)
	p.BranchLink = clonePtr(p.BranchLink)
	p.Skills = cloneDeep(p.Skills, cloneStrings)
}

func cloneWebSettings(s *WebSettings) {
	s.TokenPrices = cloneMap(s.TokenPrices, func(models *map[string]WebTokenPrice) {
		*models = cloneMap(*models, func(p *WebTokenPrice) {
			p.Input = clonePtr(p.Input)
			p.Output = clonePtr(p.Output)
			p.CacheRead = clonePtr(p.CacheRead)
			p.CacheWrite = clonePtr(p.CacheWrite)
		})
	})
	s.HiddenModels = cloneMap(s.HiddenModels, cloneStrings)
	s.TitleModel = maps.Clone(s.TitleModel)
	s.CustomModels = cloneSlice(s.CustomModels, func(m *WebCustomModel) { cloneStrings(&m.Efforts) })
	s.GitLabHosts = slices.Clone(s.GitLabHosts)
	s.Alerts.Skip = slices.Clone(s.Alerts.Skip)
	s.Computer.Rules = slices.Clone(s.Computer.Rules)
	s.UtilityDailyLimit = clonePtr(s.UtilityDailyLimit)
	s.SuggestReplies = clonePtr(s.SuggestReplies)
	s.SuggestSettle = clonePtr(s.SuggestSettle)
	s.SettleCheckMinutes = clonePtr(s.SettleCheckMinutes)
	s.ThreadMessages = clonePtr(s.ThreadMessages)
	s.FailureRetry = clonePtr(s.FailureRetry)
	s.AllowAllLaunch = clonePtr(s.AllowAllLaunch)
	s.CompactionThreshold = clonePtr(s.CompactionThreshold)
	s.BrowserPort = clonePtr(s.BrowserPort)
	s.OutputStyles = slices.Clone(s.OutputStyles)
	s.WorktreeRoots = slices.Clone(s.WorktreeRoots)
	s.BranchPrefix = clonePtr(s.BranchPrefix)
	s.TrustedDomains = slices.Clone(s.TrustedDomains)
	s.SpecKitExtensions = slices.Clone(s.SpecKitExtensions)
}

func cloneWebRoutine(r *WebRoutine) {
	r.Place = cloneDeep(r.Place, cloneWebPlace)
	r.Budget = cloneDeep(r.Budget, cloneBudget)
	r.Runs = slices.Clone(r.Runs)
	r.Events = cloneDeep(r.Events, func(e *WebRoutineEvents) { e.Seen = slices.Clone(e.Seen) })
}

func cloneWebFork(f *WebFork) {
	f.Skills = cloneDeep(f.Skills, cloneStrings)
	cloneForkLineage(&f.Lineage)
	f.Place = cloneDeep(f.Place, cloneWebPlace)
}

func cloneWebPlace(p *WebPlace) {
	p.Prepared = cloneDeep(p.Prepared, func(f *[]WebPreparedFile) { *f = slices.Clone(*f) })
}

func cloneStrings(s *[]string) { *s = slices.Clone(*s) }

// clonePtr copies what p points to, which holds no pointer, slice or map.
func clonePtr[T any](p *T) *T {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

// cloneDeep copies what p points to, and with each what that holds.
func cloneDeep[T any](p *T, each func(*T)) *T {
	if p = clonePtr(p); p != nil {
		each(p)
	}
	return p
}

// cloneSlice copies s, and with each what its elements hold.
func cloneSlice[E any](s []E, each func(*E)) []E {
	s = slices.Clone(s)
	for i := range s {
		each(&s[i])
	}
	return s
}

// cloneMap copies m, and with each what its values hold.
func cloneMap[K comparable, V any](m map[K]V, each func(*V)) map[K]V {
	if m == nil {
		return nil
	}
	out := make(map[K]V, len(m))
	for k, v := range m {
		each(&v)
		out[k] = v
	}
	return out
}

// CloneChildEvent gives e its own hand-off report.
func CloneChildEvent(e *WebChildEvent) {
	e.Report = cloneDeep(e.Report, func(r *WebHandoffReport) {
		r.Checks = slices.Clone(r.Checks)
		r.Ahead = clonePtr(r.Ahead)
		r.Conflicts = slices.Clone(r.Conflicts)
	})
}
