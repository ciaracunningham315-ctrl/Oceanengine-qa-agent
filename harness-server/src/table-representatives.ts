const rowMarker = "【表格行】";
const numericValue = /^(?:[<>≤≥]=?\s*)?\d+(?:\.\d+)?\s*(?:分|次|个|日|天|小时|分钟|元|倍|%)?(?:\s*[~—–-]\s*\d+(?:\.\d+)?\s*(?:分|次|个|日|天|小时|分钟|元|倍|%)?)?$/u;

type Cell = [label: string, value: string];

function normalized(text: string) {
  return text.normalize("NFKC").toLowerCase().trim();
}

function words(text: string) {
  return new Set(text.match(/[a-z0-9]+|[\u3400-\u9fff]{2}/g) ?? []);
}

function parseCell(text: string): Cell | undefined {
  const delimiter = text.indexOf("：");
  if (delimiter < 0) return undefined;
  return [normalized(text.slice(0, delimiter)), normalized(text.slice(delimiter + 1))];
}

/** Select source rows that cover distinct category and numeric-value combinations in one table. */
export function boundaryRows(paragraph: string, query: string): string[] {
  const rows = paragraph.split("\n").filter(line => line.startsWith(rowMarker)).map(line => ({
    line,
    cells: line.slice(rowMarker.length).split(" | ").map(parseCell).filter((cell): cell is Cell => cell !== undefined),
  }));
  if (rows.length < 4 || rows.some(row => row.cells.length < 2)) return [];

  const category = rows[0].cells[0][0];
  const fieldCounts = new Map<string, number>();
  for (const { cells } of rows) {
    if (cells[0][0] !== category) return [];
    for (const [label, value] of cells.slice(1)) {
      if (numericValue.test(value)) fieldCounts.set(label, (fieldCounts.get(label) ?? 0) + 1);
    }
  }
  const numericFields = new Set([...fieldCounts].filter(([, count]) => count >= 0.8 * rows.length).map(([label]) => label));
  if (!numericFields.size) return [];

  const queryText = normalized(query);
  const queryWords = words(queryText);
  const representatives = new Map<string, { line: string; overlap: number }>();
  const groups = new Set<string>();
  for (const { cells, line } of rows) {
    const categoryValue = cells[0][1];
    const matchesQuery = /^[a-z]+\d+$/.test(categoryValue)
      ? queryWords.has(categoryValue)
      : categoryValue.length >= 2 && queryText.includes(categoryValue);
    const numericCells = cells.filter(([label]) => numericFields.has(label));
    if (!numericCells.length) continue;
    const signature = JSON.stringify([categoryValue, numericCells]);
    groups.add(signature);
    if (!matchesQuery) continue;

    const overlap = [...words(normalized(line))].filter(word => queryWords.has(word)).length;
    const existing = representatives.get(signature);
    if (!existing || overlap > existing.overlap || (overlap === existing.overlap && line.length < existing.line.length)) {
      representatives.set(signature, { line, overlap });
    }
  }
  if (groups.size > rows.length * 0.8) return [];
  return [...representatives.values()].map(({ line }) => line);
}
