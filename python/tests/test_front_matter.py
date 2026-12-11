"""split_front_matter against the front matter fences companion (docs/front-matter-fences.md): each decision of the
procedure, the result types and the call error. The corpus and the differential run against TypeScript go through
the probe."""
import dataclasses
import inspect

import pytest

from limaformat import (FrontMatterFinding, FrontMatterMalformed, FrontMatterNone, FrontMatterPresent, LimaError,
                        front_matter, parse_core, split_front_matter)


# The wording of a hint is free (§3 of the companion). What it asks for is tested below.
HINT = front_matter._HINT


def unclosed(column=1):
    return FrontMatterMalformed(FrontMatterFinding('frontmatter/unclosed', 1, column, HINT))


@pytest.mark.parametrize('line_break', ['\n', '\r\n', '\r'])
def test_each_of_the_three_line_breaks_ends_a_line_and_crlf_is_one(line_break):
    text = line_break.join(['---', 'a: 1', '---', 'body'])
    split = split_front_matter(text)
    opener = 3 + len(line_break)
    closer = opener + 4 + len(line_break)
    assert split == FrontMatterPresent(document='a: 1' + line_break, body='body', document_start_line=2,
                                       document_start=opener, document_end=closer,
                                       body_start=closer + 3 + len(line_break))


def test_a_lone_cr_ends_a_fence_line_beside_line_feeds():
    assert split_front_matter('---\na: 1\n---\rbody\n') == FrontMatterPresent(
        document='a: 1\n', body='body\n', document_start_line=2, document_start=4, document_end=9, body_start=13)


# str.splitlines() ends a line at each of these, and §2 step 1 at none of them.
@pytest.mark.parametrize('character', ['\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\x85', '\u2028', '\u2029'])
def test_no_other_character_ends_a_line(character):
    assert split_front_matter(f'---{character}a: 1\n---\n') == FrontMatterNone(body=f'---{character}a: 1\n---\n')
    assert split_front_matter(f'---\na: 1{character}---\n') == unclosed()


def test_one_byte_order_mark_before_the_opener_is_passed_over():
    assert split_front_matter('\ufeff---\na: 1\n---\n') == FrontMatterPresent(
        document='a: 1\n', body='', document_start_line=2, document_start=5, document_end=10, body_start=14)
    assert split_front_matter('\ufeff---\na: 1\n') == unclosed(column=2)
    # Only one, and only on the first line. A file without front matter keeps its byte order mark in the body.
    assert split_front_matter('\ufeff\ufeff---\n---\n') == FrontMatterNone(body='\ufeff\ufeff---\n---\n')
    assert split_front_matter('---\n\ufeff---\n') == unclosed()


def test_an_opener_without_a_closer_is_malformed_with_a_hint_that_asks_for_a_closing_fence():
    for text in ['---', '---\n', '---\r\ntitle: x\r\n', '--- \t\ntitle: x\n----\n--- #\n...\n']:
        assert split_front_matter(text) == unclosed(), repr(text)
    assert HINT.startswith('Close the front matter with a line ---')


def test_dots_a_fourth_hyphen_and_other_near_fences_do_not_close():
    near_fences = '...\n----\n--\n  ---\n\t---\n---x\n--- #\n- - -\n***\n---\xa0\n---\x0c\n'
    assert split_front_matter(f'---\n{near_fences}---\nbody') == FrontMatterPresent(
        document=near_fences, body='body', document_start_line=2, document_start=4,
        document_end=4 + len(near_fences), body_start=8 + len(near_fences))


@pytest.mark.parametrize('opener', ['----', '--', '...', ' ---', '\t---', '---lima', '--- x', '---\xa0', '---\u3000',
                                    '***'])
def test_only_three_hyphens_and_padding_open(opener):
    text = f'{opener}\na: 1\n---\n'
    assert split_front_matter(text) == FrontMatterNone(body=text)


@pytest.mark.parametrize('text', ['\n---\n---\n', '\r\n---\na: 1\n---\n', '# Title\n---\na: 1\n---\n'])
def test_only_the_first_line_opens(text):
    assert split_front_matter(text) == FrontMatterNone(body=text)


@pytest.mark.parametrize('padding', [' ', '\t', ' \t \t', '\t\t   '])
def test_spaces_and_tabs_pad_the_opener_and_the_closer(padding):
    text = f'---{padding}\na: 1\n---{padding}\nbody'
    assert split_front_matter(text) == FrontMatterPresent(
        document='a: 1\n', body='body', document_start_line=2, document_start=4 + len(padding),
        document_end=9 + len(padding), body_start=13 + 2 * len(padding))


def test_the_first_fence_line_closes_also_right_after_the_opener_and_at_the_end_of_the_input():
    assert split_front_matter('---\n---\nbody\n---\n') == FrontMatterPresent(
        document='', body='body\n---\n', document_start_line=2, document_start=4, document_end=4, body_start=8)
    for closer in ['---', '--- ']:
        assert split_front_matter(f'---\na: 1\n{closer}') == FrontMatterPresent(
            document='a: 1\n', body='', document_start_line=2, document_start=4, document_end=9,
            body_start=9 + len(closer))


def test_the_document_keeps_the_line_break_before_the_closer_which_a_folded_body_reads():
    split = split_front_matter('---\ntext: >\n  a\n---\n# Title\n')
    assert (split.document, split.body) == ('text: >\n  a\n', '# Title\n')
    assert parse_core(split.document, strict=False) == {'text': 'a\n'}


def test_offsets_count_code_points_across_a_supplementary_character():
    # The worked example of the companion. In UTF-16 code units the offsets would be 6, 23 and 28.
    text = '\ufeff---\r\nkey: [\U0001f600, 1.10]\r\n---\r\nbody'
    split = split_front_matter(text)
    assert (split.document_start, split.document_end, split.body_start) == (6, 22, 27)
    assert text[split.document_start:split.document_end] == split.document
    # The 1 of 1.10 is at line 1, column 10 of the document, and so at line 2, column 10 of the file.
    line, column = split.document_start_line + 1 - 1, 10
    assert split.document.split('\r\n')[0][column - 1] == '1'
    assert text.split('\r\n')[line - 1][column - 1] == '1'


def test_the_text_is_neither_checked_nor_changed():
    text = '---\n\ud800: \x00\ne\u0301\n---\n\udfff'
    split = split_front_matter(text)
    assert (split.document, split.body) == ('\ud800: \x00\ne\u0301\n', '\udfff')
    assert split_front_matter('\ud800\n---\n') == FrontMatterNone(body='\ud800\n---\n')
    # Blank lines stay in the document, and the body starts with the line breaks after the closing line.
    assert split_front_matter('---\na: 1\n\n\r\nb: 2\n---\n\n\r\nbody') == FrontMatterPresent(
        document='a: 1\n\n\r\nb: 2\n', body='\n\r\nbody', document_start_line=2, document_start=4,
        document_end=17, body_start=21)
    assert split_front_matter('---\n---\n\nbody').body == '\nbody'


class Markdown(str):
    """Text whose own startswith passes over every byte order mark, and whose own str is other text."""

    def startswith(self, prefix, *bounds):
        return self.lstrip('\ufeff').startswith(prefix, *bounds)

    def __str__(self):
        return '# Other text'


def test_a_str_subclass_is_read_as_the_plain_str_of_its_characters():
    for text in ['\ufeff---\na: 1\n---\nbody', '\ufeff# Title']:
        split = split_front_matter(Markdown(text))
        assert split == split_front_matter(text)
        assert {type(value) for value in vars(split).values() if isinstance(value, str)} == {str}


class Reads:
    """A pattern of the splitter that records each position from which it is asked to read."""

    def __init__(self, pattern, positions):
        self.pattern = pattern
        self.positions = positions

    def __getattr__(self, name):
        method = getattr(self.pattern, name)

        def read(text, *bounds):
            self.positions.extend(bounds or [0])
            return method(text, *bounds)
        return read


# §2: without an opener, the procedure reads the first line only, and after one, the lines up to the closer.
@pytest.mark.parametrize('text, end', [
    ('# Title\n---\na: 1\n---\n' + 'text\n' * 3, len('# Title')),
    ('---\na: 1\n---\n' + 'text\n' * 3, len('---\na: 1\n---')),
    ('---\r\na: 1\r\n---\r\n---\r\n', len('---\r\na: 1\r\n---')),
])
def test_the_split_reads_no_line_after_the_first_without_an_opener_and_none_after_the_closer(monkeypatch, text, end):
    positions = []
    for name in ['_LINE', '_FENCE']:
        monkeypatch.setattr(front_matter, name, Reads(getattr(front_matter, name), positions))
    split_front_matter(text)
    assert max(positions) <= end


@pytest.mark.parametrize('value', [b'---\n---\n', bytearray(b'---\n---\n'), None, 1, ['---']])
def test_a_value_that_is_not_str_is_a_call_error_that_names_its_type(value):
    with pytest.raises(TypeError) as raised:
        split_front_matter(value)
    assert str(raised.value) == f'text must be str, not {type(value).__name__}'
    assert not isinstance(raised.value, LimaError)


def test_each_kind_is_a_frozen_dataclass_with_its_own_fields():
    def names(cls):
        return [f.name for f in dataclasses.fields(cls)]

    assert list(inspect.signature(split_front_matter).parameters) == ['text']
    assert names(FrontMatterNone) == ['kind', 'body']
    assert names(FrontMatterPresent) == ['kind', 'document', 'body', 'document_start_line', 'document_start',
                                         'document_end', 'body_start']
    assert names(FrontMatterMalformed) == ['kind', 'finding']
    assert names(FrontMatterFinding) == ['id', 'line', 'column', 'hint']
    splits = [split_front_matter(text) for text in ['', '---\n---\n', '---']]
    assert [split.kind for split in splits] == ['none', 'present', 'malformed']
    for split in splits:
        with pytest.raises(dataclasses.FrozenInstanceError):
            split.kind = 'none'
