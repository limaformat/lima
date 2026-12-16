package bench

import (
	"reflect"
	"testing"

	lima "github.com/limaformat/lima/go/v2"
	"go.yaml.in/yaml/v3"
)

var sink any

func read(b *testing.B, s Scenario) {
	b.Run(s.Name, func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			v, e := s.Read()
			if e != nil {
				b.Fatal(e)
			}
			sink = v
		}
	})
}

func BenchmarkLimaVsYAML(b *testing.B) {
	for _, s := range YAMLScenarios() {
		read(b, Scenario{Name: s.Name + "/Lima_ParseCore", Document: s.Document})
		b.Run(s.Name+"/YAML_Unmarshal", func(b *testing.B) {
			data := []byte(s.Document)
			for i := 0; i < b.N; i++ {
				var v any
				if e := yaml.Unmarshal(data, &v); e != nil {
					b.Fatal(e)
				}
				sink = v
			}
		})
	}
}

func BenchmarkWriters(b *testing.B) {
	for _, scenario := range YAMLScenarios() {
		input, err := scenario.Read()
		if err != nil {
			b.Fatal(err)
		}
		text, err := lima.StringifyCore(input)
		if err != nil {
			b.Fatal(err)
		}
		read, err := lima.ParseCore(text, lima.CoreOptions{})
		if err != nil || !reflect.DeepEqual(read, input) {
			b.Fatalf("%s: strict Core round trip differs: %v", scenario.Name, err)
		}
		b.Run(scenario.Name+"/Lima_StringifyCore", func(b *testing.B) {
			for i := 0; i < b.N; i++ {
				text, err := lima.StringifyCore(input)
				if err != nil {
					b.Fatal(err)
				}
				sink = text
			}
		})
		b.Run(scenario.Name+"/YAML_Marshal", func(b *testing.B) {
			for i := 0; i < b.N; i++ {
				text, err := yaml.Marshal(input)
				if err != nil {
					b.Fatal(err)
				}
				sink = text
			}
		})
	}
}

func BenchmarkLimaInternal(b *testing.B) {
	for _, s := range InternalScenarios() {
		read(b, s)
	}
	for _, s := range ScalingScenarios() {
		read(b, s)
	}
}

func BenchmarkLimaStrict(b *testing.B) {
	for _, s := range StrictScenarios() {
		read(b, s)
	}
	read(b, FrontMatterWithBlocks())
}

func BenchmarkErrorPaths(b *testing.B) {
	b.Run("Core strict invalid number", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			_, e := lima.ParseCore("value: 1e400\n", lima.CoreOptions{})
			sink = e
		}
	})
	b.Run("References strict unresolved", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			_, e := lima.Parse("value: ${missing}\n", lima.ParseOptions{})
			sink = e
		}
	})
}
