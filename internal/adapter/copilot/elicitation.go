package copilot

import (
	"cmp"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Elicitation bounds: fields in one form, choices in one field, the bytes of
// one label (a title, a choice), and of a link.
const (
	maxFormFields   = 16
	maxFieldChoices = 64
	maxFormLabel    = 1 << 10
	maxElicitURL    = 2 << 10
)

// askUserImagesMetaKey is the CLI's private _meta key for built-in ask_user
// image negotiation (version 1).
const askUserImagesMetaKey = "github.com/copilot/ask-user-images"

// choiceKeywords enumerate a field's answers. A field type the form shows
// without choices declines a form that uses one, since it would offer
// answers the schema rules out; strings take all but const, and arrays take
// them in items. Other keywords UAM does not read (a pattern, a $schema, an
// annotation) are ignored: the server still checks the answer.
var choiceKeywords = []string{"enum", "enumNames", "oneOf", "anyOf", "const"}

// fieldChoices are the choice keywords each field type reads.
var fieldChoices = map[string][]string{
	agentapi.FieldString:  {"enum", "enumNames", "oneOf", "anyOf"},
	agentapi.FieldNumber:  nil,
	agentapi.FieldInteger: nil,
	agentapi.FieldBoolean: nil,
	agentapi.FieldArray:   nil,
}

// unreadChoice is the first choice keyword in prop that allowed does not
// read, "" for none.
func unreadChoice(prop map[string]any, allowed []string) string {
	for _, k := range choiceKeywords {
		if _, ok := prop[k]; ok && !slices.Contains(allowed, k) {
			return k
		}
	}
	return ""
}

var stringFormats = []string{agentapi.FormatEmail, agentapi.FormatURI, agentapi.FormatDate, agentapi.FormatDateTime}

// humanAnswer marks a result the user gave in UAM: Assisted Permissions
// counts it as the person's own authority.
func humanAnswer() *copilot.PermissionDecisionContext {
	interactive := copilot.PermissionResponseCapabilityInteractive
	return &copilot.PermissionDecisionContext{
		Source:             copilot.PermissionDecisionSourceHumanResponse,
		ResponseCapability: &interactive,
		Outcome:            copilot.PermissionDecisionOutcomePromptedUser,
		Surface:            copilot.PermissionDecisionSurfaceSDK,
	}
}

// elicitAttributed is elicit for OnAttributedElicitationRequest: a result
// the user gave carries human provenance; a form UAM declined itself
// carries none.
func (c *conversation) elicitAttributed(req copilot.ElicitationContext) (copilot.AttributedElicitationResult, error) {
	now := time.Now()
	ix, err := elicitationOf(req, now)
	in := &interaction{Interaction: ix, requestID: req.RequestID}
	in.defaultRequired = len(ix.Questions) > 0 && ix.Elicitation.Source == "" && req.RequestedSchema.Required == nil
	c.mu.Lock()
	if c.closed || slices.Contains(c.links.completed, req.RequestID) {
		c.mu.Unlock()
		return copilot.AttributedElicitationResult{}, errNoUser
	}
	c.linkedLocked(in, now)
	if err != nil {
		in.State, in.Resolution = agentapi.InteractionRejected, "declined: "+errText(err)
		c.links.settled(in)
		c.emitInteractionLocked(in)
		c.mu.Unlock()
		return copilot.AttributedElicitationResult{ElicitationResult: copilot.ElicitationResult{Action: copilot.ElicitationActionDecline}}, nil
	}
	in.reply = make(chan userReply, 1)
	c.pending[in.ID] = in
	c.emitInteractionLocked(in)
	c.mu.Unlock()
	r := <-in.reply
	if r.err != nil {
		return copilot.AttributedElicitationResult{}, r.err
	}
	r.elicit.DecisionContext = humanAnswer()
	return r.elicit, nil
}

// The CLI can drop required from the callback while keeping it on the
// original ask_user call. Only a list for this exact form can relax the
// default. A late link must leave an already emitted interaction intact.
func (in *interaction) restoreRequired(tool *agentapi.ToolCall) {
	if tool == nil || tool.Name != "ask_user" {
		return
	}
	var args struct {
		Schema copilot.ElicitationSchema `json:"requestedSchema"`
	}
	if json.Unmarshal([]byte(tool.Input), &args) != nil || args.Schema.Required == nil || len(args.Schema.Properties) != len(in.Questions) {
		return
	}
	for _, name := range args.Schema.Required {
		if _, ok := args.Schema.Properties[name]; !ok {
			return
		}
	}
	qs := slices.Clone(in.Questions)
	for i, q := range qs {
		if _, ok := args.Schema.Properties[q.Field.Name]; !ok {
			return
		}
		qs[i].Field = q.Field.Clone()
		qs[i].Field.Required = slices.Contains(args.Schema.Required, q.Field.Name)
	}
	in.Questions = qs
}

// answerElicitationLocked releases a blocked elicitation handler with the
// action the answer names: Cancel, Reject (decline) or accept with the
// form's values, each checked against its field.
func (c *conversation) answerElicitationLocked(in *interaction, ans agentapi.Answer) error {
	var r copilot.AttributedElicitationResult
	switch {
	case ans.Cancel && (ans.Reject || len(ans.Answers) > 0 || len(ans.Images) > 0):
		return errors.New("copilot: a cancel takes no answers")
	case ans.Cancel:
		r.Action = copilot.ElicitationActionCancel
		in.State, in.Resolution = agentapi.InteractionRejected, "cancelled"
	case ans.Reject && len(ans.Images) > 0:
		return errors.New("copilot: a declined form takes no images")
	case ans.Reject:
		r.Action = copilot.ElicitationActionDecline
		in.State, in.Resolution = agentapi.InteractionRejected, "declined"
	default:
		imgField := -1
		if len(ans.Images) > 0 {
			var err error
			if imgField, err = imageQuestion(in.Questions); err != nil {
				return err
			}
			if maxCount := in.Questions[imgField].Images.MaxCount; len(ans.Images) > maxCount {
				return fmt.Errorf("copilot: at most %d images are allowed", maxCount)
			}
		}
		content, err := formContent(in.Questions, ans.Answers, imgField)
		if err != nil {
			return err
		}
		r.ElicitationResult = copilot.ElicitationResult{Action: copilot.ElicitationActionAccept, Content: content}
		if imgField >= 0 {
			r.Meta = askUserImageMeta(in.Questions[imgField].Field.Name, ans.Images)
		}
		in.State, in.Resolution = agentapi.InteractionAnswered, elicitAccepted(in.Interaction)
	}
	delete(c.pending, in.ID)
	c.links.settled(in)
	c.emitInteractionLocked(in)
	in.reply <- userReply{elicit: r}
	return nil
}

// imageQuestion returns the index of the single form question that takes
// images, or an error when none or more than one does.
func imageQuestion(questions []agentapi.Question) (int, error) {
	idx := -1
	for i, q := range questions {
		if q.Images == nil {
			continue
		}
		if idx >= 0 {
			return -1, errors.New("copilot: only one question may take images")
		}
		idx = i
	}
	if idx < 0 || questions[idx].Field == nil {
		return -1, errors.New("copilot: this question takes no images")
	}
	return idx, nil
}

// askUserImageMeta is the response _meta carrying image answers for field.
func askUserImageMeta(field string, images []agentapi.Blob) map[string]any {
	return map[string]any{
		askUserImagesMetaKey: map[string]any{
			"version": 1,
			"attachments": map[string]any{
				field: imageAttachments(images),
			},
		},
	}
}

// elicitAccepted is the resolution of an accepted elicitation: a form is
// answered, a link only accepted (the user says they opened it).
func elicitAccepted(ix agentapi.Interaction) string {
	if ix.Elicitation != nil && ix.Elicitation.Mode == agentapi.ElicitationURL {
		return "accepted"
	}
	return "answered"
}

// formContent is the accepted form's content: one entry per answered field.
// When imageField >= 0 and that field has no text answer, it gets "" so the
// primitive content carries the field the image attachments belong to.
func formContent(questions []agentapi.Question, answers [][]string, imageField int) (map[string]copilot.ElicitationFieldValue, error) {
	if len(answers) != len(questions) {
		return nil, fmt.Errorf("copilot: a form needs one answer per field (%d)", len(questions))
	}
	var content map[string]copilot.ElicitationFieldValue
	for i, q := range questions {
		if i == imageField && len(answers[i]) == 0 {
			if content == nil {
				content = map[string]copilot.ElicitationFieldValue{}
			}
			content[q.Field.Name] = ""
			continue
		}
		v, ok, err := q.FieldValue(answers[i])
		if err != nil {
			return nil, fmt.Errorf("copilot: field %d %v", i+1, err)
		}
		if !ok {
			continue
		}
		if content == nil {
			content = map[string]copilot.ElicitationFieldValue{}
		}
		content[q.Field.Name] = v
	}
	return content, nil
}

// elicitationOf is the interaction for one elicitation request, or why UAM
// cannot show it.
func elicitationOf(req copilot.ElicitationContext, now time.Time) (agentapi.Interaction, error) {
	source := clip(strings.TrimSpace(deref(req.ElicitationSource)), maxFormLabel)
	from := cmp.Or(source, "Copilot")
	ix := agentapi.Interaction{
		ID:          "elicitation-" + rand.Text(),
		Kind:        agentapi.InteractionQuestion,
		Title:       "Form from " + from,
		Detail:      clip(req.Message, maxToolText),
		State:       agentapi.InteractionPending,
		Time:        now,
		Elicitation: &agentapi.Elicitation{Mode: agentapi.ElicitationForm, Source: source},
	}
	mode := agentapi.ElicitationForm
	if req.Mode != nil {
		mode = string(*req.Mode)
	}
	switch mode {
	case agentapi.ElicitationURL:
		ix.Title, ix.Elicitation.Mode = "Link from "+from, agentapi.ElicitationURL
		link, err := linkOf(deref(req.URL))
		if err != nil {
			return ix, err
		}
		ix.Elicitation.URL = link
		return ix, nil
	case agentapi.ElicitationForm:
		if req.RequestedSchema == nil {
			return ix, errors.New("the form has no fields")
		}
		qs, err := formQuestions(req.RequestedSchema)
		if source == "" {
			// The runtime's own ask_user form keeps legacy ask_user's title,
			// and its tool tells the model every choice also takes a typed
			// answer, as legacy ask_user did.
			ix.Title = "Question from Copilot"
			fields, limits := askUserImageLimits(req.Meta)
			for i := range qs {
				f := qs[i].Field
				if f == nil {
					continue
				}
				// The CLI can omit required from ask_user. Each question then needs
				// an answer. An explicit list, even an empty one, stands as given.
				if req.RequestedSchema.Required == nil {
					f.Required = true
				}
				if len(qs[i].Choices) > 0 && (f.Type == agentapi.FieldString || f.Type == agentapi.FieldArray) {
					qs[i].Custom = true
				}
				if limits != nil && slices.Contains(fields, f.Name) {
					qs[i].Images = &agentapi.ImageLimits{
						MIMETypes: slices.Clone(limits.MIMETypes),
						MaxBytes:  limits.MaxBytes,
						MaxCount:  limits.MaxCount,
					}
				}
			}
		}
		ix.Questions = qs
		return ix, err
	default:
		return ix, fmt.Errorf("unknown request mode %q", clip(mode, 64))
	}
}

// askUserImageLimits reads version 1 of the CLI's built-in ask_user image
// offer: the fields that take images and their limits. An unknown version or
// a malformed offer is no offer.
func askUserImageLimits(meta *map[string]any) ([]string, *agentapi.ImageLimits) {
	if meta == nil {
		return nil, nil
	}
	raw, err := json.Marshal((*meta)[askUserImagesMetaKey])
	if err != nil {
		return nil, nil
	}
	var offer struct {
		Version     int      `json:"version"`
		FieldNames  []string `json:"fieldNames"`
		Constraints *struct {
			AllowedMIMETypes []string `json:"allowedMimeTypes"`
			MaxBytesPerImage int64    `json:"maxBytesPerImage"`
			MaxCount         int32    `json:"maxCount"`
		} `json:"imageAttachmentConstraints"`
	}
	if json.Unmarshal(raw, &offer) != nil || offer.Version != 1 || len(offer.FieldNames) == 0 || offer.Constraints == nil {
		return nil, nil
	}
	c := offer.Constraints
	if len(c.AllowedMIMETypes) == 0 || slices.ContainsFunc(c.AllowedMIMETypes, func(m string) bool { return strings.TrimSpace(m) == "" }) ||
		c.MaxBytesPerImage <= 0 || c.MaxCount <= 0 {
		return nil, nil
	}
	return offer.FieldNames, &agentapi.ImageLimits{MIMETypes: c.AllowedMIMETypes, MaxBytes: c.MaxBytesPerImage, MaxCount: int(c.MaxCount)}
}

// linkOf checks a link the user may open: an https URL of at most
// maxElicitURL bytes, with a host and no credentials, as sent.
func linkOf(raw string) (string, error) {
	if raw == "" {
		return "", errors.New("the link is missing")
	}
	if len(raw) > maxElicitURL || !utf8.ValidString(raw) || strings.ContainsFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) {
		return "", errors.New("the link is not a plain URL")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return "", errors.New("only an https link without credentials can be shown")
	}
	return raw, nil
}

// formQuestions are a form's fields as questions, ordered by name: the
// SDK hands the schema's properties over as a map, so their order is lost.
func formQuestions(schema *copilot.ElicitationSchema) ([]agentapi.Question, error) {
	if len(schema.Properties) > maxFormFields {
		return nil, fmt.Errorf("the form has more than %d fields", maxFormFields)
	}
	for _, name := range schema.Required {
		if _, ok := schema.Properties[name]; !ok {
			return nil, fmt.Errorf("required field %q is not in the form", clip(name, 64))
		}
	}
	names := slices.Sorted(func(yield func(string) bool) {
		for name := range schema.Properties {
			if !yield(name) {
				return
			}
		}
	})
	qs := make([]agentapi.Question, 0, len(names))
	for _, name := range names {
		q, err := fieldOf(name, schema.Properties[name], slices.Contains(schema.Required, name))
		if err != nil {
			return nil, fmt.Errorf("field %q: %w", clip(name, 64), err)
		}
		qs = append(qs, q)
	}
	return qs, nil
}

// fieldOf is one schema property as a question.
func fieldOf(name string, raw any, required bool) (agentapi.Question, error) {
	if name == "" || len(name) > maxFormLabel || !utf8.ValidString(name) {
		return agentapi.Question{}, errors.New("unfit name")
	}
	prop, ok := raw.(map[string]any)
	if !ok {
		return agentapi.Question{}, errors.New("not a schema")
	}
	typ, _ := prop["type"].(string)
	allowed, ok := fieldChoices[typ]
	if !ok {
		return agentapi.Question{}, errors.New("unsupported type")
	}
	if k := unreadChoice(prop, allowed); k != "" {
		return agentapi.Question{}, fmt.Errorf("unsupported keyword %q", k)
	}
	title, err := label(prop, "title")
	if err != nil {
		return agentapi.Question{}, err
	}
	description, err := text(prop, "description")
	if err != nil {
		return agentapi.Question{}, err
	}
	f := &agentapi.Field{Name: name, Type: typ, Required: required}
	q := agentapi.Question{Header: cmp.Or(title, name), Text: description, Field: f}
	if q.Text == "" {
		q.Header, q.Text = "", cmp.Or(title, name)
	}
	switch typ {
	case agentapi.FieldString:
		if q.Choices, f.Values, err = choicesOf(prop); err != nil {
			return q, err
		}
		if q.Choices != nil {
			if _, ok := prop["minLength"]; ok {
				return q, errors.New("length bounds on a choice")
			}
			if _, ok := prop["maxLength"]; ok {
				return q, errors.New("length bounds on a choice")
			}
			if _, ok := prop["format"]; ok {
				return q, errors.New("a format on a choice")
			}
			return q, nil
		}
		q.Custom = true
		if f.MinLength, err = count(prop, "minLength"); err != nil {
			return q, err
		}
		if f.MaxLength, err = count(prop, "maxLength"); err != nil {
			return q, err
		}
		if v, ok := prop["format"]; ok {
			s, _ := v.(string)
			if !slices.Contains(stringFormats, s) {
				return q, errors.New("unsupported format")
			}
			f.Format = s
		}
		return q, bounded(f.MinLength, f.MaxLength)
	case agentapi.FieldNumber, agentapi.FieldInteger:
		q.Custom = true
		if f.Minimum, err = number(prop, "minimum"); err != nil {
			return q, err
		}
		if f.Maximum, err = number(prop, "maximum"); err != nil {
			return q, err
		}
		if f.Minimum != nil && f.Maximum != nil && *f.Minimum > *f.Maximum {
			return q, errors.New("minimum above maximum")
		}
		return q, nil
	case agentapi.FieldBoolean:
		q.Choices, f.Values = []string{"Yes", "No"}, []string{"true", "false"}
		return q, nil
	default: // agentapi.FieldArray
		q.Multiple = true
		items, ok := prop["items"].(map[string]any)
		if !ok {
			return q, errors.New("array without items")
		}
		if k := unreadChoice(items, fieldChoices[agentapi.FieldString]); k != "" {
			return q, fmt.Errorf("unsupported items keyword %q", k)
		}
		if t, ok := items["type"]; ok && t != agentapi.FieldString {
			return q, errors.New("items are not strings")
		}
		if q.Choices, f.Values, err = choicesOf(items); err != nil {
			return q, err
		}
		if q.Choices == nil {
			return q, errors.New("array items without choices")
		}
		if u, ok := prop["uniqueItems"]; ok && u != true {
			return q, errors.New("repeated choices")
		}
		if f.MinItems, err = count(prop, "minItems"); err != nil {
			return q, err
		}
		if f.MaxItems, err = count(prop, "maxItems"); err != nil {
			return q, err
		}
		return q, bounded(f.MinItems, f.MaxItems)
	}
}

// choicesOf reads an enumeration: enum with optional enumNames, or oneOf or
// anyOf of {const, title}. Labels show, values send; both are unique. Nil
// when the schema enumerates nothing.
func choicesOf(prop map[string]any) (labels, values []string, err error) {
	if raw, ok := prop["enum"]; ok {
		if values, err = textList(raw); err != nil {
			return nil, nil, fmt.Errorf("enum: %w", err)
		}
		labels = values
		if raw, ok := prop["enumNames"]; ok {
			if labels, err = textList(raw); err != nil || len(labels) != len(values) {
				return nil, nil, errors.New("enumNames do not match enum")
			}
		}
	} else if _, ok := prop["enumNames"]; ok {
		return nil, nil, errors.New("enumNames without enum")
	}
	for _, key := range []string{"oneOf", "anyOf"} {
		raw, ok := prop[key]
		if !ok {
			continue
		}
		if values != nil {
			return nil, nil, errors.New("more than one enumeration")
		}
		list, ok := raw.([]any)
		if !ok {
			return nil, nil, fmt.Errorf("%s is not a list", key)
		}
		for _, entry := range list {
			opt, ok := entry.(map[string]any)
			if !ok {
				return nil, nil, fmt.Errorf("%s entry is not a schema", key)
			}
			v, ok := opt["const"].(string)
			if !ok {
				return nil, nil, fmt.Errorf("%s entry without a text const", key)
			}
			t, err := label(opt, "title")
			if err != nil {
				return nil, nil, err
			}
			values, labels = append(values, v), append(labels, cmp.Or(t, v))
		}
		if values == nil {
			return nil, nil, fmt.Errorf("empty %s", key)
		}
	}
	if values == nil {
		return nil, nil, nil
	}
	if len(values) > maxFieldChoices {
		return nil, nil, fmt.Errorf("more than %d choices", maxFieldChoices)
	}
	for i := range values {
		if strings.TrimSpace(labels[i]) == "" || len(labels[i]) > maxFormLabel || len(values[i]) > maxFormLabel ||
			slices.Index(labels, labels[i]) != i || slices.Index(values, values[i]) != i {
			return nil, nil, errors.New("empty, long or repeated choices")
		}
	}
	return labels, values, nil
}

func textList(raw any) ([]string, error) {
	list, ok := raw.([]any)
	if !ok || len(list) == 0 {
		return nil, errors.New("not a list")
	}
	out := make([]string, len(list))
	for i, v := range list {
		if out[i], ok = v.(string); !ok {
			return nil, errors.New("not text")
		}
	}
	return out, nil
}

// label is an optional short text keyword; text an optional long one.
func label(prop map[string]any, key string) (string, error) {
	s, err := text(prop, key)
	if len(s) > maxFormLabel {
		return "", fmt.Errorf("%s is too long", key)
	}
	return s, err
}

func text(prop map[string]any, key string) (string, error) {
	raw, ok := prop[key]
	if !ok {
		return "", nil
	}
	s, ok := raw.(string)
	if !ok || !utf8.ValidString(s) {
		return "", fmt.Errorf("%s is not text", key)
	}
	return strings.TrimSpace(clip(s, maxToolText)), nil
}

// number reads an optional finite number keyword; count a whole one, not negative.
func number(prop map[string]any, key string) (*float64, error) {
	raw, ok := prop[key]
	if !ok {
		return nil, nil
	}
	n, ok := raw.(float64)
	if !ok || math.IsNaN(n) || math.IsInf(n, 0) {
		return nil, fmt.Errorf("%s is not a number", key)
	}
	return &n, nil
}

func count(prop map[string]any, key string) (*int, error) {
	n, err := number(prop, key)
	if n == nil || err != nil {
		return nil, err
	}
	if *n < 0 || *n != math.Trunc(*n) || *n > math.MaxInt32 {
		return nil, fmt.Errorf("%s is not a count", key)
	}
	v := int(*n)
	return &v, nil
}

func bounded(lo, hi *int) error {
	if lo != nil && hi != nil && *lo > *hi {
		return errors.New("lower bound above upper bound")
	}
	return nil
}

// elicitTitle is the title a Connector-owned server's trusted display name
// gives its form or link, "" without one. Source stays the server's
// identity. The SDK reports the name on the event, not to the callback.
func elicitTitle(d *rpc.ElicitationRequestedData) string {
	if name := clip(strings.TrimSpace(deref(d.ElicitationSourceDisplayName)), maxFormLabel); name != "" {
		if d.Mode != nil && *d.Mode == rpc.ElicitationRequestedModeURL {
			return "Link from " + name
		}
		return "Form from " + name
	}
	return ""
}

// elicitCompletedLocked handles an elicitation.completed event. One this
// client answered is already settled; one still pending was resolved
// without it (the CLI or the server withdrew it), so it ends here too and
// its handler is released without an answer.
func (c *conversation) elicitCompletedLocked(d *rpc.ElicitationCompletedData) {
	l := &c.links
	// The SDK can deliver the callback after the completion. Remember
	// recent IDs so it cannot ask the owner for an answer that is too late.
	if d.RequestID != "" {
		if len(l.completed) >= maxRequestLinks {
			l.completed = l.completed[1:]
		}
		l.completed = append(l.completed, d.RequestID)
	}
	l.events = slices.DeleteFunc(l.events, func(e requestEvent) bool { return e.requestID == d.RequestID })
	for id, in := range c.pending {
		if in.Elicitation == nil || in.requestID == "" || in.requestID != d.RequestID {
			continue
		}
		delete(c.pending, id)
		l.settled(in)
		in.State, in.Resolution = agentapi.InteractionExpired, "resolved elsewhere"
		if d.Action != nil {
			switch *d.Action {
			case rpc.ElicitationCompletedActionAccept:
				in.State, in.Resolution = agentapi.InteractionAnswered, "answered elsewhere"
			case rpc.ElicitationCompletedActionDecline:
				in.State, in.Resolution = agentapi.InteractionRejected, "declined elsewhere"
			case rpc.ElicitationCompletedActionCancel:
				in.Resolution = "cancelled"
			}
		}
		c.emitInteractionLocked(in)
		in.reply <- userReply{err: errNoUser}
		return
	}
}
