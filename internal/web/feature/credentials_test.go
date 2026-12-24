package feature

import "testing"

func TestCredentialName(t *testing.T) {
	t.Parallel()
	for path, want := range map[string]bool{
		".env":                       true,
		"app/.env":                   true,
		"deploy/.env.production":     true,
		"certs/server.pem":           true,
		"tls.key":                    true,
		".local.key":                 true,
		"copy [1].token":             true,
		"cert.PFX":                   true,
		"/home/u/.ssh/config":        true,
		"/home/u/.SSH":               true,
		"/home/u/.gnupg/pubring.kbx": true,
		"/home/u/.aws/credentials":   true,
		"/home/u/.kube/config":       true,
		"backup/id_rsa":              true,
		"id_ed25519.pub":             true,
		"/home/u/.netrc":             true,
		"/home/u/.git-credentials":   true,
		"run/.token":                 true,
		"gcloud/credentials.json":    true,
		".ssh/.env.example":          true,
		".env.example":               false,
		"app/.env.local.sample":      false,
		".envrc":                     false,
		"env.go":                     false,
		"token":                      false,
		"token.go":                   false,
		"internal/tokenizer":         false,
		"credentials.md":             false,
		"docs/keys.md":               false,
		"ssh/config":                 false,
		"a.keystore.md":              false,
		"":                           false,
	} {
		if got := CredentialName(path); got != want {
			t.Errorf("CredentialName(%q) = %v, want %v", path, got, want)
		}
	}
}
