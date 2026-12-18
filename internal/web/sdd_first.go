package web

import (
	"net/http"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The first-step texts UAM suggests when the owner set none. A new
// project has none: the first step asks.
const (
	defaultSpecKitFirstExisting  = "Review the repository structure, README, and CI configuration. Establish principles that preserve public API compatibility, respect existing service boundaries, reuse current dependencies, and run our existing test suite."
	defaultOpenSpecFirstExisting = "Read the repository structure, README, and CI configuration, and describe how the system is built today before proposing any change."
)

// maxFirstStepBytes caps a first-step text.
const maxFirstStepBytes = 4000

// sddFirstStep is a first-step text in Settings: its JSON key, the name
// sdd_first_reset uses and its default.
type sddFirstStep struct{ key, reset, def string }

// sddFirstSteps are the first-step texts in Settings, in order.
var sddFirstSteps = [4]sddFirstStep{
	{"sdd_speckit_first_existing", "speckit_existing", defaultSpecKitFirstExisting},
	{"sdd_speckit_first_new", "speckit_new", ""},
	{"sdd_openspec_first_existing", "openspec_existing", defaultOpenSpecFirstExisting},
	{"sdd_openspec_first_new", "openspec_new", ""},
}

// sddFirstIndex is the position of the first-step text with JSON key, or
// -1.
func sddFirstIndex(key string) int {
	return slices.IndexFunc(sddFirstSteps[:], func(f sddFirstStep) bool { return f.key == key })
}

// sddResetIndex is the position of the first-step text sdd_first_reset
// calls name, or -1.
func sddResetIndex(name string) int {
	return slices.IndexFunc(sddFirstSteps[:], func(f sddFirstStep) bool { return f.reset == name })
}

// firstStep is s's i-th first-step text.
func (s *Settings) firstStep(i int) *string {
	return [...]*string{&s.SDDSpecKitFirstExisting, &s.SDDSpecKitFirstNew, &s.SDDOpenSpecFirstExisting, &s.SDDOpenSpecFirstNew}[i]
}

// storedFirstSteps are w's first-step texts, in sddFirstSteps order.
func storedFirstSteps(w *store.WebSettings) [4]**string {
	return [4]**string{&w.SDDSpecKitFirstExisting, &w.SDDSpecKitFirstNew, &w.SDDOpenSpecFirstExisting, &w.SDDOpenSpecFirstNew}
}

// loadFirstSteps sets s's first-step texts from w: the owner's, or the
// default where w has none.
func (s *Settings) loadFirstSteps(w *store.WebSettings) {
	for i, stored := range storedFirstSteps(w) {
		*s.firstStep(i), s.sddFirstSet[i] = sddFirstSteps[i].def, *stored != nil
		if *stored != nil {
			*s.firstStep(i) = **stored
		}
	}
}

// saveFirstSteps stores s's first-step texts in w: nil for a default.
func (s Settings) saveFirstSteps(w *store.WebSettings) {
	for i, stored := range storedFirstSteps(w) {
		*stored = nil
		if s.sddFirstSet[i] {
			v := *s.firstStep(i)
			*stored = &v
		}
	}
}

// sameFirstSteps reports whether a and b have the same first-step texts,
// set by the owner alike.
func sameFirstSteps(a, b Settings) bool {
	for i := range sddFirstSteps {
		if a.sddFirstSet[i] != b.sddFirstSet[i] || *a.firstStep(i) != *b.firstStep(i) {
			return false
		}
	}
	return true
}

// checkFirstSteps refuses a first-step text that is too long or holds
// control characters other than newline and tab, is not valid UTF-8, or
// is both set and reset.
func (p *SettingsPatch) checkFirstSteps() error {
	for i, f := range sddFirstSteps {
		v := p.SDDFirst[i]
		switch {
		case v == nil:
		case p.SDDFirstReset[i]:
			return newError(http.StatusBadRequest, "%s cannot be set and reset at once", f.key)
		case !utf8.ValidString(*v):
			return newError(http.StatusBadRequest, "%s must be valid UTF-8", f.key)
		case len(*v) > maxFirstStepBytes:
			return newError(http.StatusBadRequest, "%s must be at most %d bytes", f.key, maxFirstStepBytes)
		case strings.ContainsFunc(*v, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
			return newError(http.StatusBadRequest, "%s must not contain control characters other than newline and tab", f.key)
		}
	}
	return nil
}

// applyFirstSteps sets or resets next's first-step texts as p says.
func (p *SettingsPatch) applyFirstSteps(next *Settings) {
	for i, f := range sddFirstSteps {
		switch {
		case p.SDDFirstReset[i]:
			*next.firstStep(i), next.sddFirstSet[i] = f.def, false
		case p.SDDFirst[i] != nil:
			*next.firstStep(i), next.sddFirstSet[i] = *p.SDDFirst[i], true
		}
	}
}
