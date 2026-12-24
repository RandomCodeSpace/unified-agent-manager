package web

import "github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"

// parseAnswer accepts a prose preamble or a fenced object, but never a second
// answer. The JSON decoder handles balanced objects and escaped string braces.
func parseAnswer(reply string, v any) error {
	return feature.DecodeAnswer(reply, v, 2048, false)
}

// recordAnswerLocked counts the job's answer toward the purpose's pause: a
// valid one, or an invalid one that ended the job in error or fallback.
// An invalid attempt left to a retry counts only when the job ends.
func (l *utilityLog) recordAnswerLocked(call UtilityCall) {
	if call.Valid == nil || dayOf(call.At) != l.day {
		return
	}
	if !*call.Valid && call.Outcome != utilityError && !call.Fallback {
		return
	}
	answers := append(l.answers[call.Purpose], *call.Valid)
	if len(answers) > 10 {
		answers = answers[len(answers)-10:]
	}
	l.answers[call.Purpose] = answers
	invalid := 0
	for _, valid := range answers {
		if !valid {
			invalid++
		}
	}
	if invalid >= 4 {
		l.paused[call.Purpose] = true
	}
}
