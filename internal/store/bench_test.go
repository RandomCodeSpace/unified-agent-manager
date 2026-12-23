package store

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const benchSessions = 250

// benchConfig is a web service's state with n Threads of about 4 KB each,
// with three turn timings and the usual WebState.
func benchConfig(n int) Config {
	base := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	cfg := DefaultConfig()
	cfg.WebProjects = map[string]WebProject{}
	for p := range 5 {
		id := fmt.Sprintf("project%02d", p)
		cfg.WebProjects[id] = WebProject{ID: id, Name: "Project " + id, Dir: "/home/dev/projects/" + id, CreatedAt: base, Badge: WebBadge{Text: "P" + fmt.Sprint(p), Color: "indigo"}}
	}
	cfg.WebSettings = WebSettings{SendDefault: WebSendQueue, WebSwitches: WebSwitches{ThreadMessages: true}, TaskDefaults: WebTaskDefaults{Provider: "copilot", Model: "gpt-6-luna", Effort: "high", ContextSize: "default", Mode: "safe"}}
	for i := range n {
		id := fmt.Sprintf("%08x-0000-4000-8000-%012x", i, i)
		started := base.Add(time.Duration(i) * time.Hour)
		timings := make([]TurnTiming, 3)
		for t := range timings {
			at := started.Add(time.Duration(t) * 5 * time.Minute)
			timings[t] = TurnTiming{
				ID: fmt.Sprintf("turn-%d-%d", i, t), UserItemID: fmt.Sprintf("item-%d-%d", i, t), StartedAt: at, EndedAt: at.Add(90 * time.Second), State: "completed",
				InputTokens: 48_000 + int64(t), OutputTokens: 2_100 + int64(t), GenerationMS: 61_000, Model: "gpt-6-luna", CacheReadTokens: 40_000, Calls: 7, NanoAIU: 1_250_000_000,
				Todo:    TodoCounts{Done: t, Total: 12, Open: 12 - t},
				Changes: &TurnChangeCounts{Status: "available", EventID: fmt.Sprintf("event-%d-%d", i, t), Files: 4, Additions: 120, Deletions: 30},
			}
		}
		cfg.Sessions[Key("copilot", id)] = SessionRecord{
			ID: id, Agent: "copilot", Name: fmt.Sprintf("thread %d", i), Prompt: strings.Repeat("Refactor the store and keep every test green. ", 8),
			Mode: ModeSafe, Workdir: "/home/dev/projects/project00", SessionName: "uam-copilot-" + ShortID(id), CreatedAt: started, LastSeenAt: started.Add(time.Hour),
			Status: StatusActive, ProviderSessionID: id, Surface: SurfaceWeb,
			Web: &WebState{
				Turn: "completed", TurnTimings: timings, RequestID: "request-" + id, RequestStatus: "accepted", UpdatedAt: started.Add(time.Hour),
				ProjectID: fmt.Sprintf("project%02d", i%5), Model: "gpt-6-luna", Effort: "high", ContextSize: "default", Title: fmt.Sprintf("Speed up the store, part %d", i),
				Outcome:     strings.Repeat("Cached the decoded state and re-encoded only what changed. ", 3),
				Suggestions: &WebSuggestions{ItemID: "item-" + id, Replies: []string{"Run the benchmarks again", "Open a pull request", "Show me the diff"}},
				Context:     &WebContext{Used: 96_000, Limit: 200_000, Prompt: 90_000, Cached: 60_000},
				Place:       &WebPlace{Mode: "worktree", Branch: "uam/speed-up-" + ShortID(id), Base: "main", Worktree: "/home/dev/worktrees/" + ShortID(id), Named: true},
				MemoryNotes: []WebMemoryNote{{Kind: "constraint", Quote: "Keep the on-disk schema compatible.", ItemID: "item-" + id, At: started}},
			},
		}
	}
	return cfg
}

// benchStore saves a realistic benchSessions Threads (about 1 MB) and returns a Store on them with their keys.
func benchStore(b *testing.B) (*Store, []string) {
	b.Helper()
	s, err := Open(filepath.Join(b.TempDir(), "sessions.json"))
	ok(b, err)
	cfg := benchConfig(benchSessions)
	ok(b, s.Update(func(c *Config) error { *c = cfg; return nil }))
	info, err := os.Stat(s.Path())
	ok(b, err)
	if info.Size() < 900<<10 || info.Size() > 1200<<10 {
		b.Fatalf("benchmark config is %d bytes, want about 1 MB", info.Size())
	}
	keys := make([]string, 0, len(cfg.Sessions))
	for key := range cfg.Sessions {
		keys = append(keys, key)
	}
	return s, keys
}

func BenchmarkStoreLoad(b *testing.B) {
	// One long-lived Store reading a file nobody else wrote, as the web service does.
	b.Run("cache_hit", func(b *testing.B) {
		s, _ := benchStore(b)
		_, err := s.Load()
		ok(b, err)
		b.ReportAllocs()
		for b.Loop() {
			cfg, err := s.Load()
			if err != nil || len(cfg.Sessions) != benchSessions {
				b.Fatalf("load: %d sessions, %v", len(cfg.Sessions), err)
			}
		}
	})
	// A Store that has not read the file: a process start, or another writer's save.
	b.Run("cold_miss", func(b *testing.B) {
		s, _ := benchStore(b)
		b.ReportAllocs()
		for b.Loop() {
			fresh, err := Open(s.Path())
			ok(b, err)
			cfg, err := fresh.Load()
			if err != nil || len(cfg.Sessions) != benchSessions {
				b.Fatalf("load: %d sessions, %v", len(cfg.Sessions), err)
			}
		}
	})
}

// BenchmarkStoreUpdate changes one Thread's web state per save, as a turn does.
func BenchmarkStoreUpdate(b *testing.B) {
	s, keys := benchStore(b)
	base := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	b.ReportAllocs()
	for i := 0; b.Loop(); i++ {
		key := keys[i%len(keys)]
		ok(b, s.Update(func(cfg *Config) error {
			rec := cfg.Sessions[key]
			web := *rec.Web
			web.Turn = "working"
			web.UpdatedAt = base.Add(time.Duration(i) * time.Second)
			web.TurnTimings[len(web.TurnTimings)-1].OutputTokens = int64(i)
			rec.Web = &web
			cfg.Sessions[key] = rec
			return nil
		}))
	}
}

// ok fails the test or benchmark on an unexpected error.
func ok(tb testing.TB, err error) {
	tb.Helper()
	if err != nil {
		tb.Fatal(err)
	}
}
