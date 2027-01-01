package web

import (
	"bytes"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// sameItem is reflect.DeepEqual for items without reflection, times
// compared as they encode, the fields that differ while a reply or a tool's
// output streams first. TestSameItemComparesEveryField fails when a field
// is left out.
func sameItem(a, b agentapi.Item) bool {
	return a.ID == b.ID && a.Kind == b.Kind && a.Partial == b.Partial && sameText(a.Text, b.Text) &&
		samePtrFunc(a.Tool, b.Tool, sameTool) && samePtrFunc(a.Completion, b.Completion, sameCompletion) &&
		samePtrFunc(a.Plan, b.Plan, samePlan) && samePtr(a.SubagentEnd, b.SubagentEnd) && samePtr(a.SubagentMessage, b.SubagentMessage) &&
		a.KeptCache == b.KeptCache && sameTime(a.Time, b.Time) && sameTime(a.EndedAt, b.EndedAt) && a.AgentID == b.AgentID &&
		a.Delivery == b.Delivery && a.SteerStatus == b.SteerStatus && sameSlice(a.Attachments, b.Attachments) &&
		sameSliceFunc(a.Images, b.Images, sameImage) && a.ImagesNote == b.ImagesNote && a.Clipped == b.Clipped
}

func sameTool(a, b *agentapi.ToolCall) bool {
	return a.Status == b.Status && sameText(a.Output, b.Output) && sameSlice(a.Tail, b.Tail) && a.Name == b.Name &&
		a.Title == b.Title && a.Input == b.Input && a.EditEventID == b.EditEventID && sameSlice(a.FileEdits, b.FileEdits) &&
		a.FileEditsTruncated == b.FileEditsTruncated && a.Progress == b.Progress && samePtr(a.ExitCode, b.ExitCode) &&
		samePtr(a.Declaration, b.Declaration) && a.Unasked == b.Unasked && a.SavedOutput == b.SavedOutput
}

func sameCompletion(a, b *agentapi.TaskCompletion) bool {
	return a.Decision == b.Decision && a.UserItemID == b.UserItemID && a.Summary == b.Summary && a.Reason == b.Reason && samePtr(a.Blocker, b.Blocker)
}

func samePlan(a, b *agentapi.PlanReview) bool {
	return a.RequestID == b.RequestID && a.Summary == b.Summary && a.Revision == b.Revision && sameSlice(a.Actions, b.Actions) &&
		a.Recommended == b.Recommended && a.Content == b.Content && a.Previous == b.Previous && a.Truncated == b.Truncated &&
		a.PreviousTruncated == b.PreviousTruncated && a.PreviousUnavailable == b.PreviousUnavailable
}

func sameImage(a, b agentapi.Image) bool {
	return a.ID == b.ID && a.MIME == b.MIME && a.Size == b.Size && a.Name == b.Name && a.SHA256 == b.SHA256 &&
		(a.Data == nil) == (b.Data == nil) && bytes.Equal(a.Data, b.Data)
}

// sameTime reports whether a and b encode alike.
func sameTime(a, b time.Time) bool { return a.Equal(b) && a.Location() == b.Location() }

// sameText is a == b, comparing a long string's end first.
func sameText(a, b string) bool {
	n := len(a)
	return n == len(b) && (n < 64 || a[n-64:] == b[n-64:]) && a == b
}

// hasPrefixText is strings.HasPrefix, comparing the prefix's end first.
func hasPrefixText(s, prefix string) bool {
	return len(s) >= len(prefix) && sameText(s[:len(prefix)], prefix)
}

func samePtr[T comparable](a, b *T) bool { return a == b || a != nil && b != nil && *a == *b }

func samePtrFunc[T any](a, b *T, eq func(a, b *T) bool) bool {
	return a == b || a != nil && b != nil && eq(a, b)
}

// sameSlice is slices.Equal telling nil from empty, as reflect.DeepEqual does.
func sameSlice[T comparable](a, b []T) bool { return (a == nil) == (b == nil) && slices.Equal(a, b) }

func sameSliceFunc[T any](a, b []T, eq func(a, b T) bool) bool {
	return (a == nil) == (b == nil) && slices.EqualFunc(a, b, eq)
}
