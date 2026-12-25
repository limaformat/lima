package lima

import (
	"errors"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// §6. The patterns transcribe complete lexical productions. Numeric conversion is reached only after the decimal
// grammar accepts the spelling.
var (
	number         = regexp.MustCompile(`^-?(?:(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$`)
	date           = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:Z|[+-][0-9]{2}:[0-9]{2}))?$`)
	timestampShape = regexp.MustCompile(`^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]*)?)?(?:[ \t]*(?:[Zz]|[+-](?:[0-9]{1,2}(?::[0-9]{2})?|[0-9]{4})))?$`)
	// §6 step 5. A date-time with a space for T, a fraction after the seconds, a space before the zone or an offset
	// without its colon. The groups are the day, the clock, the fraction and the zone.
	looseDateTime = regexp.MustCompile(`^([0-9]{4}-[0-9]{2}-[0-9]{2})[T ]([0-9]{2}:[0-9]{2}:[0-9]{2})(\.[0-9]*)? ?(Z|[+-][0-9]{2}:?[0-9]{2})$`)
	// YAML 1.2.2 §10.3.2, after Lima's null, boolean and decimal conversions.
	yamlScalar = regexp.MustCompile(`^(?:True|TRUE|False|FALSE|Null|NULL|0o[0-7]+|0x[0-9a-fA-F]+|[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|[+-]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$`)
	// §6 step 6. The numbers of YAML that the YAML readers read alike: with a plus sign, with a point and no digit
	// after it, and in hexadecimal. None takes an exponent.
	yamlDecimal     = regexp.MustCompile(`^(?:\+(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|[+-]?(?:0|[1-9][0-9]*)\.)$`)
	yamlHexadecimal = regexp.MustCompile(`^0x[0-9a-fA-F]+$`)
	unsupported     = regexp.MustCompile(`^(?:[&*!]|(?:>[+-]?|\|\+|[|>](?:[+-]?[1-9]|[1-9][+-]))$)`)
	// Prefix test for §6, including the three words true, false and null.
	typedPrefix = regexp.MustCompile(`(?i)^(?:[0-9+.~-]|tr|fa|nu)`)
)

const blockScalarHint = "Use a mapping key with | or |- for multiline text and ^^ to join lines, or quote a one-line string"

func daysBeforeYear(year int) int {
	y := year - 1
	return 365*y + y/4 - y/100 + y/400
}

var epoch = daysBeforeYear(1970)

// The UTC years 0001 through 9999 as seconds since the Unix epoch: the first instant, and the end of the last year.
var (
	firstInstant  = int64(-epoch) * 86400
	endOfInstants = int64(daysBeforeYear(10000)-epoch) * 86400
)

var monthStart = [...]int{0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365}

func daysBeforeMonth(year, month int) int {
	leap := year%4 == 0 && (year%100 != 0 || year%400 == 0)
	if month > 2 && leap {
		return monthStart[month-1] + 1
	}
	return monthStart[month-1]
}

// The lexical production has already checked these ASCII digits.
func twoDigits(text string, offset int) int {
	return int(text[offset]-'0')*10 + int(text[offset+1]-'0')
}

// The instant a date spelling names, when its components and its UTC year are in range.
func epochSeconds(text string) (seconds int64, valid bool) {
	year := twoDigits(text, 0)*100 + twoDigits(text, 2)
	month, day := twoDigits(text, 5), twoDigits(text, 8)
	hour, minute, second, zoneHour, zoneMinute := 0, 0, 0, 0, 0
	sign := byte('Z')
	if len(text) > 10 {
		hour = twoDigits(text, 11)
		minute = twoDigits(text, 14)
		second = twoDigits(text, 17)
		sign = text[19]
		if sign != 'Z' {
			zoneHour = twoDigits(text, 20)
			zoneMinute = twoDigits(text, 23)
		}
	}
	if year == 0 || month < 1 || month > 12 || day < 1 ||
		day > daysBeforeMonth(year, month+1)-daysBeforeMonth(year, month) ||
		hour > 23 || minute > 59 || second > 59 || zoneHour > 14 || zoneMinute > 59 || zoneHour == 14 && zoneMinute != 0 {
		return 0, false
	}
	days := daysBeforeYear(year) - epoch + daysBeforeMonth(year, month) + day - 1
	offset := zoneHour*60 + zoneMinute
	if sign == '-' {
		offset = -offset
	}
	seconds = (int64(days*24+hour)*60+int64(minute-offset))*60 + int64(second)
	return seconds, seconds >= firstInstant && seconds < endOfInstants
}

type scalarForm uint8

const (
	formNone scalarForm = iota
	formNull
	formBool
	formInt
	formFloat
	formDate
	formTimestamp
	formYAML
)

// The same scalar productions apply to values and unquoted key candidates.
func formOf(text string) scalarForm {
	switch {
	case text == "null" || text == "~":
		return formNull
	case text == "true" || text == "false":
		return formBool
	case number.MatchString(text):
		if strings.ContainsAny(text, ".eE") {
			return formFloat
		}
		return formInt
	case date.MatchString(text):
		return formDate
	case timestampShape.MatchString(text):
		return formTimestamp
	case yamlScalar.MatchString(text):
		return formYAML
	}
	return formNone
}

// §6 step 3. The integer a decimal spelling names, when it is in the safe range.
func safeInteger(text string) (integer int64, safe bool) {
	integer, err := strconv.ParseInt(text, 10, 64)
	return integer, err == nil && integer >= -maxSafeInteger && integer <= maxSafeInteger
}

func keyRequiresQuotes(text string) bool {
	switch formOf(text) {
	case formNull:
		return text != "null"
	case formInt:
		integer, safe := safeInteger(text)
		return !safe || strconv.FormatInt(integer, 10) != text
	case formFloat, formDate, formTimestamp, formYAML:
		return true
	}
	return false
}

// §6 step 6. The value that the YAML readers agree on for a spelling of YAML, which a recovery returns: a boolean
// or a null in another case, or a number that §6 step 3 accepts. Every other spelling stays a string: yamlValue
// then returns nil.
func yamlValue(text string, ctx *reader) *value {
	switch text {
	case "Null", "NULL":
		return ctx.null()
	case "True", "TRUE", "False", "FALSE":
		v := ctx.node(kindBool)
		v.spelling = text
		v.boolean = text[0] == 'T'
		return v
	}
	var v *value
	switch {
	case yamlHexadecimal.MatchString(text):
		integer, err := strconv.ParseInt(text[2:], 16, 64)
		if err != nil || integer > maxSafeInteger {
			return nil
		}
		v = ctx.node(kindInt)
		v.integer = integer
	case !yamlDecimal.MatchString(text):
		return nil
	case !strings.Contains(text, "."):
		integer, safe := safeInteger(text[1:])
		if !safe {
			return nil
		}
		v = ctx.node(kindInt)
		v.integer = integer
	default:
		float, inRange := binary64(strings.TrimPrefix(text, "+"))
		if !inRange {
			return nil
		}
		v = ctx.node(kindFloat)
		v.float = float
	}
	v.spelling = text
	return v
}

// An unconverted spelling remains a source string under §4.1: convert then returns nil.
func convert(text string, ctx *reader, line int) *value {
	form := formNone
	if typedPrefix.MatchString(text) {
		form = formOf(text)
	}
	switch {
	case unsupported.MatchString(text):
		hint := "Quote the value to keep its text"
		if text[0] == '|' || text[0] == '>' {
			hint = blockScalarHint
		}
		refuseOrWarn(ctx, UnsupportedYAML, line, "unsupported YAML spelling: "+quotePreview(text), hint)
	case form == formNull:
		return ctx.null()
	case form == formBool:
		v := ctx.node(kindBool)
		v.boolean = text == "true"
		return v
	case form == formFloat:
		if float, inRange := binary64(text); inRange {
			v := ctx.node(kindFloat)
			v.spelling = text
			v.float = float
			return v
		}
		refuseOrWarn(ctx, InvalidNumber, line, "number outside binary64 range: "+quotePreview(text), "")
	case form == formInt:
		if integer, safe := safeInteger(text); safe {
			v := ctx.node(kindInt)
			v.spelling = text
			v.integer = integer
			return v
		}
		refuseOrWarn(ctx, InvalidNumber, line, "integer outside safe range: "+quotePreview(text),
			"Quote the value to keep its text")
	case form == formDate:
		if seconds, valid := epochSeconds(text); valid {
			return ctx.instant(seconds, text)
		}
		refuseOrWarn(ctx, InvalidDate, line, "invalid date: "+quotePreview(text), "")
	case form == formTimestamp:
		hint := "Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value"
		var seconds int64
		valid := false
		if loose := looseDateTime.FindStringSubmatch(text); loose != nil {
			day, clock, fraction, zone := loose[1], loose[2], loose[3], loose[4]
			if len(zone) == 5 {
				zone = zone[:3] + ":" + zone[3:]
			}
			spelling := day + "T" + clock + zone
			seconds, valid = epochSeconds(spelling)
			switch {
			case !valid:
				hint = "A component of the date, time or offset is out of range. Correct it, or quote the value"
			case fraction == "":
				hint = "Lima's spelling is " + spelling
			default:
				hint = "Lima's spelling is " + spelling + ", in whole seconds: the fraction is dropped"
			}
		}
		refuseOrWarn(ctx, InvalidDate, line, "timestamp outside Lima's date grammar: "+quotePreview(text), hint)
		if valid {
			return ctx.instant(seconds, text)
		}
	case form == formYAML:
		refuseOrWarn(ctx, UnsupportedYAML, line, "unsupported YAML scalar: "+quotePreview(text),
			"Quote the value or use Lima's spelling")
		return yamlValue(text, ctx)
	}
	return nil
}

// An exponent of this size decides whether a value is in range whatever its digits are: a document holds a
// hundredth as many (§7).
const farExponent = 100 * maxDocumentBytes

// The exponent of a decimal spelling, from the text after its e: an optional sign and digits, of which there can
// be more than an int counts. Counting stops at farExponent, where only the direction matters.
func decimalExponent(text string) int {
	digits := strings.TrimLeft(text, "+-")
	exponent := 0
	for i := 0; i < len(digits) && exponent < farExponent; i++ {
		exponent = exponent*10 + int(digits[i]-'0')
	}
	if strings.HasPrefix(text, "-") {
		return -exponent
	}
	return exponent
}

// §6 step 3. The binary64 value nearest to the exact value of a decimal spelling, ties to even, and whether it is
// in range: no infinity, and no zero for a value that is not zero. The number production has accepted the text.
//
// strconv.ParseFloat rounds correctly within two limits of its own: it stops counting an exponent at 10,000, and
// it places the point of a spelling that has none after at most 800 digits. So the text is first reduced to its
// significant digits and the power of ten that multiplies them as a fraction. That power alone decides a value far
// outside the range, and every other value is handed over with its point written and an exponent of three digits.
func binary64(text string) (float float64, inRange bool) {
	negative := text[0] == '-'
	if negative {
		text = text[1:]
	}
	mantissa, exponent := text, ""
	if e := strings.IndexAny(text, "eE"); e >= 0 {
		mantissa, exponent = text[:e], text[e+1:]
	}
	whole, fraction, _ := strings.Cut(mantissa, ".")
	digits := strings.TrimLeft(whole+fraction, "0")
	// The value is 0.digits × 10^point. Zeros at the end of the digits add nothing to it.
	point := len(digits) - len(fraction) + decimalExponent(exponent)
	digits = strings.TrimRight(digits, "0")
	if digits == "" {
		// Lima reads no negative zero.
		return 0, true
	}
	// The value is at least 10^(point-1) and less than 10^point. The greatest binary64 value is below 10^309,
	// and every value below 10^-324 is nearer to zero than to the least one.
	if point > 309 || point < -323 {
		return 0, false
	}
	float, err := strconv.ParseFloat("0."+digits+"e"+strconv.Itoa(point), 64)
	if err != nil && !errors.Is(err, strconv.ErrRange) {
		panic("lima: unexpected decimal spelling: " + err.Error())
	}
	if err != nil || float == 0 {
		return 0, false
	}
	if negative {
		float = -float
	}
	return float, true
}

// Lima reads no negative zero (§6).
func positiveZero(float float64) float64 {
	if float == 0 {
		return 0
	}
	return float
}

// §9.3. The text a scalar interpolates as: the source spelling of a boolean, a number or an instant read from the
// document, and a canonical spelling of a supplied one.
func scalarText(s *value) string {
	switch s.kind {
	case kindBool:
		if s.spelling != "" {
			return s.spelling
		}
		if s.boolean {
			return "true"
		}
		return "false"
	case kindString:
		return s.text
	case kindInstant:
		if s.spelling != "" {
			return s.spelling
		}
		return time.Unix(s.epochSeconds, 0).UTC().Format("2006-01-02T15:04:05Z")
	case kindFloat:
		if s.spelling != "" {
			return s.spelling
		}
		return floatText(s.float)
	case kindInt:
		if s.spelling != "" {
			return s.spelling
		}
		return strconv.FormatInt(s.integer, 10)
	}
	return ""
}

// §9.3 specifies ECMAScript's Number::toString: the shortest digits that read back as the same binary64 value, in
// positional notation for a decimal exponent from -7 up to 21 and in exponent notation, with no plus sign, beyond.
func floatText(float float64) string {
	if float == 0 {
		return "0"
	}
	sign := ""
	if float < 0 {
		sign = "-"
	}
	// Go writes the same shortest digits as d[.ddd]e±xx.
	mantissa, exponent, _ := strings.Cut(strconv.FormatFloat(math.Abs(float), 'e', -1, 64), "e")
	digits := strings.Replace(mantissa, ".", "", 1)
	scale, err := strconv.Atoi(exponent)
	if err != nil {
		panic("lima: unexpected float format: " + exponent)
	}
	// The value is 0.digits × 10^point.
	point := scale + 1
	switch {
	case len(digits) <= point && point <= 21:
		return sign + digits + strings.Repeat("0", point-len(digits))
	case 0 < point && point <= 21:
		return sign + digits[:point] + "." + digits[point:]
	case -6 < point && point <= 0:
		return sign + "0." + strings.Repeat("0", -point) + digits
	case len(digits) == 1:
		return sign + digits + "e" + strconv.Itoa(point-1)
	}
	return sign + digits[:1] + "." + digits[1:] + "e" + strconv.Itoa(point-1)
}
