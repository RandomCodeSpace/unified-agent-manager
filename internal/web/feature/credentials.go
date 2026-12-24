package feature

import (
	"path"
	"slices"
	"strings"
)

// credentialFolders hold keys and sign-ins wherever they are, and
// credentialFiles are the file names that do, as patterns.
var (
	credentialFolders = []string{".ssh", ".gnupg", ".aws", ".kube"}
	credentialFiles   = []string{".env", ".env.*", ".netrc", ".git-credentials", ".pypirc", ".npmrc", ".pgpass", ".token", "credentials.json", "id_rsa*", "id_ed25519*", "id_ecdsa*", "*.pem", "*.key", "*.p12", "*.pfx", "*.token"}
)

// CredentialName reports a path, "/" between its names, whose file or a folder
// on the way to it holds credentials, whatever the case of the names. An
// example such as .env.example holds none.
func CredentialName(name string) bool {
	parts := strings.Split(strings.ToLower(name), "/")
	if slices.ContainsFunc(parts, func(p string) bool { return slices.Contains(credentialFolders, p) }) {
		return true
	}
	base := parts[len(parts)-1]
	if strings.HasPrefix(base, ".env.") && slices.Contains([]string{".example", ".sample", ".template", ".dist"}, path.Ext(base)) {
		return false
	}
	return slices.ContainsFunc(credentialFiles, func(pattern string) bool {
		ok, _ := path.Match(pattern, base)
		return ok
	})
}
