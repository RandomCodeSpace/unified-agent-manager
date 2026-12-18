package backup

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"fmt"

	"golang.org/x/crypto/scrypt"
)

// ErrWrongPassphrase is a passphrase that does not open the secrets, or
// secrets that do not belong to the manifest given.
var ErrWrongPassphrase = errors.New("the passphrase does not open the keys and tokens")

// Sealed secrets: a version byte, log2 of scrypt's N, a random salt, then
// AES-256-GCM with a random nonce over the plaintext.
const (
	sealVersion = 1
	saltBytes   = 16
	// DefaultLogN is scrypt's cost, N = 2^17, with r = 8 and p = 1.
	DefaultLogN = 17
	// maxLogN refuses a blob whose cost would need too much memory.
	maxLogN = 18
	minLogN = 10
)

// SealLogN is the cost Seal uses. Tests lower it before any Seal runs;
// nothing else changes it.
var SealLogN = DefaultLogN

// aeadFor is AES-256-GCM under the key scrypt derives from passphrase.
func aeadFor(passphrase string, salt []byte, logN int) (cipher.AEAD, error) {
	key, err := scrypt.Key([]byte(passphrase), salt, 1<<logN, 8, 1, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

// Seal encrypts plain with a key derived from passphrase, binding aad.
func Seal(passphrase string, aad, plain []byte) ([]byte, error) {
	return seal(passphrase, aad, plain, SealLogN)
}

func seal(passphrase string, aad, plain []byte, logN int) ([]byte, error) {
	if logN < minLogN || logN > maxLogN {
		return nil, fmt.Errorf("scrypt cost 2^%d is out of range", logN)
	}
	salt := make([]byte, saltBytes)
	_, _ = rand.Read(salt) // crypto/rand.Read never returns an error; it crashes instead.
	aead, err := aeadFor(passphrase, salt, logN)
	if err != nil {
		return nil, err
	}
	out := append([]byte{sealVersion, byte(logN)}, salt...) // #nosec G115 -- logN is checked to be minLogN to maxLogN above.
	return aead.Seal(out, nil, plain, aad), nil             // #nosec G407 -- NewGCMWithRandomNonce draws a fresh nonce itself and requires an empty one here.
}

// Open decrypts a blob Seal made with passphrase and aad.
func Open(passphrase string, aad, blob []byte) ([]byte, error) {
	if len(blob) < 2+saltBytes || blob[0] != sealVersion {
		return nil, errors.New("the keys and tokens are not in a format this UAM reads")
	}
	logN := int(blob[1])
	if logN < minLogN || logN > maxLogN {
		return nil, fmt.Errorf("the keys and tokens use a cost of 2^%d, which this UAM does not accept", logN)
	}
	aead, err := aeadFor(passphrase, blob[2:2+saltBytes], logN)
	if err != nil {
		return nil, err
	}
	plain, err := aead.Open(nil, nil, blob[2+saltBytes:], aad)
	if err != nil {
		return nil, ErrWrongPassphrase
	}
	return plain, nil
}
