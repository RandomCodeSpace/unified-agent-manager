package feature

import "testing"

func TestRedactLog(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ in, want string }{
		{"export GITLAB_TOKEN=abc123def", "export GITLAB_TOKEN=[redacted]"},
		{"DB_PASSWORD: 'two words'", "DB_PASSWORD: [redacted]"},
		{`{"client_secret": "s3cr3t value"}`, `{"client_secret": [redacted]}`},
		{"--api-key=xyz --verbose", "--api-key=[redacted] --verbose"},
		{"AWS_SECRET_ACCESS_KEY=AbCd/123", "AWS_SECRET_ACCESS_KEY=[redacted]"},
		{"PRIVATE-TOKEN: abcdefgh12345", "PRIVATE-TOKEN: [redacted]"},
		{"CI_JOB_TOKEN=zxcvbnmasdfghjkl", "CI_JOB_TOKEN=[redacted]"},
		{"Authorization: Bearer eyJhbGciOi.payload.sig", "Authorization: [redacted]"},
		{"curl -H 'authorization: Basic dXNlcjpwYXNz'", "curl -H 'authorization: [redacted]"},
		{"using Bearer abcdefgh123456 now", "using Bearer [redacted] now"},
		{"cloning with glpat-AbCdEf1234567890xyz done", "cloning with [redacted] done"},
		{"tokens glptt-0123456789abcdef gldt-0123456789abcdef glrt-0123456789abcdef glcbt-64_0123456789abcdef", "tokens [redacted] [redacted] [redacted] [redacted]"},
		{"tokens gljsrt-0123456789abcdef glhcat-0123456789abcdef", "tokens [redacted] [redacted]"},
		{"register GR1348941AbCdEf123456", "register [redacted]"},
		{"git clone https://gitlab-ci-token:abc123@gitlab.example.com/g/p.git", "git clone https://gitlab-ci-token:[redacted]@gitlab.example.com/g/p.git"},
		{"a\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\nxyz\n-----END RSA PRIVATE KEY-----\nb", "a\n-----BEGIN RSA PRIVATE KEY-----[redacted]\nb"},
		{"-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl", "-----BEGIN OPENSSH PRIVATE KEY-----[redacted]"},
		{"password:\nnext line kept", "password:\nnext line kept"},
		{"$ go test ./...\nok  example.com/pkg  0.2s\nFAIL: expected 2 got 3", "$ go test ./...\nok  example.com/pkg  0.2s\nFAIL: expected 2 got 3"},
	} {
		if got := RedactLog(tc.in); got != tc.want {
			t.Errorf("RedactLog(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestRedactDiff(t *testing.T) {
	t.Parallel()
	const secret = "abcd1234efgh"
	for in, want := range map[string]string{
		"+api_key: " + secret:                        "+api_key: [redacted]",
		"-  - api_key: " + secret + "  # the old":    "-  - api_key: [redacted]  # the old",
		"+export PASSWORD=" + secret:                 "+export PASSWORD=[redacted]",
		"+DB_PASSWORD=correct-horse":                 "+DB_PASSWORD=[redacted]",
		"+ENV API_TOKEN=" + secret:                   "+ENV API_TOKEN=[redacted]",
		"+const token = `" + secret + "`":            "+const token = `[redacted]`",
		"+\"password\": \"" + secret + "\",":         "+\"password\": \"[redacted]\",",
		"+curl -H 'Authorization: " + secret:         "+curl -H 'Authorization: [redacted]",
		"+const h = \"Bearer " + secret + "\"":       "+const h = \"Bearer [redacted]\"",
		"+token := read()":                           "+token := read()",
		"+	token = newToken":                         "+	token = newToken",
		"+authorization := r.Header.Get(\"X-Auth\")": "+authorization := r.Header.Get(\"X-Auth\")",
		"+password=ask(question)":                    "+password=ask(question)",
		"+export TOKEN=$OTHER_TOKEN":                 "+export TOKEN=$OTHER_TOKEN",
		"+	Password: hunter.Password,":               "+	Password: hunter.Password,",
		"+  token: string;":                          "+  token: string;",
		"+max_tokens: 4096":                          "+max_tokens: 4096",
	} {
		if got := RedactDiff(" a\n" + in + "\n b\n"); got != " a\n"+want+"\n b\n" {
			t.Errorf("%q = %q, want %q", in, got, want)
		}
	}
}
