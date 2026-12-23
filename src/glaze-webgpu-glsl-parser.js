// Lexer and AST parser for the bounded GLSL ES 3.00 fragment subset (#4363, #4364).
// Shared by src/glaze-webgpu-glsl-to-wgsl.js to translate material snippets and user passes.

export const SCALAR_TYPES = new Set(['float', 'int', 'uint', 'bool', 'void']);
export const VECTOR_META = Object.freeze({
  vec2: { element: 'float', size: 2 }, vec3: { element: 'float', size: 3 }, vec4: { element: 'float', size: 4 },
  ivec2: { element: 'int', size: 2 }, ivec3: { element: 'int', size: 3 }, ivec4: { element: 'int', size: 4 },
  uvec2: { element: 'uint', size: 2 }, uvec3: { element: 'uint', size: 3 }, uvec4: { element: 'uint', size: 4 },
  bvec2: { element: 'bool', size: 2 }, bvec3: { element: 'bool', size: 3 }, bvec4: { element: 'bool', size: 4 },
});
export const MATRIX_META = Object.freeze({
  mat2: { columns: 2, rows: 2 }, mat3: { columns: 3, rows: 3 }, mat4: { columns: 4, rows: 4 },
  mat2x2: { columns: 2, rows: 2 }, mat2x3: { columns: 2, rows: 3 }, mat2x4: { columns: 2, rows: 4 },
  mat3x2: { columns: 3, rows: 2 }, mat3x3: { columns: 3, rows: 3 }, mat3x4: { columns: 3, rows: 4 },
  mat4x2: { columns: 4, rows: 2 }, mat4x3: { columns: 4, rows: 3 }, mat4x4: { columns: 4, rows: 4 },
});
const PRECISION_WORDS = new Set(['lowp', 'mediump', 'highp']);
const PARAM_QUALIFIERS = new Set(['in', 'out', 'inout']);
const FORBIDDEN_KEYWORDS = new Set(['while', 'do', 'switch', 'case', 'default', 'uniform', 'layout', 'attribute', 'varying', 'buffer', 'shared', 'precision']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '|=', '^=']);

export class TranslateError extends Error {
  constructor(message, position = null) {
    super(position ? `line ${position.line}, column ${position.column}: ${message}` : message);
    this.position = position;
  }
}

export function isArrayType(type) {
  return typeof type === 'object' && type !== null && type.kind === 'array';
}

export function isBuiltinTypeName(name) {
  return SCALAR_TYPES.has(name) || Boolean(VECTOR_META[name]) || Boolean(MATRIX_META[name]);
}

export function constantIntegerValue(node) {
  if (node.kind === 'lit' && (node.literalType === 'int' || node.literalType === 'uint')) {
    return parseInt(node.raw.replace(/[uU]$/, ''), 0);
  }
  if (node.kind === 'unary' && node.operator === '-' && node.argument.kind === 'lit' && node.argument.literalType === 'int') {
    return -parseInt(node.argument.raw, 0);
  }
  return null;
}

function positionOf(text, index) {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < index; i++) {
    if (text[i] === '\n') {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: index - lineStart + 1 };
}

export function blankComments(source) {
  let output = '';
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === '\\') throw new TranslateError('line continuations (\\) are not supported', positionOf(source, index));
    if (character === '/' && source[index + 1] === '/') {
      while (index < source.length && source[index] !== '\n') {
        output += ' ';
        index++;
      }
    } else if (character === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2);
      if (end === -1) throw new TranslateError('unclosed block comment', positionOf(source, index));
      for (; index < end + 2; index++) output += source[index] === '\n' ? '\n' : ' ';
    } else {
      output += character;
      index++;
    }
  }
  const hash = output.indexOf('#');
  if (hash !== -1) throw new TranslateError('preprocessor directives (#) are not supported', positionOf(output, hash));
  return output;
}

const TOKEN_PATTERN = /[A-Za-z_][A-Za-z0-9_]*|<<=|>>=|\+\+|--|<=|>=|==|!=|&&|\|\||\^\^|<<|>>|[+\-*/%&|^]=|[(){}[\];,.:?+\-*/%&|^~!<>=]/y;

function isAsciiDigit(character) {
  return character >= '0' && character <= '9';
}

function isHexDigit(character) {
  return isAsciiDigit(character) || (character >= 'a' && character <= 'f') || (character >= 'A' && character <= 'F');
}

function scanExponent(text, startIndex) {
  const marker = text[startIndex];
  if (marker !== 'e' && marker !== 'E') return startIndex;
  let cursor = startIndex + 1;
  if (text[cursor] === '+' || text[cursor] === '-') cursor++;
  const digitsStart = cursor;
  while (cursor < text.length && isAsciiDigit(text[cursor])) cursor++;
  return cursor > digitsStart ? cursor : startIndex;
}

function scanNumberToken(text, startIndex) {
  let cursor = startIndex;
  if (text[cursor] === '0' && (text[cursor + 1] === 'x' || text[cursor + 1] === 'X') && isHexDigit(text[cursor + 2])) {
    cursor += 2;
    while (cursor < text.length && isHexDigit(text[cursor])) cursor++;
    let kind = 'int';
    if (text[cursor] === 'u' || text[cursor] === 'U') {
      kind = 'uint';
      cursor++;
    }
    return { raw: text.slice(startIndex, cursor), kind, nextIndex: cursor };
  }
  if (text[cursor] === '.') {
    cursor++;
    while (cursor < text.length && isAsciiDigit(text[cursor])) cursor++;
    cursor = scanExponent(text, cursor);
    if (text[cursor] === 'f' || text[cursor] === 'F') cursor++;
    return { raw: text.slice(startIndex, cursor), kind: 'float', nextIndex: cursor };
  }
  while (cursor < text.length && isAsciiDigit(text[cursor])) cursor++;
  if (text[cursor] === '.') {
    cursor++;
    while (cursor < text.length && isAsciiDigit(text[cursor])) cursor++;
    cursor = scanExponent(text, cursor);
    if (text[cursor] === 'f' || text[cursor] === 'F') cursor++;
    return { raw: text.slice(startIndex, cursor), kind: 'float', nextIndex: cursor };
  }
  const afterExponent = scanExponent(text, cursor);
  if (afterExponent > cursor) {
    cursor = afterExponent;
    if (text[cursor] === 'f' || text[cursor] === 'F') cursor++;
    return { raw: text.slice(startIndex, cursor), kind: 'float', nextIndex: cursor };
  }
  let kind = 'int';
  if (text[cursor] === 'u' || text[cursor] === 'U') {
    kind = 'uint';
    cursor++;
  }
  return { raw: text.slice(startIndex, cursor), kind, nextIndex: cursor };
}

export function tokenize(text) {
  const tokens = [];
  let index = 0;
  while (index < text.length) {
    const character = text[index];
    if (character === ' ' || character === '\t' || character === '\n' || character === '\r') {
      index++;
      continue;
    }
    if (isAsciiDigit(character) || (character === '.' && isAsciiDigit(text[index + 1]))) {
      const { raw, kind, nextIndex } = scanNumberToken(text, index);
      tokens.push({ kind, text: raw, index, position: positionOf(text, index) });
      index = nextIndex;
      continue;
    }
    TOKEN_PATTERN.lastIndex = index;
    const match = TOKEN_PATTERN.exec(text);
    if (!match) throw new TranslateError(`unexpected character "${character}"`, positionOf(text, index));
    const raw = match[0];
    let kind = 'punct';
    if (/^[A-Za-z_]/.test(raw)) kind = raw === 'true' || raw === 'false' ? 'bool' : 'ident';
    tokens.push({ kind, text: raw, index, position: positionOf(text, index) });
    index = TOKEN_PATTERN.lastIndex;
  }
  tokens.push({ kind: 'eof', text: '', index: text.length, position: positionOf(text, text.length) });
  return tokens;
}

export function parseProgram(tokens, knownStructs) {
  let cursor = 0;
  const structNames = new Set(knownStructs);
  const peek = (offset = 0) => tokens[Math.min(cursor + offset, tokens.length - 1)];
  const at = (text, offset = 0) => peek(offset).text === text;
  const next = () => tokens[cursor++];
  const expect = (text) => {
    const token = peek();
    if (token.text !== text) throw new TranslateError(`expected "${text}" but found "${token.text || 'end of input'}"`, token.position);
    return next();
  };
  const isTypeStart = (offset = 0) => {
    const token = peek(offset);
    return token.kind === 'ident' && (isBuiltinTypeName(token.text) || structNames.has(token.text));
  };
  const parseTypeSpec = () => {
    while (PRECISION_WORDS.has(peek().text)) next();
    const token = peek();
    if (!isTypeStart()) throw new TranslateError(`expected type name but found "${token.text || 'end of input'}"`, token.position);
    next();
    let type = token.text;
    if (at('[')) {
      next();
      let size = null;
      if (!at(']')) {
        const sizeExpression = parseExpression();
        const count = constantIntegerValue(sizeExpression);
        if (!Number.isInteger(count) || count <= 0) throw new TranslateError('array size must be a positive integer literal', token.position);
        size = count;
      }
      expect(']');
      type = { kind: 'array', element: type, size };
    }
    return type;
  };
  const maybeArraySuffix = (baseType) => {
    if (!at('[')) return baseType;
    if (isArrayType(baseType)) throw new TranslateError('multi-dimensional arrays are not supported', peek().position);
    const token = next();
    let size = null;
    if (!at(']')) {
      const sizeExpression = parseExpression();
      const count = constantIntegerValue(sizeExpression);
      if (!Number.isInteger(count) || count <= 0) throw new TranslateError('array size must be a positive integer literal', token.position);
      size = count;
    }
    expect(']');
    return { kind: 'array', element: baseType, size };
  };

  function parseStructDeclaration() {
    const start = expect('struct');
    const nameToken = peek();
    if (nameToken.kind !== 'ident') throw new TranslateError('expected struct name', nameToken.position);
    next();
    expect('{');
    const fields = [];
    while (!at('}') && peek().kind !== 'eof') {
      const baseType = parseTypeSpec();
      do {
        const fieldToken = peek();
        if (fieldToken.kind !== 'ident') throw new TranslateError('expected struct field name', fieldToken.position);
        next();
        const fieldType = maybeArraySuffix(baseType);
        fields.push({ name: fieldToken.text, type: fieldType, position: fieldToken.position });
      } while (at(',') && next());
      expect(';');
    }
    expect('}');
    expect(';');
    structNames.add(nameToken.text);
    return { kind: 'struct', name: nameToken.text, fields, position: start.position };
  }

  function parseVariableDeclarations(isConst, baseType, firstNameToken) {
    const declarations = [];
    let nameToken = firstNameToken;
    while (true) {
      const type = maybeArraySuffix(baseType);
      let initializer = null;
      if (at('=')) {
        next();
        initializer = parseExpression();
      }
      declarations.push({ name: nameToken.text, type, initializer, position: nameToken.position });
      if (!at(',')) break;
      next();
      nameToken = peek();
      if (nameToken.kind !== 'ident') throw new TranslateError('expected variable name', nameToken.position);
      next();
    }
    expect(';');
    return { kind: 'varDecl', isConst, declarations, position: firstNameToken.position };
  }

  function parseBlock() {
    const open = expect('{');
    const statements = [];
    while (!at('}') && peek().kind !== 'eof') statements.push(parseStatement());
    expect('}');
    return { kind: 'block', statements, position: open.position };
  }

  function startsLocalDeclaration() {
    let offset = 0;
    if (peek(offset).text === 'const') offset++;
    while (PRECISION_WORDS.has(peek(offset).text)) offset++;
    if (!isTypeStart(offset)) return false;
    offset++;
    if (peek(offset).text === '[') {
      offset++;
      while (peek(offset).text !== ']' && peek(offset).kind !== 'eof') offset++;
      if (peek(offset).text !== ']') return false;
      offset++;
    }
    return peek(offset).kind === 'ident';
  }

  function parseStatement() {
    const token = peek();
    if (FORBIDDEN_KEYWORDS.has(token.text)) throw new TranslateError(`"${token.text}" is not supported`, token.position);
    if (at('{')) return parseBlock();
    if (at(';')) {
      next();
      return { kind: 'empty', position: token.position };
    }
    if (at('if')) {
      next();
      expect('(');
      const condition = parseExpression();
      expect(')');
      const thenBranch = parseStatement();
      let elseBranch = null;
      if (at('else')) {
        next();
        elseBranch = parseStatement();
      }
      return { kind: 'if', condition, thenBranch, elseBranch, position: token.position };
    }
    if (at('for')) {
      next();
      expect('(');
      let init = null;
      if (at(';')) next();
      else if (startsLocalDeclaration()) {
        const isConst = at('const') ? (next(), true) : false;
        const baseType = parseTypeSpec();
        const nameToken = next();
        init = parseVariableDeclarations(isConst, baseType, nameToken);
      } else {
        init = { kind: 'exprStmt', expression: parseExpression(), position: peek().position };
        expect(';');
      }
      const condition = at(';') ? null : parseExpression();
      expect(';');
      const step = at(')') ? null : parseExpression();
      expect(')');
      const body = parseStatement();
      return { kind: 'for', init, condition, step, body, position: token.position };
    }
    if (at('break')) {
      next();
      expect(';');
      return { kind: 'break', position: token.position };
    }
    if (at('continue')) {
      next();
      expect(';');
      return { kind: 'continue', position: token.position };
    }
    if (at('discard')) {
      next();
      expect(';');
      return { kind: 'discard', position: token.position };
    }
    if (at('return')) {
      next();
      const value = at(';') ? null : parseExpression();
      expect(';');
      return { kind: 'return', value, position: token.position };
    }
    if (startsLocalDeclaration()) {
      const isConst = at('const') ? (next(), true) : false;
      const baseType = parseTypeSpec();
      const nameToken = next();
      return parseVariableDeclarations(isConst, baseType, nameToken);
    }
    const expression = parseExpression();
    expect(';');
    return { kind: 'exprStmt', expression, position: token.position };
  }

  function parseExpression() {
    return parseAssignment();
  }

  function parseAssignment() {
    const left = parseTernary();
    if (ASSIGN_OPS.has(peek().text)) {
      const operator = next();
      const right = parseAssignment();
      return { kind: 'assign', operator: operator.text, left, right, position: operator.position };
    }
    return left;
  }

  function parseTernary() {
    const condition = parseBinary(0);
    if (at('?')) {
      const question = next();
      const thenExpression = parseExpression();
      expect(':');
      const elseExpression = parseTernary();
      return { kind: 'ternary', condition, thenExpression, elseExpression, position: question.position };
    }
    return condition;
  }

  const PRECEDENCE = [
    ['||'], ['^^'], ['&&'], ['|'], ['^'], ['&'],
    ['==', '!='], ['<', '<=', '>', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%'],
  ];

  function parseBinary(level) {
    if (level >= PRECEDENCE.length) return parseUnary();
    let left = parseBinary(level + 1);
    const operators = PRECEDENCE[level];
    while (operators.includes(peek().text)) {
      const operator = next();
      const right = parseBinary(level + 1);
      left = { kind: 'binary', operator: operator.text, left, right, position: operator.position };
    }
    return left;
  }

  function parseUnary() {
    const token = peek();
    if (['+', '-', '!', '~', '++', '--'].includes(token.text)) {
      next();
      return { kind: 'unary', operator: token.text, argument: parseUnary(), position: token.position };
    }
    return parsePostfix();
  }

  function parseArgumentList() {
    expect('(');
    const args = [];
    if (!at(')')) {
      do {
        args.push(parseExpression());
      } while (at(',') && next());
    }
    expect(')');
    return args;
  }

  function parsePostfix() {
    let expression = parsePrimary();
    while (true) {
      if (at('(')) {
        const args = parseArgumentList();
        expression = { kind: 'call', callee: expression, args, position: expression.position };
      } else if (at('[')) {
        if (expression.kind === 'ident' && (isBuiltinTypeName(expression.name) || structNames.has(expression.name))) {
          const saved = cursor;
          next();
          let size = null;
          let isArrayConstructor = false;
          if (at(']')) {
            next();
            isArrayConstructor = at('(');
          } else {
            const sizeExpression = parseExpression();
            if (at(']')) {
              next();
              if (at('(')) {
                size = constantIntegerValue(sizeExpression);
                if (!Number.isInteger(size) || size <= 0) {
                  throw new TranslateError('array constructor size must be a positive integer literal', expression.position);
                }
                isArrayConstructor = true;
              }
            }
          }
          if (isArrayConstructor) {
            const args = parseArgumentList();
            expression = { kind: 'arrayCtor', element: expression.name, size: size ?? args.length, args, position: expression.position };
            continue;
          }
          cursor = saved;
        }
        const token = next();
        const index = parseExpression();
        expect(']');
        expression = { kind: 'index', object: expression, index, position: token.position };
      } else if (at('.')) {
        const token = next();
        const property = peek();
        if (property.kind !== 'ident') throw new TranslateError('expected field or swizzle after "."', property.position);
        next();
        if (property.text === 'length' && at('(')) {
          next();
          expect(')');
          expression = { kind: 'lengthMethod', object: expression, position: token.position };
        } else {
          expression = { kind: 'member', object: expression, property: property.text, position: token.position };
        }
      } else if (at('++') || at('--')) {
        const operator = next();
        expression = { kind: 'postUpdate', operator: operator.text, argument: expression, position: operator.position };
      } else {
        break;
      }
    }
    return expression;
  }

  function parsePrimary() {
    const token = peek();
    if (FORBIDDEN_KEYWORDS.has(token.text)) throw new TranslateError(`"${token.text}" is not supported`, token.position);
    if (at('(')) {
      next();
      const expression = parseExpression();
      expect(')');
      return { kind: 'group', expression, position: token.position };
    }
    if (token.kind === 'float' || token.kind === 'int' || token.kind === 'uint' || token.kind === 'bool') {
      next();
      return { kind: 'lit', literalType: token.kind, raw: token.text, position: token.position };
    }
    if (token.kind === 'ident') {
      next();
      return { kind: 'ident', name: token.text, position: token.position };
    }
    throw new TranslateError(`unexpected token "${token.text || 'end of input'}"`, token.position);
  }

  const items = [];
  while (peek().kind !== 'eof') {
    const token = peek();
    if (FORBIDDEN_KEYWORDS.has(token.text)) throw new TranslateError(`"${token.text}" is not supported`, token.position);
    if (at(';')) {
      next();
      continue;
    }
    if (at('struct')) {
      items.push(parseStructDeclaration());
      continue;
    }
    const isConst = at('const') ? (next(), true) : false;
    const baseType = parseTypeSpec();
    const nameToken = peek();
    if (nameToken.kind !== 'ident') throw new TranslateError('expected declaration name after type', nameToken.position);
    next();
    if (!isConst && at('(')) {
      next();
      const params = [];
      if (!at(')')) {
        if (at('void') && peek(1).text === ')') {
          next();
        } else {
          do {
            let paramConst = false;
            let qualifier = 'in';
            while (at('const') || PARAM_QUALIFIERS.has(peek().text) || PRECISION_WORDS.has(peek().text)) {
              if (at('const')) paramConst = true;
              else if (PARAM_QUALIFIERS.has(peek().text)) qualifier = peek().text;
              next();
            }
            const paramBase = parseTypeSpec();
            let paramName = null;
            const paramPosition = peek().position;
            if (peek().kind === 'ident') paramName = next().text;
            const paramType = maybeArraySuffix(paramBase);
            params.push({ name: paramName, type: paramType, qualifier, isConst: paramConst, position: paramPosition });
          } while (at(',') && next());
        }
      }
      expect(')');
      if (at(';')) {
        next();
        items.push({ kind: 'fnProto', returnType: baseType, name: nameToken.text, params, position: nameToken.position });
      } else {
        const body = parseBlock();
        items.push({ kind: 'fnDef', returnType: baseType, name: nameToken.text, params, body, position: nameToken.position });
      }
      continue;
    }
    items.push(parseVariableDeclarations(isConst, baseType, nameToken));
  }
  return items;
}
