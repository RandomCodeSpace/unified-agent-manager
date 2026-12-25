package store

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
)

// Saved custom model (BYOM) keys, GitLab host tokens, the alert address and the
// key of the owner's computer are stored encrypted with AES-256-GCM under a random key kept in customKeyFileName beside the
// state file, owner-only. A stored value starts with sealedKeyPrefix; in memory
// the plaintext field (APIKey / Token) holds the decrypted secret, or is empty
// with the sealed and error fields set when the stored value could not be
// decrypted.
const (
	customKeyFileName = "byom.key"
	sealedKeyPrefix   = "enc1:"
)

func (s *Store) keyPath() string { return filepath.Join(filepath.Dir(s.path), customKeyFileName) }

// loadKey reads the key file; create makes one when there is none.
func (s *Store) loadKey(create bool) ([]byte, error) {
	path := s.keyPath()
	raw, err := os.ReadFile(path) // #nosec G304 -- the store's own key file beside its configured path.
	switch {
	case err == nil:
		key, err := hex.DecodeString(strings.TrimSpace(string(raw)))
		if err != nil || len(key) != 32 {
			return nil, fmt.Errorf("%s is not a 32-byte hex key", path)
		}
		return key, nil
	case errors.Is(err, fs.ErrNotExist) && create:
	default:
		return nil, err
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	if err := atomicfile.Write(path, customKeyFileName+".tmp.*", []byte(hex.EncodeToString(key)+"\n")); err != nil {
		return nil, err
	}
	return key, nil
}

func gcm(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

// sealKey encrypts plain with a fresh random nonce.
func sealKey(key []byte, plain string) (string, error) {
	aead, err := gcm(key)
	if err != nil {
		return "", err
	}
	return sealedKeyPrefix + base64.StdEncoding.EncodeToString(aead.Seal(nil, nil, []byte(plain), nil)), nil // #nosec G407 -- NewGCMWithRandomNonce draws a fresh nonce itself and requires an empty one here.
}

// openKey decrypts a value sealKey made.
func openKey(key []byte, sealed string) (string, error) {
	aead, err := gcm(key)
	if err != nil {
		return "", err
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(sealed, sealedKeyPrefix))
	if err != nil {
		return "", err
	}
	plain, err := aead.Open(nil, nil, raw, nil)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

func customModelKeyFields(m *WebCustomModel) (secret, sealed, errMsg *string) {
	return &m.APIKey, &m.SealedKey, &m.KeyError
}

func gitLabHostTokenFields(h *WebGitLabHost) (secret, sealed, errMsg *string) {
	return &h.Token, &h.SealedToken, &h.TokenError
}

// sealSecretList returns list as the state file stores it: every saved secret
// encrypted, and a secret this process could not decrypt kept as it was stored.
func sealSecretList[T any](s *Store, list []T, fields func(*T) (secret, sealed, errMsg *string), keyLabel string) ([]T, error) {
	var key []byte
	out := slices.Clone(list)
	for i := range out {
		secret, sealed, errMsg := fields(&out[i])
		switch {
		case *secret != "":
			if key == nil {
				var err error
				if key, err = s.loadKey(true); err != nil {
					return nil, fmt.Errorf("%s: %w", keyLabel, err)
				}
			}
			enc, err := sealKey(key, *secret)
			if err != nil {
				return nil, err
			}
			*secret = enc
		case *sealed != "":
			*secret = *sealed
		}
		*sealed, *errMsg = "", ""
	}
	return out, nil
}

// openSecretList decrypts the stored secrets of list in place. A secret it
// cannot decrypt is kept in the sealed field with errMsg saying why. It
// reports whether any secret was stored in clear, as before encryption.
func openSecretList[T any](s *Store, list []T, fields func(*T) (secret, sealed, errMsg *string), secretLabel, retryHint string) (plain bool) {
	var key []byte
	var keyErr error
	for i := range list {
		secret, sealed, errMsg := fields(&list[i])
		if *secret == "" {
			continue
		}
		if !strings.HasPrefix(*secret, sealedKeyPrefix) {
			plain = true
			continue
		}
		if key == nil && keyErr == nil {
			if key, keyErr = s.loadKey(false); errors.Is(keyErr, fs.ErrNotExist) {
				keyErr = fmt.Errorf("the key file %s is missing", s.keyPath())
			}
		}
		v, err := "", keyErr
		if err == nil {
			if v, err = openKey(key, *secret); err != nil {
				err = fmt.Errorf("it could not be decrypted with %s", s.keyPath())
			}
		}
		if err != nil {
			*sealed, *secret = *secret, ""
			*errMsg = fmt.Sprintf("the saved %s cannot be used: %s; %s", secretLabel, err, retryHint)
			continue
		}
		*secret = v
	}
	return plain
}

// sealCustomKeys returns list as the state file stores it: every saved key
// encrypted, and a key this process could not decrypt kept as it was stored.
func (s *Store) sealCustomKeys(list []WebCustomModel) ([]WebCustomModel, error) {
	return sealSecretList(s, list, customModelKeyFields, "custom model key file")
}

// openCustomKeys decrypts the stored keys of w in place. A key it cannot
// decrypt is kept in SealedKey with KeyError saying why.
func (s *Store) openCustomKeys(w *WebSettings) {
	openSecretList(s, w.CustomModels, customModelKeyFields, "API key", "enter the key again")
}

// sealGitLabTokens returns list as the state file stores it: every saved PAT
// encrypted, and a PAT this process could not decrypt kept as it was stored.
func (s *Store) sealGitLabTokens(list []WebGitLabHost) ([]WebGitLabHost, error) {
	return sealSecretList(s, list, gitLabHostTokenFields, "gitlab token key file")
}

// openGitLabTokens decrypts the stored GitLab host tokens of w in place. A
// token it cannot decrypt is kept in SealedToken with TokenError saying why.
// It reports whether any token was stored in clear.
func (s *Store) openGitLabTokens(w *WebSettings) (plain bool) {
	return openSecretList(s, w.GitLabHosts, gitLabHostTokenFields, "GitLab token", "enter the token again")
}

func alertURLFields(a *WebAlerts) (secret, sealed, errMsg *string) {
	return &a.URL, &a.SealedURL, &a.URLError
}

// sealAlertURL returns a as the state file stores it: the address encrypted,
// or kept as it was stored when this process could not decrypt it.
func (s *Store) sealAlertURL(a WebAlerts) (WebAlerts, error) {
	list, err := sealSecretList(s, []WebAlerts{a}, alertURLFields, "alert address key file")
	if err != nil {
		return a, err
	}
	return list[0], nil
}

// openAlertURL decrypts the stored alert address of w in place. One it cannot
// decrypt is kept in SealedURL with URLError saying why. It reports whether
// the address was stored in clear.
func (s *Store) openAlertURL(w *WebSettings) (plain bool) {
	list := []WebAlerts{w.Alerts}
	plain = openSecretList(s, list, alertURLFields, "alert address", "enter the address again")
	w.Alerts = list[0]
	return plain
}

func computerKeyFields(c *WebComputer) (secret, sealed, errMsg *string) {
	return &c.Key, &c.SealedKey, &c.KeyError
}

// sealComputerKey is sealAlertURL for the key of the owner's computer.
func (s *Store) sealComputerKey(c WebComputer) (WebComputer, error) {
	list, err := sealSecretList(s, []WebComputer{c}, computerKeyFields, "computer key file")
	if err != nil {
		return c, err
	}
	return list[0], nil
}

// openComputerKey is openAlertURL for the key of the owner's computer.
func (s *Store) openComputerKey(w *WebSettings) (plain bool) {
	list := []WebComputer{w.Computer}
	plain = openSecretList(s, list, computerKeyFields, "key of your computer", "enter the key again")
	w.Computer = list[0]
	return plain
}
