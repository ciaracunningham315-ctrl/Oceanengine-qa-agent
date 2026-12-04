const documentId = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const namespacedReference = /^[A-Za-z0-9_][A-Za-z0-9_.-]*:/;

export function isDocumentId(value: unknown): value is string {
  return typeof value === "string" && documentId.test(value);
}

export function readDocumentReferences(answer: string, allowed: ReadonlySet<string>) {
  const references = [...answer.matchAll(/\[([^\[\]\r\n]+)\]/g)]
    .filter(([, value]) => namespacedReference.test(value) || allowed.has(value));
  if (references.some(([, id]) => !isDocumentId(id) || !allowed.has(id))) return undefined;
  return {
    ids: [...new Set(references.map(([, id]) => id))],
    references: references.map(match => ({ id: match[1], start: match.index, end: match.index + match[0].length })),
    withoutReferences: references.reduce((text, [reference]) => text.replaceAll(reference, ""), answer),
  };
}
