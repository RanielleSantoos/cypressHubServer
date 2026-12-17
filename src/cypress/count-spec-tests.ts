import { listSpecCases } from './spec-cases';
import ts from 'typescript';

type Count = number | null;

function sum(first: Count, second: Count): Count {
  return first === null || second === null ? null : first + second;
}

function arrayLength(expression: ts.Expression | undefined, lengths: ReadonlyMap<string, number>): Count {
  if (!expression) return null;
  if (ts.isIdentifier(expression)) return lengths.get(expression.text) ?? null;
  if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
    return arrayLength(expression.expression, lengths);
  }
  if (!ts.isArrayLiteralExpression(expression)) return null;
  return expression.elements.reduce<Count>((count, entry) => {
    if (ts.isOmittedExpression(entry)) return count;
    return sum(count, ts.isSpreadElement(entry) ? arrayLength(entry.expression, lengths) : 1);
  }, 0);
}

function countDeclarations(node: ts.Node, lengths: ReadonlyMap<string, number>): Count {
  if (ts.isSourceFile(node) || ts.isBlock(node)) {
    const scope = new Map(lengths);
    let total: Count = 0;
    for (const statement of node.statements) {
      if (ts.isVariableStatement(statement) && (statement.declarationList.flags & ts.NodeFlags.Const)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const length = arrayLength(declaration.initializer, scope);
          if (length === null) scope.delete(declaration.name.text);
          else scope.set(declaration.name.text, length);
        }
      }
      total = sum(total, countDeclarations(statement, scope));
    }
    return total;
  }

  if (ts.isFunctionLike(node)) return 0;

  if (ts.isCallExpression(node)) {
    const target = node.expression;
    const callable = ts.isPropertyAccessExpression(target) && ['skip', 'only'].includes(target.name.text)
      ? target.expression : target;
    if (ts.isIdentifier(callable) && ['it', 'specify'].includes(callable.text)) return 1;

    const callback = node.arguments.find((arg): arg is ts.ArrowFunction | ts.FunctionExpression =>
      ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
    if (callback && ts.isIdentifier(callable) && ['describe', 'context', 'describeNonProduction'].includes(callable.text)) {
      return countDeclarations(callback.body, lengths);
    }
    if (callback && ts.isPropertyAccessExpression(target) && target.name.text === 'forEach') {
      const binding = callback.parameters[0]?.name;
      if (binding && ts.isArrayBindingPattern(binding) && ts.isArrayLiteralExpression(target.expression) &&
          target.expression.elements.every((entry) => !ts.isSpreadElement(entry))) {
        return target.expression.elements.reduce<Count>((total, entry) => {
          if (ts.isOmittedExpression(entry)) return total;
          const scope = new Map(lengths);
          binding.elements.forEach((element, index) => {
            if (!ts.isBindingElement(element) || !ts.isIdentifier(element.name)) return;
            const item = ts.isArrayLiteralExpression(entry) ? entry.elements[index] : undefined;
            const length = arrayLength(item, lengths);
            if (length === null) scope.delete(element.name.text);
            else scope.set(element.name.text, length);
          });
          return sum(total, countDeclarations(callback.body, scope));
        }, 0);
      }
      const perItem = countDeclarations(callback.body, lengths);
      if (perItem === 0) return 0;
      const length = arrayLength(target.expression, lengths);
      if (length === 0) return 0;
      return length === null || perItem === null ? null : length * perItem;
    }
  }

  let total: Count = 0;
  ts.forEachChild(node, (child) => {
    total = sum(total, countDeclarations(child, lengths));
  });
  return ts.isIterationStatement(node, false) && total !== 0 ? null : total;
}

export function inspectSpec(path: string, contents: string) {
  const source = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest);
  return { caseCount: countDeclarations(source, new Map()), cases: listSpecCases(source) };
}

export function countSpecTests(path: string, contents: string): Count {
  return inspectSpec(path, contents).caseCount;
}
