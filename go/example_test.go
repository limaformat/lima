package lima_test

import (
	"errors"
	"fmt"
	"log"
	"os"
	"regexp"
	"strings"
	"testing"
)

// The import as the README shows it.
import "github.com/limaformat/lima/go/v2"

func Example() {
	text := "title: Field notes\npublished: 2026-12-07\nbyline: ${title} by $(author)"
	page, err := lima.Parse(text, lima.ParseOptions{Partials: map[string]any{"author": "Ada"}})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(page["byline"])    // Field notes by Ada
	fmt.Println(page["published"]) // 2026-12-07 00:00:00 +0000 UTC

	core, err := lima.ParseCore(text, lima.CoreOptions{})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(core["byline"]) // ${title} by $(author)

	// Output:
	// Field notes by Ada
	// 2026-12-07 00:00:00 +0000 UTC
	// ${title} by $(author)
}

func Example_errorsAndWarnings() {
	_, err := lima.Parse("a: 1\na: 2", lima.ParseOptions{})
	var refused *lima.LimaError
	if errors.As(err, &refused) {
		fmt.Println(refused.Code, refused.Line, refused.Key) // DUPLICATE_KEY 2 a
	}

	var warnings []lima.Diagnostic
	meta, err := lima.Parse("a: 1\na: 2", lima.ParseOptions{
		Lenient:   true,
		OnWarning: func(d lima.Diagnostic) { warnings = append(warnings, d) },
	})
	fmt.Println(meta, err, len(warnings)) // map[a:2] <nil> 1

	// Output:
	// DUPLICATE_KEY 2 a
	// map[a:2] <nil> 1
}

func ExampleStringifyCore() {
	document, err := lima.StringifyCore(lima.OrderedMapping{
		{Key: "title", Value: "Notes"},
		{Key: "draft", Value: false},
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Print(document)

	// Output:
	// title: Notes
	// draft: false
}

func ExampleSplitFrontMatter() {
	split := lima.SplitFrontMatter("---\ntitle: Field notes\n---\n# Field notes\n")
	if split.Kind == lima.FrontMatterPresent {
		page, err := lima.ParseCore(split.Document, lima.CoreOptions{})
		if err != nil {
			log.Fatal(err)
		}
		fmt.Println(page["title"])     // Field notes
		fmt.Printf("%q\n", split.Body) // "# Field notes\n"
	}

	// Output:
	// Field notes
	// "# Field notes\n"
}

// Lines without the indentation that sets a block apart in its file, and without empty lines.
func flush(code string) string {
	var lines []string
	for _, line := range strings.Split(code, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\n")
}

// The examples above are the README's: each Go block of the README is code of this file, so it compiles, runs and
// prints what its comments say.
func TestTheReadmeExamplesRun(t *testing.T) {
	readme, err := os.ReadFile("README.md")
	if err != nil {
		t.Fatal(err)
	}
	examples, err := os.ReadFile("example_test.go")
	if err != nil {
		t.Fatal(err)
	}
	blocks := regexp.MustCompile("(?s)```go\r?\n(.*?)```").FindAllSubmatch(readme, -1)
	if len(blocks) != 5 {
		t.Fatalf("the README has %d Go blocks, and this file holds 5", len(blocks))
	}
	for _, block := range blocks {
		if !strings.Contains(flush(string(examples)), flush(string(block[1]))) {
			t.Errorf("a Go block of the README is not code of example_test.go:\n%s", block[1])
		}
	}
}
