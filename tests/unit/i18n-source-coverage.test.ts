import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(process.cwd(), "src");
const HANGUL = /[가-힣]/u;
const LATIN_COPY = /[A-Za-z]{2,}/u;
const USER_FACING_ATTRIBUTES = new Set([
  "alt",
  "aria-label",
  "aria-valuetext",
  "placeholder",
  "title",
]);

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(absolute);
    return /\.tsx?$/u.test(entry.name) ? [absolute] : [];
  });
}

function localizedLiteralViolations(filePath: string): string[] {
  const source = fs.readFileSync(filePath, "utf8");
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const violations: string[] = [];

  const isDirectUserFacingAttributeLiteral = (node: ts.Node): boolean => {
    const immediateParent = node.parent;
    if (!immediateParent) return false;
    const parent = ts.isJsxExpression(immediateParent) ? immediateParent.parent : immediateParent;
    return ts.isJsxAttribute(parent) && USER_FACING_ATTRIBUTES.has(parent.name.getText(sourceFile));
  };

  const isDirectCanvasCopy = (node: ts.Node): boolean => {
    const parent = node.parent;
    return (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      ts.isCallExpression(parent) &&
      ts.isPropertyAccessExpression(parent.expression) &&
      (parent.expression.name.text === "fillText" || parent.expression.name.text === "strokeText")
    );
  };

  const visit = (node: ts.Node): void => {
    const literal =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
        ? node.text
        : ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
          ? node.text
          : ts.isJsxText(node)
            ? node.getText(sourceFile)
            : null;
    const isDirectJsxCopy = ts.isJsxText(node) && LATIN_COPY.test(literal ?? "");
    const isLiteralAttributeCopy =
      isDirectUserFacingAttributeLiteral(node) && LATIN_COPY.test(literal ?? "");
    const isLiteralCanvasCopy = isDirectCanvasCopy(node) && LATIN_COPY.test(literal ?? "");
    if (
      literal &&
      (HANGUL.test(literal) || isDirectJsxCopy || isLiteralAttributeCopy || isLiteralCanvasCopy)
    ) {
      const { line, character } = sourceFile.getLineAndCharacterOfPosition(
        node.getStart(sourceFile),
      );
      violations.push(`${line + 1}:${character + 1} ${JSON.stringify(literal.trim())}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return violations;
}

describe("i18n source coverage", () => {
  it("routes user-facing source copy through the typed catalog", () => {
    const violations = sourceFiles(ROOT).flatMap((filePath) => {
      const relativePath = path.relative(ROOT, filePath).replaceAll(path.sep, "/");
      if (relativePath.startsWith("i18n/")) return [];
      return localizedLiteralViolations(filePath).map(
        (violation) => `${relativePath}:${violation}`,
      );
    });

    expect(violations, violations.join("\n")).toEqual([]);
  });
});
