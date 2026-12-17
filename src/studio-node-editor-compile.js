import { LINE_ART_DEFAULTS, LINE_COLOR_MODES } from './line-art.js';
import { BUNDLED_CUBE_LOOK_NAMES } from './look-catalog.js';
import { compileMaterialGraph } from './material-graph.js';
import { planOwnMesh } from './studio-own-mesh.js';
import { COLUMN_WIDTH, NODE_CATALOG, NODE_DOMAINS, ROW_HEIGHT, SOCKET_TYPES } from './studio-node-editor-catalog.js';

export function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

export function roundNumber(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function nextNodeId(graph, prefix) {
  const used = new Set(graph.nodes.map(node => node.id));
  let index = 1;
  while (used.has(`${prefix}-${index}`)) index += 1;
  return `${prefix}-${index}`;
}

function defaultParamsFor(definition) {
  const params = {};
  for (const field of definition.params) {
    params[field.id] = Array.isArray(field.fallback) ? [...field.fallback] : field.fallback;
  }
  return params;
}

/** Creates a node instance for `domain` and `type` with default or overridden parameters. */
export function createNodeInstance(domain, type, position = { x: 40, y: 40 }, paramsOverride = {}, id = null) {
  const catalog = NODE_CATALOG[domain];
  if (!catalog || !catalog[type]) {
    throw new RangeError(`Unknown ${domain} node type "${String(type)}".`);
  }
  const definition = catalog[type];
  const params = { ...defaultParamsFor(definition), ...paramsOverride };
  return {
    id: id ?? `${type}-1`,
    type,
    x: Number.isFinite(position.x) ? Math.round(position.x) : 40,
    y: Number.isFinite(position.y) ? Math.round(position.y) : 40,
    params,
  };
}

function makeGraph(domain, nodes = [], links = []) {
  return { domain, nodes, links };
}

export function findNode(graph, nodeId) {
  return graph.nodes.find(node => node.id === nodeId) ?? null;
}

export function findSocket(domain, type, socketId, direction) {
  const def = NODE_CATALOG[domain]?.[type];
  if (!def) return null;
  const list = direction === 'out' ? def.outputs : def.inputs;
  return list.find(socket => socket.id === socketId) ?? null;
}

function socketsCompatible(fromType, toType) {
  if (!SOCKET_TYPES.has(fromType) || !SOCKET_TYPES.has(toType)) return false;
  if (fromType === toType) return true;
  if ((fromType === 'float' || fromType === 'color') && (toType === 'float' || toType === 'color')) return true;
  if ((fromType === 'color' || fromType === 'float') && toType === 'vector') return false;
  return false;
}

function createsCycle(graph, fromNodeId, toNodeId) {
  if (fromNodeId === toNodeId) return true;
  const visited = new Set();
  const stack = [toNodeId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === fromNodeId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const link of graph.links) {
      if (link.fromNode === current) stack.push(link.toNode);
    }
  }
  return false;
}

/** Checks whether connecting `fromNodeId:fromSocketId` -> `toNodeId:toSocketId` is valid and acyclic. */
export function canConnectSockets(graph, fromNodeId, fromSocketId, toNodeId, toSocketId) {
  const fromNode = findNode(graph, fromNodeId);
  const toNode = findNode(graph, toNodeId);
  if (!fromNode || !toNode) return false;
  const fromSocket = findSocket(graph.domain, fromNode.type, fromSocketId, 'out');
  const toSocket = findSocket(graph.domain, toNode.type, toSocketId, 'in');
  if (!fromSocket || !toSocket) return false;
  if (!socketsCompatible(fromSocket.type, toSocket.type)) return false;
  return !createsCycle(graph, fromNodeId, toNodeId);
}

/** Connects two sockets, replacing any existing wire entering `toNodeId:toSocketId`. */
export function connectSockets(graph, fromNodeId, fromSocketId, toNodeId, toSocketId) {
  if (!canConnectSockets(graph, fromNodeId, fromSocketId, toNodeId, toSocketId)) {
    return graph;
  }
  const filtered = graph.links.filter(link => !(link.toNode === toNodeId && link.toSocket === toSocketId));
  const linkId = `${fromNodeId}.${fromSocketId}->${toNodeId}.${toSocketId}`;
  return {
    ...graph,
    links: [...filtered, { id: linkId, fromNode: fromNodeId, fromSocket: fromSocketId, toNode: toNodeId, toSocket: toSocketId }],
  };
}

/** Removes any wire attached to input `nodeId:socketId`. */
export function disconnectInputSocket(graph, nodeId, socketId) {
  return {
    ...graph,
    links: graph.links.filter(link => !(link.toNode === nodeId && link.toSocket === socketId)),
  };
}

/** Removes a specific wire by `linkId`. */
export function removeLink(graph, linkId) {
  return {
    ...graph,
    links: graph.links.filter(link => link.id !== linkId),
  };
}

/** Removes a non-locked node and any connected wires from `graph`. */
export function removeNodeFromGraph(graph, nodeId) {
  const node = findNode(graph, nodeId);
  if (!node) return graph;
  const def = NODE_CATALOG[graph.domain]?.[node.type];
  if (def?.locked) return graph;
  return {
    ...graph,
    nodes: graph.nodes.filter(item => item.id !== nodeId),
    links: graph.links.filter(link => link.fromNode !== nodeId && link.toNode !== nodeId),
  };
}

/** Adds a node to `graph` with a unique ID. */
export function addNodeToGraph(graph, type, position = { x: 160, y: 80 }, params = {}) {
  const id = nextNodeId(graph, type);
  const node = createNodeInstance(graph.domain, type, position, params, id);
  return {
    graph: { ...graph, nodes: [...graph.nodes, node] },
    node,
  };
}

/** Topological layered layout for clean non-overlapping node columns and rows. */
export function autoLayoutGraph(graph) {
  const depthByNode = new Map();
  const incoming = new Map(graph.nodes.map(node => [node.id, []]));
  for (const link of graph.links) {
    incoming.get(link.toNode)?.push(link.fromNode);
  }
  const computeDepth = (nodeId, visiting = new Set()) => {
    if (depthByNode.has(nodeId)) return depthByNode.get(nodeId);
    if (visiting.has(nodeId)) return 0;
    visiting.add(nodeId);
    const parents = incoming.get(nodeId) ?? [];
    const depth = parents.length === 0 ? 0 : Math.max(...parents.map(parent => computeDepth(parent, visiting) + 1));
    visiting.delete(nodeId);
    depthByNode.set(nodeId, depth);
    return depth;
  };
  for (const node of graph.nodes) computeDepth(node.id);
  const maxDepth = Math.max(0, ...depthByNode.values());
  for (const node of graph.nodes) {
    if (NODE_CATALOG[graph.domain]?.[node.type]?.category === 'output') {
      depthByNode.set(node.id, Math.max(depthByNode.get(node.id) ?? 0, maxDepth));
    }
  }
  const byColumn = new Map();
  for (const node of graph.nodes) {
    const column = depthByNode.get(node.id) ?? 0;
    const list = byColumn.get(column) ?? [];
    list.push(node);
    byColumn.set(column, list);
  }
  const nodes = graph.nodes.map(node => {
    const column = depthByNode.get(node.id) ?? 0;
    const columnNodes = byColumn.get(column) ?? [node];
    const row = columnNodes.indexOf(node);
    return {
      ...node,
      x: 24 + column * COLUMN_WIDTH,
      y: 24 + row * ROW_HEIGHT,
    };
  });
  return { ...graph, nodes };
}

/** Serializes a graph into deterministic plain JSON for AI prompts and diagnostics. */
export function serializeNodeGraph(graph) {
  return {
    domain: graph.domain,
    nodes: graph.nodes.map(node => ({
      id: node.id,
      type: node.type,
      x: node.x,
      y: node.y,
      params: structuredClone(node.params),
    })),
    links: graph.links.map(link => ({
      fromNode: link.fromNode,
      fromSocket: link.fromSocket,
      toNode: link.toNode,
      toSocket: link.toSocket,
    })),
  };
}

export function incomingLinkFor(graph, nodeId, socketId) {
  return graph.links.find(link => link.toNode === nodeId && link.toSocket === socketId) ?? null;
}

function hasIncomingLinks(graph, nodeId) {
  return graph.links.some(link => link.toNode === nodeId);
}

// ============================================================================================================
// Domain 1: Shader Nodes <-> Material + Material Graph
// ============================================================================================================

function optionalScalarParam(raw) {
  const value = Number(raw ?? 0);
  return Number.isFinite(value) && value !== 0 ? roundNumber(value, 4) : undefined;
}

function withColorSocket(expr, socketId) {
  return socketId === 'color' ? { ramp: { value: expr, stops: [[0, [0, 0, 0]], [1, [1, 1, 1]]] } } : expr;
}

function compileShaderExpression(graph, nodeId, socketId, visited = new Set()) {
  if (visited.has(nodeId)) {
    throw new RangeError('Shader graph contains a cycle.');
  }
  const node = findNode(graph, nodeId);
  if (!node) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(nodeId);
  const { type, params } = node;

  const inputExpr = (inputSocketId, fallback) => {
    const link = incomingLinkFor(graph, nodeId, inputSocketId);
    if (!link) return fallback;
    return compileShaderExpression(graph, link.fromNode, link.fromSocket, nextVisited);
  };

  switch (type) {
    case 'uv_coord': {
      const space = params.space ?? 'uv';
      if (space === 'uv') return { uv: 'both' };
      return { coord: space };
    }
    case 'mapping': {
      const vec = inputExpr('vector', { coord: 'generated' });
      return {
        mapping: {
          vector: vec,
          scale: [Number(params.scaleX ?? 1), Number(params.scaleY ?? 1), 1],
          offset: [Number(params.offsetX ?? 0), Number(params.offsetY ?? 0), 0],
          rotate: Number(params.rotate ?? 0),
        },
      };
    }
    case 'noise_texture': {
      const at = inputExpr('vector', null);
      const distortion = clamp(Number(params.distortion ?? 0), 0, 10);
      const wValue = optionalScalarParam(params.w);
      const expr = {
        noise: {
          scale: Math.max(1, Math.min(64, Math.round(Number(params.scale ?? 6)))),
          octaves: Math.max(1, Math.min(6, Math.round(Number(params.octaves ?? 4)))),
          seed: Math.max(0, Math.round(Number(params.seed ?? 0))),
          kind: params.kind ?? 'fbm',
          ...(distortion > 0 ? { distortion: roundNumber(distortion, 4) } : {}),
          ...(wValue !== undefined ? { w: wValue } : {}),
          ...(at ? { at } : {}),
        },
      };
      return withColorSocket(expr, socketId);
    }
    case 'voronoi_texture': {
      const at = inputExpr('vector', null);
      const metric = params.metric ?? 'euclidean';
      const wValue = optionalScalarParam(params.w);
      const expr = {
        voronoi: {
          scale: Math.max(1, Math.min(64, Math.round(Number(params.scale ?? 6)))),
          seed: Math.max(0, Math.round(Number(params.seed ?? 0))),
          output: params.output ?? 'distance',
          jitter: clamp(Number(params.jitter ?? 1), 0, 1),
          ...(metric !== 'euclidean' ? { metric } : {}),
          ...(metric === 'minkowski' ? { exponent: clamp(Number(params.exponent ?? 3), 1, 16) } : {}),
          ...(wValue !== undefined ? { w: wValue } : {}),
          ...(at ? { at } : {}),
        },
      };
      return withColorSocket(expr, socketId);
    }
    case 'magic_texture': {
      const at = inputExpr('vector', null);
      const wValue = optionalScalarParam(params.w);
      const expr = {
        magic: {
          scale: clamp(Number(params.scale ?? 4), 0.01, 1000),
          seed: Math.max(0, Math.round(Number(params.seed ?? 0))),
          depth: Math.max(0, Math.min(10, Math.round(Number(params.depth ?? 2)))),
          distortion: clamp(Number(params.distortion ?? 1), 0, 10),
          ...(wValue !== undefined ? { w: wValue } : {}),
          ...(at ? { at } : {}),
        },
      };
      return withColorSocket(expr, socketId);
    }
    case 'gabor_texture': {
      const at = inputExpr('vector', null);
      const wValue = optionalScalarParam(params.w);
      const expr = {
        gabor: {
          scale: clamp(Number(params.scale ?? 4), 0.01, 1000),
          seed: Math.max(0, Math.round(Number(params.seed ?? 0))),
          impulses: Math.max(1, Math.min(4, Math.round(Number(params.impulses ?? 2)))),
          bandwidth: clamp(Number(params.bandwidth ?? 1), 0.25, 4),
          frequency: clamp(Number(params.frequency ?? 2), 0, 8),
          direction: clamp(Number(params.direction ?? 0), -1000, 1000),
          ...(wValue !== undefined ? { w: wValue } : {}),
          ...(at ? { at } : {}),
        },
      };
      return withColorSocket(expr, socketId);
    }
    case 'image_texture': {
      const asset = String(params.asset ?? '').trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(asset)) {
        throw new RangeError('Image Texture requires a 64-character hex catalog asset ID.');
      }
      const at = inputExpr('vector', null);
      return {
        image: {
          asset,
          output: socketId === 'alpha' ? 'alpha' : (params.output ?? 'color'),
          ...(at ? { at } : {}),
        },
      };
    }
    case 'color_ramp': {
      const value = inputExpr('fac', { noise: { scale: 4 } });
      const stop0Pos = clamp(Number(params.stop0Pos ?? 0.15), 0, 0.98);
      const stop1Pos = clamp(Number(params.stop1Pos ?? 0.85), stop0Pos + 0.01, 1);
      const lowColor = Array.isArray(params.stop0Color) ? params.stop0Color : [0.1, 0.1, 0.1];
      const highColor = Array.isArray(params.stop1Color) ? params.stop1Color : [0.9, 0.9, 0.9];
      return {
        ramp: {
          value,
          stops: [[roundNumber(stop0Pos, 3), lowColor.map(channel => roundNumber(channel, 4))], [roundNumber(stop1Pos, 3), highColor.map(channel => roundNumber(channel, 4))]],
        },
      };
    }
    case 'mix': {
      const factor = inputExpr('factor', Number(params.factor ?? 0.5));
      const a = inputExpr('a', Array.isArray(params.a) ? params.a : [0.2, 0.2, 0.2]);
      const b = inputExpr('b', Array.isArray(params.b) ? params.b : [0.8, 0.8, 0.8]);
      return { mix: [a, b, factor] };
    }
    case 'math': {
      const op = params.op ?? 'mul';
      const a = inputExpr('a', Number(params.a ?? 0.5));
      const b = inputExpr('b', Number(params.b ?? 1));
      if (op === 'invert') return { invert: a };
      if (op === 'clamp') return { clamp: [a, 0, 1] };
      return { [op]: [a, b] };
    }
    case 'fresnel':
      return { fresnel: { ior: clamp(Number(params.ior ?? 1.5), 1, 3) } };
    case 'bump': {
      const height = inputExpr('height', { noise: { scale: 6 } });
      return { __height: height, __bump: clamp(Number(params.strength ?? 0.6), 0, 4) };
    }
    case 'normal_map': {
      const color = inputExpr('color', { noise: { scale: 6 } });
      return { __height: color, __bump: clamp(Number(params.strength ?? 1), 0, 4) };
    }
    default:
      return null;
  }
}

/** Compiles a Shader node graph into a Crucible material patch + validated `pattern.graph`. */
export function compileShaderGraphToMaterial(graph, baseMaterial = {}) {
  const outputNode = graph.nodes.find(node => node.type === 'material_output');
  if (!outputNode) {
    throw new RangeError('Shader graph requires a Material Output node.');
  }
  const surfaceLink = incomingLinkFor(graph, outputNode.id, 'surface');
  if (!surfaceLink) {
    throw new RangeError('Connect a Principled BSDF node to Material Output.');
  }
  const bsdf = findNode(graph, surfaceLink.fromNode);
  if (!bsdf || bsdf.type !== 'principled_bsdf') {
    throw new RangeError('Material Output Surface must connect from Principled BSDF.');
  }

  const patch = {
    color: Array.isArray(bsdf.params.baseColor) ? bsdf.params.baseColor.map(v => roundNumber(v, 4)) : [0.72, 0.72, 0.72],
    metallic: clamp(Number(bsdf.params.metallic ?? 0.05), 0, 1),
    roughness: clamp(Number(bsdf.params.roughness ?? 0.42), 0.02, 1),
    opacity: clamp(Number(bsdf.params.alpha ?? 1), 0.05, 1),
    clearcoat: clamp(Number(bsdf.params.clearcoat ?? 0), 0, 1),
    emission: clamp(Number(bsdf.params.emissionStrength ?? 0), 0, 12),
    emissiveColor: Array.isArray(bsdf.params.emission) ? bsdf.params.emission.map(v => roundNumber(v, 4)) : [0, 0, 0],
  };

  const compiledGraph = {};
  let bumpStrength = baseMaterial?.pattern?.bump ?? 0.6;
  let usesUvMapping = false;

  const wireScalarOrColor = (socketId, graphKey) => {
    const link = incomingLinkFor(graph, bsdf.id, socketId);
    if (!link) return;
    const expr = compileShaderExpression(graph, link.fromNode, link.fromSocket);
    if (!expr) return;
    if (JSON.stringify(expr).includes('"uv"')) usesUvMapping = true;
    compiledGraph[graphKey] = expr;
  };

  wireScalarOrColor('baseColor', 'color');
  wireScalarOrColor('metallic', 'metallic');
  wireScalarOrColor('roughness', 'roughness');
  wireScalarOrColor('alpha', 'opacity');
  wireScalarOrColor('clearcoat', 'clearcoat');

  const emitLink = incomingLinkFor(graph, bsdf.id, 'emission');
  const emitStrengthLink = incomingLinkFor(graph, bsdf.id, 'emissionStrength');
  if (emitLink || emitStrengthLink) {
    const colorExpr = emitLink ? compileShaderExpression(graph, emitLink.fromNode, emitLink.fromSocket) : patch.emissiveColor;
    const strengthExpr = emitStrengthLink ? compileShaderExpression(graph, emitStrengthLink.fromNode, emitStrengthLink.fromSocket) : null;
    if (strengthExpr && emitLink) {
      compiledGraph.emission = { mul: [colorExpr, strengthExpr] };
    } else if (strengthExpr) {
      compiledGraph.emission = strengthExpr;
    } else {
      compiledGraph.emission = colorExpr;
    }
    patch.emission = Math.max(1, patch.emission);
  }

  const normalLink = incomingLinkFor(graph, bsdf.id, 'normal');
  if (normalLink) {
    const normalExpr = compileShaderExpression(graph, normalLink.fromNode, normalLink.fromSocket);
    if (normalExpr?.__height !== undefined) {
      compiledGraph.height = normalExpr.__height;
      bumpStrength = normalExpr.__bump;
    } else if (normalExpr) {
      compiledGraph.height = normalExpr;
    }
  }

  if (Object.keys(compiledGraph).length > 0) {
    compileMaterialGraph(compiledGraph);
    patch.pattern = {
      type: 'graph',
      mapping: usesUvMapping ? 'uv' : (baseMaterial?.pattern?.mapping ?? 'uv'),
      resolution: baseMaterial?.pattern?.resolution ?? 256,
      bump: bumpStrength,
      graph: compiledGraph,
    };
    if (compiledGraph.metallic !== undefined) patch.metallic = 1;
    if (compiledGraph.roughness !== undefined) patch.roughness = 1;
  } else {
    patch.pattern = null;
  }

  return { materialPatch: patch, compiledGraph };
}

function decompileExprToShaderGraph(graph, expr, targetNodeId, targetSocketId) {
  if (expr === null || expr === undefined || typeof expr !== 'object' || Array.isArray(expr)) {
    return graph;
  }
  let current = graph;
  const connectOutput = (nodeId, socketId) => {
    current = connectSockets(current, nodeId, socketId, targetNodeId, targetSocketId);
  };

  if (expr.uv !== undefined || expr.coord !== undefined) {
    const added = addNodeToGraph(current, 'uv_coord', { x: 0, y: 0 }, { space: expr.uv ? 'uv' : expr.coord });
    current = added.graph;
    connectOutput(added.node.id, 'uv');
    return current;
  }
  if (expr.mapping) {
    const added = addNodeToGraph(current, 'mapping', { x: 0, y: 0 }, {
      scaleX: expr.mapping.scale?.[0] ?? 1,
      scaleY: expr.mapping.scale?.[1] ?? 1,
      offsetX: expr.mapping.offset?.[0] ?? 0,
      offsetY: expr.mapping.offset?.[1] ?? 0,
      rotate: expr.mapping.rotate ?? 0,
    });
    current = added.graph;
    connectOutput(added.node.id, 'vector');
    if (expr.mapping.vector) {
      current = decompileExprToShaderGraph(current, expr.mapping.vector, added.node.id, 'vector');
    }
    return current;
  }
  const addTextureNode = (nodeType, params, outputSocket, atExpr) => {
    const added = addNodeToGraph(current, nodeType, { x: 0, y: 0 }, params);
    current = added.graph;
    connectOutput(added.node.id, outputSocket);
    if (atExpr) current = decompileExprToShaderGraph(current, atExpr, added.node.id, 'vector');
    return current;
  };
  if (expr.noise) {
    return addTextureNode('noise_texture', {
      scale: expr.noise.scale ?? 6,
      octaves: expr.noise.octaves ?? 4,
      seed: expr.noise.seed ?? 0,
      kind: expr.noise.kind ?? expr.noise.fractal ?? 'fbm',
      distortion: expr.noise.distortion ?? 0,
      w: typeof expr.noise.w === 'number' ? expr.noise.w : 0,
    }, 'fac', expr.noise.at);
  }
  if (expr.voronoi) {
    return addTextureNode('voronoi_texture', {
      scale: expr.voronoi.scale ?? 6,
      seed: expr.voronoi.seed ?? 0,
      output: expr.voronoi.output ?? 'distance',
      metric: expr.voronoi.metric ?? 'euclidean',
      exponent: expr.voronoi.exponent ?? 3,
      jitter: expr.voronoi.jitter ?? 1,
      w: typeof expr.voronoi.w === 'number' ? expr.voronoi.w : 0,
    }, 'distance', expr.voronoi.at);
  }
  if (expr.magic) {
    return addTextureNode('magic_texture', {
      scale: expr.magic.scale ?? 4,
      seed: expr.magic.seed ?? 0,
      depth: expr.magic.depth ?? 2,
      distortion: expr.magic.distortion ?? 1,
      w: typeof expr.magic.w === 'number' ? expr.magic.w : 0,
    }, 'fac', expr.magic.at);
  }
  if (expr.gabor) {
    return addTextureNode('gabor_texture', {
      scale: expr.gabor.scale ?? 4,
      seed: expr.gabor.seed ?? 0,
      impulses: expr.gabor.impulses ?? 2,
      bandwidth: expr.gabor.bandwidth ?? 1,
      frequency: expr.gabor.frequency ?? 2,
      direction: expr.gabor.direction ?? 0,
      w: typeof expr.gabor.w === 'number' ? expr.gabor.w : 0,
    }, 'fac', expr.gabor.at);
  }
  if (expr.texture) {
    const tex = expr.texture;
    if (tex.type === 'fractal') {
      return addTextureNode('noise_texture', {
        scale: tex.scale ?? 4,
        octaves: tex.octaves ?? 4,
        seed: tex.seed ?? 0,
        kind: tex.fractal ?? 'fbm',
        distortion: tex.distortion ?? 0,
        w: typeof tex.w === 'number' ? tex.w : 0,
      }, 'fac', tex.at);
    }
    if (tex.type === 'cells') {
      return addTextureNode('voronoi_texture', {
        scale: tex.scale ?? 4,
        seed: tex.seed ?? 0,
        output: tex.output === 'f1' ? 'distance' : (tex.output ?? 'distance'),
        metric: tex.metric ?? 'euclidean',
        exponent: tex.exponent ?? 3,
        jitter: tex.jitter ?? 1,
        w: typeof tex.w === 'number' ? tex.w : 0,
      }, 'distance', tex.at);
    }
    if (tex.type === 'magic') {
      return addTextureNode('magic_texture', {
        scale: tex.scale ?? 4,
        seed: tex.seed ?? 0,
        depth: tex.depth ?? 2,
        distortion: tex.distortion ?? 1,
        w: 0,
      }, 'fac', tex.at);
    }
    if (tex.type === 'gabor') {
      return addTextureNode('gabor_texture', {
        scale: tex.scale ?? 4,
        seed: tex.seed ?? 0,
        impulses: tex.impulses ?? 2,
        bandwidth: tex.bandwidth ?? 1,
        frequency: tex.frequency ?? 2,
        direction: tex.direction ?? 0,
        w: 0,
      }, 'fac', tex.at);
    }
  }
  if (expr.image) {
    const added = addNodeToGraph(current, 'image_texture', { x: 0, y: 0 }, {
      asset: expr.image.asset ?? '',
      output: expr.image.output ?? 'color',
    });
    current = added.graph;
    connectOutput(added.node.id, expr.image.output === 'alpha' ? 'alpha' : 'color');
    if (expr.image.at) {
      current = decompileExprToShaderGraph(current, expr.image.at, added.node.id, 'vector');
    }
    return current;
  }
  if (expr.ramp) {
    const stops = expr.ramp.stops ?? [[0.15, [0.18, 0.12, 0.09]], [0.85, [0.68, 0.64, 0.6]]];
    const first = stops[0];
    const last = stops[stops.length - 1];
    const added = addNodeToGraph(current, 'color_ramp', { x: 0, y: 0 }, {
      stop0Pos: first[0] ?? 0.15,
      stop0Color: Array.isArray(first[1]) ? first[1] : [first[1], first[1], first[1]],
      stop1Pos: last[0] ?? 0.85,
      stop1Color: Array.isArray(last[1]) ? last[1] : [last[1], last[1], last[1]],
    });
    current = added.graph;
    connectOutput(added.node.id, 'color');
    if (expr.ramp.value) {
      current = decompileExprToShaderGraph(current, expr.ramp.value, added.node.id, 'fac');
    }
    return current;
  }
  if (expr.mix && Array.isArray(expr.mix)) {
    const [a, b, factor] = expr.mix;
    const added = addNodeToGraph(current, 'mix', { x: 0, y: 0 }, {
      factor: typeof factor === 'number' ? factor : 0.5,
      a: Array.isArray(a) ? a : [0.2, 0.2, 0.2],
      b: Array.isArray(b) ? b : [0.8, 0.8, 0.8],
    });
    current = added.graph;
    connectOutput(added.node.id, 'result');
    if (typeof factor === 'object') current = decompileExprToShaderGraph(current, factor, added.node.id, 'factor');
    if (typeof a === 'object' && !Array.isArray(a)) current = decompileExprToShaderGraph(current, a, added.node.id, 'a');
    if (typeof b === 'object' && !Array.isArray(b)) current = decompileExprToShaderGraph(current, b, added.node.id, 'b');
    return current;
  }
  if (expr.fresnel) {
    const added = addNodeToGraph(current, 'fresnel', { x: 0, y: 0 }, { ior: expr.fresnel.ior ?? 1.5 });
    current = added.graph;
    connectOutput(added.node.id, 'fac');
    return current;
  }
  const mathKey = ['add', 'sub', 'mul', 'div', 'min', 'max', 'pow', 'invert', 'clamp'].find(key => Object.hasOwn(expr, key));
  if (mathKey) {
    const operands = Array.isArray(expr[mathKey]) ? expr[mathKey] : [expr[mathKey]];
    const added = addNodeToGraph(current, 'math', { x: 0, y: 0 }, {
      op: mathKey,
      a: typeof operands[0] === 'number' ? operands[0] : 0.5,
      b: typeof operands[1] === 'number' ? operands[1] : 1,
    });
    current = added.graph;
    connectOutput(added.node.id, 'value');
    if (typeof operands[0] === 'object' && !Array.isArray(operands[0])) {
      current = decompileExprToShaderGraph(current, operands[0], added.node.id, 'a');
    }
    if (typeof operands[1] === 'object' && !Array.isArray(operands[1])) {
      current = decompileExprToShaderGraph(current, operands[1], added.node.id, 'b');
    }
  }
  return current;
}

/** Decompiles a Crucible material into a Shader node graph. */
export function decompileMaterialToGraph(material = {}) {
  const bsdf = createNodeInstance('shader', 'principled_bsdf', { x: 280, y: 40 }, {
    baseColor: Array.isArray(material.color) ? [...material.color] : [0.72, 0.72, 0.72],
    metallic: material.metallic ?? 0.05,
    roughness: material.roughness ?? 0.42,
    emission: Array.isArray(material.emissiveColor) ? [...material.emissiveColor] : [0, 0, 0],
    emissionStrength: material.emission ?? 0,
    alpha: material.opacity ?? 1,
    clearcoat: material.clearcoat ?? 0,
  }, 'principled_bsdf-1');
  const output = createNodeInstance('shader', 'material_output', { x: 540, y: 80 }, {}, 'material_output-1');
  let graph = makeGraph('shader', [bsdf, output], []);
  graph = connectSockets(graph, bsdf.id, 'bsdf', output.id, 'surface');

  const sourceGraph = material?.pattern?.type === 'graph' ? material.pattern.graph : null;
  if (sourceGraph) {
    if (sourceGraph.color !== undefined) graph = decompileExprToShaderGraph(graph, sourceGraph.color, bsdf.id, 'baseColor');
    if (sourceGraph.roughness !== undefined) graph = decompileExprToShaderGraph(graph, sourceGraph.roughness, bsdf.id, 'roughness');
    if (sourceGraph.metallic !== undefined) graph = decompileExprToShaderGraph(graph, sourceGraph.metallic, bsdf.id, 'metallic');
    if (sourceGraph.opacity !== undefined) graph = decompileExprToShaderGraph(graph, sourceGraph.opacity, bsdf.id, 'alpha');
    if (sourceGraph.clearcoat !== undefined) graph = decompileExprToShaderGraph(graph, sourceGraph.clearcoat, bsdf.id, 'clearcoat');
    if (sourceGraph.emission !== undefined) graph = decompileExprToShaderGraph(graph, sourceGraph.emission, bsdf.id, 'emissionStrength');
    if (sourceGraph.height !== undefined) {
      const bump = addNodeToGraph(graph, 'bump', { x: 140, y: 220 }, { strength: material.pattern.bump ?? 0.6 });
      graph = connectSockets(bump.graph, bump.node.id, 'normal', bsdf.id, 'normal');
      graph = decompileExprToShaderGraph(graph, sourceGraph.height, bump.node.id, 'height');
    }
  }
  return autoLayoutGraph(graph);
}

// ============================================================================================================
// Domain 2: Geometry Nodes <-> Mesh Stack / Primitives / Node Props
// ============================================================================================================

/** Decompiles a scene node and its modifier stack into a Geometry node graph. */
export function decompileNodeToGeometryGraph(recipe, nodeId) {
  const node = recipe?.nodes?.find(item => item.id === nodeId) ?? null;
  const spec = node ? recipe?.geometries?.find(item => item.id === node.geometry) : null;
  const input = createNodeInstance('geometry', 'group_input', { x: 24, y: 40 }, {}, 'group_input-1');
  const output = createNodeInstance('geometry', 'group_output', { x: 520, y: 40 }, {}, 'group_output-1');
  let graph = makeGraph('geometry', [input, output], []);
  let prevId = input.id;

  const stack = spec?.type === 'mesh' ? (spec.stack ?? []) : [];
  for (const mod of stack) {
    let added = null;
    if (mod.op === 'subdivide') {
      added = addNodeToGraph(graph, 'subdivide', { x: 0, y: 0 }, { levels: mod.levels ?? 1, mode: mod.mode ?? 'catmull_clark' });
    } else if (mod.op === 'bevel') {
      added = addNodeToGraph(graph, 'bevel', { x: 0, y: 0 }, { width: mod.width ?? 0.04, segments: mod.segments ?? 2, profile: mod.profile ?? 0.5 });
    } else if (mod.op === 'solidify' || mod.op === 'extrude_individual' || mod.op === 'extrude_face_region') {
      added = addNodeToGraph(graph, 'extrude', { x: 0, y: 0 }, {
        offset: mod.op === 'solidify' ? (mod.thickness ?? 0.1) : (mod.offset ?? 0.15),
        mode: mod.op === 'solidify' ? 'solidify' : 'individual',
      });
    } else if (mod.op === 'boolean') {
      added = addNodeToGraph(graph, 'boolean', { x: 0, y: 0 }, {
        operation: mod.operation ?? 'difference',
        cutterShape: mod.cutter?.type ?? 'box',
        tx: mod.translation?.[0] ?? 0.35,
        ty: mod.translation?.[1] ?? 0.35,
        tz: mod.translation?.[2] ?? 0.35,
      });
    } else if (mod.op === 'array') {
      added = addNodeToGraph(graph, 'array', { x: 0, y: 0 }, {
        count: mod.count ?? 4,
        offsetX: mod.relativeOffset?.[0] ?? 1.2,
        offsetY: mod.relativeOffset?.[1] ?? 0,
        offsetZ: mod.relativeOffset?.[2] ?? 0,
      });
    } else if (mod.op === 'displace' && mod.field?.noise) {
      added = addNodeToGraph(graph, 'displace_noise', { x: 0, y: 0 }, {
        strength: mod.strength ?? 0.2,
        scale: mod.field.noise.scale ?? 3,
        seed: mod.field.noise.seed ?? 0,
      });
    } else if (mod.op === 'screw') {
      added = addNodeToGraph(graph, 'curve_to_mesh', { x: 0, y: 0 }, {
        axis: mod.axis ?? 'y',
        angle: mod.angle ?? 360,
        steps: mod.steps ?? 16,
        iterations: mod.iterations ?? 1,
        lift: mod.lift ?? 0,
      });
    }
    if (added) {
      graph = connectSockets(added.graph, prevId, 'geometry', added.node.id, 'geometry');
      prevId = added.node.id;
    }
  }

  if (node?.material) {
    const setMat = addNodeToGraph(graph, 'set_material', { x: 0, y: 0 }, { materialId: node.material });
    graph = connectSockets(setMat.graph, prevId, 'geometry', setMat.node.id, 'geometry');
    prevId = setMat.node.id;
  }

  graph = connectSockets(graph, prevId, 'geometry', output.id, 'geometry');
  return autoLayoutGraph(graph);
}

/** Compiles a Geometry node graph into Crucible scene import operations for `nodeId`. */
export function compileGeometryGraphToOperations(graph, recipe, nodeId) {
  if (!nodeId) {
    throw new RangeError('Select a mesh or shape object to apply Geometry Nodes.');
  }
  const outputNode = graph.nodes.find(node => node.type === 'group_output');
  if (!outputNode) {
    throw new RangeError('Geometry graph requires a Group Output node.');
  }
  const chain = [];
  const visited = new Set();
  let currentLink = incomingLinkFor(graph, outputNode.id, 'geometry');
  while (currentLink) {
    const node = findNode(graph, currentLink.fromNode);
    if (!node || visited.has(node.id)) break;
    visited.add(node.id);
    chain.unshift(node);
    currentLink = incomingLinkFor(graph, node.id, 'geometry');
  }

  const stack = [];
  let primitiveReplacement = null;
  let materialOverride = null;
  let transformNode = null;
  let needsBooleans = false;

  for (const node of chain) {
    const params = node.params;
    switch (node.type) {
      case 'group_input':
        break;
      case 'primitive':
        primitiveReplacement = { type: params.shape ?? 'box', size: Number(params.size ?? 1) };
        break;
      case 'transform':
        transformNode = {
          translation: [Number(params.tx ?? 0), Number(params.ty ?? 0), Number(params.tz ?? 0)],
          scale: [Math.max(0.02, Number(params.sx ?? 1)), Math.max(0.02, Number(params.sy ?? 1)), Math.max(0.02, Number(params.sz ?? 1))],
        };
        break;
      case 'subdivide':
        stack.push({ op: 'subdivide', levels: clamp(Math.round(Number(params.levels ?? 1)), 1, 4), mode: params.mode ?? 'catmull_clark' });
        break;
      case 'bevel':
        stack.push({ op: 'bevel', width: Math.max(0.001, Number(params.width ?? 0.04)), segments: clamp(Math.round(Number(params.segments ?? 2)), 1, 16), profile: clamp(Number(params.profile ?? 0.5), 0, 1) });
        break;
      case 'extrude':
        if (params.mode === 'solidify') {
          stack.push({ op: 'solidify', thickness: Math.max(0.005, Math.abs(Number(params.offset ?? 0.15))) });
        } else {
          stack.push({ op: 'extrude_individual', select: { all: true }, offset: Number(params.offset ?? 0.15) });
        }
        break;
      case 'boolean': {
        needsBooleans = true;
        const cutterLink = incomingLinkFor(graph, node.id, 'cutter');
        const cutterSource = cutterLink ? findNode(graph, cutterLink.fromNode) : null;
        const cutterShape = cutterSource?.type === 'primitive' ? cutterSource.params.shape : (params.cutterShape ?? 'box');
        stack.push({
          op: 'boolean',
          operation: params.operation ?? 'difference',
          cutter: { type: cutterShape },
          translation: [Number(params.tx ?? 0.35), Number(params.ty ?? 0.35), Number(params.tz ?? 0.35)],
          scale: [0.8, 0.8, 0.8],
        });
        break;
      }
      case 'array':
        stack.push({
          op: 'array',
          count: clamp(Math.round(Number(params.count ?? 4)), 1, 64),
          relativeOffset: [Number(params.offsetX ?? 1.2), Number(params.offsetY ?? 0), Number(params.offsetZ ?? 0)],
        });
        break;
      case 'displace_noise':
        stack.push({
          op: 'displace',
          field: { noise: { scale: Math.max(0.1, Number(params.scale ?? 3)), seed: Math.max(0, Math.round(Number(params.seed ?? 0))) } },
          strength: Number(params.strength ?? 0.2),
        });
        break;
      case 'curve_to_mesh':
        stack.push({
          op: 'screw',
          axis: params.axis ?? 'y',
          angle: Number(params.angle ?? 360),
          steps: clamp(Math.round(Number(params.steps ?? 16)), 2, 256),
          iterations: clamp(Math.round(Number(params.iterations ?? 1)), 1, 64),
          lift: Number(params.lift ?? 0),
        });
        break;
      case 'set_material':
        if (String(params.materialId ?? '').trim() !== '') {
          materialOverride = String(params.materialId).trim();
        }
        break;
    }
  }

  const operations = [];
  const own = planOwnMesh(recipe, nodeId);
  operations.push(...own.operations);

  if (primitiveReplacement) {
    const baseSpec = { type: primitiveReplacement.type };
    if (primitiveReplacement.type === 'box') {
      baseSpec.size = [primitiveReplacement.size, primitiveReplacement.size, primitiveReplacement.size];
      baseSpec.bevel = 0;
    } else if (primitiveReplacement.type === 'sphere' || primitiveReplacement.type === 'icoSphere') {
      baseSpec.radius = primitiveReplacement.size * 0.5;
    } else if (primitiveReplacement.type === 'cylinder' || primitiveReplacement.type === 'cone') {
      baseSpec.radius = primitiveReplacement.size * 0.5;
      baseSpec.height = primitiveReplacement.size;
    } else if (primitiveReplacement.type === 'plane') {
      baseSpec.width = primitiveReplacement.size;
      baseSpec.depth = primitiveReplacement.size;
    }
    const existingOwn = recipe.geometries.find(item => item.id === own.geometryId);
    const updatedMesh = { id: own.geometryId, type: 'mesh', base: baseSpec, stack };
    if (existingOwn && !own.operations.some(op => op.type === 'add-geometry')) {
      operations.push({ type: 'remove-geometry', id: own.geometryId }, { type: 'add-geometry', geometry: updatedMesh });
    } else {
      operations.push({ type: 'set-mesh-stack', geometry: own.geometryId, stack });
    }
  } else {
    operations.push({ type: 'set-mesh-stack', geometry: own.geometryId, stack });
  }

  if (materialOverride || transformNode) {
    const setNodeOp = { type: 'set-node', id: nodeId };
    if (materialOverride && recipe.materials.some(mat => mat.id === materialOverride)) {
      setNodeOp.material = materialOverride;
    }
    if (transformNode) {
      setNodeOp.translation = transformNode.translation;
      setNodeOp.scale = transformNode.scale;
    }
    if (Object.keys(setNodeOp).length > 2) {
      operations.push(setNodeOp);
    }
  }

  return { operations, needsBooleans };
}

// ============================================================================================================
// Domain 3: Compositor Nodes <-> Scene Post Steps + Cube LUT + Line Art
// ============================================================================================================

const COMPOSITOR_STAGE_TYPES = new Set([
  'color_balance',
  'color_correction',
  'glare',
  'sun_rays',
  'lens_distortion',
  'stylize',
  'cube_lut',
  'line_art',
]);

/** Decompiles scene `effects` and `environment` post stages into a Compositor node graph. */
export function decompileEffectsToCompositorGraph(recipe = {}) {
  const input = createNodeInstance('compositor', 'render_layers', { x: 24, y: 60 }, {}, 'render_layers-1');
  const output = createNodeInstance('compositor', 'composite_output', { x: 520, y: 60 }, {}, 'composite_output-1');
  let graph = makeGraph('compositor', [input, output], []);
  let prevId = input.id;

  const effects = recipe.effects ?? {};
  const environment = recipe.environment ?? {};

  const pushStage = (type, params) => {
    const added = addNodeToGraph(graph, type, { x: 0, y: 0 }, params);
    graph = connectSockets(added.graph, prevId, 'image', added.node.id, 'image');
    prevId = added.node.id;
  };

  if (effects.colorBalance) {
    pushStage('color_balance', {
      lift: effects.colorBalance.lift?.[0] ?? 0,
      gamma: effects.colorBalance.gamma?.[0] ?? 1,
      gain: effects.colorBalance.gain?.[0] ?? 1,
    });
  }
  if (effects.colorCorrection) {
    pushStage('color_correction', {
      brightness: effects.colorCorrection.brightness ?? 0,
      contrast: effects.colorCorrection.contrast ?? 0,
      saturation: effects.colorCorrection.saturation ?? 0,
      tint: Array.isArray(effects.colorCorrection.tint) ? [...effects.colorCorrection.tint] : [1, 1, 1],
    });
  }
  if (effects.glare) {
    pushStage('glare', {
      streaks: effects.glare.streaks ?? 0.3,
      count: effects.glare.count ?? 4,
      fogGlow: effects.glare.fogGlow ?? 0.15,
      threshold: effects.glare.threshold ?? 1,
      size: effects.glare.size ?? 0.15,
    });
  }
  if (effects.sunRays) {
    pushStage('sun_rays', {
      intensity: effects.sunRays.intensity ?? 0.25,
      spread: effects.sunRays.spread ?? 0.8,
    });
  }
  if (effects.lensDistortion) {
    pushStage('lens_distortion', {
      distortion: effects.lensDistortion.distortion ?? 0.05,
      dispersion: effects.lensDistortion.dispersion ?? 0.1,
    });
  }
  if (effects.stylize) {
    pushStage('stylize', {
      sharpen: effects.stylize.sharpen ?? 0.35,
      kuwahara: effects.stylize.kuwahara ?? 0,
      posterize: effects.stylize.posterize ?? 0,
      pixelate: effects.stylize.pixelate ?? 0,
    });
  }
  if (typeof environment.look === 'string' && environment.look.length > 0) {
    pushStage('cube_lut', { look: environment.look });
  }
  if (environment.lines) {
    pushStage('line_art', {
      width: environment.lines.width ?? LINE_ART_DEFAULTS.width,
      creaseAngle: environment.lines.creaseAngle ?? LINE_ART_DEFAULTS.creaseAngle,
      depthJump: environment.lines.depthJump ?? LINE_ART_DEFAULTS.depthJump,
      toon: environment.lines.toon ?? LINE_ART_DEFAULTS.toon,
      colorMode: environment.lines.colorMode ?? LINE_ART_DEFAULTS.colorMode,
    });
  }

  graph = connectSockets(graph, prevId, 'image', output.id, 'image');
  return autoLayoutGraph(graph);
}

/** Compiles a Compositor node graph into `{ effects, environment }` for `controller.updateLook`. */
export function compileCompositorGraphToLookPatch(graph) {
  const outputNode = graph.nodes.find(node => node.type === 'composite_output');
  if (!outputNode) {
    throw new RangeError('Compositor graph requires a Composite Output node.');
  }
  const chain = [];
  const visited = new Set();
  let link = incomingLinkFor(graph, outputNode.id, 'image');
  while (link) {
    const node = findNode(graph, link.fromNode);
    if (!node || visited.has(node.id)) break;
    visited.add(node.id);
    chain.unshift(node);
    link = incomingLinkFor(graph, node.id, 'image');
  }

  const effects = {
    colorBalance: null,
    colorCorrection: null,
    glare: null,
    sunRays: null,
    lensDistortion: null,
    stylize: null,
  };
  const environment = {
    look: null,
    lines: null,
  };

  for (const node of chain) {
    const params = node.params;
    switch (node.type) {
      case 'color_balance': {
        const lift = clamp(Number(params.lift ?? 0), -1, 1);
        const gamma = clamp(Number(params.gamma ?? 1), 0.1, 4);
        const gain = clamp(Number(params.gain ?? 1), 0, 4);
        effects.colorBalance = { lift: [lift, lift, lift], gamma: [gamma, gamma, gamma], gain: [gain, gain, gain] };
        break;
      }
      case 'color_correction':
        effects.colorCorrection = {
          brightness: clamp(Number(params.brightness ?? 0), -1, 1),
          contrast: clamp(Number(params.contrast ?? 0), -1, 1),
          saturation: clamp(Number(params.saturation ?? 0), -1, 1),
          tint: Array.isArray(params.tint) ? params.tint.map(channel => roundNumber(channel, 4)) : [1, 1, 1],
        };
        break;
      case 'glare':
        effects.glare = {
          streaks: clamp(Number(params.streaks ?? 0.3), 0, 1),
          count: clamp(Math.round(Number(params.count ?? 4)), 1, 8),
          angle: 0,
          fogGlow: clamp(Number(params.fogGlow ?? 0.15), 0, 1),
          threshold: clamp(Number(params.threshold ?? 1), 0, 10),
          size: clamp(Number(params.size ?? 0.15), 0.01, 1),
        };
        break;
      case 'sun_rays':
        effects.sunRays = {
          intensity: clamp(Number(params.intensity ?? 0.25), 0, 4),
          spread: clamp(Number(params.spread ?? 0.8), 0, 1),
        };
        break;
      case 'lens_distortion':
        effects.lensDistortion = {
          distortion: clamp(Number(params.distortion ?? 0.05), -1, 1),
          dispersion: clamp(Number(params.dispersion ?? 0.1), 0, 1),
        };
        break;
      case 'stylize':
        effects.stylize = {
          sharpen: clamp(Number(params.sharpen ?? 0.35), 0, 2),
          kuwahara: clamp(Math.round(Number(params.kuwahara ?? 0)), 0, 8),
          posterize: clamp(Math.round(Number(params.posterize ?? 0)), 0, 256),
          pixelate: clamp(Math.round(Number(params.pixelate ?? 0)), 0, 64),
        };
        break;
      case 'cube_lut': {
        const look = String(params.look ?? '').trim();
        environment.look = look.length > 0 ? look : null;
        break;
      }
      case 'line_art':
        environment.lines = {
          ...LINE_ART_DEFAULTS,
          color: [...LINE_ART_DEFAULTS.color],
          width: clamp(Number(params.width ?? LINE_ART_DEFAULTS.width), 0.25, 16),
          creaseAngle: clamp(Number(params.creaseAngle ?? LINE_ART_DEFAULTS.creaseAngle), 0, 180),
          depthJump: clamp(Number(params.depthJump ?? LINE_ART_DEFAULTS.depthJump), 0, 10),
          toon: clamp(Math.round(Number(params.toon ?? LINE_ART_DEFAULTS.toon)), 0, 8),
          colorMode: LINE_COLOR_MODES.includes(params.colorMode) ? params.colorMode : LINE_ART_DEFAULTS.colorMode,
        };
        break;
    }
  }

  return { effects, environment };
}

// ============================================================================================================
// AI Node Builder & Explainer (Presets, Explain, Simplify)
// ============================================================================================================

/** Produces a human-readable explanation of the current node graph. */
export function explainNodeGraph(graph) {
  const domainLabel = NODE_DOMAINS.find(item => item.id === graph.domain)?.label ?? graph.domain;
  if (graph.nodes.length === 0) return `${domainLabel} graph is empty.`;
  const titles = new Map(graph.nodes.map(node => [node.id, NODE_CATALOG[graph.domain]?.[node.type]?.title ?? node.type]));
  const flows = graph.links.map(link => `${titles.get(link.fromNode)} (${link.fromSocket}) -> ${titles.get(link.toNode)} (${link.toSocket})`);
  const connected = new Set(graph.links.flatMap(link => [link.fromNode, link.toNode]));
  const orphans = graph.nodes.filter(node => !connected.has(node.id) && !NODE_CATALOG[graph.domain]?.[node.type]?.locked);
  const summary = `${domainLabel} graph has ${graph.nodes.length} nodes and ${graph.links.length} links.`;
  const flowText = flows.length > 0 ? ` Flow: ${flows.join('; ')}.` : ' No connected links yet.';
  const orphanText = orphans.length > 0 ? ` Disconnected: ${orphans.map(node => titles.get(node.id)).join(', ')}.` : '';
  return `${summary}${flowText}${orphanText}`;
}

function isRedundantPassthrough(domain, node) {
  const params = node.params ?? {};
  if (domain === 'shader') {
    if (node.type === 'mapping') {
      return Number(params.scaleX ?? 1) === 1 && Number(params.scaleY ?? 1) === 1 && Number(params.offsetX ?? 0) === 0 && Number(params.offsetY ?? 0) === 0 && Number(params.rotate ?? 0) === 0;
    }
    if (node.type === 'math') {
      if ((params.op === 'add' || params.op === 'sub') && Number(params.b ?? 0) === 0) return true;
      if ((params.op === 'mul' || params.op === 'div') && Number(params.b ?? 1) === 1) return true;
    }
  }
  if (domain === 'geometry' && node.type === 'transform') {
    return Number(params.tx ?? 0) === 0 && Number(params.ty ?? 0) === 0 && Number(params.tz ?? 0) === 0 && Number(params.ry ?? 0) === 0 && Number(params.sx ?? 1) === 1 && Number(params.sy ?? 1) === 1 && Number(params.sz ?? 1) === 1;
  }
  return false;
}

/** Removes disconnected non-locked nodes and identity passthrough nodes while preserving flow. */
export function simplifyNodeGraph(graph) {
  let next = { ...graph, nodes: [...graph.nodes], links: [...graph.links] };
  let removedCount = 0;

  // Bypass redundant identity passthrough nodes first.
  for (const node of [...next.nodes]) {
    if (!isRedundantPassthrough(next.domain, node)) continue;
    const primaryIn = next.domain === 'shader' ? (node.type === 'mapping' ? 'vector' : 'a') : 'geometry';
    const primaryOut = next.domain === 'shader' ? (node.type === 'mapping' ? 'vector' : 'value') : 'geometry';
    const inLink = incomingLinkFor(next, node.id, primaryIn);
    const outLinks = next.links.filter(link => link.fromNode === node.id && link.fromSocket === primaryOut);
    next = removeNodeFromGraph(next, node.id);
    if (inLink) {
      for (const outLink of outLinks) {
        next = connectSockets(next, inLink.fromNode, inLink.fromSocket, outLink.toNode, outLink.toSocket);
      }
    }
    removedCount += 1;
  }

  // Prune any disconnected non-locked nodes.
  for (const node of [...next.nodes]) {
    const def = NODE_CATALOG[next.domain]?.[node.type];
    if (def?.locked) continue;
    if (!hasIncomingLinks(next, node.id) && !next.links.some(link => link.fromNode === node.id)) {
      next = removeNodeFromGraph(next, node.id);
      removedCount += 1;
    }
  }

  return { graph: autoLayoutGraph(next), removedCount };
}

/** Builds one of the built-in AI preset graphs or transforms the active graph. */
export function applyAiGraphPreset(presetId, currentGraph) {
  if (presetId === 'weathered_metal') {
    const uv = createNodeInstance('shader', 'uv_coord', { x: 0, y: 0 }, { space: 'uv' }, 'uv_coord-1');
    const noise = createNodeInstance('shader', 'noise_texture', { x: 0, y: 0 }, { scale: 8, octaves: 5, seed: 3, kind: 'fbm' }, 'noise_texture-1');
    const ramp = createNodeInstance('shader', 'color_ramp', { x: 0, y: 0 }, {
      stop0Pos: 0.25,
      stop0Color: [0.32, 0.14, 0.08],
      stop1Pos: 0.72,
      stop1Color: [0.56, 0.58, 0.62],
    }, 'color_ramp-1');
    const roughMath = createNodeInstance('shader', 'math', { x: 0, y: 0 }, { op: 'mul', a: 0.5, b: 0.65 }, 'math-1');
    const bump = createNodeInstance('shader', 'bump', { x: 0, y: 0 }, { strength: 0.75 }, 'bump-1');
    const bsdf = createNodeInstance('shader', 'principled_bsdf', { x: 0, y: 0 }, { metallic: 0.88, roughness: 0.35 }, 'principled_bsdf-1');
    const out = createNodeInstance('shader', 'material_output', { x: 0, y: 0 }, {}, 'material_output-1');
    let graph = makeGraph('shader', [uv, noise, ramp, roughMath, bump, bsdf, out], []);
    graph = connectSockets(graph, uv.id, 'uv', noise.id, 'vector');
    graph = connectSockets(graph, noise.id, 'fac', ramp.id, 'fac');
    graph = connectSockets(graph, noise.id, 'fac', roughMath.id, 'a');
    graph = connectSockets(graph, noise.id, 'fac', bump.id, 'height');
    graph = connectSockets(graph, ramp.id, 'color', bsdf.id, 'baseColor');
    graph = connectSockets(graph, roughMath.id, 'value', bsdf.id, 'roughness');
    graph = connectSockets(graph, bump.id, 'normal', bsdf.id, 'normal');
    graph = connectSockets(graph, bsdf.id, 'bsdf', out.id, 'surface');
    return { domain: 'shader', graph: autoLayoutGraph(graph), message: 'Built weathered metal shader graph.' };
  }

  if (presetId === 'spiral_staircase') {
    const prim = createNodeInstance('geometry', 'primitive', { x: 0, y: 0 }, { shape: 'box', size: 0.6 }, 'primitive-1');
    const bevel = createNodeInstance('geometry', 'bevel', { x: 0, y: 0 }, { width: 0.02, segments: 2, profile: 0.5 }, 'bevel-1');
    const array = createNodeInstance('geometry', 'array', { x: 0, y: 0 }, { count: 12, offsetX: 0.4, offsetY: 0.25, offsetZ: 0 }, 'array-1');
    const curve = createNodeInstance('geometry', 'curve_to_mesh', { x: 0, y: 0 }, { axis: 'y', angle: 270, steps: 12, iterations: 1, lift: 2.4 }, 'curve_to_mesh-1');
    const out = createNodeInstance('geometry', 'group_output', { x: 0, y: 0 }, {}, 'group_output-1');
    let graph = makeGraph('geometry', [prim, bevel, array, curve, out], []);
    graph = connectSockets(graph, prim.id, 'geometry', bevel.id, 'geometry');
    graph = connectSockets(graph, bevel.id, 'geometry', array.id, 'geometry');
    graph = connectSockets(graph, array.id, 'geometry', curve.id, 'geometry');
    graph = connectSockets(graph, curve.id, 'geometry', out.id, 'geometry');
    return { domain: 'geometry', graph: autoLayoutGraph(graph), message: 'Built procedural spiral staircase geometry graph.' };
  }

  if (presetId === 'cinematic_compositor') {
    const layers = createNodeInstance('compositor', 'render_layers', { x: 0, y: 0 }, {}, 'render_layers-1');
    const balance = createNodeInstance('compositor', 'color_balance', { x: 0, y: 0 }, { lift: -0.02, gamma: 1.05, gain: 1.08 }, 'color_balance-1');
    const glare = createNodeInstance('compositor', 'glare', { x: 0, y: 0 }, { streaks: 0.25, count: 4, fogGlow: 0.22, threshold: 0.9, size: 0.2 }, 'glare-1');
    const lens = createNodeInstance('compositor', 'lens_distortion', { x: 0, y: 0 }, { distortion: 0.03, dispersion: 0.08 }, 'lens_distortion-1');
    const lut = createNodeInstance('compositor', 'cube_lut', { x: 0, y: 0 }, { look: BUNDLED_CUBE_LOOK_NAMES[0] }, 'cube_lut-1');
    const out = createNodeInstance('compositor', 'composite_output', { x: 0, y: 0 }, {}, 'composite_output-1');
    let graph = makeGraph('compositor', [layers, balance, glare, lens, lut, out], []);
    graph = connectSockets(graph, layers.id, 'image', balance.id, 'image');
    graph = connectSockets(graph, balance.id, 'image', glare.id, 'image');
    graph = connectSockets(graph, glare.id, 'image', lens.id, 'image');
    graph = connectSockets(graph, lens.id, 'image', lut.id, 'image');
    graph = connectSockets(graph, lut.id, 'image', out.id, 'image');
    return { domain: 'compositor', graph: autoLayoutGraph(graph), message: 'Built cinematic film compositor graph.' };
  }

  if (presetId === 'explain_graph') {
    return { domain: currentGraph.domain, graph: currentGraph, message: explainNodeGraph(currentGraph), readOnly: true };
  }

  if (presetId === 'simplify_graph') {
    const simplified = simplifyNodeGraph(currentGraph);
    const label = simplified.removedCount === 1 ? '1 redundant node' : `${simplified.removedCount} redundant nodes`;
    return { domain: currentGraph.domain, graph: simplified.graph, message: `Simplified graph (removed ${label}).` };
  }

  throw new RangeError(`Unknown AI preset "${String(presetId)}".`);
}

export function matchPromptToPreset(prompt) {
  const text = String(prompt ?? '').toLowerCase();
  if (text.includes('metal') || text.includes('rust') || text.includes('weather')) return 'weathered_metal';
  if (text.includes('stair') || text.includes('spiral')) return 'spiral_staircase';
  if (text.includes('cinematic') || text.includes('film') || text.includes('compositor')) return 'cinematic_compositor';
  if (text.includes('explain') || text.includes('what does')) return 'explain_graph';
  if (text.includes('simplify') || text.includes('clean') || text.includes('redundant')) return 'simplify_graph';
  return null;
}

