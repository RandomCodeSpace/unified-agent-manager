package store

import (
	"os"
	"strings"
	"sync"
)

// takenModelKeys holds the custom model keys TakeCustomModelKeys took out of
// the environment, by variable name.
var takenModelKeys sync.Map

// TakeCustomModelKeys moves the custom model keys from this process's
// environment to its memory, where CustomModelKey finds them. The service
// does so before it starts any program: git and the repository hooks it
// runs, gh, glab, project commands and the Copilot CLI inherit no key.
func TakeCustomModelKeys() {
	for _, kv := range os.Environ() {
		if name, key, _ := strings.Cut(kv, "="); strings.HasPrefix(name, CustomModelKeyPrefix) {
			takenModelKeys.Store(name, key)
			_ = os.Unsetenv(name)
		}
	}
}

// CustomModelKey returns the key in the variable name of this process's
// environment, or the one TakeCustomModelKeys took from it; "" without one.
func CustomModelKey(name string) string {
	if key := os.Getenv(name); key != "" {
		return key
	}
	key, _ := takenModelKeys.Load(name)
	s, _ := key.(string)
	return s
}
