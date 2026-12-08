package lima

import "fmt"

type failureKind uint8

const (
	failInterpolation failureKind = iota
	failShape
	failLength
	failDepth
	failNodes
	failUnresolved
)

// §9.4 step 5. Shape takes precedence over a limit at the same insertion.
var conditions = map[failureKind]struct {
	code    LimaDiagnosticCode
	message string
}{
	failInterpolation: {InvalidInterpolation, "cannot interpolate this collection"},
	failShape:         {InvalidReferenceShape, "reference inserts an array as an array element"},
	failLength:        {ResourceLimit, fmt.Sprintf("interpolated string exceeds %d characters", maxStringLength)},
	failDepth:         {ResourceLimit, fmt.Sprintf("result depth exceeds %d", maxDepth)},
	failNodes:         {ResourceLimit, fmt.Sprintf("result node count exceeds %d", maxResultNodes)},
	failUnresolved:    {UnresolvedReference, "unresolved reference"},
}

type failure struct {
	kind failureKind
	site *token
}

func compareSites(a, b *token) int {
	if a.line.number != b.line.number {
		return a.line.number - b.line.number
	}
	return a.physical - b.physical
}

// The earlier of two sites, either of which can be nil.
func earliestSite(a, b *token) *token {
	if a == nil {
		return b
	}
	if b == nil || compareSites(a, b) <= 0 {
		return a
	}
	return b
}

// The failure at the earlier site, either of which can be nil.
func earlier(a, b *failure) *failure {
	if a == nil {
		return b
	}
	if b == nil {
		return a
	}
	order := compareSites(a.site, b.site)
	if order == 0 && b.kind == failShape {
		return b
	}
	if order <= 0 {
		return a
	}
	return b
}

type insertion struct {
	source      *value
	site        *token
	participant *token
}

type summary struct {
	nodes   int
	depth   int
	any     *token
	deepest *token
}

// Immutable logical copies share children. Sum each edge's contribution but measure each distinct node only once,
// before allocating the public tree.
type measurement struct {
	insertions map[int]*insertion
	measured   map[int]summary
	failure    *failure
}

func measure(state *measurement, v *value) summary {
	if previous, found := state.measured[v.id]; found {
		return previous
	}
	// Copies differ only in provenance. Reuse the backing root's summary too, so many copies of one wide collection
	// never rescan its edges.
	if insertion := state.insertions[v.id]; insertion != nil {
		copied := measure(state, insertion.source)
		copied.any = earliestSite(copied.any, insertion.participant)
		copied.deepest = earliestSite(copied.deepest, insertion.participant)
		state.measured[v.id] = copied
		return copied
	}
	total := summary{nodes: 1}
	if v.kind == kindMapping || v.kind == kindArray {
		total.depth = 1
		for _, child := range v.children() {
			if v.kind == kindArray && child.kind == kindArray {
				state.failure = earlier(state.failure, &failure{failShape, state.insertions[child.id].site})
			}
			s := measure(state, child)
			total.nodes = min(maxResultNodes+1, total.nodes+s.nodes)
			total.any = earliestSite(total.any, s.any)
			if s.depth+1 > total.depth {
				total.depth = s.depth + 1
				total.deepest = s.deepest
			} else if s.depth+1 == total.depth {
				total.deepest = earliestSite(total.deepest, s.deepest)
			}
		}
	}
	state.measured[v.id] = total
	return total
}

// §9.4. Refuse the result for the earliest failure among initial, a forbidden shape and the final limits.
func checkResult(root *value, insertions map[int]*insertion, initial *failure) {
	state := &measurement{measured: map[int]summary{}, insertions: insertions, failure: initial}
	total := measure(state, root)
	selected := state.failure
	if total.depth > maxDepth+1 {
		selected = earlier(selected, &failure{failDepth, total.deepest})
	}
	if total.nodes > maxResultNodes {
		selected = earlier(selected, &failure{failNodes, total.any})
	}
	if selected != nil {
		refuse(diagnosticOf(selected.kind, selected.site, withColumns([]*token{selected.site})[0]))
	}
}

// The column of each site, for sites in physical order. Code points are counted once along a line (§1).
func withColumns(sites []*token) []int {
	columns := make([]int, len(sites))
	var line *line
	offset, column := 0, 1
	for i, site := range sites {
		if site.line != line {
			line = site.line
			offset = 0
			column = 1
		}
		column += codePointCount(line.text[offset:site.physical])
		offset = site.physical
		columns[i] = column
	}
	return columns
}

func diagnosticOf(kind failureKind, site *token, column int) Diagnostic {
	condition := conditions[kind]
	line := site.line.number
	return Diagnostic{Code: condition.code, Line: line, Column: column, Token: site.token,
		Message: lineMessage(line, condition.message+": "+quoteText(site.token), "")}
}
