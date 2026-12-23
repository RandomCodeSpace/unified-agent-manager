package store

import (
	"os"
	"testing"
)

// The keys leave the environment and stay readable; a key set there later
// wins, and no other variable is touched.
func TestTakeCustomModelKeys(t *testing.T) {
	const key, other = CustomModelKeyPrefix + "TAKEN", "UAM_TEST_NOT_A_KEY"
	t.Setenv(key, "a=b")
	t.Setenv(other, "stays")
	TakeCustomModelKeys()
	if _, set := os.LookupEnv(key); set || os.Getenv(other) != "stays" {
		t.Fatalf("key set %v, other variable %q", set, os.Getenv(other))
	}
	if got := CustomModelKey(key); got != "a=b" {
		t.Fatalf("taken key = %q", got)
	}
	t.Setenv(key, "new")
	if got := CustomModelKey(key); got != "new" {
		t.Fatalf("key set again = %q", got)
	}
	if got := CustomModelKey(CustomModelKeyPrefix + "NEVER_SET"); got != "" {
		t.Fatalf("missing key = %q", got)
	}
}
