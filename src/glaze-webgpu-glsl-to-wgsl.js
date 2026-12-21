// Zero-dependency, deterministic GLSL ES 3.00 fragment subset -> WGSL translator (#4363, #4364).
// Targets the bounded language enforced by src/shader-snippet-validator.js and fails closed with
// `{ ok: false, reason, line, column }` on any syntax or feature outside the supported subset.

import {
  MATRIX_META, SCALAR_TYPES, TranslateError, VECTOR_META, blankComments,
  constantIntegerValue, isArrayType, isBuiltinTypeName, parseProgram, tokenize,
} from './glaze-webgpu-glsl-parser.js';

const WGSL_RESERVED = new Set((
  'alias array atomic bitcast bool break case const const_assert continue continuing default diagnostic discard else enable f16 f32 false fn for i32 if let loop mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 override ptr ref return sampler sampler_comparison select struct switch texture_1d texture_2d texture_2d_array texture_3d texture_cube texture_cube_array texture_multisampled_2d texture_storage_1d texture_storage_2d texture_storage_2d_array texture_storage_3d texture_depth_2d texture_depth_2d_array texture_depth_cube texture_depth_cube_array texture_depth_multisampled_2d true type u32 var vec2 vec3 vec4 void while '
  + 'vec2f vec3f vec4f vec2i vec3i vec4i vec2u vec3u vec4u vec2h vec3h vec4h mat2x2f mat2x3f mat2x4f mat3x2f mat3x3f mat3x4f mat4x2f mat4x3f mat4x4f '
  + 'NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become binding_array cast catch class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast consteval constexpr constinit crate debugger defer delete demote demote_to_helper do dynamic_cast enum explicit export extends extern external fallthrough filter final finally friend from fxgroup get goto groupshared highp impl implements import in inline instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut mutable namespace new nil noexcept noinline nointerpolation noperspective null nullptr of operator package packoffset partition pass patch pixelfragment precise precision premerge priv protected pub public readonly ref reg register reinterpret_cast requires resource restrict self set shared signed sizeof smooth snorm static static_assert static_cast std subroutine super target template this thread_local throw trait try type typedef typeid typename typeof unchecked union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield '
  + 'function private workgroup storage uniform read write read_write'
).split(/\s+/));

const WGSL_BUILTIN_FUNCTION_NAMES = new Set((
  'abs acos acosh all any asin asinh atan atan2 atanh ceil clamp cos cosh cross degrees determinant distance dot dpdx dpdxCoarse dpdxFine dpdy dpdyCoarse dpdyFine exp exp2 faceForward floor fma fract fwidth inverseSqrt length log log2 max min mix normalize pow radians reflect refract round select sign sin sinh smoothstep sqrt step tan tanh textureDimensions textureLoad textureSample textureSampleBias textureSampleLevel transpose trunc'
).split(/\s+/));

const GLSL_WGSL_TYPE = Object.freeze({
  float: 'f32', int: 'i32', uint: 'u32', bool: 'bool', void: '',
  vec2: 'vec2<f32>', vec3: 'vec3<f32>', vec4: 'vec4<f32>',
  ivec2: 'vec2<i32>', ivec3: 'vec3<i32>', ivec4: 'vec4<i32>',
  uvec2: 'vec2<u32>', uvec3: 'vec3<u32>', uvec4: 'vec4<u32>',
  bvec2: 'vec2<bool>', bvec3: 'vec3<bool>', bvec4: 'vec4<bool>',
  mat2: 'mat2x2<f32>', mat3: 'mat3x3<f32>', mat4: 'mat4x4<f32>',
  mat2x2: 'mat2x2<f32>', mat2x3: 'mat2x3<f32>', mat2x4: 'mat2x4<f32>',
  mat3x2: 'mat3x2<f32>', mat3x3: 'mat3x3<f32>', mat3x4: 'mat3x4<f32>',
  mat4x2: 'mat4x2<f32>', mat4x3: 'mat4x3<f32>', mat4x4: 'mat4x4<f32>',
});

const SAME_SHAPE_FLOAT_BUILTINS = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh',
  'exp', 'log', 'exp2', 'log2', 'sqrt', 'fract', 'floor', 'trunc', 'round', 'roundEven', 'ceil',
  'radians', 'degrees', 'dFdx', 'dFdy', 'dFdxCoarse', 'dFdyCoarse', 'dFdxFine', 'dFdyFine', 'fwidth',
  'inversesqrt', 'normalize',
]);
const SAME_SHAPE_NUMERIC_BUILTINS = new Set(['abs', 'sign']);
const SPLAT_BUILTINS = new Set(['min', 'max', 'clamp', 'step', 'smoothstep', 'fma']);
const RELATIONAL_VEC_OPS = Object.freeze({
  lessThan: '<', lessThanEqual: '<=', greaterThan: '>', greaterThanEqual: '>=', equal: '==', notEqual: '!=',
});
const RENAME_BUILTINS = Object.freeze({
  inversesqrt: 'inverseSqrt', dFdx: 'dpdx', dFdy: 'dpdy', dFdxCoarse: 'dpdxCoarse', dFdyCoarse: 'dpdyCoarse',
  dFdxFine: 'dpdxFine', dFdyFine: 'dpdyFine', faceforward: 'faceForward', roundEven: 'round',
});
const STPQ_TO_XYZW = Object.freeze({ s: 'x', t: 'y', p: 'z', q: 'w' });
const SWIZZLE_SETS = ['xyzw', 'rgba', 'stpq'];
const XYZW = 'xyzw';

function vectorTypeFor(element, size) {
  if (size === 1) return element;
  const prefix = element === 'float' ? '' : element === 'int' ? 'i' : element === 'uint' ? 'u' : element === 'bool' ? 'b' : null;
  return prefix === null ? null : `${prefix}vec${size}`;
}

function vectorSizeOf(type) {
  if (VECTOR_META[type]) return VECTOR_META[type].size;
  if (SCALAR_TYPES.has(type) && type !== 'void') return 1;
  return 0;
}

function formatFloatLiteral(raw) {
  let formatted = raw.replace(/[fF]$/, '');
  if (formatted.startsWith('.')) formatted = `0${formatted}`;
  if (formatted.endsWith('.')) formatted = `${formatted}0`;
  if (!formatted.includes('.') && !/[eE]/.test(formatted)) formatted = `${formatted}.0`;
  return formatted;
}

function formatUintLiteral(raw) {
  return `${raw.replace(/[uU]$/, '')}u`;
}

function isLiteralExpression(node) {
  return node.kind === 'lit' || (node.kind === 'unary' && (node.operator === '-' || node.operator === '+') && node.argument.kind === 'lit');
}

function lvalueRootIdent(node) {
  let current = node;
  while (current) {
    if (current.kind === 'ident') return current.name;
    if (current.kind === 'member' || current.kind === 'index') current = current.object;
    else if (current.kind === 'group') current = current.expression;
    else return null;
  }
  return null;
}

function collectMutatedParams(node, paramNames, userFunctions, mutated) {
  if (!node || typeof node !== 'object') return;
  if (node.kind === 'assign') {
    const root = lvalueRootIdent(node.left);
    if (root && paramNames.has(root)) mutated.add(root);
    collectMutatedParams(node.left, paramNames, userFunctions, mutated);
    collectMutatedParams(node.right, paramNames, userFunctions, mutated);
    return;
  }
  if ((node.kind === 'unary' && (node.operator === '++' || node.operator === '--')) || node.kind === 'postUpdate') {
    const root = lvalueRootIdent(node.argument);
    if (root && paramNames.has(root)) mutated.add(root);
    collectMutatedParams(node.argument, paramNames, userFunctions, mutated);
    return;
  }
  if (node.kind === 'call' && node.callee.kind === 'ident') {
    const overloads = userFunctions.get(node.callee.name);
    if (overloads) {
      for (const entry of overloads) {
        if (entry.params.length !== node.args.length) continue;
        entry.params.forEach((parameter, index) => {
          if (parameter.qualifier === 'out' || parameter.qualifier === 'inout') {
            const root = lvalueRootIdent(node.args[index]);
            if (root && paramNames.has(root)) mutated.add(root);
          }
        });
      }
    }
    node.args.forEach(argument => collectMutatedParams(argument, paramNames, userFunctions, mutated));
    return;
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(item => collectMutatedParams(item, paramNames, userFunctions, mutated));
    else if (value && typeof value === 'object' && value.kind) collectMutatedParams(value, paramNames, userFunctions, mutated);
  }
}

function hasSideEffects(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.kind === 'assign' || node.kind === 'postUpdate' || (node.kind === 'unary' && (node.operator === '++' || node.operator === '--'))) {
    return true;
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value) && value.some(hasSideEffects)) return true;
    if (value && typeof value === 'object' && value.kind && hasSideEffects(value)) return true;
  }
  return false;
}

function safeIdent(name, isLocal = false) {
  if (WGSL_RESERVED.has(name) || (isLocal && WGSL_BUILTIN_FUNCTION_NAMES.has(name))) return `u67_w_${name}`;
  return name;
}

function typeKey(type) {
  if (isArrayType(type)) return `arr_${typeKey(type.element)}_${type.size ?? 'x'}`;
  return String(type);
}

function normalizeTypedMap(input) {
  const map = new Map();
  for (const [name, entry] of Object.entries(input ?? {})) {
    if (typeof entry === 'string') map.set(name, { type: entry, expr: name });
    else if (entry && typeof entry === 'object') map.set(name, { type: entry.type, expr: entry.expr ?? name });
  }
  return map;
}

function parseSwizzle(property, vectorSize, position) {
  if (property.length < 1 || property.length > 4) throw new TranslateError(`invalid swizzle ".${property}"`, position);
  const matchingSet = SWIZZLE_SETS.find(chars => [...property].every(character => chars.includes(character)));
  if (!matchingSet) throw new TranslateError(`invalid swizzle ".${property}"`, position);
  const mapped = [];
  for (const character of property) {
    const channel = matchingSet.indexOf(character);
    if (channel >= vectorSize) throw new TranslateError(`swizzle ".${property}" out of range for vec${vectorSize}`, position);
    mapped.push(STPQ_TO_XYZW[character] ?? character);
  }
  return mapped.join('');
}

/**
 * Translates a bounded GLSL ES 3.00 fragment snippet into WGSL.
 * Fails closed with `{ ok: false, reason, line, column }` on unsupported syntax or constructs.
 */
export function translateGlslSnippetToWgsl(source, options = {}) {
  if (typeof source !== 'string' || source.trim() === '') {
    return { ok: false, reason: 'snippet source must be a non-empty string', line: null, column: null };
  }
  try {
    const blanked = blankComments(source);
    const tokens = tokenize(blanked);
    const hostStructs = new Map();
    for (const [name, fields] of Object.entries(options.structs ?? {})) {
      hostStructs.set(name, { wgslName: name, fields: { ...fields }, host: true });
    }
    const items = parseProgram(tokens, hostStructs.keys());
    const uniforms = normalizeTypedMap(options.uniforms);
    const globals = normalizeTypedMap(options.globals);
    const samplers = new Map(Object.entries(options.samplers ?? {}));
    const hostFunctions = new Map(Object.entries(options.functions ?? {}));
    const entryRewrite = options.entryRewrite ?? {};
    const prefix = options.prefix ?? '';
    const builtins = new Map();
    for (const [name, entry] of Object.entries(options.builtins ?? {})) {
      if (typeof entry === 'string') builtins.set(name, { type: name === 'gl_FragCoord' ? 'vec4' : 'float', expr: entry });
      else if (entry && typeof entry === 'object') builtins.set(name, { type: entry.type ?? 'vec4', expr: entry.expr });
    }
    if (!builtins.has('gl_FragCoord')) builtins.set('gl_FragCoord', { type: 'vec4', expr: 'u67_fragCoord' });

    const structs = new Map(hostStructs);
    const userFunctions = new Map();
    const usedSamplers = new Set();
    const usedUniforms = new Set();
    const usedFunctions = new Set();
    const helpers = new Map();
    let usesFragCoord = false;
    let tempCounter = 0;

    for (const item of items) {
      if (item.kind === 'struct') {
        const wgslName = entryRewrite[item.name] ?? `${prefix}${safeIdent(item.name)}`;
        const fieldMap = {};
        const wgslFields = {};
        for (const field of item.fields) {
          fieldMap[field.name] = field.type;
          wgslFields[field.name] = safeIdent(field.name);
        }
        structs.set(item.name, { wgslName, fields: fieldMap, wgslFields, host: false });
      } else if (item.kind === 'fnProto' || item.kind === 'fnDef') {
        const list = userFunctions.get(item.name) ?? [];
        const signatureKey = item.params.map(parameter => typeKey(parameter.type)).join(',');
        const existing = list.find(entry => entry.signatureKey === signatureKey);
        if (!existing) {
          list.push({ name: item.name, returnType: item.returnType, params: item.params, signatureKey, wgslName: null });
          userFunctions.set(item.name, list);
        } else if (item.kind === 'fnDef') {
          existing.params = item.params;
        }
      }
    }
    for (const [name, list] of userFunctions) {
      for (const entry of list) {
        const base = entryRewrite[name] ?? `${prefix}${safeIdent(name)}`;
        entry.wgslName = list.length > 1
          ? `${base}__${entry.params.map(parameter => typeKey(parameter.type)).join('_') || 'void'}`
          : base;
      }
    }

    const toWgslType = (type, position) => {
      if (isArrayType(type)) {
        if (!type.size) throw new TranslateError('unsized array type is not supported', position);
        return `array<${toWgslType(type.element, position)}, ${type.size}>`;
      }
      if (GLSL_WGSL_TYPE[type] !== undefined) return GLSL_WGSL_TYPE[type];
      if (structs.has(type)) return structs.get(type).wgslName;
      throw new TranslateError(`unsupported type "${type}"`, position);
    };

    const ensureModHelper = (type, position) => {
      const key = `mod_${type}`;
      if (!helpers.has(key)) {
        const wgslType = toWgslType(type, position);
        helpers.set(key, `fn u67_mod_${type}(x: ${wgslType}, y: ${wgslType}) -> ${wgslType} {\n  return x - y * floor(x / y);\n}`);
      }
      return `u67_mod_${type}`;
    };

    const ensureMatrixDiagHelper = (dimension) => {
      const key = `mat${dimension}_diag`;
      if (!helpers.has(key)) {
        const columns = [];
        for (let column = 0; column < dimension; column++) {
          const values = Array.from({ length: dimension }, (_, row) => (row === column ? 'scalar' : '0.0'));
          columns.push(`vec${dimension}<f32>(${values.join(', ')})`);
        }
        helpers.set(key, `fn u67_${key}(scalar: f32) -> mat${dimension}x${dimension}<f32> {\n  return mat${dimension}x${dimension}<f32>(${columns.join(', ')});\n}`);
      }
      return `u67_${key}`;
    };

    const scopes = [new Map()];
    const pushScope = () => scopes.push(new Map());
    const popScope = () => scopes.pop();
    const declareLocal = (name, info) => scopes[scopes.length - 1].set(name, info);
    const lookupVariable = (name) => {
      for (let i = scopes.length - 1; i >= 0; i--) {
        if (scopes[i].has(name)) return scopes[i].get(name);
      }
      if (builtins.has(name)) {
        if (name === 'gl_FragCoord') usesFragCoord = true;
        const builtin = builtins.get(name);
        return { kind: 'builtin', type: builtin.type, expr: builtin.expr };
      }
      if (uniforms.has(name)) {
        usedUniforms.add(name);
        const uniform = uniforms.get(name);
        return { kind: 'uniform', type: uniform.type, expr: uniform.expr };
      }
      if (globals.has(name)) {
        const globalEntry = globals.get(name);
        return { kind: 'global', type: globalEntry.type, expr: globalEntry.expr };
      }
      if (samplers.has(name)) {
        usedSamplers.add(name);
        return { kind: 'sampler', type: 'sampler2D', expr: name };
      }
      return null;
    };

    const coerceExpression = (result, targetType, position) => {
      if (result.type === targetType) return result;
      if (targetType === 'float' && result.type === 'int') {
        if (/^-?\d+$/.test(result.code)) return { code: `${result.code}.0`, type: 'float' };
        return { code: `f32(${result.code})`, type: 'float' };
      }
      if (targetType === 'int' && result.type === 'uint') return { code: `i32(${result.code})`, type: 'int' };
      if (targetType === 'uint' && result.type === 'int') {
        if (/^\d+$/.test(result.code)) return { code: `${result.code}u`, type: 'uint' };
        return { code: `u32(${result.code})`, type: 'uint' };
      }
      if (VECTOR_META[targetType] && SCALAR_TYPES.has(result.type)) {
        const scalar = coerceExpression(result, VECTOR_META[targetType].element, position);
        return { code: `${toWgslType(targetType, position)}(${scalar.code})`, type: targetType };
      }
      if (VECTOR_META[targetType] && VECTOR_META[result.type] && VECTOR_META[targetType].size === VECTOR_META[result.type].size) {
        return { code: `${toWgslType(targetType, position)}(${result.code})`, type: targetType };
      }
      return result;
    };

    const splatTo = (result, targetVectorType, position) => {
      if (result.type === targetVectorType) return result;
      const meta = VECTOR_META[targetVectorType];
      if (!meta) return result;
      const scalar = coerceExpression(result, meta.element, position);
      return { code: `${toWgslType(targetVectorType, position)}(${scalar.code})`, type: targetVectorType };
    };

    const emitLvalue = (node, { forPointer = false } = {}) => {
      if (node.kind === 'group') return emitLvalue(node.expression, { forPointer });
      if (node.kind === 'ident') {
        const symbol = lookupVariable(node.name);
        if (!symbol) throw new TranslateError(`undeclared identifier "${node.name}"`, node.position);
        if (symbol.kind === 'ptr') return { code: forPointer ? symbol.expr : `(*${symbol.expr})`, type: symbol.type, isPtr: true };
        if (symbol.kind !== 'local' && symbol.kind !== 'globalVar') {
          throw new TranslateError(`cannot assign to read-only "${node.name}"`, node.position);
        }
        return { code: forPointer ? `&${symbol.expr}` : symbol.expr, type: symbol.type, isPtr: false };
      }
      if (node.kind === 'member') {
        const target = emitLvalue(node.object);
        if (VECTOR_META[target.type]) {
          const swizzle = parseSwizzle(node.property, VECTOR_META[target.type].size, node.position);
          if (forPointer) throw new TranslateError('passing a vector swizzle to an out/inout parameter is not supported', node.position);
          const resultType = swizzle.length === 1 ? VECTOR_META[target.type].element : vectorTypeFor(VECTOR_META[target.type].element, swizzle.length);
          return { code: `${target.code}.${swizzle}`, type: resultType, baseCode: target.code, swizzle, isPtr: false };
        }
        if (structs.has(target.type)) {
          const info = structs.get(target.type);
          const fieldType = info.fields[node.property];
          if (!fieldType) throw new TranslateError(`unknown field "${node.property}" on struct "${target.type}"`, node.position);
          const wgslField = info.host ? node.property : info.wgslFields[node.property];
          const code = `${target.code}.${wgslField}`;
          return { code: forPointer ? `&${code}` : code, type: fieldType, isPtr: false };
        }
        throw new TranslateError(`cannot access ".${node.property}" on "${target.type}"`, node.position);
      }
      if (node.kind === 'index') {
        const target = emitLvalue(node.object);
        const indexResult = emitExpression(node.index);
        let elementType;
        if (isArrayType(target.type)) elementType = target.type.element;
        else if (MATRIX_META[target.type]) elementType = vectorTypeFor('float', MATRIX_META[target.type].rows);
        else if (VECTOR_META[target.type]) elementType = VECTOR_META[target.type].element;
        else throw new TranslateError(`cannot index "${target.type}"`, node.position);
        const code = `${target.code}[${indexResult.code}]`;
        return { code: forPointer ? `&${code}` : code, type: elementType, isPtr: false };
      }
      throw new TranslateError('invalid assignment target', node.position);
    };

    const emitConstructor = (targetType, args, position) => {
      if (args.length === 0) throw new TranslateError(`constructor "${targetType}" needs at least one argument`, position);
      const emitted = args.map(emitExpression);
      if (SCALAR_TYPES.has(targetType)) {
        if (emitted.length !== 1) throw new TranslateError(`scalar constructor "${targetType}" takes 1 argument`, position);
        const argument = emitted[0];
        const inner = VECTOR_META[argument.type] ? `${argument.code}.x` : argument.code;
        return { code: `${toWgslType(targetType, position)}(${inner})`, type: targetType };
      }
      if (VECTOR_META[targetType]) {
        const { element, size } = VECTOR_META[targetType];
        const wgslType = toWgslType(targetType, position);
        if (emitted.length === 1) {
          const argument = emitted[0];
          if (VECTOR_META[argument.type]) {
            const sourceSize = VECTOR_META[argument.type].size;
            if (sourceSize === size) return { code: `${wgslType}(${argument.code})`, type: targetType };
            if (sourceSize > size) {
              const truncated = `${argument.code}.${XYZW.slice(0, size)}`;
              return VECTOR_META[argument.type].element === element
                ? { code: truncated, type: targetType }
                : { code: `${wgslType}(${truncated})`, type: targetType };
            }
            throw new TranslateError(`cannot construct "${targetType}" from smaller "${argument.type}"`, position);
          }
          if (SCALAR_TYPES.has(argument.type)) {
            const coerced = coerceExpression(argument, element, position);
            return { code: `${wgslType}(${coerced.code})`, type: targetType };
          }
          throw new TranslateError(`cannot construct "${targetType}" from "${argument.type}"`, position);
        }
        let total = 0;
        const parts = emitted.map((argument, index) => {
          const argumentSize = vectorSizeOf(argument.type);
          if (argumentSize === 0) throw new TranslateError(`invalid argument "${argument.type}" for "${targetType}"`, args[index].position);
          total += argumentSize;
          if (argumentSize === 1) return coerceExpression(argument, element, args[index].position).code;
          if (VECTOR_META[argument.type].element !== element) return `${toWgslType(vectorTypeFor(element, argumentSize), position)}(${argument.code})`;
          return argument.code;
        });
        if (total !== size) throw new TranslateError(`"${targetType}" expects ${size} components, got ${total}`, position);
        return { code: `${wgslType}(${parts.join(', ')})`, type: targetType };
      }
      if (MATRIX_META[targetType]) {
        const { columns, rows } = MATRIX_META[targetType];
        const wgslType = toWgslType(targetType, position);
        if (emitted.length === 1) {
          const argument = emitted[0];
          if (SCALAR_TYPES.has(argument.type)) {
            if (columns !== rows) throw new TranslateError('diagonal constructor requires square matrix', position);
            const scalar = coerceExpression(argument, 'float', position).code;
            if (isLiteralExpression(args[0])) {
              const entries = [];
              for (let column = 0; column < columns; column++) {
                for (let row = 0; row < rows; row++) entries.push(row === column ? scalar : '0.0');
              }
              return { code: `${wgslType}(${entries.join(', ')})`, type: targetType };
            }
            return { code: `${ensureMatrixDiagHelper(columns)}(${scalar})`, type: targetType };
          }
          if (MATRIX_META[argument.type]) {
            const source = MATRIX_META[argument.type];
            const columnExprs = [];
            for (let column = 0; column < columns; column++) {
              if (column < source.columns) {
                if (source.rows === rows) columnExprs.push(`${argument.code}[${column}]`);
                else if (source.rows > rows) columnExprs.push(`${argument.code}[${column}].${XYZW.slice(0, rows)}`);
                else {
                  const pad = Array.from({ length: rows - source.rows }, (_, offset) => (source.rows + offset === column ? '1.0' : '0.0'));
                  columnExprs.push(`vec${rows}<f32>(${argument.code}[${column}], ${pad.join(', ')})`);
                }
              } else {
                const unit = Array.from({ length: rows }, (_, row) => (row === column ? '1.0' : '0.0'));
                columnExprs.push(`vec${rows}<f32>(${unit.join(', ')})`);
              }
            }
            return { code: `${wgslType}(${columnExprs.join(', ')})`, type: targetType };
          }
          throw new TranslateError(`cannot construct "${targetType}" from "${argument.type}"`, position);
        }
        const parts = emitted.map((argument, index) => {
          if (SCALAR_TYPES.has(argument.type)) return coerceExpression(argument, 'float', args[index].position).code;
          if (VECTOR_META[argument.type]) {
            return VECTOR_META[argument.type].element === 'float'
              ? argument.code
              : `${toWgslType(vectorTypeFor('float', VECTOR_META[argument.type].size), position)}(${argument.code})`;
          }
          throw new TranslateError(`invalid argument "${argument.type}" for "${targetType}"`, args[index].position);
        });
        return { code: `${wgslType}(${parts.join(', ')})`, type: targetType };
      }
      if (structs.has(targetType)) {
        const info = structs.get(targetType);
        const fieldTypes = Object.values(info.fields);
        if (emitted.length !== fieldTypes.length) {
          throw new TranslateError(`struct "${targetType}" expects ${fieldTypes.length} fields, got ${emitted.length}`, position);
        }
        const parts = emitted.map((argument, index) => coerceExpression(argument, fieldTypes[index], args[index].position).code);
        return { code: `${info.wgslName}(${parts.join(', ')})`, type: targetType };
      }
      throw new TranslateError(`unknown constructor "${targetType}"`, position);
    };

    const emitSamplerCall = (functionName, args, position) => {
      if (args.length < 2 || args[0].kind !== 'ident' || !samplers.has(args[0].name)) {
        throw new TranslateError(`${functionName}() requires a declared sampler2D as its first argument`, position);
      }
      const samplerName = args[0].name;
      usedSamplers.add(samplerName);
      const config = samplers.get(samplerName);
      const rest = args.slice(1).map(emitExpression);
      const callCustom = (custom, callArgs) => (typeof custom === 'function' ? custom(...callArgs) : `${custom}(${callArgs.join(', ')})`);
      if (functionName === 'texture') {
        if (rest.length !== 1 && rest.length !== 2) throw new TranslateError('texture() expects 2 or 3 arguments', position);
        const uv = coerceExpression(rest[0], 'vec2', args[1].position).code;
        if (rest.length === 2) {
          const bias = coerceExpression(rest[1], 'float', args[2].position).code;
          if (config.sampleFn) return { code: callCustom(config.sampleFn, [uv, bias]), type: 'vec4' };
          return { code: `textureSampleBias(${config.texture}, ${config.sampler}, ${uv}, ${bias})`, type: 'vec4' };
        }
        if (config.sampleFn) return { code: callCustom(config.sampleFn, [uv]), type: 'vec4' };
        if (config.useSampleLevel) return { code: `textureSampleLevel(${config.texture}, ${config.sampler}, ${uv}, 0.0)`, type: 'vec4' };
        return { code: `textureSample(${config.texture}, ${config.sampler}, ${uv})`, type: 'vec4' };
      }
      if (functionName === 'textureLod') {
        if (rest.length !== 2) throw new TranslateError('textureLod() expects 3 arguments', position);
        const uv = coerceExpression(rest[0], 'vec2', args[1].position).code;
        const lod = coerceExpression(rest[1], 'float', args[2].position).code;
        if (config.sampleLodFn) return { code: callCustom(config.sampleLodFn, [uv, lod]), type: 'vec4' };
        return { code: `textureSampleLevel(${config.texture}, ${config.sampler}, ${uv}, ${lod})`, type: 'vec4' };
      }
      if (functionName === 'texelFetch') {
        if (rest.length !== 2) throw new TranslateError('texelFetch() expects 3 arguments', position);
        const coord = coerceExpression(rest[0], 'ivec2', args[1].position).code;
        const lod = coerceExpression(rest[1], 'int', args[2].position).code;
        if (config.fetchFn) return { code: callCustom(config.fetchFn, [coord, lod]), type: 'vec4' };
        return { code: `textureLoad(${config.texture}, ${coord}, ${lod})`, type: 'vec4' };
      }
      if (functionName === 'textureSize') {
        if (rest.length !== 1) throw new TranslateError('textureSize() expects 2 arguments', position);
        const lod = coerceExpression(rest[0], 'int', args[1].position).code;
        if (config.sizeFn) return { code: callCustom(config.sizeFn, [lod]), type: 'ivec2' };
        return { code: `vec2<i32>(textureDimensions(${config.texture}, ${lod}))`, type: 'ivec2' };
      }
      throw new TranslateError(`unsupported texture function "${functionName}"`, position);
    };

    const emitFloatBitCheck = (kind, argument) => {
      const size = vectorSizeOf(argument.type);
      const uintType = size === 1 ? 'u32' : `vec${size}<u32>`;
      const mask = size === 1 ? '0x7fffffffu' : `vec${size}<u32>(0x7fffffffu)`;
      const infinityBits = size === 1 ? '0x7f800000u' : `vec${size}<u32>(0x7f800000u)`;
      const compare = kind === 'isnan' ? '>' : '==';
      return {
        code: `((bitcast<${uintType}>(${argument.code}) & ${mask}) ${compare} ${infinityBits})`,
        type: size === 1 ? 'bool' : `bvec${size}`,
      };
    };

    const emitBuiltinCall = (name, args, position) => {
      if (name === 'texture' || name === 'textureLod' || name === 'texelFetch' || name === 'textureSize') {
        return emitSamplerCall(name, args, position);
      }
      const emitted = args.map(emitExpression);
      if (name === 'mod') {
        if (emitted.length !== 2) throw new TranslateError('mod() expects 2 arguments', position);
        const targetType = VECTOR_META[emitted[0].type] ? emitted[0].type : (VECTOR_META[emitted[1].type] ? emitted[1].type : 'float');
        const first = coerceExpression(emitted[0], targetType, args[0].position);
        const second = coerceExpression(emitted[1], targetType, args[1].position);
        return { code: `${ensureModHelper(targetType, position)}(${first.code}, ${second.code})`, type: targetType };
      }
      if (name === 'atan') {
        if (emitted.length === 1) return { code: `atan(${emitted[0].code})`, type: emitted[0].type };
        if (emitted.length === 2) {
          const targetType = VECTOR_META[emitted[0].type] ? emitted[0].type : emitted[1].type;
          const first = coerceExpression(emitted[0], targetType, args[0].position);
          const second = coerceExpression(emitted[1], targetType, args[1].position);
          return { code: `atan2(${first.code}, ${second.code})`, type: targetType };
        }
        throw new TranslateError('atan() expects 1 or 2 arguments', position);
      }
      if (name === 'mix') {
        if (emitted.length !== 3) throw new TranslateError('mix() expects 3 arguments', position);
        const valueType = emitted[0].type;
        if (emitted[2].type === 'bool' || VECTOR_META[emitted[2].type]?.element === 'bool') {
          return { code: `select(${emitted[0].code}, ${emitted[1].code}, ${emitted[2].code})`, type: valueType };
        }
        const first = coerceExpression(emitted[0], valueType, args[0].position);
        const second = coerceExpression(emitted[1], valueType, args[1].position);
        const weight = VECTOR_META[emitted[2].type] ? emitted[2] : coerceExpression(emitted[2], 'float', args[2].position);
        return { code: `mix(${first.code}, ${second.code}, ${weight.code})`, type: valueType };
      }
      if (SPLAT_BUILTINS.has(name)) {
        const vectorArgument = emitted.find(argument => VECTOR_META[argument.type]);
        const targetType = vectorArgument ? vectorArgument.type : (emitted[0]?.type ?? 'float');
        const aligned = emitted.map((argument, index) => coerceExpression(argument, targetType, args[index].position));
        return { code: `${name}(${aligned.map(argument => argument.code).join(', ')})`, type: targetType };
      }
      if (name === 'pow') {
        if (emitted.length !== 2) throw new TranslateError('pow() expects 2 arguments', position);
        const targetType = VECTOR_META[emitted[0].type] ? emitted[0].type : (VECTOR_META[emitted[1].type] ? emitted[1].type : 'float');
        const base = coerceExpression(emitted[0], targetType, args[0].position);
        const exponent = coerceExpression(emitted[1], targetType, args[1].position);
        return { code: `pow(${base.code}, ${exponent.code})`, type: targetType };
      }
      if (SAME_SHAPE_FLOAT_BUILTINS.has(name) || SAME_SHAPE_NUMERIC_BUILTINS.has(name)) {
        if (emitted.length !== 1) throw new TranslateError(`${name}() expects 1 argument`, position);
        const wgslName = RENAME_BUILTINS[name] ?? name;
        return { code: `${wgslName}(${emitted[0].code})`, type: emitted[0].type };
      }
      if (name === 'length' || name === 'distance' || name === 'dot') {
        return { code: `${name}(${emitted.map(argument => argument.code).join(', ')})`, type: 'float' };
      }
      if (name === 'cross') return { code: `cross(${emitted[0].code}, ${emitted[1].code})`, type: 'vec3' };
      if (name === 'reflect' || name === 'refract' || name === 'faceforward') {
        const wgslName = RENAME_BUILTINS[name] ?? name;
        return { code: `${wgslName}(${emitted.map(argument => argument.code).join(', ')})`, type: emitted[0].type };
      }
      if (name === 'any' || name === 'all') return { code: `${name}(${emitted[0].code})`, type: 'bool' };
      if (name === 'not') return { code: `(!(${emitted[0].code}))`, type: emitted[0].type };
      if (RELATIONAL_VEC_OPS[name]) {
        if (emitted.length !== 2) throw new TranslateError(`${name}() expects 2 arguments`, position);
        const size = VECTOR_META[emitted[0].type]?.size;
        if (!size) throw new TranslateError(`${name}() expects vector arguments`, position);
        return { code: `(${emitted[0].code} ${RELATIONAL_VEC_OPS[name]} ${emitted[1].code})`, type: `bvec${size}` };
      }
      if (name === 'determinant') return { code: `determinant(${emitted[0].code})`, type: 'float' };
      if (name === 'transpose') {
        const matrix = MATRIX_META[emitted[0].type];
        if (!matrix) throw new TranslateError('transpose() expects a matrix', position);
        return { code: `transpose(${emitted[0].code})`, type: `mat${matrix.rows}x${matrix.columns}` };
      }
      if (name === 'isnan' || name === 'isinf') {
        if (emitted.length !== 1) throw new TranslateError(`${name}() expects 1 argument`, position);
        return emitFloatBitCheck(name, emitted[0]);
      }
      if (name === 'floatBitsToInt' || name === 'floatBitsToUint' || name === 'intBitsToFloat' || name === 'uintBitsToFloat') {
        if (emitted.length !== 1) throw new TranslateError(`${name}() expects 1 argument`, position);
        const size = vectorSizeOf(emitted[0].type);
        const element = name.endsWith('Int') ? 'int' : name.endsWith('Uint') ? 'uint' : 'float';
        const target = vectorTypeFor(element, size);
        return { code: `bitcast<${toWgslType(target, position)}>(${emitted[0].code})`, type: target };
      }
      return null;
    };

    const emitBinary = (operator, left, right, position) => {
      if (operator === '&&' || operator === '||') return { code: `(${left.code} ${operator} ${right.code})`, type: 'bool' };
      if (operator === '^^') return { code: `(bool(${left.code}) != bool(${right.code}))`, type: 'bool' };
      if (operator === '==' || operator === '!=') {
        if (VECTOR_META[left.type] && VECTOR_META[right.type]) {
          const reducer = operator === '==' ? 'all' : 'any';
          return { code: `${reducer}(${left.code} ${operator} ${right.code})`, type: 'bool' };
        }
        const common = left.type === 'float' || right.type === 'float' ? 'float' : left.type;
        return { code: `(${coerceExpression(left, common, position).code} ${operator} ${coerceExpression(right, common, position).code})`, type: 'bool' };
      }
      if (['<', '<=', '>', '>='].includes(operator)) {
        const common = left.type === 'float' || right.type === 'float' ? 'float' : left.type;
        return { code: `(${coerceExpression(left, common, position).code} ${operator} ${coerceExpression(right, common, position).code})`, type: 'bool' };
      }
      if (operator === '<<' || operator === '>>') {
        if (VECTOR_META[left.type]) {
          const size = VECTOR_META[left.type].size;
          const uintVector = `vec${size}<u32>`;
          const shifted = VECTOR_META[right.type]
            ? (right.type === `uvec${size}` ? right.code : `${uintVector}(${right.code})`)
            : `${uintVector}(${coerceExpression(right, 'uint', position).code})`;
          return { code: `(${left.code} ${operator} ${shifted})`, type: left.type };
        }
        const shifted = coerceExpression(right, 'uint', position).code;
        return { code: `(${left.code} ${operator} ${shifted})`, type: left.type };
      }
      if (operator === '*') {
        if (MATRIX_META[left.type] && MATRIX_META[right.type]) {
          const leftMeta = MATRIX_META[left.type];
          const rightMeta = MATRIX_META[right.type];
          return { code: `(${left.code} * ${right.code})`, type: `mat${rightMeta.columns}x${leftMeta.rows}` };
        }
        if (MATRIX_META[left.type] && VECTOR_META[right.type]) {
          return { code: `(${left.code} * ${right.code})`, type: vectorTypeFor('float', MATRIX_META[left.type].rows) };
        }
        if (VECTOR_META[left.type] && MATRIX_META[right.type]) {
          return { code: `(${left.code} * ${right.code})`, type: vectorTypeFor('float', MATRIX_META[right.type].columns) };
        }
        if (MATRIX_META[left.type] && SCALAR_TYPES.has(right.type)) {
          return { code: `(${left.code} * ${coerceExpression(right, 'float', position).code})`, type: left.type };
        }
        if (SCALAR_TYPES.has(left.type) && MATRIX_META[right.type]) {
          return { code: `(${coerceExpression(left, 'float', position).code} * ${right.code})`, type: right.type };
        }
        if (VECTOR_META[left.type] && SCALAR_TYPES.has(right.type)) {
          return { code: `(${left.code} * ${coerceExpression(right, VECTOR_META[left.type].element, position).code})`, type: left.type };
        }
        if (SCALAR_TYPES.has(left.type) && VECTOR_META[right.type]) {
          return { code: `(${coerceExpression(left, VECTOR_META[right.type].element, position).code} * ${right.code})`, type: right.type };
        }
        const common = left.type === 'float' || right.type === 'float' ? 'float' : left.type;
        return { code: `(${coerceExpression(left, common, position).code} * ${coerceExpression(right, common, position).code})`, type: common };
      }
      if (operator === '/') {
        if (VECTOR_META[left.type] && SCALAR_TYPES.has(right.type)) {
          return { code: `(${left.code} / ${coerceExpression(right, VECTOR_META[left.type].element, position).code})`, type: left.type };
        }
        if (SCALAR_TYPES.has(left.type) && VECTOR_META[right.type]) {
          const lhs = splatTo(left, right.type, position);
          return { code: `(${lhs.code} / ${right.code})`, type: right.type };
        }
        const common = left.type === 'float' || right.type === 'float' ? 'float' : left.type;
        return { code: `(${coerceExpression(left, common, position).code} / ${coerceExpression(right, common, position).code})`, type: common };
      }
      if (['+', '-', '%', '&', '|', '^'].includes(operator)) {
        if (VECTOR_META[left.type] && SCALAR_TYPES.has(right.type)) {
          const rhs = splatTo(right, left.type, position);
          return { code: `(${left.code} ${operator} ${rhs.code})`, type: left.type };
        }
        if (SCALAR_TYPES.has(left.type) && VECTOR_META[right.type]) {
          const lhs = splatTo(left, right.type, position);
          return { code: `(${lhs.code} ${operator} ${right.code})`, type: right.type };
        }
        const common = left.type === 'float' || right.type === 'float' ? 'float' : left.type;
        return { code: `(${coerceExpression(left, common, position).code} ${operator} ${coerceExpression(right, common, position).code})`, type: common };
      }
      throw new TranslateError(`unsupported binary operator "${operator}"`, position);
    };

    const emitExpression = (node) => {
      if (node.kind === 'group') {
        const inner = emitExpression(node.expression);
        return { code: `(${inner.code})`, type: inner.type };
      }
      if (node.kind === 'lit') {
        if (node.literalType === 'float') return { code: formatFloatLiteral(node.raw), type: 'float' };
        if (node.literalType === 'uint') return { code: formatUintLiteral(node.raw), type: 'uint' };
        if (node.literalType === 'int') return { code: node.raw, type: 'int' };
        return { code: node.raw, type: 'bool' };
      }
      if (node.kind === 'ident') {
        const symbol = lookupVariable(node.name);
        if (!symbol) throw new TranslateError(`undeclared identifier "${node.name}"`, node.position);
        if (symbol.kind === 'ptr') return { code: `(*${symbol.expr})`, type: symbol.type };
        return { code: symbol.expr, type: symbol.type };
      }
      if (node.kind === 'unary') {
        if (node.operator === '++' || node.operator === '--') {
          throw new TranslateError(`prefix "${node.operator}" inside an expression is not supported in WGSL`, node.position);
        }
        const inner = emitExpression(node.argument);
        if (node.operator === '+') return inner;
        if (node.operator === '-' && node.argument.kind === 'lit') return { code: `-${inner.code}`, type: inner.type };
        return { code: `(${node.operator}${inner.code})`, type: inner.type };
      }
      if (node.kind === 'postUpdate') {
        throw new TranslateError(`postfix "${node.operator}" inside an expression is not supported in WGSL`, node.position);
      }
      if (node.kind === 'assign') {
        throw new TranslateError('assignment inside an expression is not supported in WGSL', node.position);
      }
      if (node.kind === 'binary') {
        return emitBinary(node.operator, emitExpression(node.left), emitExpression(node.right), node.position);
      }
      if (node.kind === 'ternary') {
        if (hasSideEffects(node.thenExpression) || hasSideEffects(node.elseExpression)) {
          throw new TranslateError('ternary branches with side effects are not supported in WGSL', node.position);
        }
        const condition = emitExpression(node.condition);
        const trueValue = emitExpression(node.thenExpression);
        const falseValue = emitExpression(node.elseExpression);
        const resultType = trueValue.type === 'float' || falseValue.type === 'float' ? 'float' : trueValue.type;
        if (!SCALAR_TYPES.has(resultType) && !VECTOR_META[resultType]) {
          throw new TranslateError(`ternary operator on "${resultType}" is not supported in WGSL`, node.position);
        }
        const alignedTrue = coerceExpression(trueValue, resultType, node.thenExpression.position);
        const alignedFalse = coerceExpression(falseValue, resultType, node.elseExpression.position);
        return { code: `select(${alignedFalse.code}, ${alignedTrue.code}, ${condition.code})`, type: resultType };
      }
      if (node.kind === 'member') {
        const target = emitExpression(node.object);
        if (VECTOR_META[target.type]) {
          const swizzle = parseSwizzle(node.property, VECTOR_META[target.type].size, node.position);
          const resultType = swizzle.length === 1 ? VECTOR_META[target.type].element : vectorTypeFor(VECTOR_META[target.type].element, swizzle.length);
          return { code: `${target.code}.${swizzle}`, type: resultType };
        }
        if (structs.has(target.type)) {
          const info = structs.get(target.type);
          const fieldType = info.fields[node.property];
          if (!fieldType) throw new TranslateError(`unknown field "${node.property}" on struct "${target.type}"`, node.position);
          const wgslField = info.host ? node.property : info.wgslFields[node.property];
          return { code: `${target.code}.${wgslField}`, type: fieldType };
        }
        throw new TranslateError(`cannot access ".${node.property}" on "${target.type}"`, node.position);
      }
      if (node.kind === 'lengthMethod') {
        const target = emitExpression(node.object);
        if (isArrayType(target.type) && target.type.size) return { code: String(target.type.size), type: 'int' };
        if (VECTOR_META[target.type]) return { code: String(VECTOR_META[target.type].size), type: 'int' };
        if (MATRIX_META[target.type]) return { code: String(MATRIX_META[target.type].columns), type: 'int' };
        throw new TranslateError('cannot determine .length() for this expression', node.position);
      }
      if (node.kind === 'index') {
        const target = emitExpression(node.object);
        const indexResult = emitExpression(node.index);
        let elementType;
        if (isArrayType(target.type)) elementType = target.type.element;
        else if (MATRIX_META[target.type]) elementType = vectorTypeFor('float', MATRIX_META[target.type].rows);
        else if (VECTOR_META[target.type]) elementType = VECTOR_META[target.type].element;
        else throw new TranslateError(`cannot index "${target.type}"`, node.position);
        return { code: `${target.code}[${indexResult.code}]`, type: elementType };
      }
      if (node.kind === 'arrayCtor') {
        if (node.args.length !== node.size) {
          throw new TranslateError(`array constructor expects ${node.size} elements, got ${node.args.length}`, node.position);
        }
        const parts = node.args.map(argument => coerceExpression(emitExpression(argument), node.element, argument.position).code);
        return {
          code: `array<${toWgslType(node.element, node.position)}, ${node.size}>(${parts.join(', ')})`,
          type: { kind: 'array', element: node.element, size: node.size },
        };
      }
      if (node.kind === 'call') {
        if (node.callee.kind !== 'ident') throw new TranslateError('indirect calls are not supported', node.position);
        const functionName = node.callee.name;
        if (isBuiltinTypeName(functionName) || structs.has(functionName)) {
          return emitConstructor(functionName, node.args, node.position);
        }
        if (userFunctions.has(functionName)) {
          const overloads = userFunctions.get(functionName);
          const matching = overloads.filter(entry => entry.params.length === node.args.length);
          if (matching.length === 0) throw new TranslateError(`wrong argument count for "${functionName}"`, node.position);
          let chosen = matching[0];
          if (matching.length > 1) {
            const argTypes = node.args.map(argument => emitExpression(argument).type);
            chosen = matching.find(entry => entry.params.every((parameter, index) => typeKey(parameter.type) === typeKey(argTypes[index]))) ?? matching[0];
          }
          const callArgs = chosen.params.map((parameter, index) => {
            const argumentNode = node.args[index];
            if (parameter.qualifier === 'out' || parameter.qualifier === 'inout') {
              return emitLvalue(argumentNode, { forPointer: true }).code;
            }
            return coerceExpression(emitExpression(argumentNode), parameter.type, argumentNode.position).code;
          });
          return { code: `${chosen.wgslName}(${callArgs.join(', ')})`, type: chosen.returnType };
        }
        if (hostFunctions.has(functionName)) {
          usedFunctions.add(functionName);
          const hostFunction = hostFunctions.get(functionName);
          const callArgs = node.args.map((argument, index) => {
            const expected = hostFunction.params?.[index];
            const result = emitExpression(argument);
            return expected ? coerceExpression(result, expected, argument.position).code : result.code;
          });
          return { code: `${hostFunction.wgslName ?? functionName}(${callArgs.join(', ')})`, type: hostFunction.returnType };
        }
        const builtin = emitBuiltinCall(functionName, node.args, node.position);
        if (builtin) return builtin;
        throw new TranslateError(`unsupported function "${functionName}"`, node.position);
      }
      throw new TranslateError(`unsupported expression kind "${node.kind}"`, node.position);
    };

    const emitAssignLines = (node, indent) => {
      if (node.right.kind === 'assign') {
        const innerLines = emitAssignLines(node.right, indent);
        const outerLines = emitAssignLines({ kind: 'assign', operator: node.operator, left: node.left, right: node.right.left, position: node.position }, indent);
        return [...innerLines, ...outerLines];
      }
      const lhs = emitLvalue(node.left);
      const rhs = emitExpression(node.right);
      if (lhs.swizzle && lhs.swizzle.length > 1) {
        if (hasSideEffects(node.left)) throw new TranslateError('complex swizzle assignment is not supported', node.position);
        const temporary = `u67_sw${tempCounter++}`;
        let rhsCode;
        if (node.operator === '=') {
          rhsCode = coerceExpression(rhs, lhs.type, node.position).code;
        } else {
          const binaryOp = node.operator.slice(0, -1);
          rhsCode = emitBinary(binaryOp, { code: lhs.code, type: lhs.type }, rhs, node.position).code;
        }
        const lines = [`${indent}let ${temporary} = ${rhsCode};`];
        for (let i = 0; i < lhs.swizzle.length; i++) {
          lines.push(`${indent}${lhs.baseCode}.${lhs.swizzle[i]} = ${temporary}.${XYZW[i]};`);
        }
        return lines;
      }
      if (node.operator === '=') {
        return [`${indent}${lhs.code} = ${coerceExpression(rhs, lhs.type, node.position).code};`];
      }
      const binaryOp = node.operator.slice(0, -1);
      if (binaryOp === '<<' || binaryOp === '>>') {
        const shifted = emitBinary(binaryOp, { code: lhs.code, type: lhs.type }, rhs, node.position);
        return [`${indent}${lhs.code} = ${shifted.code};`];
      }
      if (VECTOR_META[lhs.type] && SCALAR_TYPES.has(rhs.type)) {
        if (binaryOp === '*' || binaryOp === '/') {
          return [`${indent}${lhs.code} ${node.operator} ${coerceExpression(rhs, VECTOR_META[lhs.type].element, node.position).code};`];
        }
        return [`${indent}${lhs.code} ${node.operator} ${splatTo(rhs, lhs.type, node.position).code};`];
      }
      return [`${indent}${lhs.code} ${node.operator} ${coerceExpression(rhs, lhs.type, node.position).code};`];
    };

    const emitStepExpression = (expression) => {
      if ((expression.kind === 'unary' || expression.kind === 'postUpdate') && (expression.operator === '++' || expression.operator === '--')) {
        const lhs = emitLvalue(expression.argument);
        const one = lhs.type === 'float' ? '1.0' : lhs.type === 'uint' ? '1u' : '1';
        return `${lhs.code} ${expression.operator === '++' ? '+=' : '-='} ${one}`;
      }
      if (expression.kind === 'assign') {
        const lines = emitAssignLines(expression, '');
        if (lines.length === 1) return lines[0].replace(/;$/, '');
        throw new TranslateError('multi-statement for-loop update is not supported', expression.position);
      }
      throw new TranslateError('unsupported for-loop update expression', expression.position);
    };

    let currentReturnType = 'void';

    const emitStatement = (statement, indent) => {
      if (statement.kind === 'empty') return [];
      if (statement.kind === 'block') {
        pushScope();
        const inner = statement.statements.flatMap(entry => emitStatement(entry, `${indent}  `));
        popScope();
        return [`${indent}{`, ...inner, `${indent}}`];
      }
      if (statement.kind === 'varDecl') {
        const lines = [];
        for (const declaration of statement.declarations) {
          let type = declaration.type;
          let initCode = null;
          if (declaration.initializer) {
            const result = emitExpression(declaration.initializer);
            if (isArrayType(type) && type.size === null && isArrayType(result.type)) {
              type = { kind: 'array', element: type.element, size: result.type.size };
            }
            initCode = isArrayType(type) ? result.code : coerceExpression(result, type, declaration.position).code;
          }
          const wgslName = safeIdent(declaration.name, true);
          declareLocal(declaration.name, { kind: 'local', type, expr: wgslName });
          const wgslType = toWgslType(type, declaration.position);
          lines.push(initCode !== null
            ? `${indent}var ${wgslName}: ${wgslType} = ${initCode};`
            : `${indent}var ${wgslName}: ${wgslType};`);
        }
        return lines;
      }
      if (statement.kind === 'if') {
        const condition = emitExpression(statement.condition);
        const lines = [`${indent}if (${condition.code}) {`];
        if (statement.thenBranch.kind === 'block') {
          pushScope();
          lines.push(...statement.thenBranch.statements.flatMap(entry => emitStatement(entry, `${indent}  `)));
          popScope();
        } else {
          lines.push(...emitStatement(statement.thenBranch, `${indent}  `));
        }
        if (statement.elseBranch) {
          if (statement.elseBranch.kind === 'if') {
            const elseIf = emitStatement(statement.elseBranch, indent);
            lines.push(`${indent}} else ${elseIf[0].trimStart()}`, ...elseIf.slice(1));
          } else {
            lines.push(`${indent}} else {`);
            if (statement.elseBranch.kind === 'block') {
              pushScope();
              lines.push(...statement.elseBranch.statements.flatMap(entry => emitStatement(entry, `${indent}  `)));
              popScope();
            } else {
              lines.push(...emitStatement(statement.elseBranch, `${indent}  `));
            }
            lines.push(`${indent}}`);
          }
        } else {
          lines.push(`${indent}}`);
        }
        return lines;
      }
      if (statement.kind === 'for') {
        pushScope();
        let initCode = '';
        if (statement.init) {
          if (statement.init.kind === 'varDecl') {
            const declLines = emitStatement(statement.init, '');
            if (declLines.length !== 1) throw new TranslateError('for-loop init may declare only one variable', statement.init.position);
            initCode = declLines[0].replace(/;$/, '');
          } else {
            initCode = emitStepExpression(statement.init.expression);
          }
        }
        const condCode = statement.condition ? emitExpression(statement.condition).code : '';
        const stepCode = statement.step ? emitStepExpression(statement.step) : '';
        const lines = [`${indent}for (${initCode}; ${condCode}; ${stepCode}) {`];
        if (statement.body.kind === 'block') {
          lines.push(...statement.body.statements.flatMap(entry => emitStatement(entry, `${indent}  `)));
        } else {
          lines.push(...emitStatement(statement.body, `${indent}  `));
        }
        popScope();
        lines.push(`${indent}}`);
        return lines;
      }
      if (statement.kind === 'break') return [`${indent}break;`];
      if (statement.kind === 'continue') return [`${indent}continue;`];
      if (statement.kind === 'discard') return [`${indent}discard;`];
      if (statement.kind === 'return') {
        if (!statement.value) return [`${indent}return;`];
        const result = coerceExpression(emitExpression(statement.value), currentReturnType, statement.position);
        return [`${indent}return ${result.code};`];
      }
      if (statement.kind === 'exprStmt') {
        const expression = statement.expression;
        if (expression.kind === 'assign') return emitAssignLines(expression, indent);
        if ((expression.kind === 'unary' || expression.kind === 'postUpdate') && (expression.operator === '++' || expression.operator === '--')) {
          return [`${indent}${emitStepExpression(expression)};`];
        }
        return [`${indent}${emitExpression(expression).code};`];
      }
      throw new TranslateError(`unsupported statement "${statement.kind}"`, statement.position);
    };

    const outputSections = [];
    for (const item of items) {
      if (item.kind === 'struct') {
        const info = structs.get(item.name);
        const fieldLines = item.fields.map(field => `  ${info.wgslFields[field.name]}: ${toWgslType(field.type, field.position)},`);
        outputSections.push(`struct ${info.wgslName} {\n${fieldLines.join('\n')}\n};`);
      } else if (item.kind === 'varDecl') {
        const lines = [];
        for (const declaration of item.declarations) {
          let type = declaration.type;
          let initCode = null;
          if (declaration.initializer) {
            const result = emitExpression(declaration.initializer);
            if (isArrayType(type) && type.size === null && isArrayType(result.type)) {
              type = { kind: 'array', element: type.element, size: result.type.size };
            }
            initCode = isArrayType(type) ? result.code : coerceExpression(result, type, declaration.position).code;
          }
          const wgslName = entryRewrite[declaration.name] ?? `${prefix}${safeIdent(declaration.name)}`;
          declareLocal(declaration.name, { kind: item.isConst ? 'const' : 'globalVar', type, expr: wgslName });
          const wgslType = toWgslType(type, declaration.position);
          // WGSL forbids runtime indexing into a `const` array; emit top-level arrays as `var<private>`.
          const keyword = item.isConst && !isArrayType(type) ? 'const' : 'var<private>';
          lines.push(initCode !== null ? `${keyword} ${wgslName}: ${wgslType} = ${initCode};` : `${keyword} ${wgslName}: ${wgslType};`);
        }
        outputSections.push(lines.join('\n'));
      } else if (item.kind === 'fnDef') {
        const overloads = userFunctions.get(item.name);
        const signatureKey = item.params.map(parameter => typeKey(parameter.type)).join(',');
        const fnMeta = overloads.find(entry => entry.signatureKey === signatureKey);
        const inParamNames = new Set(item.params.filter(parameter => parameter.qualifier === 'in' && parameter.name).map(parameter => parameter.name));
        const mutatedInParams = new Set();
        collectMutatedParams(item.body, inParamNames, userFunctions, mutatedInParams);

        pushScope();
        currentReturnType = item.returnType;
        const paramDecls = [];
        const prelude = [];
        item.params.forEach((parameter, index) => {
          const paramName = parameter.name ?? `u67_arg${index}`;
          const wgslName = safeIdent(paramName, true);
          const wgslType = toWgslType(parameter.type, parameter.position);
          if (parameter.qualifier === 'out' || parameter.qualifier === 'inout') {
            paramDecls.push(`${wgslName}: ptr<function, ${wgslType}>`);
            declareLocal(paramName, { kind: 'ptr', type: parameter.type, expr: wgslName });
          } else if (mutatedInParams.has(paramName)) {
            const rawParam = `u67_p_${wgslName}`;
            paramDecls.push(`${rawParam}: ${wgslType}`);
            prelude.push(`  var ${wgslName}: ${wgslType} = ${rawParam};`);
            declareLocal(paramName, { kind: 'local', type: parameter.type, expr: wgslName });
          } else {
            paramDecls.push(`${wgslName}: ${wgslType}`);
            declareLocal(paramName, { kind: 'local', type: parameter.type, expr: wgslName });
          }
        });
        const bodyLines = item.body.statements.flatMap(entry => emitStatement(entry, '  '));
        popScope();
        const returnSuffix = item.returnType === 'void' ? '' : ` -> ${toWgslType(item.returnType, item.position)}`;
        outputSections.push(`fn ${fnMeta.wgslName}(${paramDecls.join(', ')})${returnSuffix} {\n${[...prelude, ...bodyLines].join('\n')}\n}`);
      }
    }

    const helperCode = [...helpers.values()];
    const code = [...helperCode, ...outputSections].filter(Boolean).join('\n\n');
    return {
      ok: true,
      code,
      usesFragCoord,
      usedSamplers: [...usedSamplers].sort(),
      usedUniforms: [...usedUniforms].sort(),
      usedFunctions: [...usedFunctions].sort(),
      helpers: [...helpers.keys()].sort(),
    };
  } catch (error) {
    if (error instanceof TranslateError) {
      return { ok: false, reason: error.message, line: error.position?.line ?? null, column: error.position?.column ?? null };
    }
    return { ok: false, reason: error?.message ?? String(error), line: null, column: null };
  }
}
