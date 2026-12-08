package lima_test

import (
	"fmt"
	"math"
	"math/big"
	"math/rand"
	"strings"
	"testing"

	lima "github.com/limaformat/lima/go/v2"
)

// §6 step 3 for a number with a fraction or an exponent: the exact decimal value, rounded to the nearest binary64
// value with ties to even, and a number error for an infinity or for a zero that the value is not. The reference is
// exact rational arithmetic, which shares no code with the reader.

// What §6 gives a decimal spelling: its value, or none for a number error.
func referenceFloat(t *testing.T, spelling string) (value float64, inRange bool) {
	t.Helper()
	exact, valid := new(big.Rat).SetString(spelling)
	if !valid {
		t.Fatalf("the reference cannot read %q", spelling)
	}
	nearest, _ := exact.Float64()
	if math.IsInf(nearest, 0) || nearest == 0 && exact.Sign() != 0 {
		return 0, false
	}
	if nearest == 0 {
		// A zero is positive (§6).
		return 0, true
	}
	return nearest, true
}

// A spelling as a failure shows it: a long one by its two ends and its length.
func abbreviated(spelling string) string {
	if len(spelling) <= 60 {
		return spelling
	}
	return fmt.Sprintf("%s…%s (%d characters)", spelling[:30], spelling[len(spelling)-20:], len(spelling))
}

// Read the spelling with both readers, strictly and not, as text and as bytes, and compare each reading with the
// value, or with a number error where the value is not in range.
func readsAs(t *testing.T, spelling string, value float64, inRange bool) {
	t.Helper()
	document := "n: " + spelling
	shown := abbreviated(spelling)
	for _, mode := range []lima.ParseMode{lima.ModeReferences, lima.ModeCore} {
		var warnings []lima.Diagnostic
		options := lenient(&warnings)
		options.Mode = mode
		recovered, err := lima.Parse(document, options)
		if err != nil {
			t.Fatalf("%s: the lenient call failed: %v", shown, err)
		}
		strict, err := lima.Parse([]byte(document), lima.ParseOptions{Mode: mode})
		if !inRange {
			if err == nil || fields(refusal(t, err).Diagnostic) != (lima.Diagnostic{Code: lima.InvalidNumber, Line: 1}) {
				t.Fatalf("%s: strict mode returned %v and %v, not a number error", shown, strict["n"], err)
			}
			if recovered["n"] != spelling || len(warnings) != 1 || fields(warnings[0]) != (lima.Diagnostic{Code: lima.InvalidNumber, Line: 1}) {
				t.Fatalf("%s: lenient mode returned a %T with warnings %v, not the spelling with one number warning",
					shown, recovered["n"], fieldsOf(warnings))
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s: strict mode refused %v: %v", shown, value, err)
		}
		for _, result := range []map[string]any{strict, recovered} {
			float, isFloat := result["n"].(float64)
			if !isFloat || math.Float64bits(float) != math.Float64bits(value) {
				t.Fatalf("%s: read %v (%T), not %v", shown, result["n"], result["n"], value)
			}
		}
		if len(warnings) != 0 {
			t.Fatalf("%s: lenient mode warned: %v", shown, fieldsOf(warnings))
		}
	}
}

func TestALongDecimalIsNeitherShiftedNorTruncated(t *testing.T) {
	zeros := func(count int) string { return strings.Repeat("0", count) }
	// The exact value is 10⁻⁹⁰⁰⁰⁰: a long significand does not make up for an exponent read short.
	readsAs(t, "1"+zeros(10000)+"e-100000", 0, false)
	readsAs(t, "-1"+zeros(10000)+"e-100000", 0, false)
	readsAs(t, "0."+zeros(10000)+"1e100000", 0, false)
	// The same digits in range, on either side of one.
	readsAs(t, "1"+zeros(10000)+"e-10000", 1, true)
	readsAs(t, "1"+zeros(10000)+"e-9700", 1e300, true)
	readsAs(t, "0."+zeros(10000)+"1e10001", 1, true)
	readsAs(t, "-0."+zeros(10000)+"1e9701", -1e-300, true)
	// 2⁵³ + 1 lies midway between two values. A digit after 784 zeros puts the spelling above the midpoint, and
	// its 801 digits before the exponent leave the value where it is.
	readsAs(t, "9007199254740993"+zeros(784)+"1e-785", 9007199254740994, true)
	readsAs(t, "9007199254740993"+zeros(785)+"e-785", 9007199254740992, true)
	readsAs(t, "9007199254740993."+zeros(784)+"1", 9007199254740994, true)
	// A zero has no magnitude to lose, whatever its exponent.
	readsAs(t, "0e"+strings.Repeat("9", 5000), 0, true)
	readsAs(t, "-0.000e-"+strings.Repeat("9", 5000), 0, true)
	readsAs(t, "0."+zeros(20000)+"e1", 0, true)
	// An exponent beyond any machine integer.
	readsAs(t, "1e"+strings.Repeat("9", 5000), 0, false)
	readsAs(t, "1e-"+strings.Repeat("9", 5000), 0, false)
	readsAs(t, "0."+zeros(30000)+"1e"+zeros(30000)+"30001", 1, true)
}

func TestDecimalsRoundAsExactArithmeticDoes(t *testing.T) {
	spellings := []string{"0.1", "1e308", "1.7976931348623157e308", "1.7976931348623158e308", "1.7976931348623159e308",
		"1e309", "4.9e-324", "5e-324", "2.5e-324", "2.4e-324", "1e-400", "-2e-324", "0.1e-999", "9007199254740993.0",
		"123456789012345678901234567890.5e-10", ".5", "-.5e1", "1E5", "1e+5", "0.0", "-0e0"}
	// The midpoints of binary64: of zero and the least value, of the first two values, of the two values at 2⁵³
	// and of the greatest value and the infinity. Each is written out exactly, and so are its neighbours on either
	// side, near and far: the midpoint's digits as an integer coefficient with zeros appended, less one and plus one.
	midpoints := []*big.Rat{
		new(big.Rat).SetFrac(big.NewInt(1), new(big.Int).Lsh(big.NewInt(1), 1075)),
		new(big.Rat).SetFrac(big.NewInt(3), new(big.Int).Lsh(big.NewInt(1), 1075)),
		new(big.Rat).SetInt64(1<<53 + 1),
		new(big.Rat).SetInt(new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 1024), new(big.Int).Lsh(big.NewInt(1), 970))),
	}
	powerOfTen := func(exponent int) *big.Int {
		return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(exponent)), nil)
	}
	for _, midpoint := range midpoints {
		exact := strings.TrimRight(midpoint.FloatString(1075), "0")
		if strings.HasSuffix(exact, ".") {
			exact += "0"
		}
		// The same digits without a point: the midpoint is coefficient × 10^-len(fraction).
		whole, fraction, _ := strings.Cut(exact, ".")
		coefficient, _ := new(big.Int).SetString(whole+fraction, 10)
		spellings = append(spellings, exact, "-"+exact, fmt.Sprintf("%se-%d", coefficient, len(fraction)))
		for _, zeros := range []int{1, 901} {
			scaled := new(big.Int).Mul(coefficient, powerOfTen(zeros))
			places := len(fraction) + zeros
			for _, side := range []int{-1, 1} {
				neighbour := new(big.Int).Add(scaled, big.NewInt(int64(side)))
				withPoint := new(big.Rat).SetFrac(neighbour, powerOfTen(places)).FloatString(places)
				withExponent := fmt.Sprintf("%se-%d", neighbour, places)
				for _, spelling := range []string{withPoint, withExponent} {
					// A neighbour lies on its own side of the midpoint, or the test reads another value than it says.
					if value, valid := new(big.Rat).SetString(spelling); !valid || value.Cmp(midpoint) != side {
						t.Fatalf("%s is not on side %+d of the midpoint %s", abbreviated(spelling), side, abbreviated(exact))
					}
					spellings = append(spellings, spelling)
				}
			}
		}
	}
	// Spellings of every length around the 800 digits that a decimal of binary64 can need.
	random := rand.New(rand.NewSource(1))
	digits := func(count int) string {
		text := make([]byte, count)
		for i := range text {
			text[i] = byte('0' + random.Intn(10))
		}
		return string(text)
	}
	for i := 0; i < 3000; i++ {
		whole := strings.TrimLeft(digits(random.Intn([]int{3, 20, 400, 1200}[random.Intn(4)])), "0")
		if whole == "" {
			whole = "0"
		}
		spelling := []string{"", "-"}[random.Intn(2)] + whole
		if random.Intn(2) == 0 {
			spelling += "." + digits(1+random.Intn([]int{3, 20, 400, 1200}[random.Intn(4)]))
		}
		// An exponent that brings the value near one, near either end of the range, or anywhere.
		target := []int{0, 308, 309, -323, -324, random.Intn(800) - 400}[random.Intn(6)]
		spelling += fmt.Sprintf("%s%d", []string{"e", "E", "e+"}[random.Intn(3)], target-len(whole)+random.Intn(3))
		spellings = append(spellings, strings.Replace(spelling, "e+-", "e-", 1))
	}
	for _, spelling := range spellings {
		value, inRange := referenceFloat(t, spelling)
		readsAs(t, spelling, value, inRange)
	}
}
