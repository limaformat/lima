package bench

import (
	"fmt"
	"strings"

	lima "github.com/limaformat/lima/go/v2"
)

// Scenario is one document and the call that reads it: through ParseCore, or through Parse with its partials when
// References is set, and in non-strict mode when Lenient is set.
type Scenario struct {
	Name, Document string
	References     bool
	Partials       map[string]any
	Lenient        bool
}

// Read makes the scenario's call.
func (s Scenario) Read() (map[string]any, error) {
	if s.References {
		return lima.Parse(s.Document, lima.ParseOptions{Partials: s.Partials, Lenient: s.Lenient})
	}
	return lima.ParseCore(s.Document, lima.CoreOptions{Lenient: s.Lenient})
}

var typical = `title: My Blog Post
slug: my-blog-post
date: 2024-03-01T09:00:00Z
draft: false
author: Alice
tags: [javascript, webdev, tutorial]
excerpt: A short excerpt about the post, nothing fancy.
readingTime: 4.5
category: Engineering
`

func YAMLScenarios() []Scenario {
	wide := "tags:\n"
	for i := 0; i < 50; i++ {
		wide += fmt.Sprintf("  - tag%d\n", i)
	}
	authors := "authors:\n"
	for i := 0; i < 10; i++ {
		authors += fmt.Sprintf("  - name: Author %d\n    email: author%d@example.com\n", i, i)
	}
	mixed := ""
	for i := 0; i < 50; i++ {
		switch i % 4 {
		case 0:
			mixed += fmt.Sprintf("key%d: %d\n", i, i)
		case 1:
			mixed += fmt.Sprintf("key%d: value %d\n", i, i)
		case 2:
			mixed += fmt.Sprintf("key%d: %t\n", i, i%2 == 0)
		default:
			mixed += fmt.Sprintf("key%d: 2024-0%d-01\n", i, (i%9)+1)
		}
	}
	return []Scenario{
		{Name: "typical blog post (9 keys, flat)", Document: typical},
		{Name: "nested author + block array of tags", Document: "title: My Blog Post\ndate: 2024-03-01\ndraft: false\nauthor:\n  name: Alice\n  email: alice@example.com\ntags:\n  - javascript\n  - webdev\n  - tutorial\n"},
		{Name: "SEO-heavy frontmatter (nested mapping, many string fields)", Document: "title: My Blog Post\ndescription: A longer description used for SEO meta tags and social previews.\nseo:\n  title: My Blog Post | My Site\n  description: A longer description used for SEO meta tags and social previews.\n  image: /images/my-blog-post/cover.png\n  canonical: https://example.com/blog/my-blog-post\nsocial:\n  twitter: \"@example\"\n  ogType: article\n"},
		{Name: "wide block array (50 tags)", Document: wide},
		{Name: "list of author objects (block sequence of mappings)", Document: authors},
		{Name: "many scalar keys, mixed types (50 keys)", Document: mixed},
	}
}

// StrictScenarios are read in strict mode, the default, where every line is checked (the same scenarios in
// TypeScript and Rust).
func StrictScenarios() []Scenario {
	blocks := "title: Feather Cat goes to town\ndate: 2026-10-28\nauthor:\n  name: Odile\n  url: https://example.com/odile\ntags:\n  - cats\n  - town\nlinks:\n  - title: Home\n    url: /\n  - title: About\n    url: /about\ndescription: |\n  A first line.\n  A second line.\ndraft: false\n"
	return []Scenario{
		{Name: "core strict typical", Document: typical},
		{Name: "core strict front matter with blocks", Document: blocks},
		{Name: "references strict typical", Document: typical, References: true},
	}
}

// FrontMatterWithBlocks is the strict scenarios' document with blocks, also read in non-strict mode for comparison.
func FrontMatterWithBlocks() Scenario {
	return Scenario{Name: "core front matter with blocks", Document: StrictScenarios()[1].Document, Lenient: true}
}

func InternalScenarios() []Scenario {
	deep := "a:\n"
	for i := 1; i <= 15; i++ {
		deep += strings.Repeat("  ", i) + "k:\n"
	}
	deep += strings.Repeat("  ", 16) + "leaf: v\n"
	keys := ""
	for i := 0; i < 128; i++ {
		keys += fmt.Sprintf("k%d: value%d\n", i, i)
	}
	wide := "items:\n"
	for i := 0; i < 1000; i++ {
		wide += fmt.Sprintf("  - item%d\n", i)
	}
	interp := ""
	for i := 0; i < 20; i++ {
		interp += fmt.Sprintf("k%d: v%d\n", i, i)
	}
	interp += "summary: "
	for i := 0; i < 20; i++ {
		interp += fmt.Sprintf("${k%d} ", i)
	}
	interp += "\n"
	big := make([]int, 1999)
	for i := range big {
		big[i] = i
	}
	partialDoc := ""
	for i := 0; i < 16; i++ {
		partialDoc += fmt.Sprintf("k%d: $(big)\n", i)
	}
	return []Scenario{
		{Name: "core typical", Document: typical, Lenient: true},
		{Name: "references no references", Document: typical, References: true, Lenient: true},
		{Name: "core German keys", Document: "größe: groß\ntítulo: spanisch\nautor*in: Alex\n"},
		{Name: "core Japanese keys", Document: "題名: 文書\n著者: 花子\n分類: 技術\n"},
		{Name: "references small document", Document: "siteName: My Site\ntitle: Hello ${siteName}!\nbyline: Written by ${author}\nauthor: Alice\ntagline: $(tagline)\n", References: true, Partials: map[string]any{"tagline": "Welcome"}},
		{Name: "core maximum nesting depth", Document: deep},
		{Name: "core 128 top-level keys", Document: keys},
		{Name: "core wide block array", Document: wide},
		{Name: "references interpolation-heavy", Document: interp, References: true},
		{Name: "references large partial copies", Document: partialDoc, References: true, Partials: map[string]any{"big": big}},
		{Name: "references single direct document reference", Document: "base: 42\ncopy: ${base}\n", References: true},
		{Name: "references partial mapping path", Document: "city: $(person.address.city)\n", References: true, Partials: map[string]any{"person": map[string]any{"address": map[string]any{"city": "London"}}}},
		{Name: "references block continuation source spans", Document: "name: Ada\ndescription: |\n  Written by\n  ^^${name} today.\n", References: true},
	}
}

// ScalingScenarios read growing documents: n keys in one mapping, and n references to one value, as far as the
// document bound allows.
func ScalingScenarios() []Scenario {
	var scenarios []Scenario
	for _, n := range []int{100, 200, 400, 800, 1600} {
		doc := "root:\n"
		for i := 0; i < n; i++ {
			doc += fmt.Sprintf("  k%d: v%d\n", i, i)
		}
		scenarios = append(scenarios, Scenario{Name: fmt.Sprintf("scaling keys/%d", n), Document: doc})
	}
	for _, n := range []int{50, 100, 200, 400, 800, 1600, 3200} {
		doc := "base: 42\nrefs:\n"
		for i := 0; i < n; i++ {
			doc += fmt.Sprintf("  k%d: ${base}\n", i)
		}
		if len(doc) <= 65536 {
			scenarios = append(scenarios, Scenario{Name: fmt.Sprintf("scaling references/%d", n), Document: doc, References: true})
		}
	}
	return scenarios
}
