// What a module of src/ imports, read by TypeScript's parser (FIX-137, B-240).
import path from "node:path";
import ts from "typescript";

/** The files of the repository that a module's `text` imports or re-exports from, by path; types alone do not count. */
export function importsOf(file, text) {
  const found = new Set();
  const visit = (node) => {
    const declares = ts.isImportDeclaration(node) || ts.isExportDeclaration(node);
    const typesOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : ts.isExportDeclaration(node) && node.isTypeOnly;
    const calls = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const from = declares ? node.moduleSpecifier : calls ? node.arguments[0] : undefined;
    if (from && !typesOnly && ts.isStringLiteralLike(from) && from.text.startsWith(".")) {
      found.add(path.posix.join(path.posix.dirname(file), from.text).replace(/\.js$/, ".ts"));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return [...found];
}
