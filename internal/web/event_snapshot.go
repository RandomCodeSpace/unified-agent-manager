package web

import (
	"maps"
	"math"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func snapshotValue[T any](value *T) *T {
	if value == nil {
		return nil
	}
	copy := *value
	return &copy
}

func snapshotSettings(settings Settings) Settings {
	settings.TokenPrices = maps.Clone(settings.TokenPrices)
	for provider, prices := range settings.TokenPrices {
		prices = maps.Clone(prices)
		for model, price := range prices {
			price.Input = snapshotValue(price.Input)
			price.Output = snapshotValue(price.Output)
			price.CacheRead = snapshotValue(price.CacheRead)
			price.CacheWrite = snapshotValue(price.CacheWrite)
			prices[model] = price
		}
		settings.TokenPrices[provider] = prices
	}
	settings.HiddenModels = maps.Clone(settings.HiddenModels)
	for provider, models := range settings.HiddenModels {
		settings.HiddenModels[provider] = slices.Clone(models)
	}
	settings.TitleModel = maps.Clone(settings.TitleModel)
	settings.CustomModels = slices.Clone(settings.CustomModels)
	for i := range settings.CustomModels {
		settings.CustomModels[i].Efforts = slices.Clone(settings.CustomModels[i].Efforts)
	}
	settings.GitLabHosts = slices.Clone(settings.GitLabHosts)
	settings.UtilityDailyLimit = snapshotValue(settings.UtilityDailyLimit)
	settings.SuggestReplies = snapshotValue(settings.SuggestReplies)
	settings.SuggestSettle = snapshotValue(settings.SuggestSettle)
	settings.CompactionThreshold = snapshotValue(settings.CompactionThreshold)
	settings.SettleCheckMinutes = snapshotValue(settings.SettleCheckMinutes)
	settings.BrowserPort = snapshotValue(settings.BrowserPort)
	settings.ThreadMessages = snapshotValue(settings.ThreadMessages)
	settings.FailureRetry = snapshotValue(settings.FailureRetry)
	return settings
}

// snapshotSummary is summary sharing no memory with the manager, which the
// summary encoding cache (summaryJSON) relies on as much as encoding outside
// the lock does.
func snapshotSummary(summary SessionSummary) SessionSummary {
	if summary.Skills != nil {
		skills := slices.Clone(*summary.Skills)
		summary.Skills = &skills
	}
	if models := summary.Capabilities.DecisionModels; models != nil {
		clone := slices.Clone(*models)
		summary.Capabilities.DecisionModels = &clone
	}
	summary.Context = snapshotValue(summary.Context)
	summary.Usage = snapshotValue(summary.Usage)
	if summary.ModelsUsed != nil {
		models := slices.Clone(*summary.ModelsUsed)
		summary.ModelsUsed = &models
	}
	summary.Budget = snapshotValue(summary.Budget)
	if summary.Budget != nil {
		summary.Budget.Left = snapshotValue(summary.Budget.Left)
		summary.Budget.QuotaUsed = snapshotValue(summary.Budget.QuotaUsed)
	}
	summary.Handoff = snapshotValue(summary.Handoff)
	summary.Sandbox = snapshotValue(summary.Sandbox)
	summary.Ask = snapshotValue(summary.Ask)
	if summary.Ask != nil {
		summary.Ask.Options, summary.Ask.Choices = slices.Clone(summary.Ask.Options), slices.Clone(summary.Ask.Choices)
	}
	summary.Diff = snapshotValue(summary.Diff)
	summary.Retry = snapshotValue(summary.Retry)
	summary.GitPending = snapshotValue(summary.GitPending)
	summary.Execution = snapshotValue(summary.Execution)
	if summary.Execution != nil {
		summary.Execution.Objective = snapshotValue(summary.Execution.Objective)
		if objective := summary.Execution.Objective; objective != nil {
			objective.CreditsUsed = snapshotValue(objective.CreditsUsed)
			objective.CreditLimit = snapshotValue(objective.CreditLimit)
		}
	}
	return summary
}

// sameSummary reports whether a and b encode alike, without reflection:
// each struct compares with == once its pointers are set aside and what they
// point to compared, floats by their bits, as 0 and -0 encode apart.
// TestSameSummaryComparesEveryField fails on a pointer left out here.
func sameSummary(a, b *SessionSummary) bool {
	if !samePtrFunc(a.Skills, b.Skills, func(x, y *[]string) bool { return sameSlice(*x, *y) }) ||
		!samePtr(a.Context, b.Context) || !samePtrFunc(a.Usage, b.Usage, func(x, y *agentapi.Usage) bool { return sameFloat(x.AIUnits, y.AIUnits) && *x == *y }) ||
		!samePtrFunc(a.ModelsUsed, b.ModelsUsed, func(x, y *[]agentapi.ModelUsage) bool { return sameModels(*x, *y) }) ||
		!samePtrFunc(a.Budget, b.Budget, sameBudget) || !samePtr(a.Handoff, b.Handoff) || !samePtr(a.Sandbox, b.Sandbox) ||
		!samePtrFunc(a.Ask, b.Ask, (*Ask).same) || !samePtr(a.Diff, b.Diff) || !samePtr(a.Retry, b.Retry) || !samePtr(a.GitPending, b.GitPending) || !samePtrFunc(a.Execution, b.Execution, sameExecution) ||
		!samePtrFunc(a.Capabilities.DecisionModels, b.Capabilities.DecisionModels, func(x, y *[]agentapi.DecisionModelChoice) bool { return sameSlice(*x, *y) }) {
		return false
	}
	x, y := *a, *b
	x.Skills, x.Context, x.Usage, x.ModelsUsed, x.Budget, x.Handoff, x.Sandbox, x.Ask, x.Diff, x.GitPending, x.Execution, x.Retry = nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil
	y.Skills, y.Context, y.Usage, y.ModelsUsed, y.Budget, y.Handoff, y.Sandbox, y.Ask, y.Diff, y.GitPending, y.Execution, y.Retry = nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil
	x.Capabilities.DecisionModels, y.Capabilities.DecisionModels = nil, nil
	return x == y
}

func sameBudget(a, b *BudgetView) bool {
	if !sameFloat(a.Credits, b.Credits) || !sameFloat(a.Spent, b.Spent) || !sameFloat(a.QuotaPercent, b.QuotaPercent) ||
		!samePtrFunc(a.Left, b.Left, sameFloatPtr) || !samePtrFunc(a.QuotaUsed, b.QuotaUsed, sameFloatPtr) {
		return false
	}
	x, y := *a, *b
	x.Left, x.QuotaUsed, y.Left, y.QuotaUsed = nil, nil, nil, nil
	return x == y
}

func sameExecution(a, b *agentapi.ExecutionState) bool {
	if !samePtrFunc(a.Objective, b.Objective, func(x, y *agentapi.AutopilotObjective) bool {
		if !samePtrFunc(x.CreditsUsed, y.CreditsUsed, sameFloatPtr) || !samePtrFunc(x.CreditLimit, y.CreditLimit, sameFloatPtr) {
			return false
		}
		u, v := *x, *y
		u.CreditsUsed, u.CreditLimit, v.CreditsUsed, v.CreditLimit = nil, nil, nil, nil
		return u == v
	}) {
		return false
	}
	x, y := *a, *b
	x.Objective, y.Objective = nil, nil
	return x == y
}

func sameFloat(a, b float64) bool { return math.Float64bits(a) == math.Float64bits(b) }

func sameFloatPtr(a, b *float64) bool { return sameFloat(*a, *b) }

func snapshotPlan(plan *agentapi.PlanReview) *agentapi.PlanReview {
	plan = snapshotValue(plan)
	if plan != nil {
		plan.Actions = slices.Clone(plan.Actions)
	}
	return plan
}

func snapshotBody(item agentapi.Item) agentapi.Item {
	item = cloneBody(item)
	item.Plan = snapshotPlan(item.Plan)
	if tool := item.Tool; tool != nil {
		tool.ExitCode = snapshotValue(tool.ExitCode)
		tool.Declaration = snapshotValue(tool.Declaration)
		tool.Tail = slices.Clone(tool.Tail)
	}
	return item
}

func snapshotSubagent(agent agentapi.Subagent) agentapi.Subagent {
	agent.Runs = slices.Clone(agent.Runs)
	agent.Retry = snapshotValue(agent.Retry)
	return agent
}

// detailLocked already owns the outer lists; own their nested values too.
func snapshotDetail(detail SessionDetail) SessionDetail {
	detail.SessionSummary = snapshotSummary(detail.SessionSummary)
	for i := range detail.Items {
		detail.Items[i] = snapshotBody(detail.Items[i])
	}
	for i := range detail.Interactions {
		interaction := &detail.Interactions[i]
		cloneInteraction(interaction)
		interaction.Plan = snapshotPlan(interaction.Plan)
	}
	for i := range detail.Subagents {
		detail.Subagents[i] = snapshotSubagent(detail.Subagents[i])
	}
	for i := range detail.Queue {
		detail.Queue[i].Files = slices.Clone(detail.Queue[i].Files)
		detail.Queue[i].Attachments = slices.Clone(detail.Queue[i].Attachments)
	}
	detail.LastSubmission = snapshotValue(detail.LastSubmission)
	if last := detail.LastSubmission; last != nil {
		last.CommandResult = snapshotValue(last.CommandResult)
		if last.CommandResult != nil {
			last.CommandResult.Options = slices.Clone(last.CommandResult.Options)
		}
	}
	detail.HistoryBefore = snapshotValue(detail.HistoryBefore)
	detail.Schedules = snapshotValue(detail.Schedules)
	if schedules := detail.Schedules; schedules != nil {
		schedules.Entries = slices.Clone(schedules.Entries)
	}
	detail.TurnActivity = snapshotValue(detail.TurnActivity)
	if activity := detail.TurnActivity; activity != nil {
		activity.Retry = snapshotValue(activity.Retry)
		// Fusion stays shared: each activity brings a new route and none is changed.
		activity.Todos.Todos = slices.Clone(activity.Todos.Todos)
	}
	return detail
}

func snapshotCompactDetail(detail compactSessionDetail) compactSessionDetail {
	// These embedded lists are shadowed in compact JSON; retain only its rows.
	detail.SessionDetail.Items, detail.SessionDetail.Subagents = nil, nil
	detail.SessionDetail = snapshotDetail(detail.SessionDetail)
	detail.Items = slices.Clone(detail.Items)
	for i := range detail.Items {
		item := &detail.Items[i]
		item.Item = snapshotBody(item.Item)
		item.Compact = snapshotValue(item.Compact)
		item.Tool = snapshotValue(item.Tool)
		if tool := item.Tool; tool != nil {
			tool.ExitCode = snapshotValue(tool.ExitCode)
			tool.Declaration = snapshotValue(tool.Declaration)
			tool.Tail = slices.Clone(tool.Tail)
			tool.FilePaths = slices.Clone(tool.FilePaths)
			tool.FileEdits = slices.Clone(tool.FileEdits)
		}
	}
	detail.Subagents = slices.Clone(detail.Subagents)
	for i := range detail.Subagents {
		detail.Subagents[i].Subagent = snapshotSubagent(detail.Subagents[i].Subagent)
	}
	return detail
}
