package store

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testPlainKey = "sk-plain-key-0123456789"

func testCustomModel() WebCustomModel {
	return WebCustomModel{Name: "acme", BaseURL: "https://acme.example/v1", ModelID: "m1", APIKey: testPlainKey}
}

func readState(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	ok(t, err)
	return string(data)
}

func TestSealKeyRoundTrip(t *testing.T) {
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i)
	}
	sealed, err := sealKey(key, testPlainKey)
	ok(t, err)
	if !strings.HasPrefix(sealed, sealedKeyPrefix) || strings.Contains(sealed, testPlainKey) {
		t.Fatalf("sealed value %q is not prefixed or still carries the key", sealed)
	}
	again, err := sealKey(key, testPlainKey)
	if err != nil || again == sealed {
		t.Fatalf("second seal reused the nonce or failed: %v", err)
	}
	for _, v := range []string{sealed, again} {
		got, err := openKey(key, v)
		if err != nil || got != testPlainKey {
			t.Fatalf("openKey = %q, %v", got, err)
		}
	}
	other := make([]byte, 32)
	if _, err := openKey(other, sealed); err == nil {
		t.Fatal("openKey succeeded with another key")
	}
}

func TestSaveStoresCustomKeyEncrypted(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	s, err := Open(path)
	ok(t, err)
	models := []WebCustomModel{testCustomModel()}
	ok(t, s.Update(func(cfg *Config) error {
		cfg.WebSettings.CustomModels = models
		return nil
	}))
	if data := readState(t, path); strings.Contains(data, testPlainKey) || !strings.Contains(data, `"api_key": "`+sealedKeyPrefix) {
		t.Fatal("state file holds the key in clear or without the sealed prefix")
	}
	info, err := os.Stat(filepath.Join(dir, customKeyFileName))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("key file: %v, mode %v", err, info.Mode())
	}
	// The caller's list is left in clear for use.
	if models[0].APIKey != testPlainKey {
		t.Fatal("Update changed the caller's key")
	}
	loaded, err := s.Load()
	ok(t, err)
	if m := loaded.WebSettings.CustomModels[0]; m.APIKey != testPlainKey || m.KeyError != "" {
		t.Fatalf("loaded key = %q, error %q", m.APIKey, m.KeyError)
	}
}

func TestLoadMigratesPlaintextCustomKey(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	legacy := fmt.Sprintf(`{"schema_version": %d, "web_settings": {"custom_models": [{"name": "acme", "base_url": "https://acme.example/v1", "model_id": "m1", "api_key_env": "", "api_key": %q}]}}`, CurrentSchemaVersion, testPlainKey)
	ok(t, os.WriteFile(path, []byte(legacy), 0o600))
	s, err := Open(path)
	ok(t, err)
	cfg, err := s.Load()
	ok(t, err)
	if m := cfg.WebSettings.CustomModels[0]; m.APIKey != testPlainKey {
		t.Fatalf("loaded key = %q", m.APIKey)
	}
	if data := readState(t, path); strings.Contains(data, testPlainKey) || !strings.Contains(data, sealedKeyPrefix) {
		t.Fatal("plaintext key was not re-saved encrypted on load")
	}
	if _, err := os.Stat(filepath.Join(dir, customKeyFileName)); err != nil {
		t.Fatal(err)
	}
}

func TestLoadWithoutKeyFileKeepsSealedKey(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	s, err := Open(path)
	ok(t, err)
	ok(t, s.Update(func(cfg *Config) error {
		cfg.WebSettings.CustomModels = []WebCustomModel{testCustomModel()}
		return nil
	}))
	keyFile := filepath.Join(dir, customKeyFileName)
	key, err := os.ReadFile(keyFile)
	ok(t, err)
	ok(t, os.Remove(keyFile))
	loaded, err := s.Load()
	ok(t, err)
	m := loaded.WebSettings.CustomModels[0]
	if m.APIKey != "" || m.SealedKey == "" || !strings.Contains(m.KeyError, "missing") {
		t.Fatalf("APIKey %q, SealedKey set %v, KeyError %q", m.APIKey, m.SealedKey != "", m.KeyError)
	}
	// A save without the key file keeps the stored value and never a plain key.
	ok(t, s.Update(func(*Config) error { return nil }))
	if data := readState(t, path); !strings.Contains(data, m.SealedKey) || strings.Contains(data, testPlainKey) {
		t.Fatal("save without the key file dropped or exposed the sealed key")
	}
	if _, err := os.Stat(keyFile); err == nil {
		t.Fatal("save without a plain key created a new key file")
	}
	ok(t, os.WriteFile(keyFile, key, 0o600))
	restored, err := s.Load()
	ok(t, err)
	if m := restored.WebSettings.CustomModels[0]; m.APIKey != testPlainKey || m.KeyError != "" {
		t.Fatalf("after restoring the key file: APIKey %q, KeyError %q", m.APIKey, m.KeyError)
	}
}

const testGitLabPAT = "glpat-plain-token-0123456789"

func testGitLabHost() WebGitLabHost {
	return WebGitLabHost{Host: "gitlab.example.com", AuthSource: "pat", Token: testGitLabPAT}
}

func TestSaveStoresGitLabTokenEncrypted(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	s, err := Open(path)
	ok(t, err)
	hosts := []WebGitLabHost{{Host: "  GitLab.Example.COM ", AuthSource: " PAT ", Token: testGitLabPAT}}
	ok(t, s.Update(func(cfg *Config) error {
		cfg.WebSettings.GitLabHosts = hosts
		return nil
	}))
	if data := readState(t, path); strings.Contains(data, testGitLabPAT) || !strings.Contains(data, `"token": "`+sealedKeyPrefix) {
		t.Fatal("state file holds the GitLab token in clear or without the sealed prefix")
	}
	info, err := os.Stat(filepath.Join(dir, customKeyFileName))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("key file: %v, mode %v", err, info.Mode())
	}
	// The caller's slice is left in clear for use.
	if hosts[0].Token != testGitLabPAT {
		t.Fatal("Update mutated the caller's GitLab host token")
	}
	loaded, err := s.Load()
	ok(t, err)
	h := loaded.WebSettings.GitLabHosts[0]
	if h.Host != "gitlab.example.com" || h.AuthSource != "pat" || h.Token != testGitLabPAT || h.SealedToken != "" || h.TokenError != "" {
		t.Fatalf("loaded GitLab host = %+v", h)
	}
}

func TestLoadMigratesPlaintextGitLabToken(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	legacy := fmt.Sprintf(`{"schema_version": %d, "web_settings": {"gitlab_hosts": [{"host": "  GitLab.Example.COM ", "auth_source": " PAT ", "token": %q}]}}`, CurrentSchemaVersion, testGitLabPAT)
	ok(t, os.WriteFile(path, []byte(legacy), 0o600))
	s, err := Open(path)
	ok(t, err)
	cfg, err := s.Load()
	ok(t, err)
	h := cfg.WebSettings.GitLabHosts[0]
	if h.Host != "gitlab.example.com" || h.AuthSource != "pat" || h.Token != testGitLabPAT || h.TokenError != "" {
		t.Fatalf("loaded GitLab host = %+v", h)
	}
	if data := readState(t, path); strings.Contains(data, testGitLabPAT) || !strings.Contains(data, `"token": "`+sealedKeyPrefix) {
		t.Fatal("plaintext GitLab token was not re-saved encrypted on load")
	}
	if _, err := os.Stat(filepath.Join(dir, customKeyFileName)); err != nil {
		t.Fatal(err)
	}
}

func TestLoadUnreadableGitLabTokenPreservesSealed(t *testing.T) {
	t.Parallel()
	t.Run("missing key file", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		path := filepath.Join(dir, "sessions.json")
		s, err := Open(path)
		ok(t, err)
		ok(t, s.Update(func(cfg *Config) error {
			cfg.WebSettings.GitLabHosts = []WebGitLabHost{testGitLabHost()}
			return nil
		}))
		keyFile := filepath.Join(dir, customKeyFileName)
		keyBytes, err := os.ReadFile(keyFile)
		ok(t, err)
		ok(t, os.Remove(keyFile))

		loaded, err := s.Load()
		ok(t, err)
		h := loaded.WebSettings.GitLabHosts[0]
		if h.Token != "" || h.SealedToken == "" || !strings.Contains(h.TokenError, "missing") {
			t.Fatalf("missing key: Token=%q SealedToken set=%v TokenError=%q", h.Token, h.SealedToken != "", h.TokenError)
		}
		// Unrelated save preserves SealedToken verbatim and never creates a new key file.
		ok(t, s.Update(func(cfg *Config) error {
			cfg.WebSettings.SendDefault = WebSendSteer
			return nil
		}))
		if data := readState(t, path); !strings.Contains(data, h.SealedToken) || strings.Contains(data, testGitLabPAT) {
			t.Fatal("unrelated save without key file dropped or exposed the sealed GitLab token")
		}
		if _, err := os.Stat(keyFile); err == nil {
			t.Fatal("unrelated save without a plain token created a new key file")
		}
		ok(t, os.WriteFile(keyFile, keyBytes, 0o600))
		restored, err := s.Load()
		ok(t, err)
		if rh := restored.WebSettings.GitLabHosts[0]; rh.Token != testGitLabPAT || rh.SealedToken != "" || rh.TokenError != "" {
			t.Fatalf("after restoring key file: %+v", rh)
		}
	})

	t.Run("wrong key file", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		path := filepath.Join(dir, "sessions.json")
		s, err := Open(path)
		ok(t, err)
		ok(t, s.Update(func(cfg *Config) error {
			cfg.WebSettings.GitLabHosts = []WebGitLabHost{testGitLabHost()}
			return nil
		}))
		keyFile := filepath.Join(dir, customKeyFileName)
		ok(t, os.WriteFile(keyFile, []byte(strings.Repeat("cd", 32)+"\n"), 0o600))

		loaded, err := s.Load()
		ok(t, err)
		h := loaded.WebSettings.GitLabHosts[0]
		if h.Token != "" || h.SealedToken == "" || h.TokenError == "" {
			t.Fatalf("wrong key: %+v", h)
		}
		ok(t, s.Update(func(cfg *Config) error {
			cfg.WebSettings.SendDefault = WebSendQueue
			return nil
		}))
		if data := readState(t, path); !strings.Contains(data, h.SealedToken) || strings.Contains(data, testGitLabPAT) {
			t.Fatal("unrelated save with wrong key dropped or exposed the sealed GitLab token")
		}
	})

	t.Run("corrupt sealed token", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		path := filepath.Join(dir, "sessions.json")
		const corruptSealed = sealedKeyPrefix + "!!!not-valid-ciphertext!!!"
		doc := fmt.Sprintf(`{"schema_version": %d, "web_settings": {"gitlab_hosts": [{"host": "gitlab.example.com", "auth_source": "pat", "token": %q}]}}`, CurrentSchemaVersion, corruptSealed)
		ok(t, os.WriteFile(path, []byte(doc), 0o600))
		ok(t, os.WriteFile(filepath.Join(dir, customKeyFileName), []byte(strings.Repeat("ef", 32)+"\n"), 0o600))

		s, err := Open(path)
		ok(t, err)
		loaded, err := s.Load()
		ok(t, err)
		h := loaded.WebSettings.GitLabHosts[0]
		if h.Token != "" || h.SealedToken != corruptSealed || h.TokenError == "" {
			t.Fatalf("corrupt sealed token: %+v", h)
		}
		ok(t, s.Update(func(cfg *Config) error {
			cfg.WebSettings.SendDefault = WebSendSteer
			return nil
		}))
		if data := readState(t, path); !strings.Contains(data, corruptSealed) {
			t.Fatalf("unrelated save dropped corrupt sealed token: %s", data)
		}
	})
}

func TestSaveGitLabHostWithoutTokenSkipsKeyFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	s, err := Open(path)
	ok(t, err)
	ok(t, s.Update(func(cfg *Config) error {
		cfg.WebSettings.GitLabHosts = []WebGitLabHost{
			{Host: "gitlab.example.com", AuthSource: "gcm"},
			{Host: "gitlab.com", AuthSource: "auto"},
		}
		return nil
	}))
	if _, err := os.Stat(filepath.Join(dir, customKeyFileName)); err == nil {
		t.Fatal("saving GitLab hosts without tokens unexpectedly created byom.key")
	}
	if data := readState(t, path); strings.Contains(data, `"token"`) {
		t.Fatalf("empty tokens should be omitted from state file: %s", data)
	}
	loaded, err := s.Load()
	ok(t, err)
	for _, h := range loaded.WebSettings.GitLabHosts {
		if h.Token != "" || h.SealedToken != "" || h.TokenError != "" {
			t.Fatalf("unexpected token state for host without PAT: %+v", h)
		}
	}
}

// unsyncedDir is a folder that takes new files but cannot be opened, so not
// synced either: a write that syncs its folder fails there.
func unsyncedDir(t *testing.T) string {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("root opens every folder")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o300); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	return dir
}

// A new key is used only once its name in the folder is on disk: keys sealed
// with one that a power loss took could never be read again.
func TestANewKeyFileSyncsItsFolder(t *testing.T) {
	t.Parallel()
	s := &Store{path: filepath.Join(unsyncedDir(t), configFileName)}
	if _, err := s.loadKey(true); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("loadKey = %v, want the folder's sync to fail", err)
	}
}

// The alert address can hold a secret, so it is kept as a key is.
func TestAlertAddressIsStoredEncrypted(t *testing.T) {
	t.Parallel()
	const address = "https://alerts.example.invalid/synthetic-topic-0001"
	dir := t.TempDir()
	path, keyFile := filepath.Join(dir, "sessions.json"), filepath.Join(dir, customKeyFileName)
	ok(t, os.WriteFile(path, fmt.Appendf(nil, `{"schema_version": %d, "web_settings": {"alerts": {"on": true, "url": %q, "skip": ["finished"]}}}`, CurrentSchemaVersion, address), 0o600))
	s, err := Open(path)
	ok(t, err)
	sealed := func() string {
		t.Helper()
		data := readState(t, path)
		if strings.Contains(data, "synthetic-topic") || !strings.Contains(data, `"url": "`+sealedKeyPrefix) {
			t.Fatal("the state file has the address in clear, or lost it")
		}
		return data
	}
	cfg, err := s.Load() // An address in clear is encrypted by the load.
	ok(t, err)
	sealed()
	if a := cfg.WebSettings.Alerts; !a.On || a.URL != address || a.SealedURL != "" || a.URLError != "" || len(a.Skip) != 1 {
		t.Fatalf("loaded alerts = %+v", a)
	}

	key, err := os.ReadFile(keyFile)
	ok(t, err)
	ok(t, os.Remove(keyFile))
	cfg, err = s.Load()
	ok(t, err)
	lost := cfg.WebSettings.Alerts
	if lost.URL != "" || lost.SealedURL == "" || !strings.Contains(lost.URLError, "enter the address again") {
		t.Fatalf("alerts without the key file = %+v", lost)
	}
	ok(t, s.Update(func(cfg *Config) error { cfg.WebSettings.SendDefault = WebSendQueue; return nil }))
	if !strings.Contains(sealed(), lost.SealedURL) {
		t.Fatal("a save without the key file changed the stored address")
	}
	ok(t, os.WriteFile(keyFile, key, 0o600))
	cfg, err = s.Load()
	ok(t, err)
	if a := cfg.WebSettings.Alerts; a.URL != address {
		t.Fatalf("alerts with the key file back = %+v", a)
	}
	ok(t, s.Update(func(cfg *Config) error { cfg.WebSettings.Alerts = WebAlerts{}; return nil }))
	if data := readState(t, path); strings.Contains(data, `"alerts"`) {
		t.Fatal("alerts that are off and empty are still in the file")
	}
}

// The key of the owner's computer is kept as the alert address is.
func TestComputerKeyIsStoredEncrypted(t *testing.T) {
	t.Parallel()
	const secret = "synthetic-computer-key-0001"
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	ok(t, os.WriteFile(path, fmt.Appendf(nil, `{"schema_version": %d, "web_settings": {"computer": {"port": 9333, "key": %q, "rules": [{"text": "a *"}]}}}`, CurrentSchemaVersion, secret), 0o600))
	s, err := Open(path)
	ok(t, err)
	cfg, err := s.Load()
	ok(t, err)
	if c := cfg.WebSettings.Computer; c.Key != secret || c.Port != 9333 || len(c.Rules) != 1 || c.KeyError != "" {
		t.Fatalf("loaded %d characters of key, port %d, rules %v", len(c.Key), c.Port, c.Rules)
	}
	if data := readState(t, path); strings.Contains(data, "synthetic-computer") || !strings.Contains(data, `"key": "`+sealedKeyPrefix) {
		t.Fatal("the state file has the key in clear, or lost it")
	}
	ok(t, os.Remove(filepath.Join(dir, customKeyFileName)))
	cfg, err = s.Load()
	ok(t, err)
	if c := cfg.WebSettings.Computer; c.Key != "" || c.SealedKey == "" || !strings.Contains(c.KeyError, "enter the key again") {
		t.Fatalf("without the key file: %d characters of key, error %q", len(c.Key), c.KeyError)
	}
}
