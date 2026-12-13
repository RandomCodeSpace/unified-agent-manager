package web

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The key is resolved by endpointKey for this connection only. Neither
// endpoint errors nor generated text are passed through to the caller.
type modelEndpoint struct {
	baseURL, wireAPI string
	model            string
	key              string
	systemOne        bool
}

func (e modelEndpoint) postJSON(ctx context.Context, path string, payload any) ([]byte, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSuffix(e.baseURL, "/")+path, bytes.NewReader(body))
	if err != nil {
		return nil, newError(400, "invalid model endpoint")
	}
	req.Header.Set("Authorization", "Bearer "+e.key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := discoverClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, newError(502, "could not reach the model endpoint without redirects")
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode/100 != 2 {
		return nil, newError(502, "endpoint returned %d %s for %s", resp.StatusCode, http.StatusText(resp.StatusCode), path)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxDiscoverBytes+1))
	if err != nil || len(data) > maxDiscoverBytes {
		return nil, newError(502, "could not read the model response within 1 MiB")
	}
	return data, nil
}

func (e modelEndpoint) reportUsage(usage func(agentapi.UtilityUsage), in, out int64) {
	if usage != nil && (in > 0 || out > 0) {
		usage(agentapi.UtilityUsage{InputTokens: in, OutputTokens: out, Tokens: []agentapi.TokenUsage{{Model: e.model, Input: in, Output: out}}})
	}
}

func (e modelEndpoint) complete(ctx context.Context, instructions, input string, usage func(agentapi.UtilityUsage)) (string, error) {
	responses := e.wireAPI == "responses"
	user := map[string]any{"role": "user", "content": input}
	path := "/chat/completions"
	payload := map[string]any{"model": e.model}
	if responses {
		path = "/responses"
		payload["instructions"] = instructions
		payload["input"] = []any{user}
		payload["store"] = false
		payload["max_output_tokens"] = 1024
	} else {
		payload["messages"] = []any{map[string]string{"role": "system", "content": instructions}, user}
		payload["max_completion_tokens"] = 1024
	}
	data, err := e.postJSON(ctx, path, payload)
	if err != nil {
		return "", err
	}
	var result struct {
		Choices []struct{ Message struct{ Content string } }
		Output  []struct{ Content []struct{ Type, Text string } }
		Usage   struct {
			Prompt     int64 `json:"prompt_tokens"`
			Completion int64 `json:"completion_tokens"`
			Input      int64 `json:"input_tokens"`
			Output     int64 `json:"output_tokens"`
		}
	}
	if json.Unmarshal(data, &result) != nil {
		return "", newError(502, "invalid JSON from %s", path)
	}
	if responses {
		e.reportUsage(usage, result.Usage.Input, result.Usage.Output)
	} else {
		e.reportUsage(usage, result.Usage.Prompt, result.Usage.Completion)
	}
	if !responses && len(result.Choices) > 0 && result.Choices[0].Message.Content != "" {
		return result.Choices[0].Message.Content, nil
	}
	if responses {
		for _, item := range result.Output {
			for _, part := range item.Content {
				if part.Type == "output_text" && part.Text != "" {
					return part.Text, nil
				}
			}
		}
	}
	return "", newError(502, "no model text in the response from %s", path)
}
