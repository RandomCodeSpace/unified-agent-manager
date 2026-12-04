package web

import (
	"context"
	"errors"
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// ContextBreakdown is returned only by the on-demand reader; it is never
// attached to summaries, history, SSE snapshots or stored Task state.
type ContextBreakdown struct {
	Info        *agentapi.ContextInfo        `json:"info,omitempty"`
	Attribution *agentapi.ContextAttribution `json:"attribution,omitempty"`
	Prefix      *agentapi.ContextPrefix      `json:"prefix,omitempty"`
}

// ContextPrefix reads what fills the prompt prefix under the same rules as
// ContextBreakdown. Nil means the runtime reports none of it, which is not an
// error: the reader leaves the section out.
func (m *Manager) ContextPrefix(ctx context.Context, id string) (*agentapi.ContextPrefix, error) {
	var out *agentapi.ContextPrefix
	err := m.readContext(ctx, id, func(ctx context.Context, conv agentapi.Conversation) error {
		reader, ok := conv.(agentapi.ContextPrefixReader)
		if !ok {
			return nil
		}
		prefix, err := reader.ContextPrefix(ctx)
		if errors.Is(err, agentapi.ErrUnsupported) {
			return nil
		}
		out = prefix
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ContextHeaviest is the on-demand list of the largest messages in context,
// under the same rules as ContextBreakdown.
func (m *Manager) ContextHeaviest(ctx context.Context, id string) (*agentapi.ContextHeaviest, error) {
	var out *agentapi.ContextHeaviest
	err := m.readContext(ctx, id, func(ctx context.Context, conv agentapi.Conversation) error {
		reader, ok := conv.(agentapi.ContextHeaviestReader)
		if !ok {
			return agentapi.ErrUnsupported
		}
		var err error
		out, err = reader.ContextHeaviestMessages(ctx)
		return err
	})
	return out, err
}

func (m *Manager) ContextBreakdown(ctx context.Context, id string, attribution bool) (ContextBreakdown, error) {
	var out ContextBreakdown
	err := m.readContext(ctx, id, func(ctx context.Context, conv agentapi.Conversation) error {
		reader, ok := conv.(agentapi.ContextReader)
		if !ok {
			return agentapi.ErrUnsupported
		}
		var err error
		if attribution {
			out.Attribution, err = reader.ContextAttribution(ctx)
		} else {
			out.Info, err = reader.ContextInfo(ctx)
		}
		return err
	})
	if err != nil {
		return ContextBreakdown{}, err
	}
	return out, nil
}

// readContext runs one metadata read against the Thread's open conversation
// and discards it when the Thread or its model selection changed meanwhile.
func (m *Manager) readContext(ctx context.Context, id string, read func(context.Context, agentapi.Conversation) error) error {
	s, err := m.lookup(id)
	if err != nil {
		return err
	}
	s.op.Lock()
	defer s.op.Unlock()
	m.mu.Lock()
	err = s.readOnlyLocked()
	if err == nil && (m.closed || s.removed || s.conv == nil || s.state() == StateStarting) {
		err = newError(http.StatusConflict, "context breakdown needs an already-open Thread")
	}
	m.mu.Unlock()
	if err != nil {
		return err
	}
	if err = m.checkHolder(s); err != nil {
		return err
	}
	m.mu.Lock()
	if m.closed || s.removed || s.conv == nil || s.state() == StateStarting || s.stage != StageActive {
		m.mu.Unlock()
		return newError(http.StatusConflict, "the Thread's context is no longer available")
	}
	conv, gen, convID := s.conv, s.gen, s.convID
	model, effort, tier := s.model, s.effort, s.contextSize
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, controlTimeout)
	defer cancel()
	err = read(ctx, conv)
	m.mu.Lock()
	current := !m.closed && !s.removed && s.conv == conv && s.gen == gen && s.convID == convID && s.model == model && s.effort == effort && s.contextSize == tier && s.stage == StageActive
	m.mu.Unlock()
	if !current {
		return newError(http.StatusConflict, "the Thread or model selection changed; reopen context breakdown")
	}
	if errors.Is(err, agentapi.ErrUnsupported) {
		return newError(http.StatusConflict, "this runtime does not support context breakdown")
	}
	if errors.Is(err, agentapi.ErrClosed) {
		return newError(http.StatusConflict, "the Thread's context is no longer available")
	}
	if err != nil {
		return newError(http.StatusBadGateway, "the provider could not read context breakdown")
	}
	return nil
}

func (s *Server) handleContextBreakdown(w http.ResponseWriter, r *http.Request) {
	attribution, prefix := r.URL.Query().Get("attribution"), r.URL.Query().Get("prefix")
	if attribution != "" && attribution != "true" {
		writeError(w, http.StatusBadRequest, "attribution must be true when specified")
		return
	}
	if prefix != "" && (prefix != "true" || attribution != "") {
		writeError(w, http.StatusBadRequest, "prefix must be true and alone when specified")
		return
	}
	if prefix == "true" {
		out, err := s.m.ContextPrefix(r.Context(), r.PathValue("id"))
		if err != nil {
			writeFailure(w, err)
			return
		}
		writeJSON(w, http.StatusOK, ContextBreakdown{Prefix: out})
		return
	}
	out, err := s.m.ContextBreakdown(r.Context(), r.PathValue("id"), attribution == "true")
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleContextHeaviest(w http.ResponseWriter, r *http.Request) {
	out, err := s.m.ContextHeaviest(r.Context(), r.PathValue("id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Heaviest *agentapi.ContextHeaviest `json:"heaviest"`
	}{out})
}
