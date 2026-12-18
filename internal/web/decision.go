package web

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

const decisionTimeout = assistTimeout

// maxDecisionOptions is the most options the decision model takes in one
// question.
const maxDecisionOptions = 10

var (
	decisionPurposeID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,47}$`)
	decisionOptionID  = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)
	// ErrInvalidDecision means the model returned an unusable answer. It is
	// distinct from a valid abstention and from a provider or context error.
	ErrInvalidDecision = errors.New("invalid decision answer")
)

var errDecisionUnavailable = &Error{Status: http.StatusConflict, Code: codeUtilityUnavailable,
	Message: "no available provider has a decision model"}

// DecisionRequest asks a provider's decision model to choose among options.
// Purpose is a stable caller-owned name, never a task ID or user input; each
// decision-<purpose> has its own invalid-answer pause. Instructions are trusted
// application instructions. Input is bounded, untrusted evidence, not a prompt.
type DecisionRequest struct {
	Purpose      string
	Instructions string
	Input        string
	Options      []DecisionOption
	// TaskID, when set, is the Thread the decision is for, named in its
	// Utility log entry.
	TaskID string
}

type DecisionOption = agentapi.DecisionOption

// DecisionResult is advisory. On success exactly one of Choice or Abstained is
// set. Callers must recheck current state before using it; a valid choice is not
// proof that the model interpreted the evidence correctly.
type DecisionResult struct {
	Choice    string
	Abstained bool
}

func validateDecisionRequest(req DecisionRequest) error {
	textOK := decisionTextOK
	if !decisionPurposeID.MatchString(req.Purpose) {
		return newError(http.StatusBadRequest, "decision purpose must be 1 to 48 lowercase letters, digits or hyphens, starting with a letter")
	}
	if !textOK(req.Instructions, 4096) || !textOK(req.Input, 16384) {
		return newError(http.StatusBadRequest, "decision requires nonempty UTF-8 instructions (up to 4096 bytes) and evidence (up to 16384 bytes)")
	}
	return validateDecisionOptions(req.Options)
}

func decisionTextOK(s string, max int) bool {
	return strings.TrimSpace(s) != "" && len(s) <= max && utf8.ValidString(s)
}

func validateDecisionOptions(options []DecisionOption) error {
	if len(options) < 2 || len(options) > maxDecisionOptions {
		return newError(http.StatusBadRequest, "decision requires 2 to 10 options")
	}
	seen := make(map[string]bool, len(options))
	for _, option := range options {
		if !decisionOptionID.MatchString(option.ID) || seen[option.ID] || !decisionTextOK(option.Description, 512) {
			return newError(http.StatusBadRequest, "decision options require unique 1 to 64 character IDs (letters, digits, underscores or hyphens, starting with a letter or digit) and UTF-8 descriptions of 1 to 512 bytes")
		}
		seen[option.ID] = true
	}
	return nil
}

// checkDecision accepts only an abstention or the ID of an allowed option.
func checkDecision(answer agentapi.DecisionAnswer, options []DecisionOption) (DecisionResult, error) {
	if answer.Abstained {
		if answer.Choice != "" {
			return DecisionResult{}, ErrInvalidDecision
		}
		return DecisionResult{Abstained: true}, nil
	}
	for _, option := range options {
		if answer.Choice == option.ID {
			return DecisionResult{Choice: answer.Choice}, nil
		}
	}
	return DecisionResult{}, ErrInvalidDecision
}

func customChat(role string) bool { return role == "" || role == "chat-decision" }

func customDecisionModel(list []CustomModel, selection string) (CustomModel, bool) {
	for _, c := range list {
		if (c.Role == "decision" || c.Role == "chat-decision") && selection == "custom:"+c.Name+"/"+c.ModelID {
			return c, true
		}
	}
	return CustomModel{}, false
}

func (m *Manager) validDecisionModelLocked(selection string, list []CustomModel) bool {
	if selection == "" {
		return true
	}
	if strings.HasPrefix(selection, "custom:") {
		_, ok := customDecisionModel(list, selection)
		return ok
	}
	provider, id, _ := strings.Cut(selection, "/")
	models := m.infos[provider].Capabilities.DecisionModels
	return models != nil && slices.ContainsFunc(*models, func(c agentapi.DecisionModelChoice) bool { return c.ID == id })
}

// startDecisionLocked pins explicit choices to their provider. Never forward
// evidence to a different endpoint when the selected one is unavailable.
// The caller holds mu and calls titles.Done after a successful claim.
func startDecisionLocked[R any](m *Manager, override string) (R, string, string, error) {
	var none R
	if m.closed {
		return none, "", "", errShuttingDown
	}
	selection := m.settings.DecisionModel
	if override != "" {
		selection = ""
	}
	if c, ok := customDecisionModel(m.settings.CustomModels, selection); ok {
		runner := any(customDecision{m, c}).(R)
		m.titles.Add(1)
		return runner, c.Name, c.ModelID, nil
	}
	owner, model, _ := strings.Cut(selection, "/")
	if override != "" {
		model = override
	}
	for _, name := range m.order {
		if owner != "" && name != owner {
			continue
		}
		if runner, ok := m.providers[name].(R); ok && m.infos[name].Available {
			m.titles.Add(1)
			return runner, name, model, nil
		}
	}
	return none, "", "", errDecisionUnavailable
}

// decisionAvailableLocked reports whether Decide would find a decision
// model now, as startDecisionLocked picks one. The caller holds mu.
func (m *Manager) decisionAvailableLocked() bool {
	if _, ok := customDecisionModel(m.settings.CustomModels, m.settings.DecisionModel); ok {
		return true
	}
	owner, _, _ := strings.Cut(m.settings.DecisionModel, "/")
	for _, name := range m.order {
		if _, ok := m.providers[name].(agentapi.DecisionRunner); ok && m.infos[name].Available && (owner == "" || name == owner) {
			return true
		}
	}
	return false
}

// Decide makes one call to a provider's decision model, with no retry and no
// fallback to a Utility model: without a decision model it fails. It shares
// Utility slots, the daily limit and logging, and bounds queueing plus
// inference to assistTimeout (or the caller's deadline).
// Provider cleanup may extend beyond that deadline. Empty evidence is an input
// error: callers that know there is no evidence should abstain locally.
// Errors remain unwrap-compatible, including ErrInvalidDecision and ctx.Err().
func (m *Manager) Decide(ctx context.Context, input DecisionRequest) (DecisionResult, error) {
	if err := validateDecisionRequest(input); err != nil {
		return DecisionResult{}, err
	}
	if err := ctx.Err(); err != nil {
		return DecisionResult{}, err
	}
	m.mu.Lock()
	runner, provider, model, err := startDecisionLocked[agentapi.DecisionRunner](m, "")
	call := UtilityCall{Provider: provider, Purpose: "decision-" + input.Purpose}
	if s := m.sessions[input.TaskID]; s != nil {
		call.TaskID, call.ProjectID = s.id, s.projectID
	}
	m.mu.Unlock()
	if err != nil {
		return DecisionResult{}, err
	}
	defer m.titles.Done()
	ctx, stop := m.bound(ctx)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, decisionTimeout)
	defer cancel()
	select {
	case m.titleSlots <- struct{}{}:
		defer func() { <-m.titleSlots }()
	case <-ctx.Done():
		return DecisionResult{}, ctx.Err()
	}
	// A cancellation while waiting for a slot spends no budget.
	if err := ctx.Err(); err != nil {
		return DecisionResult{}, err
	}
	var result DecisionResult
	var answer agentapi.DecisionAnswer
	_, err = m.runUtilityChecked(ctx, call, input.Instructions+input.Input,
		func(ctx context.Context, usage func(agentapi.UtilityUsage)) (string, error) {
			var err error
			answer, err = runner.RunDecision(ctx, agentapi.DecisionRequest{Model: model, Purpose: input.Purpose, Instructions: input.Instructions, Input: input.Input, Options: input.Options, OnUsage: usage})
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			if err == nil {
				result, err = checkDecision(answer, input.Options)
			}
			return "", err
		}, func(call *UtilityCall, _ string, err error) {
			call.Model = answer.Model
			logDecision(call, result, err)
		})
	if err != nil {
		return DecisionResult{}, err
	}
	return result, nil
}

// logDecision fills a Decide call's Utility log entry: provider and context
// errors leave validity unset, an invalid answer is recorded as such.
func logDecision(call *UtilityCall, result DecisionResult, err error) {
	call.Fallback = err != nil
	if err != nil && !errors.Is(err, ErrInvalidDecision) {
		return
	}
	call.Valid = new(err == nil)
	if err != nil {
		call.Reason = "invalid_answer"
	} else if result.Abstained {
		call.Answer = "[abstain]"
	} else {
		call.Answer = result.Choice
	}
}

// maxChoiceQuestions is the most questions DecideChoices asks in one call.
const maxChoiceQuestions = 4

type ChoiceQuestion = agentapi.ChoiceQuestion

// ChoicesRequest asks a provider's decision model several choice questions
// about one Input, as DecisionRequest does. Model is a decision model ID the
// provider lists; "" asks the account default.
type ChoicesRequest struct {
	Purpose, Model, Input string
	Questions             []ChoiceQuestion
	TaskID                string
}

// ChoicesResult maps question name to option ID to probability; a question
// the model refused is absent. Model is the decision model that answered.
type ChoicesResult struct {
	Model         string
	Probabilities map[string]map[string]float64
}

func validateChoicesRequest(req ChoicesRequest) error {
	if !decisionPurposeID.MatchString(req.Purpose) {
		return newError(http.StatusBadRequest, "decision purpose must be 1 to 48 lowercase letters, digits or hyphens, starting with a letter")
	}
	if !decisionTextOK(req.Input, 16384) {
		return newError(http.StatusBadRequest, "decision requires nonempty UTF-8 evidence (up to 16384 bytes)")
	}
	if len(req.Questions) < 1 || len(req.Questions) > maxChoiceQuestions {
		return newError(http.StatusBadRequest, "decision requires 1 to 4 questions")
	}
	seen := make(map[string]bool, len(req.Questions))
	for _, q := range req.Questions {
		if !decisionOptionID.MatchString(q.Name) || seen[q.Name] || !decisionTextOK(q.Instructions, 4096) {
			return newError(http.StatusBadRequest, "decision questions require unique 1 to 64 character names (letters, digits, underscores or hyphens, starting with a letter or digit) and UTF-8 instructions of 1 to 4096 bytes")
		}
		seen[q.Name] = true
		if err := validateDecisionOptions(q.Options); err != nil {
			return err
		}
	}
	return nil
}

// checkChoicesAnswer accepts an answer whose every question is one asked and has
// the probability of exactly its options.
func checkChoicesAnswer(answer agentapi.ChoicesAnswer, questions []ChoiceQuestion) (ChoicesResult, error) {
	result := ChoicesResult{Model: answer.Model, Probabilities: map[string]map[string]float64{}}
	for name, probs := range answer.Probabilities {
		i := slices.IndexFunc(questions, func(q ChoiceQuestion) bool { return q.Name == name })
		if i < 0 || len(probs) != len(questions[i].Options) {
			return ChoicesResult{}, ErrInvalidDecision
		}
		for _, option := range questions[i].Options {
			if _, ok := probs[option.ID]; !ok {
				return ChoicesResult{}, ErrInvalidDecision
			}
		}
		result.Probabilities[name] = maps.Clone(probs)
	}
	return result, nil
}

// DecideChoices makes one call to a provider's decision model asking every
// question of req, bounded, queued and logged as Decide is.
func (m *Manager) DecideChoices(ctx context.Context, req ChoicesRequest) (ChoicesResult, error) {
	if err := validateChoicesRequest(req); err != nil {
		return ChoicesResult{}, err
	}
	if err := ctx.Err(); err != nil {
		return ChoicesResult{}, err
	}
	m.mu.Lock()
	runner, provider, model, err := startDecisionLocked[agentapi.ChoicesRunner](m, req.Model)
	call := UtilityCall{Provider: provider, Purpose: "decision-" + req.Purpose}
	if s := m.sessions[req.TaskID]; s != nil {
		call.TaskID, call.ProjectID = s.id, s.projectID
	}
	m.mu.Unlock()
	if err != nil {
		return ChoicesResult{}, err
	}
	defer m.titles.Done()
	ctx, stop := m.bound(ctx)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, decisionTimeout)
	defer cancel()
	select {
	case m.titleSlots <- struct{}{}:
		defer func() { <-m.titleSlots }()
	case <-ctx.Done():
		return ChoicesResult{}, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return ChoicesResult{}, err
	}
	prompt := req.Input
	for _, q := range req.Questions {
		prompt += q.Instructions
	}
	var result ChoicesResult
	var answer agentapi.ChoicesAnswer
	_, err = m.runUtilityChecked(ctx, call, prompt,
		func(ctx context.Context, usage func(agentapi.UtilityUsage)) (string, error) {
			var err error
			answer, err = runner.RunChoices(ctx, agentapi.ChoicesRequest{Purpose: req.Purpose, Model: model, Input: req.Input, Questions: req.Questions, OnUsage: usage})
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			if err == nil {
				result, err = checkChoicesAnswer(answer, req.Questions)
			}
			return "", err
		}, func(call *UtilityCall, _ string, err error) {
			call.Model = answer.Model
			logDecision(call, DecisionResult{}, err)
			if err == nil {
				call.Answer = choicesSummary(result, req.Questions)
			}
		})
	if err != nil {
		return ChoicesResult{}, err
	}
	return result, nil
}

// choicesSummary is the log's line of an answer: each question's likeliest
// option and its probability, in the order asked. Option IDs only, so no
// text of the options reaches the log.
func choicesSummary(result ChoicesResult, questions []ChoiceQuestion) string {
	var parts []string
	for _, q := range questions {
		best, top := "", -1.0
		for _, o := range q.Options {
			if p, ok := result.Probabilities[q.Name][o.ID]; ok && p > top {
				best, top = o.ID, p
			}
		}
		if best != "" {
			parts = append(parts, fmt.Sprintf("%s=%s %.2f", q.Name, best, top))
		}
	}
	return strings.Join(parts, "; ")
}
