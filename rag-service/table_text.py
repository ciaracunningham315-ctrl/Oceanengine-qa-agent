"""Make HTML table cells readable in evidence, retaining row and column associations."""

from dataclasses import dataclass
from html.parser import HTMLParser
import re


TABLE = re.compile(r"<table\b[^>]*>.*?</table\s*>", re.IGNORECASE | re.DOTALL)


@dataclass(eq=False)
class Cell:
    text: str
    rows: int
    columns: int


def span(value):
    if value and value.isascii() and value.isdigit() and len(value) <= 3:
        return min(128, max(1, int(value)))
    return 1


class TableReader(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.row = None
        self.parts = None
        self.dimensions = (1, 1)
        self.depth = 0
        self.nested = False

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.depth += 1
            self.nested |= self.depth > 1
        elif tag == "tr" and self.depth == 1:
            self.row = []
        elif tag in {"td", "th"} and self.row is not None:
            attrs = dict(attrs)
            self.dimensions = span(attrs.get("rowspan")), span(attrs.get("colspan"))
            self.parts = []
        elif tag in {"br", "p", "li", "div"} and self.parts is not None:
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in {"td", "th"} and self.row is not None and self.parts is not None:
            value = " ".join("".join(self.parts).split())
            self.row.append(Cell(value, *self.dimensions))
            self.parts = None
        elif tag == "tr" and self.row is not None:
            if self.row:
                self.rows.append(self.row)
            self.row = None
        elif tag == "table":
            self.depth -= 1

    def handle_data(self, data):
        if self.parts is not None:
            self.parts.append(data)


def grid_rows(rows):
    carry = {}
    for cells in rows:
        grid = {col: cell for col, (cell, _) in carry.items()}
        carry = {col: (cell, left - 1) for col, (cell, left) in carry.items() if left > 1}
        col = 0
        for cell in cells:
            while col in grid:
                col += 1
            for i in range(col, col + cell.columns):
                grid[i] = cell
                if cell.rows > 1:
                    carry[i] = cell, cell.rows - 1
            col += cell.columns
        yield grid


def render_table(match):
    reader = TableReader()
    reader.feed(match.group())
    reader.close()
    if reader.nested or reader.depth or not reader.rows:
        return match.group()
    grids = iter(grid_rows(reader.rows))
    first = next(grids)
    # A full-width caption often precedes the actual column names.
    header = first
    lines = []
    if len(set(first.values())) == 1:
        lines.append(next(iter(first.values())).text)
        header = next(grids, {})
    levels = [header]
    # A header that spans more than one row shares its row with subheadings.
    for _ in range(max((c.rows for c in header.values()), default=1) - 1):
        lower = next(grids, {})
        if lower:
            levels.append(lower)
    labels = {
        i: "·".join(dict.fromkeys(level[i].text for level in levels if i in level and level[i].text))
        for i in header
    }
    lines.append(" | ".join(dict.fromkeys(label for label in labels.values() if label)))
    notes = {}
    for row in grids:
        fields = []
        for cell in dict.fromkeys(row.values()):
            if not cell.text:
                continue
            names = dict.fromkeys(labels.get(i) for i, current in row.items() if current is cell and labels.get(i))
            value = cell.text
            if cell.rows > 1 and len(value) > 75:
                if cell not in notes:
                    notes[cell] = "表注" + chr(0x2460 + len(notes)) if len(notes) < 20 else f"表注({len(notes) + 1})"
                value = notes[cell]
            fields.append("、".join(names) + "：" + value if names else value)
        if fields:
            lines.append("【表格行】" + " | ".join(fields))
    lines.extend(f"{ref}：{cell.text}" for cell, ref in notes.items())
    return "\n" + "\n".join(filter(None, lines)) + "\n"


def readable_tables(text):
    if "<table" not in text.lower():
        return text
    return TABLE.sub(render_table, text)
