"""LimaHandler through python-frontmatter 1.3.0 itself: frontmatter.loads, load and dumps with handler=LimaHandler(),
each decision of the handler, and where its reading differs from python-frontmatter's YAML handler."""
import io
import pickle
from datetime import date, datetime, timezone

import pytest

frontmatter = pytest.importorskip('frontmatter', reason='python-frontmatter is not installed')
from frontmatter.default_handlers import YAMLHandler  # noqa: E402

from limaformat import (CoreWriteError, FrontMatterError, FrontMatterFinding, LimaError, LimaHandler,  # noqa: E402
                        front_matter)

UTC = timezone.utc


def test_loads_reads_the_front_matter_as_lima_and_keeps_the_handler_on_the_post():
    handler = LimaHandler()
    text = '---\ntitle: Field notes\nbyline: ${title} by Ada\n---\n\n# Field notes\n'
    post = frontmatter.loads(text, handler=handler)
    assert post.metadata == {'title': 'Field notes', 'byline': 'Field notes by Ada'}
    assert post.content == '# Field notes'
    assert post.handler is handler


def test_load_reads_a_path_and_a_file_object(tmp_path):
    text = '---\ntitle: Field notes\n---\nBody\n'
    path = tmp_path / 'notes.md'
    path.write_text(text, encoding='utf-8')
    for source in [path, str(path), io.StringIO(text)]:
        post = frontmatter.load(source, handler=LimaHandler())
        assert (post.metadata, post.content) == ({'title': 'Field notes'}, 'Body')


def test_a_file_without_front_matter_is_content_with_the_defaults_as_for_yaml():
    text = '# Field notes\n\ntitle: not front matter\n'
    for handler in [LimaHandler(), YAMLHandler()]:
        post = frontmatter.loads(text, handler=handler, layout='post')
        assert (post.metadata, post.content) == ({'layout': 'post'}, text.strip())


@pytest.mark.parametrize(('text', 'column'), [('---\ntitle: Field notes\n\nBody\n', 1),
                                              ('\ufeff---\ntitle: Field notes\n', 2)])
def test_an_unclosed_fence_raises_with_its_finding_where_yaml_returns_the_file_as_content(text, column):
    with pytest.raises(FrontMatterError) as caught:
        frontmatter.loads(text, handler=LimaHandler())
    assert caught.value.finding == FrontMatterFinding('frontmatter/unclosed', 1, column, front_matter._HINT)
    assert str(caught.value).startswith('frontmatter/unclosed: ')
    # python-frontmatter takes a ValueError from split for a file without front matter.
    assert not isinstance(caught.value, ValueError)
    assert frontmatter.loads(text, handler=YAMLHandler()).content == text.strip()


def test_the_unclosed_fence_error_survives_pickling():
    error = FrontMatterError(FrontMatterFinding('frontmatter/unclosed', 1, 2, front_matter._HINT))
    copy = pickle.loads(pickle.dumps(error))
    assert (type(copy), copy.finding, str(copy)) == (FrontMatterError, error.finding, str(error))


def test_a_refused_document_raises_lima_error_with_its_code_at_its_line_in_the_front_matter():
    with pytest.raises(LimaError) as caught:
        frontmatter.loads('---\ntitle: Field notes\ntitle: Notes\n---\nBody\n', handler=LimaHandler())
    assert (caught.value.code, caught.value.line, caught.value.key) == ('DUPLICATE_KEY', 2, 'title')


def test_values_read_as_lima_reads_them_not_as_pyyaml_does():
    text = '---\ncountry: NO\npublished: 2026-12-07\nscale: 1e3\n---\n'
    assert frontmatter.loads(text, handler=LimaHandler()).metadata == {
        'country': 'NO', 'published': datetime(2026, 12, 7, tzinfo=UTC), 'scale': 1000.0}
    assert frontmatter.loads(text, handler=YAMLHandler()).metadata == {
        'country': False, 'published': date(2026, 12, 7), 'scale': '1e3'}


def test_strict_false_reads_with_a_recovery_and_reports_each_warning():
    text = '---\ntitle: Field notes\ntitle: Notes\n---\n'
    warnings = []
    post = frontmatter.loads(text, handler=LimaHandler(strict=False, on_warning=warnings.append))
    assert post.metadata == {'title': 'Notes'}
    assert [(warning.code, warning.line) for warning in warnings] == [('DUPLICATE_KEY', 2)]


def test_the_mode_and_the_partials_of_the_handler_reach_parse():
    text = '---\ntitle: Field notes\nbyline: ${title} by $(author)\n---\n'
    post = frontmatter.loads(text, handler=LimaHandler(partials={'author': 'Ada'}))
    assert post['byline'] == 'Field notes by Ada'
    assert frontmatter.loads(text, handler=LimaHandler(mode='core'))['byline'] == '${title} by $(author)'


@pytest.mark.parametrize(('options', 'error'), [
    ({'mode': 'yaml'}, ValueError), ({'strict': 'no'}, TypeError), ({'on_warning': []}, TypeError),
    ({'mode': 'core', 'partials': {}}, ValueError), ({'partials': None}, TypeError), ({'Strict': False}, TypeError)])
def test_a_wrong_option_fails_when_the_handler_is_made(options, error):
    with pytest.raises(error):
        LimaHandler(**options)


def test_a_partial_that_parse_refuses_fails_when_the_handler_is_made():
    with pytest.raises(LimaError) as caught:
        LimaHandler(partials={'when': date(2026, 12, 7)})
    assert caught.value.code == 'INVALID_PARTIAL'


def test_dumps_writes_canonical_core_between_the_fences_in_python_frontmatters_layout():
    post = frontmatter.Post('# Field notes\n', title='Field notes', draft=False, tags=['lima', 'yaml'])
    assert frontmatter.dumps(post, handler=LimaHandler()) == (
        '---\ntitle: Field notes\ndraft: false\ntags:\n  - lima\n  - yaml\n---\n\n# Field notes')


def test_dumps_and_loads_give_back_the_metadata_and_the_content():
    metadata = {'title': 'Field notes', 'summary': 'Two lines\nof text\n', 'weight': 3, 'scale': 1.0,
                'draft': True, 'parent': None, 'published': datetime(2026, 12, 7, 9, 30, tzinfo=UTC),
                'authors': [{'name': 'Ada', 'country': 'NO'}], 'empty': {}}
    post = frontmatter.Post('Body\n\n---\n\nMore', **metadata)
    text = frontmatter.dumps(post, handler=LimaHandler())
    read = frontmatter.loads(text, handler=LimaHandler())
    assert (read.metadata, read.content) == (metadata, 'Body\n\n---\n\nMore')
    # The post keeps its handler, so dumps writes Lima again without one.
    assert frontmatter.dumps(read) == text


def test_empty_metadata_writes_the_fences_alone():
    text = frontmatter.dumps(frontmatter.Post('Body'), handler=LimaHandler())
    assert text == '---\n---\n\nBody'
    assert frontmatter.loads(text, handler=LimaHandler()).metadata == {}


def test_dumps_passes_the_delimiters_on_and_no_other_option():
    post = frontmatter.Post('Body', title='Field notes')
    text = frontmatter.dumps(post, handler=LimaHandler(), start_delimiter='<!--', end_delimiter='-->')
    assert text == '<!--\ntitle: Field notes\n-->\n\nBody'
    # A YAML option has no meaning for canonical Core.
    with pytest.raises(TypeError):
        frontmatter.dumps(post, handler=LimaHandler(), sort_keys=True)


def test_dumps_raises_core_write_error_for_a_value_core_cannot_hold():
    # The YAML handler reads an unquoted date as a date, which a timezone-aware instant would have to replace.
    post = frontmatter.loads('---\npublished: 2026-12-07\n---\nBody\n', handler=YAMLHandler())
    with pytest.raises(CoreWriteError) as caught:
        frontmatter.dumps(post, handler=LimaHandler())
    assert (caught.value.code, caught.value.path) == ('INVALID_VALUE', ['published'])


def test_detection_finds_front_matter_that_opens_closed_or_not():
    handler = LimaHandler()
    assert frontmatter.detect_format('---\ntitle: Field notes\n---\n', [handler]) is handler
    assert frontmatter.detect_format('---\ntitle: Field notes\n', [handler]) is handler
    assert frontmatter.detect_format('# Field notes\n---\n', [handler]) is None
