# Why: runs on whatever Python the probe finds, from 3.8: no newer syntax and no packages.
import base64
import os
import re

MIME = {
    '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
    '.otf': 'font/otf', '.avif': 'image/avif',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav',
    '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm',
}

# Why: \ssrc, never \bsrc: \b also matches inside data-src.
SCRIPT_TAG = re.compile(
    r'<script\b(?![^>]*\btype\s*=\s*["\']?(?:application/json|application/ld\+json|text/template))'
    r'([^>]*)\ssrc\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))([^>]*)>\s*</script\s*>', re.I)
SHEET_TAG = re.compile(
    r'<link([^>]*?)\shref\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))([^>]*?)>', re.I)
MEDIA_SRC = re.compile(
    r'(<(?:img|audio|video|source)\b[^>]*?\ssrc\s*=\s*)'
    r'(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))', re.I)
CSS_URL = re.compile(r'url\(\s*("|\')?([^"\')]+)\1?\s*\)', re.I)
STYLE_BLOCK = re.compile(r'(<style\b[^>]*>)(.*?)(</style\s*>)', re.I | re.S)

DEFER_ASYNC = re.compile(r'(^|\s)(?:defer|async)(\s*=\s*("[^"]*"|\'[^\']*\'|[^\s>]+))?', re.I)

HTML_COMMENT = re.compile(r'<!--.*?-->', re.S)
INLINED_SCRIPT = re.compile(r'<script(?![^>]*\ssrc\s*=)[^>]*>.*?</script\s*>', re.I | re.S)
LIVE_SCRIPT = re.compile(
    r'<script\b[^>]*\ssrc\s*=\s*(?:"[^"]*"|\'[^\']*\'|[^\s>]+)[^>]*>[\s\S]*?</script\s*>', re.I)
LINK_TAG = re.compile(r'<link\b[^>]*>', re.I)
REL_ATTR = re.compile(r'\brel\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|(\S+))', re.I)
HREF_ATTR = re.compile(r'\shref\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))', re.I)
SRC_ATTR = re.compile(r'\ssrc\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))', re.I)

# Why: one pass: as two substitutions, either could swallow a live tag that the other must find.
STYLE_BODY = re.compile(r'<style\b[^>]*>.*?</style\s*>', re.I | re.S)
BARE_TOKEN = re.compile(
    '(?P<comment>' + HTML_COMMENT.pattern + ')'
    + '|(?P<inlined>' + INLINED_SCRIPT.pattern + ')'
    + '|(?P<style>' + STYLE_BODY.pattern + ')',
    re.I | re.S)


def is_remote(url):
    return bool(re.match(r'^(?:[a-z][a-z0-9+.-]*:|//)', url.strip(), re.I))


def mime_for(path):
    return MIME.get(os.path.splitext(path.split('?')[0].split('#')[0])[1].lower(),
                    'application/octet-stream')


# Why: a model writes the deck's HTML from user material, and the bundle is made to be shared: a reference out of
# deck/ (by .. or by a link) would put any file of this machine into it.
def resolve_local(base_dir, href, root=None):
    rel = href.split('?')[0].split('#')[0].lstrip('/')
    base = os.path.realpath(base_dir)
    top = base if root is None else os.path.realpath(root)
    path = os.path.realpath(os.path.join(base, rel))
    if path != top and not path.startswith(top + os.sep):
        return None
    return path


def data_uri(path, href):
    with open(path, 'rb') as fh:
        raw = fh.read()
    return 'data:' + mime_for(href) + ';base64,' + base64.b64encode(raw).decode('ascii')


def read_text(path):
    with open(path, 'r', encoding='utf-8', errors='replace') as fh:
        return fh.read()


def keep_attrs(attrs):
    kept = DEFER_ASYNC.sub(r'\1', attrs).strip()
    return (' ' + re.sub(r'\s+', ' ', kept)) if kept else ''


def inline_css_urls(css, base_dir, escaped, missing, remote, root=None):
    def swap(m):
        href = m.group(2)
        if not href or href.startswith('#') or href.startswith('data:'):
            return m.group(0)
        if is_remote(href):
            remote.append(href)
            return m.group(0)
        path = resolve_local(base_dir, href, root)
        if path is None:
            escaped.append(href)
            return m.group(0)
        try:
            return 'url("' + data_uri(path, href) + '")'
        except OSError:
            missing.append(href)
            return m.group(0)
    return CSS_URL.sub(swap, css)


def rel_of(link_tag):
    m = REL_ATTR.search(link_tag)
    if not m:
        return ''
    return (m.group(1) or m.group(2) or m.group(3) or '').lower()


def attr_val(regex, tag):
    m = regex.search(tag)
    if not m:
        return None
    return m.group(1) if m.group(1) is not None else (
        m.group(2) if m.group(2) is not None else m.group(3))


def live_sheets(doc):
    return [tag for tag in LINK_TAG.findall(doc) if 'stylesheet' in rel_of(tag)]


# Why: one pass, whole regions: scanned again, the code of an inlined script matches as tags and url().
BUNDLE_TOKEN = re.compile(
    r'(?P<comment><!--.*?-->)'
    r'|(?P<style><style\b[^>]*>.*?</style\s*>)'
    r'|(?P<script><script\b[^>]*>.*?</script\s*>)'
    r'|(?P<link><link\b[^>]*>)'
    # Why: the start tag only: a <source> inside <audio> or <video> needs a match of its own.
    r'|(?P<media><(?:img|audio|video|source)\b[^>]*>)', re.I | re.S)


def bundle(html, base_dir, missing, remote, escaped):
    def handle_style(tag):
        m = STYLE_BLOCK.match(tag)
        if not m:
            return tag
        open_tag, css, close_tag = m.group(1), m.group(2), m.group(3)
        if 'url(' not in css.lower():
            return tag
        return open_tag + inline_css_urls(css, base_dir, escaped, missing, remote) + close_tag

    def handle_script(tag):
        m = SCRIPT_TAG.match(tag)
        if not m:
            return tag
        href = m.group(2) if m.group(2) is not None else (
            m.group(3) if m.group(3) is not None else m.group(4))
        if href.startswith('data:'):
            return tag
        if is_remote(href):
            remote.append(href)
            return tag
        path = resolve_local(base_dir, href)
        if path is None:
            escaped.append(href)
            return tag
        try:
            src = read_text(path)
        except OSError:
            missing.append(href)
            return tag
        attrs = keep_attrs((m.group(1) or '') + (m.group(5) or ''))
        # Why: </script inside the payload would close the tag early.
        return '<script' + attrs + '>/* ' + href + ' */\n' + src.replace('</script', '<\\/script') + '\n</script>'

    def handle_link(tag):
        m = SHEET_TAG.match(tag)
        if not m:
            return tag
        attrs = (m.group(1) or '') + (m.group(5) or '')
        href = m.group(2) if m.group(2) is not None else (
            m.group(3) if m.group(3) is not None else m.group(4))
        if 'stylesheet' not in attrs.lower():
            return tag
        if href.startswith('data:'):
            return tag
        if is_remote(href):
            remote.append(href)
            return tag
        path = resolve_local(base_dir, href)
        if path is None:
            escaped.append(href)
            return tag
        try:
            css = read_text(path)
        except OSError:
            missing.append(href)
            return tag
        return '<style>/* ' + href + ' */\n' \
            + inline_css_urls(css, os.path.dirname(path), escaped, missing, remote, base_dir) \
            + '\n</style>'

    def handle_media(tag):
        # Why: sub() on the whole tag: rebuilding it from the match would drop everything after src.
        def swap(m):
            href = m.group(2) if m.group(2) is not None else (
                m.group(3) if m.group(3) is not None else m.group(4))
            if not href or href.startswith('data:'):
                return m.group(0)
            if is_remote(href):
                remote.append(href)
                return m.group(0)
            path = resolve_local(base_dir, href)
            if path is None:
                escaped.append(href)
                return m.group(0)
            try:
                return m.group(1) + '"' + data_uri(path, href) + '"'
            except OSError:
                missing.append(href)
                return m.group(0)
        return MEDIA_SRC.sub(swap, tag, count=1)

    def dispatch(m):
        if m.group('comment') is not None:
            return m.group(0)
        if m.group('style') is not None:
            return handle_style(m.group(0))
        if m.group('script') is not None:
            return handle_script(m.group(0))
        if m.group('link') is not None:
            return handle_link(m.group(0))
        return handle_media(m.group(0))

    return BUNDLE_TOKEN.sub(dispatch, html)


def live_refs(doc):
    def strip(m):
        if m.group('comment') is not None:
            return ''
        return '<style></style>' if m.group('style') is not None else '<script></script>'
    bare = BARE_TOKEN.sub(strip, doc)
    return LIVE_SCRIPT.findall(bare), live_sheets(bare)


MANIFEST_SLIDES = re.compile(r'\bSlides\s*:\s*(\d+)', re.I)


def slide_count(api):
    try:
        port = api.inputs.get('built') if hasattr(api.inputs, 'get') else None
        path = port.get('path') if port else None
        if not path:
            return None
        m = MANIFEST_SLIDES.search(read_text(path))
        return int(m.group(1)) if m else None
    except Exception:
        return None


def wants_standalone(api):
    try:
        import json
        with open(os.path.join(api.ctx.pipelineDir, 'deck-outputs.json'), encoding='utf-8') as fh:
            answers = json.load(fh)
        if not isinstance(answers, dict):
            return True
        values = answers.get('values')
        if isinstance(values, dict):
            d = str(values.get('deliverables', '')).lower()
        else:
            d = ''
            for q in answers.get('questions') or []:
                if isinstance(q, dict) and q.get('id') == 'deliverables' and isinstance(q.get('answer'), str):
                    d = q['answer'].lower()
        return not d or 'standalone' in d
    except Exception:
        return True


def main(api):
    pdir = api.ctx.pipelineDir
    if not wants_standalone(api):
        return report(api, [], None, 0, None, skipped='the single-file HTML was not requested')
    deck_dir = os.path.join(pdir, 'deck')
    source = os.path.join(deck_dir, 'deck.html')
    out_path = os.path.join(deck_dir, 'deck.standalone.html')

    slides = slide_count(api)
    issues = []
    if not os.path.isfile(source):
        issues.append({
            'severity': 'critical',
            'title': 'No deck to bundle',
            'detail': 'deck/deck.html does not exist in the pipeline directory.',
            'location': 'deck/deck.html',
        })
        return report(api, issues, None, 0, slides)

    missing = []
    remote = []
    escaped = []
    bundled = bundle(read_text(source), deck_dir, missing, remote, escaped)
    with open(out_path, 'w', encoding='utf-8') as fh:
        fh.write(bundled)
    size = os.path.getsize(out_path)
    print('bundled %s -> %s (%d bytes%s)'
          % (source, out_path, size, '' if slides is None else ', %d slides' % slides))

    for href in sorted(set(remote)):
        issues.append({
            'severity': 'major',
            'title': 'The deck loads a remote asset, so it cannot be self-contained',
            'detail': 'deck.html references ' + href + '. CONTRACT.md forbids CDNs — they '
                      'fail silently under the artifact CSP. Copy the file into deck/ and '
                      'reference it relatively.',
            'location': 'deck/deck.html',
        })
    for href in sorted(set(escaped)):
        issues.append({
            'severity': 'major',
            'title': 'The deck references a file outside its own folder',
            'detail': 'deck.html references ' + href + ', which resolves outside deck/. '
                      'Nothing outside the deck folder is read or inlined — the bundle is '
                      'built from deck/ alone. Copy the file into deck/ and reference it '
                      'relatively.',
            'location': 'deck/deck.html',
        })
    for href in sorted(set(missing)):
        issues.append({
            'severity': 'major',
            'title': 'A companion file the deck references is not on disk',
            'detail': 'deck.html references ' + href + ', which does not exist beside it, '
                      'so it could not be inlined.',
            'location': 'deck/' + href,
        })

    explained = set(remote) | set(missing) | set(escaped)

    def is_live(href):
        return href is not None and not href.startswith('data:') and href not in explained

    scripts, sheets = live_refs(bundled)
    scripts = [s for s in scripts if is_live(attr_val(SRC_ATTR, s))]
    sheets = [s for s in sheets if is_live(attr_val(HREF_ATTR, s))]
    if scripts or sheets:
        issues.append({
            'severity': 'major',
            'title': 'The bundle still reaches for a sibling file',
            'detail': '%d live <script src> and %d live stylesheet link(s) remain after '
                      'stripping HTML comments and inlined script bodies.' % (len(scripts), len(sheets)),
            'location': 'deck/deck.standalone.html',
        })

    return report(api, issues, out_path, size, slides)


def report(api, issues, out_path, size, slides=None, skipped=None):
    blocking = [i for i in issues if i['severity'] in ('critical', 'major')]
    count = '' if slides is None else ', %d slide(s)' % slides
    summary = ('skipped: %s.' % skipped) if skipped else \
        ('deck/deck.standalone.html — %d bytes%s, self-contained.' % (size, count)) if not blocking \
        else ('deck/deck.standalone.html%s — %d issue(s) block the deliverable.' % (count, len(blocking)))
    lines = ['# Deck bundle', '', summary, '']
    for i in issues:
        lines.append('- **[%s]** %s — %s' % (i['severity'], i['title'], i['detail']))
    if not issues:
        lines.append('No blocking findings.')
    body = '\n'.join(lines) + '\n'

    for port in ('bundle', 'findings'):
        p = api.outputs.get(port)
        path = p.get('path') if p else None
        if path:
            with open(path, 'w', encoding='utf-8') as fh:
                fh.write(body)

    return {'verdict': {'issues': issues, 'summary': summary}, 'summary': summary}
