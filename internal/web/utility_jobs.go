package web

import (
	"encoding/json"
	"errors"
	"strings"
)

// parseAnswer accepts a prose preamble or a fenced object, but never a second
// answer. The JSON decoder handles balanced objects and escaped string braces.
func parseAnswer(reply string, v any) error {
	return parseAnswerObject(reply, v, 2048, false)
}

// Quoted source text can itself contain a refusal. In that case only the
// model's preamble speaks for the model.
func parseAnswerObject(reply string, v any, maxBytes int, quoted bool) error {
	if len(reply) > maxBytes {
		return errors.New("answer is too long")
	}
	reply = strings.TrimSpace(thinkRE.ReplaceAllString(reply, ""))
	start := strings.IndexByte(reply, '{')
	if start < 0 {
		return errors.New("answer must contain one JSON object")
	}
	prose := reply
	if quoted {
		prose = reply[:start]
	}
	lower := strings.ToLower(prose)
	if strings.Contains(lower, "i cannot") || strings.Contains(lower, "as an ai") {
		return errors.New("refusal is not an answer")
	}
	dec := json.NewDecoder(strings.NewReader(reply[start:]))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	tail := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(reply[start+int(dec.InputOffset()):]), "```"))
	if tail != "" {
		return errors.New("answer must contain only one object")
	}
	return nil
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
