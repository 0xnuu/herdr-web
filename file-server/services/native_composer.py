"""Fail-closed native input proofs, kept separate from transcript text."""
from __future__ import annotations
import re
import unicodedata
from services.pane_submission import codex_composer_without_particles, codex_empty_composer_ansi

SGR = re.compile(r"\x1b\[([0-9;:]*)m")


def codex_update_pending(text: str) -> bool:
    """Require the current numbered update screen, not a quoted history mention."""
    plain = SGR.sub('', str(text or ''))
    tail = '\n'.join(line.strip() for line in plain.splitlines()[-48:] if line.strip())
    return bool(
        re.search(r'^Update available[^\n]*$', tail, re.I | re.M)
        and re.search(r'^[›❯>]?\s*1[.)]\s+Update now\b', tail, re.I | re.M)
        and re.search(r'^[›❯>]?\s*2[.)]\s+Skip\s*$', tail, re.I | re.M)
        and re.search(r'^[›❯>]?\s*3[.)]\s+Skip until next version\s*$', tail, re.I | re.M)
        and re.search(r'(?:press enter to continue|enter\s+continue\s*[·•]\s*esc\s+skip)\s*$', tail, re.I)
    )


def native_login_pending(backend: str, text: str) -> bool:
    """Recognize the native login screen without returning its secret URL."""
    plain = SGR.sub('', str(text or ''))
    return (backend == 'grok'
            and bool(re.search(r'(?im)^\s*Waiting for approval\.{3}\s*$', plain))
            and 'click here to copy' in plain.lower()
            and bool(re.search(r'(?im)^\s*ctrl\+q\s+quit\s*$', plain))
            and not re.search(r'(?m)^\s*│ ❯ ', plain))


def _italic_projection(line: str):
    """Map ghost suggestion styling to plain character offsets."""
    plain, italic, active, offset = [], [], False, 0
    for match in SGR.finditer(line):
        part = line[offset:match.start()]
        plain.extend(part)
        italic.extend([active] * len(part))
        params = [int(p) for p in match[1].replace(':', ';').split(';') if p.isdigit()] or [0]
        index = 0
        while index < len(params):
            code = params[index]
            if code in (0, 23): active = False
            elif code == 3: active = True
            elif code in (38, 48, 58) and index + 1 < len(params):
                index += 4 if params[index+1] == 2 else 2 if params[index+1] == 5 else 0
            index += 1
        offset = match.end()
    part = line[offset:]
    plain.extend(part)
    italic.extend([active] * len(part))
    return ''.join(plain), italic


def _column_prefix(text: str, columns: int) -> str:
    used = 0
    for index, char in enumerate(text):
        width = 0 if unicodedata.combining(char) else 2 if unicodedata.east_asian_width(char) in {'W', 'F'} else 1
        if used + width > columns:
            return text[:index]
        used += width
    return text


def foreground_projection(line: str):
    plain, colours, colour, offset = [], [], None, 0
    for match in SGR.finditer(line):
        part = line[offset:match.start()]
        plain.extend(part)
        colours.extend([colour] * len(part))
        params = [int(p) for p in match[1].replace(':', ';').split(';') if p.isdigit()] or [0]
        i = 0
        while i < len(params):
            code = params[i]
            if code in (0, 39): colour = None
            elif 30 <= code <= 37 or 90 <= code <= 97: colour = (code,)
            elif code in (38, 48, 58) and i + 1 < len(params):
                count = 4 if params[i + 1] == 2 else 2 if params[i + 1] == 5 else 0
                if code == 38: colour = tuple(params[i:i + count + 1])
                i += count
            i += 1
        offset = match.end()
    part = line[offset:]
    plain.extend(part)
    colours.extend([colour] * len(part))
    return ''.join(plain), colours


def native_composer_state(backend: str, text: str) -> dict:
    unknown = {"state": "unknown", "text": ""}
    if backend == 'codex':
        text = codex_composer_without_particles(text)
    raw = str(text or '').splitlines()
    lines = [SGR.sub('', line).rstrip() for line in raw]
    # Native overlays can leave an older composer visible underneath them.
    if re.search(r"(?im)^\s*(?:[│┃]\s*)?(?:Select (?:a )?model|Switch Model|Keyboard:\s*↑/↓|Select messages to undo|Trust this folder\?|Do you trust|Update available!|Choose an option|Rewind to which turn|Allow this|Approve this|Press enter to continue)", '\n'.join(lines)):
        return unknown
    if backend == 'codex':
        if codex_empty_composer_ansi(text): return {"state": "empty", "text": ""}
        # Only complete one-line input immediately between both separators.
        for i in range(len(lines) - 2, 0, -1):
            match = re.match(r'^\s*[»›](?: (.*))?$', lines[i])
            borders = re.match(r'^\s*[─━]{4}', lines[i-1]) and re.match(r'^\s*[─━]{4}', lines[i+1])
            # Codex 0.153 uses a solid background instead of drawn separators.
            # Require both blank painted edges and its model/location footer;
            # a quoted transcript line starting with › is not an input proof.
            backgrounds = [set(re.findall(r'48;(?:2;\d+;\d+;\d+|5;\d+)', raw[j])) for j in (i-1, i, i+1)]
            painted = (not lines[i-1].strip() and not lines[i+1].strip()
                       and bool(set.intersection(*backgrounds)) and i+2 < len(lines)
                       and re.match(r'^\s*[\w.-]+[^\n]* · ', lines[i+2]))
            if match and (borders or painted):
                draft = (match[1] or '').rstrip()
                return {"state": "draft" if draft else "empty", "text": draft}
        return unknown
    if backend in ('kimi', 'grok'):
        marker = '>' if backend == 'kimi' else '❯'
        for i in range(len(lines) - 2, 0, -1):
            match = re.fullmatch(r'\s*│ ' + re.escape(marker) + r' (.*?)\s*│', lines[i])
            if not match: continue
            if not re.match(r'^\s*╭─{4}', lines[i-1]) or not re.match(r'^\s*╰─{4}', lines[i+1]): return unknown
            # Wrapped or multiline input does not satisfy the adjacent borders.
            footer = [line.strip() for line in lines[i+2:] if line.strip()]
            allowed = (r'^(?:Never Ask|context:|.*thinking:|.*context:)' if backend == 'kimi'
                       else r'^(?:\[stable\]|Grok Build\s+\d+\.\d+\.\d+$|Enter:|Shift\+|Ctrl\+|Esc |.*Enter:send|Tab/→:accept suggestion(?:\s*│\s*Shift\+Tab:mode)?$)')
            if any(not re.match(allowed, line) for line in footer): return unknown
            draft = match[1].rstrip()
            if backend == 'grok' and draft == 'Type a message...' and any(re.fullmatch(r'Grok Build\s+\d+\.\d+\.\d+', line) for line in footer):
                plain, colours = foreground_projection(raw[i])
                begin, end = match.start(1), match.start(1) + len(draft)
                colour = colours[begin]
                padding = colours[end] if end < len(colours) else None
                # Native placeholder uses muted foreground; literal input uses
                # the same foreground as its editor padding. No ANSI proof
                # means retain the text as a draft rather than erase it.
                if (colour and padding and colour != padding and colour[:2] == (38, 2)
                        and padding[:2] == (38, 2) and sum(colour[2:]) < sum(padding[2:])
                        and all(c == colour for c in colours[begin:end])):
                    draft = ''
            if backend == 'grok' and any(re.match(r'^Tab/→:accept suggestion', line) for line in footer):
                # An inline suggestion is not typed input, nor a choice menu.
                # Only omit a styled suffix with the matching native footer;
                # identical words typed in normal style remain a real draft.
                plain, italic = _italic_projection(raw[i])
                begin, end = match.start(1), match.start(1) + len(draft)
                ghost = next((j for j in range(begin, end) if italic[j]), None)
                if ghost is not None:
                    if any(not italic[j] and not plain[j].isspace() for j in range(ghost, end)):
                        return unknown
                    draft = plain[begin:ghost].rstrip()
            return {"state": "draft" if draft else "empty", "text": draft}
        return unknown
    if backend == 'agy':
        for i in range(len(lines) - 2, 0, -1):
            match = re.match(r'^\s*>(?: (.*))?$', lines[i])
            if not match:
                continue
            if not re.match(r'^\s*[─━]{4}', lines[i - 1]):
                continue
            # Find closing horizontal rule (single-line composer or 2-line wrapped placeholder).
            bottom = None
            if re.match(r'^\s*[─━]{4}', lines[i + 1]):
                bottom = i + 1
            elif i + 2 < len(lines) and re.match(r'^\s*[─━]{4}', lines[i + 2]):
                wrapped = ' '.join([(match[1] or '').strip(), lines[i + 1].strip()]).strip()
                if re.match(r'^(?:Auto mode:|Accept edits|Plan mode:|Type your message|Ask anything)', wrapped, re.I):
                    bottom = i + 2
            if bottom is None:
                continue
            footer = [line.strip() for line in lines[bottom + 1:] if line.strip()]
            if not footer or not any(
                re.search(r'(?:\?\s+for\s+shortcuts|(?:auto|plan|accept-edits)\s+·)', line, re.I)
                for line in footer
            ):
                return unknown
            # Reject if an interactive menu/picker sits below the composer.
            if any(re.search(r'(?:Switch Model|Keyboard:\s*↑/↓|Navigate\s+·\s+enter)', line, re.I) for line in footer):
                return unknown
            draft = (match[1] or '').rstrip()
            if bottom > i + 1 or not draft:
                return {"state": "empty", "text": ""}
            if re.match(r'^(?:Auto mode:|Accept edits|Plan mode:|Type your message|Ask anything)', draft, re.I):
                return {"state": "empty", "text": ""}
            return {"state": "draft", "text": draft}
        return unknown
    if backend != 'opencode': return unknown
    # OpenCode's full input block ends in its agent/model row and bottom edge.
    # A placeholder is muted, while literal identical words use normal colour.
    for end in range(len(lines) - 1, 2, -1):
        border = re.match(r'^\s*╹▀{4,}', lines[end])
        if not border: continue
        if not re.match(r'^\s*┃\s+\S.+·', lines[end-1]): continue
        start = end-2
        while start >= 0 and re.match(r'^\s*┃', lines[start]): start -= 1
        rows = []
        for i in range(start+1, end-1):
            # A visible OpenCode sidebar shares screen rows with the composer.
            # Its bottom border supplies the actual editor's column boundary.
            match = re.match(r'^\s*┃  (.*)$', _column_prefix(lines[i], border.end()))
            if match and match[1].strip(): rows.append((i, match[1].rstrip()))
        if len(rows) > 1 or end - start < 4: return unknown
        muted = None
        for j in range(end+1, min(len(lines),end+5)):
            plain, colours = foreground_projection(raw[j])
            position = plain.find('commands')
            if position >= 0: muted = colours[position]
        if muted is None: return unknown
        if not rows: return {"state": "empty", "text": ""}
        i, draft = rows[0]
        plain, colours = foreground_projection(raw[i])
        position = plain.find(draft)
        if (draft.startswith('Ask anything') and muted is not None and position >= 0
                and all(colours[k] == muted for k in range(position,position+len(draft)) if not plain[k].isspace())):
            return {"state": "empty", "text": ""}
        if muted is None: return unknown
        return {"state": "draft", "text": draft}
    return unknown
