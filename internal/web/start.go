package web

import (
	"context"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Start checks providers, loads their model catalogs and the web records,
// assigns records from before Projects existed to a Project, and gives each
// Project without a valid badge one. A provider whose check fails is listed
// as unavailable; it is not fatal.
func (m *Manager) Start(ctx context.Context) error {
	cfg, err := m.store.Load()
	if err != nil {
		return fmt.Errorf("load web sessions: %w", err)
	}
	// The state of a newer UAM can have Threads that this version does not know.
	// Their files stay as they are.
	if !cfg.ReadOnly {
		if err := m.store.Records().IsolateOrphans(cfg.Sessions); err != nil {
			log.Warn("the records of threads that are gone were not set apart", "error", err)
		}
	}
	if err := m.features.start(); err != nil {
		return fmt.Errorf("start the features: %w", err)
	}
	// The first snapshot tells the owner the state file was set aside.
	m.noteSave(nil)
	// What a killed run left mid-write; only this service writes these files.
	removeTempFiles(filepath.Dir(m.store.Path()), ".token-usage-", ".worktrees-", ".uam-counts-", ".fetch-fuses-", utilityLogFile+".tmp.")
	// The web hosts that earlier versions skipped after a refusal.
	_ = os.Remove(filepath.Join(filepath.Dir(m.store.Path()), "fetch-fuses.json"))
	if err := m.loadTokenLedger(); err != nil {
		return err
	}
	if cfg.ReadOnly {
		m.tokens.saved = m.tokens.revision // a fresh ledger is no change to save
	}
	usageLedger, err := m.prepareHarnessUsage()
	if err != nil {
		return err
	}
	startedUsage := false
	defer func() {
		if usageLedger != nil && !startedUsage {
			_ = usageLedger.Close()
		}
	}()
	// The catalogs include the custom models, so providers get them first.
	m.configureProviders(cfg.WebSettings)
	m.mu.Lock()
	maps.Copy(m.links, cfg.WebAccountLinks)
	m.mu.Unlock()
	infos := m.checkProviders(ctx)
	if err := m.assignSaved(&cfg); err != nil {
		return err
	}
	skillDirs := m.installedSkillDirs()
	// Read files before taking the manager lock. Subsequent title checks
	// refresh only the Project that owns the Thread.
	images := projectImages(ctx, cfg.WebProjects)
	projects, threads := loadedProjects(cfg.WebProjects, images), loadedThreads(cfg.Sessions)

	m.mu.Lock()
	m.skillDirs = skillDirs
	accounts := m.loadProvidersLocked(infos)
	maps.Copy(m.projects, projects)
	m.loadSettingsLocked(&cfg)
	cut := m.loadThreadsLocked(threads)
	m.loadThreadGroupsLocked()
	resume := m.lineUpResumesLocked(cut.resume)
	m.safeLoadedChildrenLocked()
	for _, f := range cfg.WebForks {
		if f.Place != nil {
			m.holdPortsLocked(f.Place.PortBase)
		}
	}
	m.declinedDirty = m.loadMessagesLocked(cfg.WebMessagePairs)
	if noticeForUpdate(cfg.WebSettings, len(m.sessions)) {
		m.settings.RemoteNotice = true
	}
	usage := m.usageProviderLocked()
	cliNames := m.cliProvidersLocked()
	loaded := slices.Collect(maps.Values(m.sessions))
	m.mu.Unlock()

	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		m.locateCheckouts(loaded)
	}()
	m.features.routines.Load(cfg.WebRoutines)
	m.features.computer.Load()
	m.loadUploads(cfg.ReadOnly)
	m.sweepUploads()
	m.loadUtilityLog()
	if usageLedger != nil {
		m.wg.Add(1)
		go m.harnessUsageLoop(usageLedger)
		startedUsage = true
	}
	// A runtime signed in as another account than the linked one is caught
	// before routines or anything else can run on it.
	for _, name := range accounts {
		_ = m.verifyAccount(name, true)
	}
	m.pickUpLoaded(cut.interrupted, loaded)
	m.startLoops(usage, cliNames)
	m.startListUsage(loaded)
	m.startListDiffs(loaded)
	if err := m.flush(); err != nil {
		log.Warn("persist interrupted web sessions failed", "error", err)
		m.wg.Add(1)
		go m.openLineOnceSaved(resume)
		return nil
	}
	m.openLine(resume)
	return nil
}

// assignSaved makes No Project, and gives the records and Projects in cfg that
// lack a Project or a badge theirs. A save that fails does not end the start:
// cfg has the assignment for this run.
func (m *Manager) assignSaved(cfg *store.Config) error {
	// No Project is made before records are given Projects, so its Threads
	// keep it rather than becoming Projects of their own.
	root, err := m.scratchRoot()
	if err != nil {
		return fmt.Errorf("locate the no project folder: %w", err)
	}
	// The root itself is made with its first Thread folder (scratchFolder).
	scratchRoots.Store(root, struct{}{})
	now := m.now()
	scratchChanged, err := ensureScratch(cfg, root, now)
	if err != nil {
		return err
	}
	if !scratchChanged && !needsProject(*cfg) && len(badgeless(cfg.WebProjects)) == 0 {
		return nil
	}
	err = m.store.Update(func(c *store.Config) error {
		if _, err := ensureScratch(c, root, now); err != nil {
			return err
		}
		if err := assignProjects(c, now); err != nil {
			return err
		}
		assignBadges(c, m.pick)
		*cfg = *c
		return nil
	})
	if err != nil {
		// Keep serving: the assignment holds for this run. A record that
		// later gets its project_id written without the Project, or a
		// Project without its badge, is assigned again on the next start.
		log.Warn("assign web sessions to projects failed", "error", err)
		if err := assignProjects(cfg, now); err != nil {
			return fmt.Errorf("assign web sessions to projects: %w", err)
		}
		assignBadges(cfg, nil)
	}
	return nil
}

// installedSkillDirs installs the built-in skills and returns their folder.
// Tasks open without them when they cannot be installed.
func (m *Manager) installedSkillDirs() []string {
	skills, err := filepath.Abs(filepath.Join(filepath.Dir(m.store.Path()), "skills"))
	if err == nil {
		err = installSkills(skills)
	}
	if err != nil {
		log.Warn("install the built-in skills failed", "dir", skills, "error", err)
		return nil
	}
	return []string{skills}
}

// projectImagesTimeout bounds projectImages: the service starts without the
// images that a slow disk still keeps.
const projectImagesTimeout = 10 * time.Second

// projectImages finds the image of each of projects that has a folder, a few
// at a time: a Project can need two runs of git.
func projectImages(ctx context.Context, projects map[string]store.WebProject) map[string]*projectImage {
	ctx, cancel := context.WithTimeout(ctx, projectImagesTimeout)
	defer cancel()
	images := make(map[string]*projectImage)
	var mu sync.Mutex
	var wg sync.WaitGroup
	places := make(chan struct{}, 8)
	for id, p := range projects {
		if p.Scratch {
			continue
		}
		wg.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			image := findProjectImage(ctx, id, p.Dir)
			mu.Lock()
			defer mu.Unlock()
			images[id] = image
		})
	}
	wg.Wait()
	return images
}

// loadProvidersLocked takes what the checks of the providers found, and
// returns the runtimes whose account Start checks. The caller holds mu.
func (m *Manager) loadProvidersLocked(infos map[string]ProviderInfo) []string {
	m.infos = infos
	var accounts []string
	for name, info := range infos {
		if info.Available {
			m.modelsAt[name] = m.now()
			if info.Capabilities.Account {
				accounts = append(accounts, name)
			}
		}
		m.askAgainLocked(name)
	}
	return accounts
}

// loadedProjects are the saved projects, each with its image.
func loadedProjects(projects map[string]store.WebProject, images map[string]*projectImage) map[string]*Project {
	out := make(map[string]*Project, len(projects))
	for id, p := range projects {
		out[id] = &Project{ID: p.ID, Name: loadedName(p.Name, p.Dir), Dir: p.Dir, CreatedAt: p.CreatedAt, Badge: Badge(p.Badge), BranchLink: loadedBranchLink(p.BranchLink), OutputStyle: p.OutputStyle, Skills: p.Skills, directories: p.Directories, BranchPrefix: loadedBranchPrefix(p.BranchPrefix, ""), CheckCommand: loadedCommand(p.CheckCommand), SetupCommand: loadedCommand(p.SetupCommand), Scratch: p.Scratch}
		out[id].image = images[id]
		if p.Scratch {
			out[id].Unavailable = scratchUnavailable
		}
	}
	return out
}

// loadSettingsLocked takes the settings of cfg, and what is saved beside them:
// the notice about remote access, the branches uam made and the folders of
// worktrees. The caller holds mu.
func (m *Manager) loadSettingsLocked(cfg *store.Config) {
	m.settings = loadedSettings(cfg.WebSettings)
	m.remoteNotice = remoteNotice{cfg.WebSettings.RemoteNoticeAt, cfg.WebSettings.RemoteNoticeClosed}
	m.madeMu.Lock()
	m.made, m.remotes = cfg.WebBranches, cfg.WebRemoteBranches
	m.madeMu.Unlock()
	m.oldWorktreeRoots = slices.Clone(cfg.WebSettings.WorktreeRoots)
	if dir := cfg.WebSettings.WorktreesDir; dir != "" {
		m.oldWorktreeRoots = append(m.oldWorktreeRoots, dir)
	}
}

// cutWork is what the end of the last service cut in the Threads.
type cutWork struct {
	// interrupted are the Threads whose creators are still to hear of the end.
	interrupted []*webSession
	// resume are the turns that go on.
	resume []interruptedTurn
}

// loadedThread is a Thread and the saved record it was made from.
type loadedThread struct {
	*webSession
	rec store.SessionRecord
}

// loadedThreads makes the Threads of the saved records. It reads their folders:
// the caller does not hold mu.
func loadedThreads(records map[string]store.SessionRecord) []loadedThread {
	var out []loadedThread
	for _, rec := range records {
		if rec.Surface == store.SurfaceWeb && rec.ID != "" {
			out = append(out, loadedThread{sessionFromRecord(rec), rec})
		}
	}
	return out
}

// loadThreadsLocked lists threads and returns the work that was cut in them.
// The caller holds mu.
func (m *Manager) loadThreadsLocked(threads []loadedThread) cutWork {
	var cut cutWork
	for _, t := range threads {
		m.loadThreadLocked(t.webSession, t.rec, &cut)
	}
	return cut
}

// loadThreadLocked lists s, the Thread of rec, and adds to cut what the end of
// the last service cut in it. The caller holds mu.
func (m *Manager) loadThreadLocked(s *webSession, rec store.SessionRecord, cut *cutWork) {
	if rec.Web != nil {
		s.folder.place = m.loadedPlace(rec.Web.Place)
	}
	if s.shipping() && !m.settings.Ship {
		// The service ended before the switch had ended it.
		m.dropShipLocked(s)
		m.dirty[s.id] = struct{}{}
	}
	prior, work := m.savedWorkLocked(s, rec.Web)
	turn := busy(s.base)
	cutNow := turn || work != nil && !work.Stopped
	// The last service left it to this start to continue a cut turn, or to tell
	// of its end (savedEndOwed).
	left := s.stage == StageActive && s.base == StateInterrupted && s.family.turnRan
	if left || cutNow && (turn || len(work.Agents) != 0 || s.retry.pending != nil) {
		// Subagents still running had not ended the turn for the
		// creator (childEndLocked), nor had a wait for a retry.
		cut.interrupted = append(cut.interrupted, s)
	}
	if cutNow {
		if !turn {
			prior = resumeBackground
		}
		m.interruptLoadedLocked(s, turn, work)
	}
	// A question is asked again once: a startup after the re-ask leaves
	// it waiting for the owner.
	why := m.notResumedLocked(s, prior)
	if s.base == StateInterrupted && prior != StateInterrupted {
		m.logThread(s.id, "turn cut by the end of UAM", "state", prior, "resumes", why == "", "reason", why)
	}
	if why == "" {
		r := interruptedTurn{s: s, state: prior, seq: s.turn.seq, work: work, sent: s.sends.unconfirmed, queueOpen: pausedByStop(rec.Web)}
		cut.resume = append(cut.resume, r)
		s.resume.interrupted = &r
	}
	s.persisted = s.key()
	m.sessions[s.id] = s
	if s.folder.place != nil {
		m.holdPortsLocked(s.folder.place.PortBase)
	}
	if s.budget.limit.WrapUp {
		// The restart ended its wrap-up: it gets the handoff of uam's facts.
		m.finishWrapLocked(s, "", "uam restarted during the wrap-up")
	}
}

// savedWorkLocked returns what s did as the last service ended, by its record
// web: the state of its turn, and its background work, nil for none. The
// caller holds mu.
func (m *Manager) savedWorkLocked(s *webSession, web *store.WebState) (prior string, work *store.WebWork) {
	// An unclean exit leaves the running state on disk. A clean stop
	// stores it separately so an old interruption never becomes new work.
	prior = s.base
	if web != nil && web.ResumeTurn != "" {
		if s.base == StateInterrupted {
			prior = web.ResumeTurn
		}
		m.dirty[s.id] = struct{}{}
	}
	if web != nil && (web.RunningWork != nil || web.SentPrompt != nil) {
		work = loadedWork(web)
		if s.sends.unconfirmed != nil && work != nil {
			s.sends.unconfirmed.Work = work
		}
		m.dirty[s.id] = struct{}{}
	}
	return prior, work
}

// interruptLoadedLocked marks s interrupted: turn is set when a turn was cut,
// and work is the background work that stopped. The caller holds mu.
func (m *Manager) interruptLoadedLocked(s *webSession, turn bool, work *store.WebWork) {
	s.retry.pending = nil
	s.setBase(StateInterrupted, s.interruptedWhy(turn, work))
	s.updatedAt, s.unseenEnd = m.now(), true
	if turn {
		// What waited behind the turn waits for the owner now.
		m.pauseQueueLocked(s)
	}
	m.dirty[s.id] = struct{}{}
}

// pausedByStop reports whether only the stop paused the queue of the record
// web (interruptedTurn.queueOpen).
func pausedByStop(web *store.WebState) bool {
	return web != nil && !web.QueueOpenAt.IsZero() && web.QueueOpenAt.Equal(web.UpdatedAt)
}

// lineUpResumesLocked saves that the turns of resume are to go on, and returns
// those openLine starts: none with a limit of working Threads, where they wait
// in the line. The caller holds mu.
func (m *Manager) lineUpResumesLocked(resume []interruptedTurn) []interruptedTurn {
	for i := range resume {
		// Saved until the agent has its prompt: this start may end first.
		m.markResumeLocked(&resume[i])
	}
	if m.settings.ThreadLimit > 0 {
		// The continuations wait in the line with the rest.
		for i := range resume {
			m.queueResumeLocked(&resume[i])
		}
		return nil
	}
	return resume
}

// safeLoadedChildrenLocked is safeChildrenLocked for the loaded Threads. A
// stop between a creator's save and its started Task's can leave the
// Task marked as still having the creator's yolo: it follows the creator
// now, before anything runs. A record without the mark is left alone. The
// caller holds mu.
func (m *Manager) safeLoadedChildrenLocked() {
	for _, s := range m.sessions {
		if p := m.sessions[s.origin.spawnedBy]; s.modeChange.inherited && (p == nil || p.mode != store.ModeYolo) {
			s.mode, s.modeChange.inherited = store.ModeSafe, false
			m.dirty[s.id] = struct{}{}
		}
	}
}

// pickUpLoaded tells the creators of interrupted that a turn was cut, unless
// this start continues it, and has each of the loaded Threads go on with what
// waits in it: the check of a message, its creator's notes, and the save that
// openLine needs.
func (m *Manager) pickUpLoaded(interrupted, loaded []*webSession) {
	m.mu.Lock()
	defer m.mu.Unlock()
	// A clean stop already told of the turns that nothing continues. These are
	// the others: a turn that ran as the service died, and one that was to go on.
	// One that goes on now has not ended (turnEnded).
	for _, s := range interrupted {
		m.childEndLocked(s, SessionSummary{Stage: StageActive, State: StateWorking}, m.summaryLocked(s))
	}
	for _, s := range loaded {
		if s.sends.unconfirmed != nil {
			m.wg.Add(1)
			go m.checkSent(s, s.sends.unconfirmed)
		}
		m.wakeCreatorLocked(s)
		// Its answer may be lost with the restart, with nothing to wake it.
		m.childEndOwedLocked(s)
		if s.retry.pending != nil || s.shipping() || len(s.queue.prompts) != 0 && !s.queue.paused {
			// It goes on by itself: its save shows first that the disk takes
			// what it does next (openLine).
			m.dirty[s.id] = struct{}{}
		}
	}
}

// startLoops starts the Manager's loops: usage is set when a provider reports
// its quota, and cliNames are the providers whose CLI uam follows.
func (m *Manager) startLoops(usage bool, cliNames []string) {
	m.wg.Add(8)
	go m.supervise("gitlab loop", m.gitlabLoop)
	go m.supervise("github loop", m.githubLoop)
	go m.supervise("persist loop", m.persistLoop)
	go m.supervise("sweep loop", m.sweepLoop)
	go m.supervise("routine loop", m.features.routines.Run)
	go m.supervise("alert loop", m.features.alerts.Run)
	go m.supervise("disk loop", m.diskLoop)
	if usage {
		m.wg.Add(1)
		go m.supervise("usage loop", m.usageLoop)
	}
	if len(cliNames) > 0 {
		m.wg.Add(1)
		go m.supervise("cli loop", func() { m.cliLoop(cliNames) })
	}
	if m.binary != nil {
		m.wg.Add(1)
		go m.supervise("binary loop", m.binaryLoop)
	}
	go m.supervise("image loop", m.imageLoop)
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		defer log.Recover("check the database")
		m.checkDatabase()
	}()
}

// checkDatabase tells of damaged pages, as the ones that hold the records of
// uploads: without it, what they had is only missing. Health shows the error.
func (m *Manager) checkDatabase() {
	found, err := m.store.Records().Damage(m.ctx)
	switch {
	case found != "":
		log.Error("the database with the saved data is damaged", "path", m.store.Path(), "found", found)
	case err != nil && m.ctx.Err() == nil:
		log.Warn("could not check the database", "error", err)
	}
}

// startSaveRetry is how long uam waits before it tries the save of a start
// again. A variable so tests can shorten it.
var startSaveRetry = 10 * time.Second

// openLineOnceSaved is openLine once the start can be saved, such as when the
// disk has space again: no turn may start that a restart would start again.
func (m *Manager) openLineOnceSaved(resume []interruptedTurn) {
	defer m.wg.Done()
	defer log.Recover("save the start", &m.mu)
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-time.After(startSaveRetry):
		}
		if m.flush() == nil {
			m.openLine(resume)
			return
		}
	}
}

// openLine lets uam start turns by itself: it continues resume and the failed
// turns that wait for a retry, and what waits in a queue, or to start, may
// start. Until then no queue drains, and no Ship or loop acts (lineOpen).
func (m *Manager) openLine(resume []interruptedTurn) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return // what waits is saved, for the next start
	}
	m.lineOpen, m.lineUsed = true, true
	if len(resume) != 0 {
		m.wg.Add(1)
		go m.resumeInterrupted(resume)
	}
	for _, s := range m.sessions {
		m.restoreRetryLocked(s)
		if !s.queue.paused {
			m.kickDrainLocked(s)
		}
		if !s.ship.watch.stopped {
			m.askShipLocked(s)
		}
	}
	m.startWaitingLocked()
}
