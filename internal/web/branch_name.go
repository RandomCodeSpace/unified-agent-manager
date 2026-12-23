package web

import (
	"context"
	"errors"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// The branch uam makes for a Thread, and the worktree folder of that branch,
// share one name: <prefix><name> and <prefix><name> with "/" made "-"
// (worktreePath). uam writes the name itself, from the work; nobody is asked
// to type one.
const (
	// maxNameWords and maxNameBytes bound the name after the prefix, so it
	// reads at a glance in the place chip and in a folder list.
	maxNameWords = 4
	maxNameBytes = 32
	// maxGivenBytes bounds a name made from one someone gave: all its key
	// words, so a routine's run keeps the date and time that tell its
	// branches apart.
	maxGivenBytes = 48
	// maxNameTail is the last number tried after a name that is taken
	// (fix-login-2 … fix-login-9), before random hex digits.
	maxNameTail = 9
	// branchNameTimeout bounds asking the Utility model for a name, the wait
	// for a Utility slot included. Past it the key words name the branch, so
	// a create never waits longer than this for its name.
	branchNameTimeout = 3 * time.Second
	purposeBranchName = "branch-name"
	// unnamedWork names a branch whose text gave no name.
	unnamedWork = "thread"
)

// branchNameSystem asks for the name alone; modelName refuses anything else.
const branchNameSystem = `You name a git branch for a coding task. Reply with only the name: 2 to 4 lower-case English words joined by hyphens, at most 30 characters, the most specific words of the task. No prefix, no quotes, no explanation. A task in another language gets an English name. Example: fix-login-redirect`

var (
	errNoBranchName = errors.New("the reply holds no branch name")
	// nameURL is an address in a message: its words say nothing of the work.
	nameURL = regexp.MustCompile(`(?i)\b(?:https?://|www\.)\S+`)
	// messageSentence ends the first sentence of a message.
	messageSentence = regexp.MustCompile(`[.!?:;]\s|\n`)
	// fillerWords are left out of a name made from a message.
	fillerWords = func() map[string]bool {
		out := map[string]bool{}
		for w := range strings.FieldsSeq(`a an the this that these those it its is are was were be been am
			do does did done have has had will would should could can may might must shall
			i we you me my our your us they them
			to of in on at by for from with into onto about as and or but if so than then
			please pls kindly hi hey hello thanks thank
			what why how when where which who there here just also some any all
			need needs want wants like let lets make sure look looking take help
			their there his her him now still currently working every
			s t m d ll re ve don doesn didn isn wasn won`) {
			out[w] = true
		}
		return out
	}()
)

// nameWords are the ASCII letter and digit runs of text, lower-cased.
func nameWords(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return r >= utf8.RuneSelf || !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
}

// fitName joins the first words that fit maxWords and maxBytes with
// hyphens, never cutting a word but a first one too long to fit.
func fitName(words []string, maxWords, maxBytes int) string {
	var b strings.Builder
	n := 0
	for _, w := range words {
		switch {
		case n == maxWords:
			return b.String()
		case n == 0:
			w = w[:min(len(w), maxBytes)]
		case b.Len()+1+len(w) > maxBytes:
			return b.String()
		default:
			b.WriteByte('-')
		}
		b.WriteString(w)
		n++
	}
	return b.String()
}

// splitWords are the words of text that are no part of an address: those
// that are no filler, and all of them.
func splitWords(text string) (kept, all []string) {
	all = nameWords(nameURL.ReplaceAllString(text, " "))
	return slices.DeleteFunc(slices.Clone(all), func(w string) bool { return fillerWords[w] }), all
}

// workWords are the words of text that are no filler and no part of an
// address; all its words when every one is filler.
func workWords(text string) []string {
	kept, all := splitWords(text)
	if len(kept) == 0 {
		return all
	}
	return kept
}

// keyWords names work from a message without a model: the first maxNameWords
// work words of its first sentence, or of the whole message when that
// sentence has fewer than three that are no filler. "" when text has no ASCII
// letter or digit.
func keyWords(text string) string {
	words := workWords(text)
	if end := messageSentence.FindStringIndex(text); end != nil {
		if first, _ := splitWords(text[:end[0]]); len(first) > 2 {
			words = first
		}
	}
	return fitName(words, maxNameWords, maxNameBytes)
}

// givenName names work from a name someone gave (a Thread's name or title,
// a routine run's name): every work word that fits maxGivenBytes.
func givenName(text string) string {
	return fitName(workWords(text), math.MaxInt, maxGivenBytes)
}

// modelName is the name in the Utility model's reply: its first line when
// that is one word of letters, digits, hyphens, slashes or underscores,
// fitted like any name; "" for a sentence, which is no name.
func modelName(reply string) string {
	line := strings.Trim(firstLine(strings.TrimSpace(reply)), " \t`\"'")
	if strings.ContainsFunc(line, func(r rune) bool { return unicode.IsSpace(r) || r >= utf8.RuneSelf }) {
		return ""
	}
	return fitName(nameWords(line), maxNameWords, maxNameBytes)
}

// workName is the name, after its prefix, of the branch and folder uam
// makes for a Thread, from text: the Thread's name when someone gave one
// (typed, givenName), else its first message. A message's key words name it
// at once, without a model call. Letters a branch name cannot hold break
// words up, so a message in another language is named by the Utility model
// within branchNameTimeout, and by its key words when that is off, fails or
// runs late. "" when text names nothing.
func (m *Manager) workName(ctx context.Context, projectID, text string, typed bool) string {
	if typed {
		return givenName(text)
	}
	name := keyWords(text)
	if !strings.ContainsFunc(text, func(r rune) bool { return r >= utf8.RuneSelf && unicode.IsLetter(r) }) {
		return name
	}
	if asked := m.askBranchName(ctx, projectID, text); asked != "" {
		return asked
	}
	return name
}

// askBranchName asks the Utility model to name the work text describes, as
// one Utility call in one of the title slots; "" when it gives no name
// within branchNameTimeout.
func (m *Manager) askBranchName(ctx context.Context, projectID, text string) string {
	m.mu.Lock()
	runner, model, err := m.startUtilityLocked(nil)
	m.mu.Unlock()
	if err != nil {
		return ""
	}
	defer m.titles.Done()
	ctx, stop := m.bound(ctx)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, branchNameTimeout)
	defer cancel()
	select {
	case m.titleSlots <- struct{}{}:
		defer func() { <-m.titleSlots }()
	case <-ctx.Done():
		return ""
	}
	call := UtilityCall{Provider: model.Provider, Model: model.Model, Purpose: purposeBranchName, ProjectID: projectID}
	req := agentapi.UtilityRequest{Model: model.Model, Purpose: purposeBranchName, System: branchNameSystem, Prompt: clipRunes(text, maxTitleInputRunes), Timeout: branchNameTimeout}
	name := ""
	_, err = m.runUtilityChecked(ctx, call, req.System+req.Prompt, func(ctx context.Context, usage func(agentapi.UtilityUsage)) (string, error) {
		req.OnUsage = usage
		reply, err := runner.RunUtility(ctx, req)
		if err == nil {
			if name = modelName(reply); name == "" {
				err = errNoBranchName
			}
		}
		return reply, err
	}, func(call *UtilityCall, _ string, err error) {
		if errors.Is(err, errNoBranchName) {
			call.Valid, call.Reason = new(false), "invalid_answer"
		} else if err == nil {
			call.Valid = new(true)
		}
	})
	if err != nil {
		log.Info("branch named from its key words", "error", err)
		return ""
	}
	return name
}
