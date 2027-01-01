package web

import "net/http"

// routes registers each route with its handler. A route is written in full, so
// a search for its path finds the line; the handler is next to the functions
// that it calls.
func (s *Server) routes() {
	mux := http.NewServeMux()
	s.signInRoutes(mux)
	s.projectRoutes(mux)
	s.settingsRoutes(mux)
	s.providerRoutes(mux)
	s.serviceRoutes(mux)
	s.noticeRoutes(mux)
	s.worktreeRoutes(mux)
	s.threadRoutes(mux)
	s.promptRoutes(mux)
	s.stageRoutes(mux)
	s.fileRoutes(mux)
	s.changeRoutes(mux)
	s.eventRoutes(mux)

	// These register their routes next to their handlers.
	s.m.features.routes(mux)
	s.registerGitLabRoutes(mux)
	s.artifactRoutes(mux)
	s.assistRoutes(mux)
	s.directoryRoutes(mux)
	s.sessionGrantRoutes(mux)
	s.mcpRoutes(mux)

	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	mux.HandleFunc("/", s.handleStatic)
	s.mux = mux
}

// signInRoutes: sign-in, and the service's own version.
func (s *Server) signInRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/auth", s.handleAuth)
	mux.HandleFunc("POST /api/login", s.handleLogin)
	mux.HandleFunc("POST /api/logout", s.handleLogout)
	mux.HandleFunc("POST /api/logout/others", s.handleSignOutOthers)
	mux.HandleFunc("POST /api/access-token", s.handleNewAccessToken)
	mux.HandleFunc("GET /api/meta", s.handleMeta)
}

// projectRoutes: projects, and what a new Thread of one can choose.
func (s *Server) projectRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/projects", s.handleProjects)
	mux.HandleFunc("POST /api/projects", s.handleAddProject)
	mux.HandleFunc("PATCH /api/projects/{id}", s.handleUpdateProject)
	mux.HandleFunc("DELETE /api/projects/{id}", s.handleRemoveProject)
	mux.HandleFunc("POST /api/projects/{id}/icon", s.handleProjectIcon)
	mux.HandleFunc("GET /api/projects/{id}/icon", s.handleProjectImage)
	mux.HandleFunc("POST /api/projects/{id}/branch-link/detect", s.handleDetectBranchLink)
	mux.HandleFunc("GET /api/check-commands", s.handleCheckCommands)
	mux.HandleFunc("GET /api/fs/dirs", s.handleListDirs)
	mux.HandleFunc("POST /api/fs/dirs", s.handleMakeDir)
	mux.HandleFunc("GET /api/projects/{id}/files", s.handleProjectFiles)
	mux.HandleFunc("GET /api/projects/{id}/branches", s.handleProjectBranches)
	mux.HandleFunc("GET /api/projects/{id}/previous", s.handlePrevious)
	mux.HandleFunc("GET /api/projects/{id}/agents", s.handleTaskAgents)
	mux.HandleFunc("GET /api/projects/{id}/skills", s.handleSkillOptions)
	mux.HandleFunc("POST /api/projects/{id}/previous/{conversation_id}/import", s.handleImport)
	mux.HandleFunc("GET /api/projects/{id}/issues", s.handleOpenIssues)
	mux.HandleFunc("GET /api/projects/{id}/issues/find", s.handleFindIssue)
	mux.HandleFunc("GET /api/spec-kit", s.handleSpecKit)
	mux.HandleFunc("POST /api/projects/{id}/issues/{number}", s.handleReadIssue)
}

// settingsRoutes: settings, own models and what the models used.
func (s *Server) settingsRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/settings", s.handleSettings)
	mux.HandleFunc("GET /api/glab", s.handleGlabStatus)
	mux.HandleFunc("PATCH /api/settings", s.handleUpdateSettings)
	mux.HandleFunc("POST /api/settings/custom-models/discover", s.handleDiscoverModels)
	mux.HandleFunc("POST /api/settings/custom-models/test-decision", s.handleTestDecisionModel)
	mux.HandleFunc("GET /api/usage", s.handleUsage)
	mux.HandleFunc("GET /api/usage/tokens", s.handleTokenUsage)
	mux.HandleFunc("GET /api/usage/prices", s.handleTokenPrices)
	mux.HandleFunc("GET /api/utility", s.handleUtility)
	mux.HandleFunc("GET /api/session-stats", s.handleSessionStats)
}

// providerRoutes: a provider's account and its CLI.
func (s *Server) providerRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/providers/{provider}/account", s.handleAccount)
	mux.HandleFunc("POST /api/providers/{provider}/account/sign-in", s.handleSignIn)
	mux.HandleFunc("POST /api/providers/{provider}/account/device", s.handleStartDeviceSignIn)
	mux.HandleFunc("GET /api/providers/{provider}/account/device", s.handleDeviceSignIn)
	mux.HandleFunc("DELETE /api/providers/{provider}/account/device", s.handleCancelDeviceSignIn)
	mux.HandleFunc("DELETE /api/providers/{provider}/account/link", s.handleUnlinkAccount)
	mux.HandleFunc("POST /api/providers/{provider}/account/sign-out", s.handleSignOut)
	mux.HandleFunc("GET /api/providers/{provider}/cli", s.handleProviderCLI)
	mux.HandleFunc("POST /api/providers/{provider}/cli/update", s.handleUpdateProviderCLI)
	mux.HandleFunc("POST /api/providers/{provider}/cli/restart", s.handleRestartProviderCLI)
}

// serviceRoutes: health, restart and backups of the service.
func (s *Server) serviceRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/health/report", s.handleHealthReport)
	mux.HandleFunc("GET /api/service", s.handleService)
	mux.HandleFunc("POST /api/service/restart", s.handleRestartService)
	mux.HandleFunc("DELETE /api/service/restart", s.handleCancelRestartService)
	mux.HandleFunc("GET /api/backups", s.handleBackups)
	mux.HandleFunc("POST /api/backups", s.handleStartBackup)
	mux.HandleFunc("DELETE /api/backups/running", s.handleCancelBackup)
	mux.HandleFunc("POST "+backupUploadPath, s.limitUploads(make(chan struct{}, 1), errBackupUpload, s.handleUploadBackup))
	mux.HandleFunc("GET /api/backups/{id}/download", s.handleDownloadBackup)
	mux.HandleFunc("DELETE /api/backups/{id}", s.handleDeleteBackup)
	mux.HandleFunc("POST /api/backups/{id}/preview", s.handlePreviewBackup)
	mux.HandleFunc("POST /api/backups/{id}/restore", s.handleRestoreBackup)
}

// noticeRoutes: notifications, and what the owner has seen.
func (s *Server) noticeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/push", s.handlePushKey)
	mux.HandleFunc("POST /api/push/subscribe", s.handlePushSubscribe)
	mux.HandleFunc("POST /api/push/unsubscribe", s.handlePushUnsubscribe)
	mux.HandleFunc("POST /api/viewing", s.handleViewing)
	mux.HandleFunc("POST /api/read", s.handleRead)
}

// worktreeRoutes: worktrees and their branches, of all Projects.
func (s *Server) worktreeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/worktrees", s.handleWorktrees)
	mux.HandleFunc("POST /api/worktrees/remove", s.handleRemoveWorktree)
	mux.HandleFunc("POST /api/worktrees/clean", s.handleCleanMerged)
	mux.HandleFunc("POST /api/worktrees/remote-notice", s.handleRemoteNotice)
	mux.HandleFunc("POST /api/worktrees/branch/remove", s.handleRemoveBranch)
}

// threadRoutes: a Thread, its conversation and what its turns did.
func (s *Server) threadRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions", s.handleList)
	mux.HandleFunc("POST /api/sessions", s.handleCreate)
	mux.HandleFunc("GET /api/sessions/{id}", s.handleDetail)
	mux.HandleFunc("GET /api/sessions/{id}/history", s.handleHistoryPage)
	mux.HandleFunc("PATCH /api/sessions/{id}", s.handlePatch)
	mux.HandleFunc("DELETE /api/sessions/{id}", s.handleDelete)
	mux.HandleFunc("GET /api/sessions/{id}/subagents", s.handleSubagents)
	mux.HandleFunc("GET /api/sessions/{id}/fusion", s.handleFusion)
	mux.HandleFunc("GET /api/sessions/{id}/subagents/{agent_id}", s.handleSubagent)
	mux.HandleFunc("POST /api/sessions/{id}/subagents/{agent_id}/cancel", s.handleCancelSubagent)
	mux.HandleFunc("POST /api/sessions/{id}/background-tasks/{task_id}/cancel", s.handleCancelBackgroundTask)
	mux.HandleFunc("GET /api/sessions/{id}/background-tasks/{task_id}/output", s.handleBackgroundOutput)
	mux.HandleFunc("GET /api/sessions/{id}/context", s.handleContextBreakdown)
	mux.HandleFunc("GET /api/sessions/{id}/context/heaviest", s.handleContextHeaviest)
	mux.HandleFunc("GET /api/sessions/{id}/budget/prediction", s.handleBudgetPrediction)
	mux.HandleFunc("GET /api/sessions/{id}/spec", s.handleSpecFeature)
	mux.HandleFunc("GET /api/sessions/{id}/evidence", s.handleTurnEvidence)
	mux.HandleFunc("GET /api/sessions/{id}/references", s.handleReferences)
	mux.HandleFunc("GET /api/sessions/{id}/usage-metrics", s.handleTaskUsageMetrics)
	mux.HandleFunc("GET /api/sessions/{id}/time-split", s.handleTaskTimeSplit)
	mux.HandleFunc("GET /api/sessions/{id}/receipts", s.handleReceipts)
	mux.HandleFunc("GET /api/sessions/{id}/turns/{timing_id}/todos", s.handleTurnTodos)
	mux.HandleFunc("GET /api/sessions/{id}/todos/history", s.handleTodoHistory)
	mux.HandleFunc("GET /api/sessions/{id}/items/{item_id}", s.handleItemBody)
	mux.HandleFunc("GET /api/sessions/{id}/items/{item_id}/diff", s.handleItemDiff)
	mux.HandleFunc("GET /api/sessions/{id}/subagents/{agent_id}/history", s.handleHistoryPage)
}

// promptRoutes: what the owner sends to a Thread: prompts, commands, answers, attachments.
func (s *Server) promptRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/sessions/{id}/prompt", s.handlePrompt)
	mux.HandleFunc("POST /api/sessions/{id}/command", s.handleCommand)
	mux.HandleFunc("GET /api/sessions/{id}/commands", s.handleCommands)
	mux.HandleFunc("POST /api/sessions/{id}/attachments", s.limitUploads(make(chan struct{}, maxUploads), errTooManyUploads, s.handleUpload))
	mux.HandleFunc("GET /api/sessions/{id}/attachments/{attachment_id}", s.handleAttachment)
	mux.HandleFunc("POST /api/sessions/{id}/queue/resume", s.handleQueueResume)
	mux.HandleFunc("POST /api/sessions/{id}/queue/clear", s.handleQueueClear)
	mux.HandleFunc("DELETE /api/sessions/{id}/queue/{request_id}", s.handleQueueCancel)
	mux.HandleFunc("PUT /api/sessions/{id}/queue/{request_id}", s.handleQueueEdit)
	mux.HandleFunc("POST /api/sessions/{id}/queue/{request_id}/steer", s.handleQueueSteer)
	mux.HandleFunc("POST /api/sessions/{id}/interactions/{iid}", s.handleAnswer)
	mux.HandleFunc("GET /api/sessions/{id}/plan-reviews/{rid}", s.handlePlanReview)
	mux.HandleFunc("GET /api/sessions/{id}/plan", s.handlePlanDraft)
	mux.HandleFunc("POST /api/sessions/{id}/aside", s.handleAside)
	mux.HandleFunc("GET /api/sessions/{id}/asides", s.handleAsides)
}

// stageRoutes: what the owner does with a whole Thread: stop, settle, archive, ship.
func (s *Server) stageRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/settle-check", s.handleSettleCheck)
	mux.HandleFunc("POST /api/sessions/{id}/cancel", s.handleCancel)
	mux.HandleFunc("POST /api/sessions/{id}/close", s.handleClose)
	mux.HandleFunc("POST /api/sessions/{id}/settle", s.handlePutAway((*Manager).Settle))
	mux.HandleFunc("POST /api/sessions/{id}/reopen", s.handleStage((*Manager).Reopen))
	mux.HandleFunc("POST /api/sessions/{id}/title", s.handleStage((*Manager).RegenerateTitle))
	mux.HandleFunc("POST /api/sessions/{id}/settle-check", s.handleStage((*Manager).CheckThreadSettle))
	mux.HandleFunc("POST /api/thread-groups", s.handleEditGroup)
	mux.HandleFunc("DELETE /api/thread-groups/{id}", s.handleDropGroup)
	mux.HandleFunc("GET /api/last-replies", s.handleLastReplies)
	mux.HandleFunc("GET /api/saved-secrets", s.handleSavedSecrets)
	mux.HandleFunc("DELETE /api/saved-secrets/{id}", s.handleForgetSecret)
	mux.HandleFunc("POST /api/sessions/{id}/pin", s.handleStage((*Manager).Pin))
	mux.HandleFunc("POST /api/sessions/{id}/unpin", s.handleStage((*Manager).Unpin))
	mux.HandleFunc("POST /api/sessions/{id}/ship", s.handleShip)
	mux.HandleFunc("POST /api/sessions/{id}/ship/stop", s.handleStage((*Manager).StopShip))
	mux.HandleFunc("POST /api/sessions/{id}/settle-suggestions/on", s.handleStage(func(m *Manager, id string) (SessionSummary, error) { return m.SuggestSettle(id, true) }))
	mux.HandleFunc("POST /api/sessions/{id}/settle-suggestions/off", s.handleStage(func(m *Manager, id string) (SessionSummary, error) { return m.SuggestSettle(id, false) }))
	mux.HandleFunc("POST /api/sessions/{id}/archive", s.handlePutAway((*Manager).Archive))
	mux.HandleFunc("GET /api/sessions/{id}/archive", s.handleArchiveCheck)
	mux.HandleFunc("POST /api/sessions/{id}/unarchive", s.handleStage((*Manager).Unarchive))
}

// fileRoutes: the files of a Thread's folder and links to them.
func (s *Server) fileRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions/{id}/files", s.handleFileList((*Manager).Files))
	mux.HandleFunc("POST /api/sessions/{id}/files/resolve", s.handleResolveFiles)
	mux.HandleFunc("GET /api/sessions/{id}/files/tree", s.handleTree)
	mux.HandleFunc("GET /api/sessions/{id}/files/raw", s.handleRawImage)
	mux.HandleFunc("GET /api/sessions/{id}/files/view/{path...}", s.handleViewFile)
	mux.HandleFunc(fileKeyRoute, s.handleViewFile)
	mux.HandleFunc("POST /api/sessions/{id}/file-grants", s.handleCreateGrant)
	mux.HandleFunc("DELETE /api/sessions/{id}/file-grants/{grant_id}", s.handleDeleteGrant)
	mux.HandleFunc(grantKeyRoute, s.handleGrantFile)
}

// changeRoutes: what a Thread changed, and its repository.
func (s *Server) changeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions/{id}/changes", s.handleChanges)
	mux.HandleFunc("GET /api/sessions/{id}/uncommitted", s.handleUncommitted)
	mux.HandleFunc("GET /api/sessions/{id}/turns/{timing_id}/changes", s.handleTurnChanges)
	mux.HandleFunc("GET /api/sessions/{id}/changes/file", s.handleFileChange)
	mux.HandleFunc("POST /api/sessions/{id}/changes/revert", s.handleRevertChange)
	mux.HandleFunc("POST /api/sessions/{id}/changes/undo", s.handleUndoRevert)
	mux.HandleFunc("POST /api/sessions/{id}/git/init", s.handleGitInit)
	mux.HandleFunc("POST /api/sessions/{id}/git/branch", s.handleSwitchBranch)
}

// eventRoutes: live updates.
func (s *Server) eventRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/events", s.handleEvents)
	mux.HandleFunc("GET /api/events/detail", s.handleDetailEvents)
	mux.HandleFunc("POST /api/events/watch", s.handleWatch)
	mux.HandleFunc("GET "+eventSocketPath, s.handleEventSocket)
}
