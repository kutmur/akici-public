export interface Token {
  text: string;
  kind: "plain" | "keyword" | "string" | "number" | "comment" | "fn";
}

const KEYWORDS: Record<string, string[]> = {
  js: "async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while yield interface type implements readonly private public".split(
    " ",
  ),
  py: "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self".split(
    " ",
  ),
};

function family(language: string): "js" | "py" {
  return /^(py|python)$/i.test(language) ? "py" : "js";
}

export function tokenizeLine(line: string, language: string): Token[] {
  const fam = family(language);
  const kw = new Set(KEYWORDS[fam]);
  const comment = fam === "py" ? "#" : "//";
  const re = new RegExp(
    `(${comment === "#" ? "#" : "\\/\\/"}.*$)|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|([A-Za-z_$][\\w$]*)(?=\\s*\\()|([A-Za-z_$][\\w$]*)`,
    "g",
  );
  const out: Token[] = [];
  let last = 0;
  for (const m of line.matchAll(re)) {
    const i = m.index!;
    if (i > last) out.push({ text: line.slice(last, i), kind: "plain" });
    const [whole, c, s, n, fn, word] = m;
    if (c) out.push({ text: whole, kind: "comment" });
    else if (s) out.push({ text: whole, kind: "string" });
    else if (n) out.push({ text: whole, kind: "number" });
    else if (fn) out.push({ text: whole, kind: kw.has(fn) ? "keyword" : "fn" });
    else out.push({ text: whole, kind: word && kw.has(word) ? "keyword" : "plain" });
    last = i + whole.length;
  }
  if (last < line.length) out.push({ text: line.slice(last), kind: "plain" });
  return out;
}
