//go:build !race

package web

// raceDetector says that the tests run with it: it needs far more memory.
const raceDetector = false
