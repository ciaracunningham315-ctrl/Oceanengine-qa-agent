"""Split Markdown into citable sections without separating tables from context."""

import re

import yaml


HEADING = re.compile(r"^\s{0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$")
TABLE_DELIMITER = re.compile(r"^ *\|? *:?-{2,}:? *(?:\| *:?-{2,}:? *)+\|? *$")
HTML_TABLE = re.compile(r"<\s*(/?)\s*table\b[^>]*>", re.IGNORECASE)
FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")


def split_frontmatter(raw):
    lines = raw.removeprefix("\ufeff").splitlines()
    if lines and lines[0].strip() == "---":
        for i, line in enumerate(lines[1:], start=1):
            if line.strip() == "---":
                metadata = yaml.safe_load("\n".join(lines[1:i])) or {}
                if not isinstance(metadata, dict):
                    raise ValueError("Markdown frontmatter must be a mapping")
                return metadata, "\n".join(lines[i + 1 :]).strip()
    return {}, raw.strip()


def table_depth(line, depth):
    for tag in HTML_TABLE.finditer(line):
        depth += -1 if tag.group(1) else 1
    return max(0, depth)


def sections(body, root):
    headings = {1: root}
    current = []
    depth = 0
    fence = None
    for line in body.splitlines():
        marker = FENCE.match(line)
        if marker and not depth:
            token = marker.group(1)
            if not fence:
                fence = token
            elif token[0] == fence[0] and len(token) >= len(fence):
                fence = None
            current.append(line)
            continue
        heading = HEADING.match(line) if not depth and not fence else None
        if heading:
            if any(part.strip() for part in current):
                yield " / ".join(headings.values()), "\n".join(current).strip()
            level = len(heading.group(1))
            headings = {key: value for key, value in headings.items() if key < level}
            headings[level] = heading.group(2).strip()
            current = []
        else:
            current.append(line)
            if not fence:
                depth = table_depth(line, depth)
    if any(part.strip() for part in current):
        yield " / ".join(headings.values()), "\n".join(current).strip()


def paragraph_blocks(section):
    lines = section.splitlines()
    blocks = []
    paragraph = []
    i = 0
    while i < len(lines):
        line = lines[i]
        html_table = bool(HTML_TABLE.search(line))
        markdown_table = i + 1 < len(lines) and "|" in line and TABLE_DELIMITER.match(lines[i + 1])
        fenced = FENCE.match(line)
        if html_table or markdown_table or fenced:
            if paragraph:
                blocks.append("\n".join(paragraph))
                paragraph = []
            end = i + 1
            if html_table:
                depth = table_depth(line, 0)
                while end < len(lines) and depth:
                    depth = table_depth(lines[end], depth)
                    end += 1
            elif markdown_table:
                end = i + 2
                while end < len(lines) and lines[end].strip() and "|" in lines[end]:
                    end += 1
            else:
                token = fenced.group(1)
                while end < len(lines):
                    close = FENCE.match(lines[end])
                    end += 1
                    if close and close.group(1)[0] == token[0] and len(close.group(1)) >= len(token):
                        break
            block = "\n".join(lines[i:end])
            if (html_table or markdown_table) and blocks:
                blocks[-1] += "\n\n" + block
            else:
                blocks.append(block)
            i = end
            continue
        if line.strip():
            paragraph.append(line)
        elif paragraph:
            blocks.append("\n".join(paragraph))
            paragraph = []
        i += 1
    if paragraph:
        blocks.append("\n".join(paragraph))
    return blocks


def chunk_document(body, title, category_path=None, short_limit=600, section_limit=1200):
    root = category_path or title
    if len(body) <= short_limit:
        return [(root, body)]
    chunks = []
    for path, content in sections(body, root):
        if len(content) <= section_limit:
            chunks.append((path, content))
            continue
        current = []
        size = 0
        for block in paragraph_blocks(content):
            if current and size + 2 + len(block) > section_limit:
                chunks.append((path, "\n\n".join(current)))
                current = []
                size = 0
            current.append(block)
            size += len(block) + (2 if len(current) > 1 else 0)
        if current:
            chunks.append((path, "\n\n".join(current)))
    return chunks or [(root, body)]
