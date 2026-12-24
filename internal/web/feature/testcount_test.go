package feature

import "testing"

func TestCountsOfTheCommonTestSummaries(t *testing.T) {
	t.Parallel()
	for output, want := range map[string]string{
		"ok  \texample.com/a\t0.01s\nok  \texample.com/b\t0.02s\n":                                      "2 packages ok",
		"--- FAIL: TestAdd (0.00s)\nFAIL\nFAIL\texample.com/calc\t0.003s\nFAIL\n<shellId: 0 completed>": "1 package failed, 1 test failed",
		"Tests:       1 failed, 12 passed, 13 total":                                                    "12 passed, 1 failed",
		" Tests  14 passed (14)":                                 "14 passed",
		"===== 3 passed in 0.12s =====":                          "3 passed",
		"test result: ok. 4 passed; 0 failed; 0 ignored":         "4 passed",
		"# tests 5\n# pass 5\n# fail 0":                          "5 passed",
		"....\n4 passed in 0.01s\n":                              "4 passed",
		"F...\n1 failed, 3 passed in 0.03s":                      "3 passed, 1 failed",
		"1 failed, 3 passed, 2 warnings in 0.12s":                "3 passed, 1 failed",
		"3 passed, 1 error in 0.10s":                             "3 passed, 1 failed",
		"120 passed in 75.12s (0:01:15)":                         "120 passed",
		"==== 1 failed, 3 passed in 0.03s ====":                  "3 passed, 1 failed",
		"4 passed in 0.01s\n.F..\n1 failed, 3 passed in 0.02s\n": "7 passed, 1 failed",
	} {
		if got := CountTests(output); got == nil || got.Label != want {
			t.Errorf("%q: counts = %+v, want %q", output, got, want)
		}
	}
	for _, output := range []string{"nothing here", "all 3 passed in review", "3 passed in review"} {
		if got := CountTests(output); got != nil {
			t.Errorf("counts of %q = %+v", output, got)
		}
	}
}
