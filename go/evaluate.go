package lima

import (
	"sort"
	"strings"
)

type selection struct {
	value  *value
	budget int
	via    *token
}

type completion struct {
	value    *value
	resolved bool
}

type shapeKey struct {
	id     int
	budget int
}

type replacement struct {
	text string
	size int
}

// An unresolved token, and the value it selected when it selected one.
type missing struct {
	site   *token
	target *value
}

// An incomplete value at its own site. Keep the required children and selected targets so a hard failure can block
// its callers even across a cycle.
type demand struct {
	requires []int
	missing  []missing
	hard     *failure
	size     int
	success  *token
}

type evaluation struct {
	document         *value
	partials         *value
	ids              *nodes
	strict           bool
	insertions       map[int]*insertion
	unfinishedKinds  map[int]bool
	unfinishedValues map[int]bool
	completed        [maxEdges + 1]map[int]completion
	shapes           map[shapeKey]bool
	texts            map[*value]replacement
	shapeScans       int
	renders          int
	// The demands by the identifier of their value, and those identifiers in the order the demands arose.
	demands  map[int]*demand
	demanded []int
}

func (state *evaluation) demand(id int, demand *demand) {
	if _, known := state.demands[id]; !known {
		state.demanded = append(state.demanded, id)
	}
	state.demands[id] = demand
}

// The token of a string that is one reference and nothing else, or nil.
func pure(v *value) *token {
	if v.kind == kindString && !v.quoted && len(v.tokens) == 1 {
		token := v.tokens[0]
		if (token.kind == tokenDocument || token.kind == tokenPartial) && v.text == token.token {
			return token
		}
	}
	return nil
}

// §9.2 steps 1–2. Selecting a field needs only the mapping's outer kind. Returns nil when the token selects nothing.
func selectTarget(state *evaluation, token *token, budget int) *selection {
	if budget == 0 {
		return nil
	}
	namespace := state.document
	if token.kind == tokenPartial {
		namespace = state.partials
	}
	root := namespace.entries[token.path[0]]
	if root == nil {
		return nil
	}
	current := &selection{value: root, budget: budget - 1}
	for _, name := range token.path[1:] {
		seen := expose(state, current)
		if seen == nil || seen.value.kind != kindMapping {
			return nil
		}
		member := seen.value.entries[name]
		if member == nil {
			return nil
		}
		current = &selection{value: member, budget: seen.budget, via: seen.via}
	}
	return current
}

// The value a selection stands for once the pure references it consists of are followed, or nil.
func expose(state *evaluation, selected *selection) *selection {
	alias := pure(selected.value)
	if alias == nil {
		return selected
	}
	id := selected.value.id
	if state.unfinishedKinds[id] {
		return nil
	}
	state.unfinishedKinds[id] = true
	var target *selection
	if next := selectTarget(state, alias, selected.budget); next != nil {
		target = expose(state, next)
	}
	delete(state.unfinishedKinds, id)
	if target == nil {
		return nil
	}
	return &selection{value: target.value, budget: target.budget,
		via: earliestSite(earliestSite(selected.via, alias), target.via)}
}

// §9.3 steps 1–2. A later element can decide shape after an unresolved one.
// The shape depends on the array and the budget left after exposing it.
func invalidShape(state *evaluation, selected *selection) bool {
	outer := expose(state, selected)
	if outer == nil {
		return false
	}
	if outer.value.kind != kindArray {
		return outer.value.kind == kindMapping
	}
	key := shapeKey{id: outer.value.id, budget: outer.budget}
	if known, found := state.shapes[key]; found {
		return known
	}
	invalid := scanShape(state, outer)
	state.shapes[key] = invalid
	return invalid
}

func scanShape(state *evaluation, outer *selection) bool {
	state.shapeScans++
	for _, item := range outer.value.items {
		element := expose(state, &selection{value: item, budget: outer.budget})
		if element != nil && (element.value.kind == kindArray || element.value.kind == kindMapping) {
			return true
		}
	}
	return false
}

// §9.3 step 3. Shape and completeness have established a scalar or an array of scalars.
func asText(state *evaluation, value *value) (string, int) {
	// A slice cannot be a map key. Each array copy's insertion points to the completed node whose slice it shares.
	backing := value
	if inserted := state.insertions[value.id]; inserted != nil {
		backing = inserted.source
	}
	known, found := state.texts[backing]
	if !found {
		text, size := render(state, backing)
		known = replacement{text, size}
		state.texts[backing] = known
	}
	return known.text, known.size
}

// Stop before joining an oversized replacement.
func render(state *evaluation, value *value) (text string, size int) {
	state.renders++
	if value.kind != kindArray {
		text = scalarText(value)
		return text, codePointCount(text)
	}
	parts := make([]string, 0, len(value.items))
	for _, element := range value.items {
		part := scalarText(element)
		size += codePointCount(part)
		if len(parts) > 0 {
			size += 2
		}
		if size > maxStringLength {
			return "", size
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, ", "), size
}

func substitute(state *evaluation, source *value, budget int) completion {
	ownSite := budget == maxEdges
	isPure := pure(source) != nil
	var parts []string
	var unresolved []missing
	end, size, retained := 0, 0, 0
	var success *token
	var hard *failure
	for _, token := range source.tokens {
		literal := source.text[end:token.start]
		size += codePointCount(literal)
		parts = append(parts, literal)
		end = token.end
		if token.kind == tokenEscape || token.kind == tokenInvalid {
			text := token.token
			if token.kind == tokenEscape {
				text = "$"
			}
			parts = append(parts, text)
			size += len(text)
			continue
		}
		target := selectTarget(state, token, budget)
		if !isPure && target != nil && invalidShape(state, target) {
			hard = earlier(hard, &failure{failInterpolation, token})
			continue
		}
		var result completion
		if target != nil {
			result = complete(state, target.value, target.budget)
		}
		if !result.resolved {
			miss := missing{site: token}
			if target != nil {
				miss.target = target.value
			}
			unresolved = append(unresolved, miss)
			if ownSite && !state.strict {
				retained += codePointCount(token.token)
				parts = append(parts, token.token)
			}
		} else if isPure {
			copied := *result.value
			copied.id = state.ids.nextID
			state.ids.nextID++
			prior := state.insertions[result.value.id]
			participant := earliestSite(token, target.via)
			if copied.kind == kindArray || copied.kind == kindMapping {
				inserted := &insertion{source: result.value, site: token, participant: participant}
				if prior != nil {
					inserted.source = prior.source
					inserted.participant = earliestSite(participant, prior.participant)
				}
				state.insertions[copied.id] = inserted
			}
			return completion{value: &copied, resolved: true}
		} else {
			replacement, length := asText(state, result.value)
			if success == nil {
				success = token
			}
			size += length
			if size+retained <= maxStringLength {
				parts = append(parts, replacement)
			}
		}
	}
	tail := source.text[end:]
	size += codePointCount(tail)
	if size > maxStringLength {
		hard = earlier(hard, &failure{failLength, success})
	}
	resolved := hard == nil && len(unresolved) == 0
	if ownSite && !resolved {
		var requires []int
		for _, miss := range unresolved {
			if miss.target != nil {
				requires = append(requires, miss.target.id)
			}
		}
		state.demand(source.id, &demand{requires: requires, missing: unresolved, hard: hard, size: size, success: success})
	}
	if hard != nil || size+retained > maxStringLength {
		return completion{value: state.ids.null(), resolved: false}
	}
	parts = append(parts, tail)
	return completion{value: state.ids.string(strings.Join(parts, "")), resolved: resolved}
}

func completeChild(state *evaluation, child *value, budget int, requires *[]int) *value {
	result := complete(state, child, budget)
	if !result.resolved {
		*requires = append(*requires, child.id)
	}
	return result.value
}

// §9.2 steps 3–4. A trial supplies a copy only when every required branch completes with its remaining budget.
// Diagnostics belong to full-budget sites.
func complete(state *evaluation, source *value, budget int) completion {
	cache := state.completed[budget]
	if known, found := cache[source.id]; found {
		return known
	}
	if state.unfinishedValues[source.id] {
		return completion{value: source, resolved: false}
	}
	state.unfinishedValues[source.id] = true
	var result completion
	switch {
	case source.kind == kindArray || source.kind == kindMapping:
		var requires []int
		var value *value
		if source.kind == kindArray {
			value = state.ids.sequence()
			for _, item := range source.items {
				value.items = append(value.items, completeChild(state, item, budget, &requires))
			}
		} else {
			value = state.ids.mapping()
			for _, key := range source.keys {
				value.set(key, completeChild(state, source.entries[key], budget, &requires))
			}
		}
		result = completion{value: value, resolved: len(requires) == 0}
		if budget == maxEdges && !result.resolved {
			state.demand(source.id, &demand{requires: requires})
		}
	case source.kind == kindString && len(source.tokens) > 0:
		result = substitute(state, source, budget)
	default:
		result = completion{value: source, resolved: true}
	}
	delete(state.unfinishedValues, source.id)
	cache[source.id] = result
	return result
}

// Visit strongly connected components in dependency-first order (Kosaraju). A chain of blocked callers can be much
// longer than the trial edge budget.
func dependencyGroups(state *evaluation) [][]int {
	demands := state.demands
	callers := map[int][]int{}
	for _, id := range state.demanded {
		for _, target := range demands[id].requires {
			if _, demanded := demands[target]; demanded {
				callers[target] = append(callers[target], id)
			}
		}
	}

	type visit struct {
		id   int
		done bool
	}
	var finished []int
	seen := map[int]bool{}
	for _, root := range state.demanded {
		stack := []visit{{id: root}}
		for len(stack) > 0 {
			top := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if top.done {
				finished = append(finished, top.id)
			} else if !seen[top.id] {
				seen[top.id] = true
				stack = append(stack, visit{id: top.id, done: true})
				for _, caller := range callers[top.id] {
					stack = append(stack, visit{id: caller})
				}
			}
		}
	}
	seen = map[int]bool{}
	var groups [][]int
	for i := len(finished) - 1; i >= 0; i-- {
		root := finished[i]
		if seen[root] {
			continue
		}
		var group []int
		stack := []int{root}
		for len(stack) > 0 {
			id := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if seen[id] {
				continue
			}
			seen[id] = true
			group = append(group, id)
			for _, target := range demands[id].requires {
				if _, demanded := demands[target]; demanded {
					stack = append(stack, target)
				}
			}
		}
		groups = append(groups, group)
	}
	return groups
}

// §9.2 step 5 and §9.4 step 2. External blockers are already known when a group is visited. A cause on any member
// blocks the whole group.
func diagnose(state *evaluation) *failure {
	blocked := map[int]bool{}
	var selected *failure
	for _, group := range dependencyGroups(state) {
		members := map[int]bool{}
		for _, id := range group {
			members[id] = true
		}
		var hard, cyclicOverflow, cyclicMiss *failure
		blockedByChild := false
		for _, id := range group {
			demand := state.demands[id]
			hard = earlier(hard, demand.hard)
			for _, target := range demand.requires {
				if blocked[target] {
					blockedByChild = true
				}
			}
			size, cyclicSize := demand.size, 0
			for _, miss := range demand.missing {
				if miss.target != nil && blocked[miss.target.id] {
					continue
				}
				cyclic := miss.target != nil && members[miss.target.id]
				if state.strict {
					unresolved := &failure{failUnresolved, miss.site}
					if cyclic {
						cyclicMiss = earlier(cyclicMiss, unresolved)
					} else {
						selected = earlier(selected, unresolved)
					}
				} else if cyclic {
					cyclicSize += codePointCount(miss.site.token)
				} else {
					size += codePointCount(miss.site.token)
				}
			}
			if demand.success != nil && size+cyclicSize > maxStringLength {
				overflow := &failure{failLength, demand.success}
				if size > maxStringLength {
					hard = earlier(hard, overflow)
				} else {
					cyclicOverflow = earlier(cyclicOverflow, overflow)
				}
			}
		}
		// With no independent cause, recover the cyclic spellings at their own sites. A resulting overflow keeps its
		// originating position.
		if !blockedByChild && hard == nil {
			hard = cyclicOverflow
		}
		if blockedByChild || hard != nil {
			for _, id := range group {
				blocked[id] = true
			}
		} else {
			selected = earlier(selected, cyclicMiss)
		}
		selected = earlier(selected, hard)
	}
	return selected
}

func newEvaluation(document, partials *value, ctx *reader) *evaluation {
	state := &evaluation{document: document, partials: partials, ids: &ctx.nodes, strict: ctx.strict,
		insertions: map[int]*insertion{}, unfinishedKinds: map[int]bool{}, unfinishedValues: map[int]bool{},
		shapes: map[shapeKey]bool{}, texts: map[*value]replacement{}, demands: map[int]*demand{}}
	for budget := range state.completed {
		state.completed[budget] = map[int]completion{}
	}
	return state
}

// §9. Resolve the references of a document against it and the partials. ctx supplies the identifiers of new nodes.
func evaluate(document, partials *value, ctx *reader) *value {
	state := newEvaluation(document, partials, ctx)
	result := complete(state, state.document, maxEdges)
	var initial *failure
	if !result.resolved {
		initial = diagnose(state)
	}
	checkResult(result.value, state.insertions, initial)
	// §9.4 step 6. The returned value keeps the spelling of each unresolved token. Each such recovery warns.
	if ctx.onWarning != nil {
		var kept []*token
		for _, id := range state.demanded {
			for _, miss := range state.demands[id].missing {
				kept = append(kept, miss.site)
			}
		}
		sort.SliceStable(kept, func(i, j int) bool { return compareSites(kept[i], kept[j]) < 0 })
		for i, column := range withColumns(kept) {
			ctx.warn(diagnosticOf(failUnresolved, kept[i], column))
		}
	}
	return result.value
}
