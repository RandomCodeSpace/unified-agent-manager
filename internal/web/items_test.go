package web

import (
	"fmt"
	"reflect"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// fillValue sets everything reachable from v through pointers, slices and
// structs to a non-zero value, numbering each leaf, a nil-able pointer or
// slice included, from *leaf: leaf n gets another value instead (nil for a
// pointer or slice). Pointers and slices already set are filled in place. A
// kind it does not know panics, so a new field of such a kind fails the
// tests until it is handled here and in the comparison under test.
func fillValue(v reflect.Value, n int, leaf *int) {
	other := func() bool { *leaf++; return *leaf-1 == n }
	switch v.Kind() {
	case reflect.Pointer:
		switch {
		case other():
			v.SetZero()
		case v.IsNil():
			v.Set(reflect.New(v.Type().Elem()))
			fillValue(v.Elem(), n, leaf)
		default: // in place, through what the pointer is shared with
			fillValue(v.Elem(), n, leaf)
		}
	case reflect.Slice:
		switch {
		case other():
			v.SetZero()
		case v.Len() == 0:
			v.Set(reflect.MakeSlice(v.Type(), 1, 1))
			fillValue(v.Index(0), n, leaf)
		default:
			fillValue(v.Index(0), n, leaf)
		}
	case reflect.Struct:
		if v.Type() == reflect.TypeFor[time.Time]() {
			sec := int64(1)
			if other() {
				sec = 2
			}
			v.Set(reflect.ValueOf(time.Unix(sec, 0)))
			return
		}
		for i := range v.NumField() {
			fillValue(v.Field(i), n, leaf)
		}
	case reflect.String:
		s := "a"
		if other() {
			s = "b"
		}
		v.SetString(s)
	case reflect.Bool:
		v.SetBool(!other())
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		x := int64(1)
		if other() {
			x = 2
		}
		v.SetInt(x)
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		x := uint64(1)
		if other() {
			x = 2
		}
		v.SetUint(x)
	case reflect.Float64:
		x := 1.0
		if other() {
			x = 2
		}
		v.SetFloat(x)
	default:
		panic(fmt.Sprintf("fillValue: unhandled kind %s of %s", v.Kind(), v.Type()))
	}
}

func filledItem(n int) (agentapi.Item, int) {
	var it agentapi.Item
	leaves := 0
	fillValue(reflect.ValueOf(&it).Elem(), n, &leaves)
	return it, leaves
}

// sameItem compares every field of an item and of what it holds, as
// reflect.DeepEqual does: adding a field to agentapi.Item or a type it holds
// without comparing it fails here.
func TestSameItemComparesEveryField(t *testing.T) {
	t.Parallel()
	full, leaves := filledItem(-1)
	again, _ := filledItem(-1)
	if !reflect.DeepEqual(full, again) || !sameItem(full, again) {
		t.Fatal("equal items compare unequal")
	}
	if leaves < 50 {
		t.Fatalf("only %d leaves: fillValue does not reach the item's fields", leaves)
	}
	for n := range leaves {
		other, _ := filledItem(n)
		if reflect.DeepEqual(full, other) {
			t.Fatalf("leaf %d: fillValue left it equal", n)
		}
		if sameItem(full, other) || sameItem(other, full) {
			t.Errorf("leaf %d: sameItem ignores it: %+v", n, other)
		}
	}
	empty := full
	empty.Attachments = []agentapi.Attachment{}
	full.Attachments = nil
	if sameItem(full, empty) {
		t.Error("sameItem must tell a nil slice from an empty one, as reflect.DeepEqual does")
	}
}

// sameRow, the row check of a running tool's output and tail changes,
// agrees with projecting both rows, its shell ID search reused across a
// growing output included.
func TestToolOutputSameRowMatchesProjection(t *testing.T) {
	t.Parallel()
	tail := []agentapi.OutputLine{{Text: "x"}}
	tool := func(name, input, output string, tail []agentapi.OutputLine) agentapi.Item {
		return agentapi.Item{ID: "t", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: name, Status: agentapi.ToolRunning, Input: input, Output: output, Tail: tail}}
	}
	// Each case is a run of one tool's outputs, compared pairwise in order.
	cases := []struct {
		name, tool, input string
		outputs           []string
		tails             [][]agentapi.OutputLine
	}{
		{name: "grows plain", tool: "bash", outputs: []string{"", "a", "ab", "abc"}},
		{name: "grows into a shell ID", tool: "bash", outputs: []string{"x", "x shell", "x shellId", "x shellId: ", "x shellId: 3", "x shellId: 34", "x shellId: 34>", "x shellId: 34> shellId: 5"}},
		{name: "first shell ID kept", tool: "bash", outputs: []string{"shellId: 1 ", "shellId: 1 shellId: 2", "shellId: 1 shellId: 2 more"}},
		{name: "slides", tool: "bash", outputs: []string{"shellId: 1 a", "b shellId: 2", "c", "shellId: 3", "shellId: 3"}},
		{name: "input names the shell", tool: "bash", input: `{"shellId":"9"}`, outputs: []string{"", "shellId: 1", "shellId: 2"}},
		{name: "not a command", tool: "view", outputs: []string{"", "shellId: 1", "shellId: 2"}},
		{name: "question", tool: "ask_user", outputs: []string{"", "a", "b", "b"}},
		{name: "tail", tool: "bash", outputs: []string{"a", "a", "a", "ab", "ab"}, tails: [][]agentapi.OutputLine{nil, tail, {}, {}, tail}},
	}
	for _, c := range cases {
		st := &toolOutputState{}
		for i := 1; i < len(c.outputs); i++ {
			var ta, tb []agentapi.OutputLine
			if c.tails != nil {
				ta, tb = c.tails[i-1], c.tails[i]
			}
			a, b := tool(c.tool, c.input, c.outputs[i-1], ta), tool(c.tool, c.input, c.outputs[i], tb)
			if !toolOutputOnly(a, b) {
				t.Fatalf("%s %d: not an output change", c.name, i)
			}
			want := sameCompactRow(a, b)
			grown := hasPrefixText(b.Tool.Output, a.Tool.Output)
			if got := st.sameRow(a.Tool, b.Tool, grown); got != want {
				t.Errorf("%s %d: sameRow(%q, %q) = %v, want %v", c.name, i, a.Tool.Output, b.Tool.Output, got, want)
			}
			if got := (&toolOutputState{}).sameRow(a.Tool, b.Tool, grown); got != want {
				t.Errorf("%s %d: fresh sameRow = %v, want %v", c.name, i, got, want)
			}
		}
	}
}

func TestSameTextAndPrefix(t *testing.T) {
	t.Parallel()
	long := string(make([]byte, 100))
	for _, c := range []struct{ a, b string }{{"", ""}, {"a", "a"}, {"a", "b"}, {long + "a", long + "a"}, {long + "a", long + "b"}, {"a" + long, "b" + long}, {long, long + "x"}} {
		if got := sameText(c.a, c.b); got != (c.a == c.b) {
			t.Errorf("sameText(%q, %q) = %v", c.a, c.b, got)
		}
	}
	if !hasPrefixText(long+"x", long) || hasPrefixText(long, long+"x") || hasPrefixText("b"+long+"x", "a"+long) {
		t.Error("hasPrefixText disagrees with strings.HasPrefix")
	}
}
