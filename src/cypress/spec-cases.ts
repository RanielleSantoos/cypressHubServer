import ts from 'typescript';

export interface SpecCase {
  name: string;
  suite: string;
  line: number;
  dynamic: boolean;
}

type Value = string | Value[] | Map<string, Value> | undefined;
type Scope = Map<string, Value>;

// Only resolve literals and local bindings. Never import or run a Cypress document.
function value(node: ts.Expression | undefined, scope: Scope): Value {
  if (!node) return;
  if (ts.isIdentifier(node)) return scope.get(node.text);
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return value(node.expression, scope);
  }
  if (ts.isTemplateExpression(node)) {
    let title = node.head.text;
    for (const span of node.templateSpans) {
      const part = value(span.expression, scope);
      if (typeof part !== 'string') return;
      title += part + span.literal.text;
    }
    return title;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = value(node.left, scope);
    const right = value(node.right, scope);
    if (typeof left === 'string' && typeof right === 'string') return left + right;
  }
  if (ts.isObjectLiteralExpression(node)) {
    const fields = new Map<string, Value>();
    for (const property of node.properties) {
      if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
        fields.set(property.name.text, value(property.initializer, scope));
      }
    }
    return fields;
  }
  if (ts.isArrayLiteralExpression(node)) {
    const items: Value[] = [];
    for (const item of node.elements) {
      if (ts.isSpreadElement(item)) {
        const spread = value(item.expression, scope);
        if (!Array.isArray(spread)) return;
        items.push(...spread);
      } else if (!ts.isOmittedExpression(item)) items.push(value(item, scope));
    }
    return items;
  }
}

function bind(name: ts.BindingName, item: Value, scope: Scope): void {
  if (ts.isIdentifier(name)) scope.set(name.text, item);
  if (ts.isObjectBindingPattern(name)) {
    for (const element of name.elements) {
      const key = element.propertyName ?? element.name;
      if (ts.isIdentifier(key)) bind(element.name, item instanceof Map ? item.get(key.text) : undefined, scope);
    }
  }
  if (ts.isArrayBindingPattern(name)) {
    name.elements.forEach((element, index) => {
      if (ts.isBindingElement(element)) bind(element.name, Array.isArray(item) ? item[index] : undefined, scope);
    });
  }
}

export function listSpecCases(source: ts.SourceFile): SpecCase[] {
  const cases: SpecCase[] = [];
  function visit(node: ts.Node, scope: Scope, suite: string[], dynamic: boolean): void {
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      const local = new Map(scope);
      for (const statement of node.statements) {
        if (ts.isVariableStatement(statement) && (statement.declarationList.flags & ts.NodeFlags.Const)) {
          for (const declaration of statement.declarationList.declarations) {
            bind(declaration.name, value(declaration.initializer, local), local);
          }
        }
        visit(statement, local, suite, dynamic);
      }
      return;
    }
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node)) {
      const target = node.expression;
      const fn = ts.isPropertyAccessExpression(target) && ['skip', 'only'].includes(target.name.text)
        ? target.expression : target;
      const method = ts.isIdentifier(fn) ? fn.text : '';
      if (['it', 'specify'].includes(method)) {
        const title = value(node.arguments[0], scope);
        cases.push({
          name: typeof title === 'string' ? title : 'Título dinâmico',
          suite: suite.join(' › '),
          line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
          dynamic: dynamic || typeof title !== 'string',
        });
        return;
      }
      const callback = node.arguments.find((arg): arg is ts.ArrowFunction | ts.FunctionExpression =>
        ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
      if (callback && ['describe', 'context', 'describeNonProduction'].includes(method)) {
        const title = value(node.arguments[0], scope);
        visit(callback.body, scope, typeof title === 'string' ? [...suite, title] : suite, dynamic);
        return;
      }
      if (callback && ts.isPropertyAccessExpression(target) && target.name.text === 'forEach') {
        const items = value(target.expression, scope);
        const binding = callback.parameters[0]?.name;
        (Array.isArray(items) ? items : [undefined]).forEach((item, index) => {
          const local = new Map(scope);
          if (binding) bind(binding, item, local);
          if (callback.parameters[1]) bind(callback.parameters[1].name, String(index), local);
          visit(callback.body, local, suite, dynamic || !Array.isArray(items));
        });
        return;
      }
    }
    ts.forEachChild(node, child => visit(child, scope, suite, dynamic || ts.isIterationStatement(node, false)));
  }
  visit(source, new Map(), [], false);
  return cases;
}
