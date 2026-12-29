package computer

import (
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func rule(text string) store.WebComputerRule { return store.WebComputerRule{Text: text} }

func TestARuleAllowsOnlyWhatItSays(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		rule string
		yes  []string
		no   []string
	}{
		{"Get-ChildItem *", []string{
			"Get-ChildItem x", `Get-ChildItem C:\Users\me\`, `Get-ChildItem "C:\Program Files"`, `Get-ChildItem 'a b'`, "Get-ChildItem *.xlsx",
			`Get-ChildItem $HOME\Documents`, `Get-ChildItem "$env:TEMP\a b"`, "Get-ChildItem é中.txt", "Get-ChildItem you@server", `Get-ChildItem "a,b"`, "Get-ChildItem *",
		}, []string{
			"Get-ChildItem", "Get-ChildItem ", "get-childitem x", " Get-ChildItem x", "Get-ChildItem x ", "Get-ChildItem x y", "Get-ChildItemx x",
			// Another command.
			"Get-ChildItem x; Remove-Item y", "Get-ChildItem x;y", "Get-ChildItem x | Remove-Item", "Get-ChildItem x|iex", "Get-ChildItem x & calc", "Get-ChildItem x&&y",
			"Get-ChildItem x\nRemove-Item y", "Get-ChildItem x\rRemove-Item y", "Get-ChildItem x\u2028y", "Get-ChildItem x\u0085y", "Get-ChildItem x\x00y",
			"Get-ChildItem x > y", "Get-ChildItem x>y", "Get-ChildItem < x",
			// A command in the argument.
			`Get-ChildItem "$(Remove-Item y)"`, "Get-ChildItem $(calc)", "Get-ChildItem (calc)", "Get-ChildItem {calc}", "Get-ChildItem ${x}", "Get-ChildItem x`ny", "Get-ChildItem `",
			"Get-ChildItem @(calc)", "Get-ChildItem @{a=1}", "Get-ChildItem @'\nx\n'@", "Get-ChildItem @x", `Get-ChildItem "x; y"`, `Get-ChildItem "a|b"`,
			// Characters that PowerShell reads as a space, a dash or a quote.
			"Get-ChildItem x\u00a0-Recurse", "Get-ChildItem x\u2003y", "Get-ChildItem x\u3000y", "Get-ChildItem x\ufeffy", "Get-ChildItem x\u200by", "Get-ChildItem x\u202ey",
			"Get-ChildItem \u2013Recurse", "Get-ChildItem \u2014Recurse", "Get-ChildItem \u2015Recurse", "Get-ChildItem \u201cx y\u201d", "Get-ChildItem \u2018x y\u2019", "Get-ChildItem \"a\u201d b \u201cc\"", "Get-ChildItem x\u201ey",
			// Options, comments, parts of a quote.
			"Get-ChildItem -Recurse", "Get-ChildItem /s", `Get-ChildItem "-Recurse"`, "Get-ChildItem --%", "Get-ChildItem #x", `Get-ChildItem "x`, `Get-ChildItem x"y"`, `Get-ChildItem "a" "b"`, `Get-ChildItem ""`, `Get-ChildItem "a""b"`, `Get-ChildItem "it's"`,
			"Get-ChildItem x\ty", "Get-ChildItem ]-Recurse", "Get-ChildItem a,]-Recurse", "Get-ChildItem a,-x:-Recurse", `Get-ChildItem .$HOME\-Recurse`, "Get-ChildItem a,b", `Get-ChildItem "a",b`,
		}},
		{"ssh -N -L * you@server", []string{"ssh -N -L 5173:localhost:5173 you@server"}, []string{
			"ssh -N -L -oProxyCommand=calc you@server", `ssh -N -L "-oProxyCommand=calc x" you@server`, "ssh -N -L 1:a:1 -R 2:b:2 you@server", "ssh -N -L 1:a:1 me@other you@server", "ssh -N -L 1:a:1 you@server calc",
		}},
		// What comes after the * must keep its effect.
		{"git push * --dry-run", []string{"git push origin --dry-run", `git push "a b" --dry-run`}, []string{
			"git push # --dry-run", "git push origin, --dry-run", "git push , --dry-run", `git push "" --dry-run`, "git push $nothing --dry-run", `git push "$nothing" --dry-run`, "git push $x.y --dry-run",
			`git push "a b\" --dry-run`, `git push 'a b\' --dry-run`, `git push $HOME\ --dry-run`,
		}},
		{`Get-Content C:\logs\*`, []string{`Get-Content C:\logs\a.txt`, `Get-Content C:\logs\a\b.txt`}, []string{
			`Get-Content C:\logs\..\secret.txt`, `Get-Content C:\logs\a\..\..\secret.txt`, `Get-Content C:\logs\a /etc`, `Get-Content C:\logs\`, `Get-Content C:\logs\"a b"`, `Get-Content C:\logs\a,C:\secret.txt`, `Get-Content C:\logs\$HOME\x`,
		}},
		{`Get-Content C:\logs\.*`, []string{`Get-Content C:\logs\.a`}, []string{`Get-Content C:\logs\..\x`, `Get-Content C:\logs\..`}},
		{`Get-Content "C:\my logs\*"`, []string{`Get-Content "C:\my logs\a.txt"`}, []string{`Get-Content "C:\my logs\a b"`, `Get-Content "C:\my logs\a\"`, `Get-Content "C:\my logs\a" "b"`, `Get-Content "C:\my logs\$(calc)"`}},
		{"Start-Process http://localhost:*", []string{"Start-Process http://localhost:5173", "Start-Process http://localhost:5173/a?b=c#d"}, []string{
			"Start-Process http://localhost:1@example.com", "Start-Process http://localhost:5173 -Verb RunAs", "Start-Process http://localhost:5173 calc", "Start-Process http://localhost:$x",
		}},
		{"npm run **", []string{"npm run dev", "npm run dev -- --port 5173", "npm run dev http://a/#b", `npm run "a b" -x`, "npm run $x"}, []string{
			"npm run dev; calc", "npm run dev | calc", "npm run dev\ncalc", `npm run "$(calc)"`, "npm run dev # x", "npm run @x", `npm run "a`, "npm run a\u00a0b", "npm run \u201ca\u201d", "npm run a > b", "npm run `", "npm run", "npm run a,b", `npm run "a", b`,
		}},
		{"git ** --dry-run", []string{"git push origin --dry-run"}, []string{"git push # --dry-run", `git push "a\" --dry-run`, "git push\n --dry-run", "git push, --dry-run", "git push , --dry-run", "git 'a b'# --dry-run", "git ]# --dry-run", "git --% x --dry-run", "git -x: --dry-run"}},
		{"Copy-Item * *", []string{`Copy-Item a "b c"`}, []string{"Copy-Item a", "Copy-Item a -Force", "Copy-Item a b c"}},
		{"Get-Process | Select-Object *", []string{"Get-Process | Select-Object Name"}, []string{"Get-Process | Select-Object Name | iex"}},
		{"Start-Process ssh -ArgumentList '-N -L * you@server'", []string{"Start-Process ssh -ArgumentList '-N -L 1:a:1 you@server'"}, []string{
			"Start-Process ssh -ArgumentList '-N -L 'a b' you@server'", "Start-Process ssh -ArgumentList '-N -L \"a b\" you@server'", "Start-Process ssh -ArgumentList '-N -L -oProxyCommand=calc you@server'",
		}},
		{"a 'b ** c'", []string{"a 'b x y c'"}, []string{"a 'b 'x' y 'z' c'", "a 'b ' -x ' c'"}},
		{"Get-Item a,*", []string{"Get-Item a,b"}, []string{"Get-Item a,-x:-Force", "Get-Item a,b,c"}},
		{`foo 'it''s *'`, []string{`foo 'it''s x'`}, []string{`foo 'it''s "x y"'`}},
		{"$a = foo *", []string{"$a = foo x"}, []string{"$a = foo x y"}},
		{"Get-Date", []string{"Get-Date"}, []string{"Get-Date ", "Get-Date x", "Get-Date\n"}},
		{"$a = 1\nGet-Item $a", []string{"$a = 1\nGet-Item $a"}, []string{"$a = 1"}},
		// In a word or in quotes, ** stays there as * does. Only alone it is any text.
		{`Get-Content C:\logs\**`, []string{`Get-Content C:\logs\a.txt`, `Get-Content C:\logs\a b -Tail 5`, `Get-Content C:\logs\a "b c"`}, []string{
			`Get-Content C:\logs\..\x`, `Get-Content C:\logs\a -Destination ..\x`, `Get-Content C:\logs\."."\x`, `Get-Content C:\logs\'.'.\x`,
			`Get-Content C:\logs\.$x.\y`, `Get-Content C:\logs\$x`, `Get-Content C:\logs\a $x`,
		}},
		{`Get-Content "C:\my logs\**"`, []string{`Get-Content "C:\my logs\a b.txt"`}, []string{`Get-Content "C:\my logs\..\x"`, `Get-Content "C:\my logs\.$x.\y"`}},
		{`Get-Content $HOME\logs\**`, []string{`Get-Content $HOME\logs\a`}, []string{`Get-Content $HOME\logs\..\x`, `Get-Content $HOME\logs\$x`}},
		{`Get-Content **\a.txt`, []string{`Get-Content C:\logs\a.txt`, `Get-Content $HOME\logs\a.txt`}, []string{`Get-Content ..\a.txt`, `Get-Content C:\$x\a.txt`}},
		{"Start-Process http://localhost:**", []string{"Start-Process http://localhost:5173/a b"}, []string{
			"Start-Process http://localhost:1@example.com", `Start-Process http://localhost:"1 x"@example.com`, "Start-Process http://localhost:5173/../x", "Start-Process http://localhost:$x",
		}},
		{"npm run **", []string{`npm run dev ..\x`, "npm run test -- a@b $x", `npm run ."."`}, nil},
	} {
		for _, command := range c.yes {
			if !matches(rule(c.rule), command) {
				t.Errorf("%q does not allow %q", c.rule, command)
			}
		}
		for _, command := range c.no {
			if matches(rule(c.rule), command) {
				t.Errorf("%q allows %q", c.rule, command)
			}
		}
	}
	exact := store.WebComputerRule{Text: `Remove-Item C:\tmp\*`, Exact: true}
	if !matches(exact, `Remove-Item C:\tmp\*`) || matches(exact, `Remove-Item C:\tmp\x`) {
		t.Error("an exact rule reads its * as a wildcard")
	}
	rules := []store.WebComputerRule{rule("a"), rule("b *"), rule("b c")}
	if got, ok := allowing(rules, "b c"); !ok || got != rules[1] {
		t.Errorf("the rule is %v %v", got, ok)
	}
}

func TestARuleMustNameTheProgram(t *testing.T) {
	t.Parallel()
	for _, text := range []string{"*", "**", "* x", " *", "power* x", "& *", "& ** x", ". *", `& "C:\my apps"'\a *' x`, `& "C:\Program Files\*"`, `& 'C:\*' x`, "Get-Date; *", "Get-Process | *", "Get-Process | % { * }", "a; . *", "x\n*", "(*)",
		"", "  ", "a\u200bb *", "a\rb", strings.Repeat("a", maxCommand+1)} {
		if checkRule(rule(text)) == nil {
			t.Errorf("%.40q is a rule", text)
		}
		if matches(rule(text), "calc x") {
			t.Errorf("%.40q allows a command", text)
		}
	}
	for _, text := range []string{"a *", "& a *", `& "C:\Program Files\a.exe" *`, "a 'b *'", "Get-Process | Select-Object *", "a\nb *"} {
		if err := checkRule(rule(text)); err != nil {
			t.Errorf("%q: %v", text, err)
		}
	}
	if err := checkRule(store.WebComputerRule{Text: `& C:\*`, Exact: true}); err != nil {
		t.Errorf("an exact rule: %v", err)
	}
}

// A rule that PowerShell can read in another way than UAM allows only its own text.
func TestARuleThatIsNotClearIsOnlyItsText(t *testing.T) {
	t.Parallel()
	for text, command := range map[string]string{
		"git push * # --dry-run":       "git push x # --dry-run",
		"git push * <# --dry-run #>":   "git push x <# --dry-run #>",
		"<# ' #> git push * --dry-run": "<# ' #> git push x --dry-run",
		"git push # it's\ngit pull *":  "git push # it's\ngit pull x",
		"git push **#--dry-run":        `git push "x"#--dry-run`,
		`foo '"' "a * b"`:              `foo '"' "a "x -y" b"`,
		`foo "it's" * x`:               `foo "it's" -y x`,
		`foo "a *`:                     `foo "a x`,
		"foo `\" * x":                  "foo `\" y x",
		`foo "$(bar "a * b")"`:         `foo "$(bar "a x b")"`,
		`foo "a"*`:                     `foo "a"x`,
		"foo --% *":                    "foo --% x",
		"foo @'\n*\n'@":                "foo @'\nx\n'@",
		"foo \u201ca\u201d *":          "foo \u201ca\u201d x",
		"foo -y*":                      "foo -yq.w",
		"foo $x*":                      "foo $xq=",
		"foo @x*":                      "foo @xq=",
		"foo 'a'.*":                    "foo 'a'.q:",
		`foo -y=\*`:                    `foo -y=\a.b`,
		"foo (a)*":                     "foo (a)#w",
		"foo $x.*":                     "foo $x.q=",
		"$x.  * ''":                    "$x.  q= ''",
		"foo a,-y*":                    "foo a,-yq.w",
		"foo --*":                      "foo --% x",
		"1,$x = *":                     "1,$x = calc",
		"1,$x=*":                       "1,$x=calc",
		"$x = *":                       "$x = calc",
		"$x=*":                         "$x=calc",
		"[int]$x += *":                 "[int]$x += calc",
		"return *":                     "return calc",
		"foreach ($x in *) { }":        "foreach ($x in calc) { }",
	} {
		if matches(rule(text), command) {
			t.Errorf("%q allows %q", text, command)
		}
		if !matches(rule(text), text) {
			t.Errorf("%q does not allow its own text", text)
		}
	}
	if err := checkRule(rule("a * # b")); err == nil || !strings.Contains(err.Error(), "cannot have a comment") {
		t.Errorf("a comment: %v", err)
	}
	for _, text := range []string{"Start-Process http://a/#b *", `foo "# a" *`, "Get-Date # now"} {
		if err := checkRule(rule(text)); err != nil {
			t.Errorf("%q: %v", text, err)
		}
	}
}

func FuzzNoSecondCommand(f *testing.F) {
	f.Add("x; y")
	f.Add("$(x)")
	f.Fuzz(func(t *testing.T, text string) {
		for _, r := range []string{"a *", "a **", "a b*"} {
			if command := r[:len(r)-strings.Count(r, "*")] + text; !strings.Contains(text, "*") && matches(rule(r), command) && strings.ContainsAny(text, ";|&<>(){}`\n\r\u2028\u201c\u2018\u00a0") {
				t.Errorf("%q allows %q", r, command)
			}
		}
	})
}
