package lima

import (
	"fmt"
	"strings"
	"testing"
)

func TestRepeatedInterpolationCachesShapeAndText(t *testing.T) {
	var input strings.Builder
	input.WriteString("tags: [red, blue]\nalias: ${tags}\nother: ${tags}\n")
	for i := 0; i < 32; i++ {
		fmt.Fprintf(&input, "label%d: Tags ${tags} / ${alias} / ${other}\n", i)
	}
	ctx := &reader{strict: true, references: true}
	document, _ := readDocument(input.String(), ctx)
	state := newEvaluation(document, ctx.mapping(), ctx)
	result := complete(state, document, maxEdges)
	if !result.resolved || result.value.entries["label31"].text != "Tags red, blue / red, blue / red, blue" {
		t.Fatal("the labels did not resolve to the interpolated text")
	}
	// A direct use and a use through an alias have different budgets. Both aliases share their completed items.
	if state.shapeScans != 2 || state.renders != 2 {
		t.Fatalf("got %d shape scans and %d renders, want 2 of each", state.shapeScans, state.renders)
	}
}
