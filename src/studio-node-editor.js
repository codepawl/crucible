import { loadAgentSceneModules, loadMeshBooleans, meshBooleansLoaded } from './agent-scene-modules.js';
import { resolveAgentAsk } from './studio-agent-context.js';
import { hexToLinearRgb, linearRgbToHex } from './studio-controller.js';
import {
  AI_NODE_PRESETS,
  AI_PROMPT_LIMIT,
  MAX_ZOOM,
  MIN_ZOOM,
  NODE_CATALOG,
  NODE_DOMAINS,
  NODE_EDITOR_CSS,
  SOCKET_DOT_SIZE,
  ZOOM_STEP,
  ensureNodeEditorStyles,
} from './studio-node-editor-catalog.js';
import {
  addNodeToGraph,
  applyAiGraphPreset,
  autoLayoutGraph,
  canConnectSockets,
  clamp,
  compileCompositorGraphToLookPatch,
  compileGeometryGraphToOperations,
  compileShaderGraphToMaterial,
  connectSockets,
  createNodeInstance,
  decompileEffectsToCompositorGraph,
  decompileMaterialToGraph,
  decompileNodeToGeometryGraph,
  disconnectInputSocket,
  explainNodeGraph,
  findNode,
  findSocket,
  incomingLinkFor,
  matchPromptToPreset,
  removeLink,
  removeNodeFromGraph,
  roundNumber,
  serializeNodeGraph,
  simplifyNodeGraph,
} from './studio-node-editor-compile.js';
import { isEditableTarget } from './studio-mouse-input.js';
import { SNAP_RADIUS, cardBox, linksTouching, nearestSocket, socketAnchor, wirePath } from './studio-node-wires.js';

export {
  AI_NODE_PRESETS,
  NODE_CATALOG,
  NODE_DOMAINS,
  NODE_EDITOR_CSS,
  addNodeToGraph,
  applyAiGraphPreset,
  autoLayoutGraph,
  compileCompositorGraphToLookPatch,
  compileGeometryGraphToOperations,
  compileShaderGraphToMaterial,
  connectSockets,
  createNodeInstance,
  decompileEffectsToCompositorGraph,
  decompileMaterialToGraph,
  decompileNodeToGeometryGraph,
  disconnectInputSocket,
  explainNodeGraph,
  removeLink,
  removeNodeFromGraph,
  serializeNodeGraph,
  simplifyNodeGraph,
};
export { canConnectSockets };

const DRAG_START_DISTANCE = 4;
const FRAME_MARGIN = 24;
const WHEEL_LINE_PIXELS = 16;

// ============================================================================================================
// Interactive Panel
// ============================================================================================================

/** Creates the Unified Interactive Node Graph Editor panel for Studio. */
export function createNodeEditorPanel({ documentReference, controller, announce = () => {}, announceError = () => {}, builders }) {
  const { createElement, createIcon, createIconButton } = builders;
  ensureNodeEditorStyles(documentReference);

  let activeDomain = 'shader';
  const graphs = {
    shader: autoLayoutGraph(decompileMaterialToGraph({})),
    geometry: autoLayoutGraph(decompileNodeToGeometryGraph(controller.exportRecipe(), controller.selectedNodeId)),
    compositor: autoLayoutGraph(decompileEffectsToCompositorGraph(controller.exportRecipe())),
  };
  const syncedKeys = { shader: null, geometry: null, compositor: null };
  let pan = { x: 16, y: 16 };
  let zoom = 1;
  let selectedNodeId = null;
  let connectingFrom = null;
  let pointerPreview = null;
  const wireRecords = new Map();
  const socketButtons = new Map();
  const pendingNodeIds = new Set();
  let selectedLinkId = null;
  let previewPath = null;
  let frameHandle = 0;
  let connectionCandidates = [];
  let snapTarget = null;
  let dragGesture = null;
  let connectionStartedByPointer = false;
  let paletteOpen = false;
  let isApplying = false;

  const root = createElement(documentReference, 'div', { className: 'crucible-studio-nodes', dataset: { domain: activeDomain } });

  // Top bar: domain switcher + toolbar actions
  const domainButtons = Object.fromEntries(NODE_DOMAINS.map(domain => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: domain.label,
      dataset: { domainBtn: domain.id },
      attributes: { 'aria-pressed': domain.id === activeDomain ? 'true' : 'false' },
    });
    button.addEventListener('click', () => setDomain(domain.id));
    return [domain.id, button];
  }));
  const domainBar = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-domains', attributes: { role: 'group', 'aria-label': 'Node domain' } }, ...Object.values(domainButtons));

  const addButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-nodes-add-btn',
    attributes: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
  }, createIcon(documentReference, 'add'), createElement(documentReference, 'span', { textContent: 'Add Node' }));
  const layoutButton = createIconButton(documentReference, 'grid', 'Auto Layout', { className: 'crucible-studio-nodes-layout-btn' });
  const fitButton = createIconButton(documentReference, 'frame', 'Reset View', { className: 'crucible-studio-nodes-fit-btn' });
  const zoomOutButton = createElement(documentReference, 'button', { type: 'button', textContent: '-', attributes: { 'aria-label': 'Zoom out' } });
  const zoomLabel = createElement(documentReference, 'span', { className: 'crucible-studio-nodes-zoom-label', textContent: '100%' });
  const zoomInButton = createElement(documentReference, 'button', { type: 'button', textContent: '+', attributes: { 'aria-label': 'Zoom in' } });

  const paletteSearch = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-nodes-palette-search',
    placeholder: 'Search nodes...',
    attributes: { 'aria-label': 'Search nodes' },
  });
  const paletteList = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-palette-list' });
  const palette = createElement(documentReference, 'div', {
    className: 'crucible-studio-nodes-palette',
    hidden: true,
    attributes: { role: 'menu', 'aria-label': 'Add Node' },
  }, paletteSearch, paletteList);

  const actionsBar = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-nodes-actions' },
    addButton,
    layoutButton,
    fitButton,
    zoomOutButton,
    zoomLabel,
    zoomInButton,
    palette,
  );
  const topbar = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-topbar' }, domainBar, actionsBar);

  // Target & compile status bar
  const targetLabel = createElement(documentReference, 'span', { className: 'crucible-studio-nodes-target-name' });
  const compileBadge = createElement(documentReference, 'span', { className: 'crucible-studio-nodes-compile-badge', dataset: { state: 'ok' } });
  const targetBar = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-target' }, targetLabel, compileBadge);

  // Canvas viewport with SVG wire overlay + DOM node cards
  const svgNS = 'http://www.w3.org/2000/svg';
  const wireSvg = documentReference.createElementNS(svgNS, 'svg');
  wireSvg.setAttribute('class', 'crucible-studio-nodes-wires');
  const nodesLayer = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-layer' });
  // Above the cards, so the end of a wire stays visible where it meets a socket on a card edge.
  const endsSvg = documentReference.createElementNS(svgNS, 'svg');
  endsSvg.setAttribute('class', 'crucible-studio-nodes-wires');
  const endsLayer = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-ends' }, endsSvg);
  const world = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-world' }, wireSvg, nodesLayer, endsLayer);
  const viewport = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-viewport', dataset: { panning: 'false' } }, world);

  // AI Node Builder & Explainer
  const aiInput = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-nodes-ai-input',
    placeholder: 'Ask AI to build or explain nodes...',
    attributes: { 'aria-label': 'AI node prompt', maxlength: String(AI_PROMPT_LIMIT) },
  });
  const aiSendButton = createIconButton(documentReference, 'send', 'Run AI builder', { type: 'submit', className: 'crucible-studio-nodes-ai-send' });
  const aiForm = createElement(documentReference, 'form', { className: 'crucible-studio-nodes-ai-row' }, aiInput, aiSendButton);
  const aiStatus = createElement(documentReference, 'p', { className: 'crucible-studio-nodes-ai-status', attributes: { role: 'status' } });
  const aiPresetButtons = AI_NODE_PRESETS.map(preset => {
    const chip = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-nodes-ai-chip',
      textContent: preset.label,
      dataset: { aiPreset: preset.id },
    });
    chip.addEventListener('click', () => runAiPreset(preset.id, preset.label));
    return chip;
  });
  const aiBar = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-nodes-ai' },
    aiForm,
    createElement(documentReference, 'div', { className: 'crucible-studio-nodes-ai-presets' }, ...aiPresetButtons),
    aiStatus,
  );

  root.append(topbar, targetBar, viewport, aiBar);

  function setStatus(ok, text) {
    compileBadge.dataset.state = ok ? 'ok' : 'error';
    compileBadge.replaceChildren(createIcon(documentReference, ok ? 'check' : 'warning'), createElement(documentReference, 'span', { textContent: text }));
  }

  function applyWorldTransform() {
    world.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }

  function activeTargetContext() {
    const recipe = controller.exportRecipe();
    const selectedNode = recipe.nodes.find(item => item.id === controller.selectedNodeId) ?? null;
    const materialId = selectedNode?.material ?? recipe.materials?.[0]?.id ?? null;
    const material = materialId ? recipe.materials.find(item => item.id === materialId) ?? null : null;
    return { recipe, selectedNode, materialId, material };
  }

  function setPaletteOpen(open) {
    paletteOpen = open;
    palette.hidden = !open;
    addButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      paletteSearch.value = '';
      renderPalette();
      paletteSearch.focus?.();
    }
  }

  function renderPalette() {
    const query = paletteSearch.value.trim().toLowerCase();
    const catalog = NODE_CATALOG[activeDomain] ?? {};
    const items = Object.entries(catalog)
      .filter(([, def]) => !def.locked && (!query || def.title.toLowerCase().includes(query)))
      .map(([type, def]) => {
        const itemButton = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-nodes-palette-item',
          textContent: def.title,
          dataset: { addNodeType: type },
        });
        itemButton.addEventListener('click', () => {
          const added = addNodeToGraph(graphs[activeDomain], type, { x: 140 + (graphs[activeDomain].nodes.length % 4) * 32, y: 60 + (graphs[activeDomain].nodes.length % 3) * 36 });
          graphs[activeDomain] = added.graph;
          selectedNodeId = added.node.id;
          setPaletteOpen(false);
          renderGraph();
        });
        return itemButton;
      });
    paletteList.replaceChildren(...items);
  }

  function anchorOf(node, socketId, direction) {
    return socketAnchor(NODE_CATALOG[activeDomain]?.[node.type], node, socketId, direction);
  }

  function createSvgPath(className) {
    const path = documentReference.createElementNS(svgNS, 'path');
    path.setAttribute('class', className);
    return path;
  }

  function socketKey(nodeId, direction, socketId) {
    return `${nodeId}|${direction}|${socketId}`;
  }

  function setWireHover(record, hovering) {
    record.group.dataset.hover = hovering ? 'true' : 'false';
    for (const dot of record.endDots) dot.dataset.hover = hovering ? 'true' : 'false';
    const { link } = record;
    for (const key of [socketKey(link.fromNode, 'out', link.fromSocket), socketKey(link.toNode, 'in', link.toSocket)]) {
      const button = socketButtons.get(key);
      if (button) button.dataset.linkedHover = hovering ? 'true' : 'false';
    }
  }

  function selectLink(linkId) {
    selectedLinkId = linkId;
    for (const [id, record] of wireRecords) {
      record.group.dataset.selected = id === linkId ? 'true' : 'false';
    }
  }

  function createWireRecord(link, graph) {
    const fromNode = findNode(graph, link.fromNode);
    const toNode = findNode(graph, link.toNode);
    if (!fromNode || !toNode) return null;
    const socketType = findSocket(activeDomain, fromNode.type, link.fromSocket, 'out')?.type ?? 'float';
    const group = documentReference.createElementNS(svgNS, 'g');
    group.setAttribute('class', 'crucible-studio-nodes-wire-group');
    group.setAttribute('data-link-id', link.id);
    group.setAttribute('data-socket-type', socketType);
    group.dataset.selected = link.id === selectedLinkId ? 'true' : 'false';
    const path = createSvgPath('crucible-studio-nodes-wire');
    path.setAttribute('data-link-id', link.id);
    path.setAttribute('data-socket-type', socketType);
    const hit = createSvgPath('crucible-studio-nodes-wire-hit');
    group.append(path, hit);
    const inputType = findSocket(activeDomain, toNode.type, link.toSocket, 'in')?.type ?? socketType;
    const endDots = [socketType, inputType].map(type => createElement(documentReference, 'span', {
      className: 'crucible-studio-socket-dot crucible-studio-nodes-wire-end',
      dataset: { socketType: type, hover: 'false' },
    }));
    const record = { link, group, path, hit, endDots };
    hit.addEventListener('pointerenter', () => setWireHover(record, true));
    hit.addEventListener('pointerleave', () => setWireHover(record, false));
    hit.addEventListener('click', event => {
      event.stopPropagation();
      selectLink(link.id);
      viewport.focus?.();
    });
    return record;
  }

  function positionWire(record, graph) {
    const { link } = record;
    const fromNode = findNode(graph, link.fromNode);
    const toNode = findNode(graph, link.toNode);
    if (!fromNode || !toNode) return;
    const start = anchorOf(fromNode, link.fromSocket, 'out');
    const end = anchorOf(toNode, link.toSocket, 'in');
    const path = wirePath(start, end, {
      fromBox: cardBox(NODE_CATALOG[activeDomain]?.[fromNode.type], fromNode),
      toBox: cardBox(NODE_CATALOG[activeDomain]?.[toNode.type], toNode),
      lane: laneOf(graph, link),
    });
    record.path.setAttribute('d', path);
    record.hit.setAttribute('d', path);
    placeEndDot(record.endDots[0], start);
    placeEndDot(record.endDots[1], end);
  }

  /** Position among the links that join the same two cards, so parallel detours take their own lanes. */
  function laneOf(graph, link) {
    let lane = 0;
    for (const other of graph.links) {
      if (other.id === link.id) return lane;
      if (other.fromNode === link.fromNode && other.toNode === link.toNode) lane += 1;
    }
    return lane;
  }

  function placeEndDot(dot, anchor) {
    dot.style.left = `${anchor.x - SOCKET_DOT_SIZE / 2}px`;
    dot.style.top = `${anchor.y - SOCKET_DOT_SIZE / 2}px`;
  }

  /** Rebuilds every wire. Used when the graph itself changes; a node move uses updateWires instead. */
  function renderWires() {
    const graph = graphs[activeDomain];
    wireRecords.clear();
    for (const link of graph.links) {
      const record = createWireRecord(link, graph);
      if (!record) continue;
      positionWire(record, graph);
      wireRecords.set(link.id, record);
    }
    if (selectedLinkId && !wireRecords.has(selectedLinkId)) selectedLinkId = null;
    previewPath = createSvgPath('crucible-studio-nodes-wire-preview');
    wireSvg.replaceChildren(...[...wireRecords.values()].map(record => record.group));
    // The dragged wire lives in the top layer so it is never hidden by a card or told apart from the wires below.
    endsSvg.replaceChildren(previewPath);
    endsLayer.replaceChildren(endsSvg, ...[...wireRecords.values()].flatMap(record => record.endDots));
    updatePreview();
  }

  /** Redraws only the wires that end on one of the nodes. */
  function updateWires(nodeIds) {
    const graph = graphs[activeDomain];
    for (const linkId of linksTouching(graph, nodeIds)) {
      const record = wireRecords.get(linkId);
      if (record) positionWire(record, graph);
    }
  }

  function flushFrame() {
    frameHandle = 0;
    if (root.isConnected === false) {
      pendingNodeIds.clear();
      return;
    }
    if (pendingNodeIds.size > 0) {
      refreshCandidateAnchors(pendingNodeIds);
      updateWires(pendingNodeIds);
      pendingNodeIds.clear();
    }
    updatePreview();
  }

  function scheduleFrame() {
    const request = documentReference.defaultView?.requestAnimationFrame;
    if (typeof request !== 'function') {
      flushFrame();
      return;
    }
    if (frameHandle) return;
    frameHandle = request.call(documentReference.defaultView, flushFrame);
  }

  function flushPendingWires() {
    if (frameHandle) documentReference.defaultView?.cancelAnimationFrame?.(frameHandle);
    flushFrame();
  }

  function inputCandidates() {
    const graph = graphs[activeDomain];
    if (!connectingFrom) return [];
    const candidates = [];
    for (const node of graph.nodes) {
      for (const input of NODE_CATALOG[activeDomain]?.[node.type]?.inputs ?? []) {
        const compatible = canConnectSockets(graph, connectingFrom.nodeId, connectingFrom.socketId, node.id, input.id);
        candidates.push({ nodeId: node.id, socketId: input.id, compatible, ...anchorOf(node, input.id, 'in') });
      }
    }
    return candidates;
  }

  function refreshCandidateAnchors(nodeIds) {
    if (!connectingFrom) return;
    for (const candidate of connectionCandidates) {
      if (!nodeIds.has(candidate.nodeId)) continue;
      const node = findNode(graphs[activeDomain], candidate.nodeId);
      if (node) Object.assign(candidate, anchorOf(node, candidate.socketId, 'in'));
    }
  }

  function setSnapTarget(next) {
    const same = next?.nodeId === snapTarget?.nodeId && next?.socketId === snapTarget?.socketId;
    if (same) return;
    const previous = snapTarget && socketButtons.get(socketKey(snapTarget.nodeId, 'in', snapTarget.socketId));
    if (previous) previous.dataset.snap = 'false';
    snapTarget = next;
    const current = next && socketButtons.get(socketKey(next.nodeId, 'in', next.socketId));
    if (current) current.dataset.snap = 'true';
  }

  /** Follows the pointer with the dragged wire and snaps it to the nearest compatible input. */
  function updatePreview() {
    if (!previewPath) return;
    const fromNode = connectingFrom ? findNode(graphs[activeDomain], connectingFrom.nodeId) : null;
    if (!fromNode || !pointerPreview) {
      previewPath.removeAttribute('d');
      setSnapTarget(null);
      return;
    }
    const rectangle = viewport.getBoundingClientRect();
    const point = {
      x: (pointerPreview.clientX - rectangle.left - (viewport.clientLeft ?? 0) - pan.x) / zoom,
      y: (pointerPreview.clientY - rectangle.top - (viewport.clientTop ?? 0) - pan.y) / zoom,
    };
    const target = nearestSocket(connectionCandidates.filter(item => item.compatible), point, SNAP_RADIUS / zoom);
    setSnapTarget(target);
    const end = target ? { x: target.x, y: target.y } : point;
    previewPath.setAttribute('d', wirePath(anchorOf(fromNode, connectingFrom.socketId, 'out'), end));
    previewPath.dataset.snapped = target ? 'true' : 'false';
    previewPath.setAttribute('data-socket-type', findSocket(activeDomain, fromNode.type, connectingFrom.socketId, 'out')?.type ?? 'float');
  }

  /** Marks the sockets that cannot take the wire in hand, without rebuilding any card. */
  function refreshConnectionStates() {
    connectionCandidates = inputCandidates();
    for (const [key, button] of socketButtons) {
      const [nodeId, direction, socketId] = key.split('|');
      const active = direction === 'out' && connectingFrom?.nodeId === nodeId && connectingFrom?.socketId === socketId;
      button.dataset.active = active ? 'true' : 'false';
      const candidate = connectionCandidates.find(item => item.nodeId === nodeId && item.socketId === socketId);
      button.dataset.compatible = direction === 'in' && connectingFrom && candidate && !candidate.compatible ? 'false' : 'true';
      button.dataset.snap = 'false';
    }
    snapTarget = null;
    updatePreview();
  }

  function beginConnection(nodeId, socketId) {
    connectingFrom = { nodeId, socketId };
    pointerPreview = null;
    refreshConnectionStates();
  }

  function cancelConnection() {
    if (!connectingFrom) return;
    connectingFrom = null;
    pointerPreview = null;
    dragGesture = null;
    refreshConnectionStates();
  }

  function completeConnection(target) {
    const next = connectSockets(graphs[activeDomain], connectingFrom.nodeId, connectingFrom.socketId, target.nodeId, target.socketId);
    const changed = next !== graphs[activeDomain];
    if (changed) graphs[activeDomain] = next;
    connectingFrom = null;
    pointerPreview = null;
    dragGesture = null;
    if (changed) commitActiveGraph();
    renderGraph();
  }

  function renderParamControl(node, field) {
    const value = node.params[field.id] ?? field.fallback;
    let input;
    if (field.control === 'select') {
      input = createElement(
        documentReference,
        'select',
        { attributes: { 'aria-label': `${node.id} ${field.label}` } },
        ...field.choices.map(choice => createElement(documentReference, 'option', { value: choice, textContent: choice === '' ? 'None' : choice })),
      );
      input.value = String(value ?? '');
      input.addEventListener('change', () => updateNodeParam(node.id, field.id, input.value));
    } else if (field.control === 'color') {
      input = createElement(documentReference, 'input', {
        type: 'color',
        value: linearRgbToHex(Array.isArray(value) ? value : [0.7, 0.7, 0.7]),
        attributes: { 'aria-label': `${node.id} ${field.label}` },
      });
      input.addEventListener('input', () => updateNodeParam(node.id, field.id, hexToLinearRgb(input.value)));
    } else if (field.control === 'text') {
      input = createElement(documentReference, 'input', {
        type: 'text',
        value: String(value ?? ''),
        attributes: { 'aria-label': `${node.id} ${field.label}` },
      });
      input.addEventListener('change', () => updateNodeParam(node.id, field.id, input.value));
    } else {
      input = createElement(documentReference, 'input', {
        type: field.control === 'range' ? 'range' : 'number',
        min: String(field.min ?? -1000),
        max: String(field.max ?? 1000),
        step: String(field.step ?? 0.05),
        value: String(value ?? 0),
        attributes: { 'aria-label': `${node.id} ${field.label}` },
      });
      const eventName = field.control === 'range' ? 'input' : 'change';
      input.addEventListener(eventName, () => {
        const numeric = Number(input.value);
        if (!Number.isFinite(numeric)) return;
        updateNodeParam(node.id, field.id, field.integer ? Math.round(numeric) : numeric);
      });
    }
    return createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-node-param' },
      createElement(documentReference, 'span', { textContent: field.label }),
      input,
    );
  }

  function updateNodeParam(nodeId, paramId, nextValue) {
    const graph = graphs[activeDomain];
    graphs[activeDomain] = {
      ...graph,
      nodes: graph.nodes.map(node => (node.id === nodeId ? { ...node, params: { ...node.params, [paramId]: nextValue } } : node)),
    };
    commitActiveGraph();
  }

  function handleSocketClick(node, socket, direction) {
    if (direction === 'out') {
      if (connectionStartedByPointer) {
        connectionStartedByPointer = false;
      } else if (connectingFrom?.nodeId === node.id && connectingFrom?.socketId === socket.id) {
        cancelConnection();
      } else {
        beginConnection(node.id, socket.id);
      }
      return;
    }

    if (connectingFrom) {
      completeConnection({ nodeId: node.id, socketId: socket.id });
      return;
    }

    const existing = incomingLinkFor(graphs[activeDomain], node.id, socket.id);
    if (existing) {
      graphs[activeDomain] = disconnectInputSocket(graphs[activeDomain], node.id, socket.id);
      commitActiveGraph();
      renderGraph();
    }
  }

  function renderGraph() {
    const graph = graphs[activeDomain];
    const catalog = NODE_CATALOG[activeDomain];
    socketButtons.clear();
    const cards = graph.nodes.map(node => {
      const def = catalog[node.type];
      const deleteButton = def.locked
        ? null
        : createIconButton(documentReference, 'remove', `Delete ${def.title}`, { className: 'crucible-studio-node-delete' });
      if (deleteButton) {
        deleteButton.addEventListener('click', event => {
          event.stopPropagation();
          graphs[activeDomain] = removeNodeFromGraph(graphs[activeDomain], node.id);
          if (selectedNodeId === node.id) selectedNodeId = null;
          commitActiveGraph();
          renderGraph();
        });
      }

      const head = createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-node-head' },
        createElement(documentReference, 'span', { className: 'crucible-studio-node-title', textContent: def.title }),
        ...(deleteButton ? [deleteButton] : []),
      );
      head.addEventListener('pointerdown', event => {
        if (event.target === deleteButton || deleteButton?.contains?.(event.target)) return;
        event.stopPropagation();
        selectedNodeId = node.id;
        const startX = event.clientX;
        const startY = event.clientY;
        const originX = node.x;
        const originY = node.y;
        const onMove = moveEvent => {
          const dx = (moveEvent.clientX - startX) / zoom;
          const dy = (moveEvent.clientY - startY) / zoom;
          node.x = Math.round(originX + dx);
          node.y = Math.round(originY + dy);
          card.style.left = `${node.x}px`;
          card.style.top = `${node.y}px`;
          pendingNodeIds.add(node.id);
          scheduleFrame();
        };
        const onUp = () => {
          flushPendingWires();
          documentReference.removeEventListener('pointermove', onMove);
          documentReference.removeEventListener('pointerup', onUp);
        };
        documentReference.addEventListener('pointermove', onMove);
        documentReference.addEventListener('pointerup', onUp);
        for (const sibling of nodesLayer.children) {
          sibling.dataset.selected = sibling === card ? 'true' : 'false';
        }
      });

      const socketRows = [];
      for (const outSocket of def.outputs) {
        const active = connectingFrom?.nodeId === node.id && connectingFrom?.socketId === outSocket.id;
        const dot = createElement(documentReference, 'span', { className: 'crucible-studio-socket-dot', dataset: { socketType: outSocket.type } });
        const socketButton = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-socket-btn',
          dataset: { socketId: outSocket.id, socketDir: 'out', socketType: outSocket.type, active: active ? 'true' : 'false' },
        }, createElement(documentReference, 'span', { textContent: outSocket.label }), dot);
        socketButton.addEventListener('click', event => {
          event.stopPropagation();
          handleSocketClick(node, outSocket, 'out');
        });
        socketButton.addEventListener('pointerdown', event => {
          event.stopPropagation();
          dragGesture = { startX: event.clientX, startY: event.clientY, moved: false };
          documentReference.addEventListener('pointerup', onGesturePointerUp);
          if (connectingFrom?.nodeId === node.id && connectingFrom?.socketId === outSocket.id) return;
          connectionStartedByPointer = true;
          beginConnection(node.id, outSocket.id);
        });
        socketButtons.set(socketKey(node.id, 'out', outSocket.id), socketButton);
        socketRows.push(createElement(documentReference, 'div', { className: 'crucible-studio-node-socket-row', dataset: { dir: 'out' } }, socketButton));
      }

      for (const inSocket of def.inputs) {
        const dot = createElement(documentReference, 'span', { className: 'crucible-studio-socket-dot', dataset: { socketType: inSocket.type } });
        const socketButton = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-socket-btn',
          dataset: { socketId: inSocket.id, socketDir: 'in', socketType: inSocket.type },
        }, dot, createElement(documentReference, 'span', { textContent: inSocket.label }));
        socketButton.addEventListener('click', event => {
          event.stopPropagation();
          handleSocketClick(node, inSocket, 'in');
        });
        socketButtons.set(socketKey(node.id, 'in', inSocket.id), socketButton);
        socketRows.push(createElement(documentReference, 'div', { className: 'crucible-studio-node-socket-row', dataset: { dir: 'in' } }, socketButton));
      }

      const paramControls = def.params.map(field => renderParamControl(node, field));
      const body = createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-node-body' },
        createElement(documentReference, 'div', { className: 'crucible-studio-node-sockets' }, ...socketRows),
        ...(paramControls.length > 0 ? [createElement(documentReference, 'div', { className: 'crucible-studio-node-params' }, ...paramControls)] : []),
      );

      const card = createElement(
        documentReference,
        'div',
        {
          className: 'crucible-studio-node-card',
          dataset: { nodeId: node.id, nodeType: node.type, category: def.category, selected: selectedNodeId === node.id ? 'true' : 'false' },
        },
        head,
        body,
      );
      card.addEventListener('pointerdown', () => {
        selectedNodeId = node.id;
        for (const other of nodesLayer.children) other.dataset.selected = other === card ? 'true' : 'false';
      });
      card.style.left = `${node.x}px`;
      card.style.top = `${node.y}px`;
      return card;
    });

    nodesLayer.replaceChildren(...cards);
    renderWires();
    refreshConnectionStates();
    applyWorldTransform();
  }

  async function applyWithOnDemandModules(operation, recipeHint) {
    try {
      operation();
    } catch (error) {
      if (/loads on demand/i.test(error.message)) {
        await loadAgentSceneModules(recipeHint);
        operation();
        return;
      }
      throw error;
    }
  }

  function commitActiveGraph() {
    if (isApplying) return;
    isApplying = true;
    try {
      const { recipe, selectedNode, materialId, material } = activeTargetContext();
      if (activeDomain === 'shader') {
        if (!materialId || !material) {
          setStatus(false, 'No material selected');
          return;
        }
        const { materialPatch } = compileShaderGraphToMaterial(graphs.shader, material);
        const updated = { ...structuredClone(material), ...materialPatch, id: materialId };
        if (materialPatch.pattern === null) delete updated.pattern;
        const operations = [{ type: 'remove-material', id: materialId }, { type: 'add-material', material: updated }];
        const run = () => {
          controller.applyImportOperations(operations, { selectNodeId: controller.selectedNodeId, detail: { kind: 'material', materialId } });
          syncedKeys.shader = JSON.stringify({ id: materialId, material: controller.exportRecipe().materials.find(item => item.id === materialId) });
          setStatus(true, 'Synced');
        };
        void applyWithOnDemandModules(run, { materials: [updated] }).catch(error => {
          setStatus(false, error.message);
          announceError(error.message);
        });
        return;
      }

      if (activeDomain === 'geometry') {
        if (!selectedNode) {
          setStatus(false, 'Select an object');
          return;
        }
        const { operations, needsBooleans } = compileGeometryGraphToOperations(graphs.geometry, recipe, selectedNode.id);
        const run = async () => {
          if (needsBooleans && !meshBooleansLoaded()) {
            await loadMeshBooleans();
          }
          await applyWithOnDemandModules(() => {
            controller.applyImportOperations(operations, { selectNodeId: selectedNode.id, detail: { kind: 'topology', nodeId: selectedNode.id } });
          }, { geometries: [{ type: 'mesh', base: { type: 'box' }, stack: [] }] });
          const nextRecipe = controller.exportRecipe();
          const nextNode = nextRecipe.nodes.find(item => item.id === selectedNode.id);
          const nextSpec = nextRecipe.geometries.find(item => item.id === nextNode?.geometry);
          syncedKeys.geometry = JSON.stringify({ id: selectedNode.id, spec: nextSpec, material: nextNode?.material });
          setStatus(true, 'Synced');
        };
        void run().catch(error => {
          setStatus(false, error.message);
          announceError(error.message);
        });
        return;
      }

      if (activeDomain === 'compositor') {
        const patch = compileCompositorGraphToLookPatch(graphs.compositor);
        const run = () => {
          controller.updateLook(patch);
          const nextRecipe = controller.exportRecipe();
          syncedKeys.compositor = JSON.stringify({ effects: nextRecipe.effects, look: nextRecipe.environment?.look, lines: nextRecipe.environment?.lines });
          setStatus(true, 'Synced');
        };
        void applyWithOnDemandModules(run, patch).catch(error => {
          setStatus(false, error.message);
          announceError(error.message);
        });
      }
    } catch (error) {
      setStatus(false, error.message);
    } finally {
      isApplying = false;
    }
  }

  function setDomain(domain) {
    if (!NODE_CATALOG[domain]) return;
    activeDomain = domain;
    root.dataset.domain = domain;
    for (const [id, button] of Object.entries(domainButtons)) {
      button.setAttribute('aria-pressed', id === domain ? 'true' : 'false');
    }
    connectingFrom = null;
    pointerPreview = null;
    setPaletteOpen(false);
    sync();
  }

  function invokeHostAgent(promptText) {
    const ask = resolveAgentAsk();
    const serialized = serializeNodeGraph(graphs[activeDomain]);
    if (typeof ask === 'function') {
      ask({
        prompt: promptText,
        domain: activeDomain,
        graph: serialized,
        items: [{ kind: 'node', id: activeDomain, label: `${activeDomain} node graph` }],
      });
      return true;
    }
    return false;
  }

  function runAiPreset(presetId, promptLabel = '') {
    const result = applyAiGraphPreset(presetId, graphs[activeDomain]);
    if (result.domain !== activeDomain) {
      activeDomain = result.domain;
      root.dataset.domain = activeDomain;
      for (const [id, button] of Object.entries(domainButtons)) {
        button.setAttribute('aria-pressed', id === activeDomain ? 'true' : 'false');
      }
    }
    if (!result.readOnly) {
      graphs[activeDomain] = result.graph;
      commitActiveGraph();
    }
    invokeHostAgent(`${promptLabel || presetId}\n\nDomain: ${activeDomain}\nGraph: ${JSON.stringify(serializeNodeGraph(graphs[activeDomain]))}`);
    aiStatus.textContent = result.message;
    announce(result.message);
    renderGraph();
  }

  aiForm.addEventListener('submit', event => {
    event.preventDefault();
    const text = aiInput.value.trim();
    if (!text) return;
    const serialized = serializeNodeGraph(graphs[activeDomain]);
    const sentToHost = invokeHostAgent(`${text}\n\nDomain: ${activeDomain}\nGraph: ${JSON.stringify(serialized)}`);
    const matchedPreset = matchPromptToPreset(text);
    if (matchedPreset) {
      const result = applyAiGraphPreset(matchedPreset, graphs[activeDomain]);
      if (result.domain !== activeDomain) setDomain(result.domain);
      if (!result.readOnly) {
        graphs[activeDomain] = result.graph;
        commitActiveGraph();
      }
      aiStatus.textContent = result.message;
      announce(result.message);
      renderGraph();
    } else if (sentToHost) {
      aiStatus.textContent = `Sent "${text}" with ${activeDomain} graph (${serialized.nodes.length} nodes) to agent.`;
      announce(`Sent ${activeDomain} node graph prompt to agent`);
    } else {
      const summary = explainNodeGraph(graphs[activeDomain]);
      aiStatus.textContent = `No AI agent host connected. ${summary}`;
      announce(aiStatus.textContent);
    }
    aiInput.value = '';
  });

  // Canvas interactions: pan, zoom, palette, auto-layout
  addButton.addEventListener('click', event => {
    event.stopPropagation();
    setPaletteOpen(!paletteOpen);
  });
  paletteSearch.addEventListener('input', () => renderPalette());
  layoutButton.addEventListener('click', () => {
    graphs[activeDomain] = autoLayoutGraph(graphs[activeDomain]);
    renderGraph();
  });
  // Frame all: every card lands inside the viewport, shrunk only when the graph is larger than it.
  function frameAllNodes() {
    const graph = graphs[activeDomain];
    const catalog = NODE_CATALOG[activeDomain];
    const boxes = graph.nodes.filter(node => catalog[node.type]).map(node => cardBox(catalog[node.type], node));
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (boxes.length === 0 || !(width > 0) || !(height > 0)) {
      pan = { x: FRAME_MARGIN, y: FRAME_MARGIN };
      zoom = 1;
      applyWorldTransform();
      return;
    }
    const left = Math.min(...boxes.map(box => box.x));
    const top = Math.min(...boxes.map(box => box.y));
    const right = Math.max(...boxes.map(box => box.x + box.width));
    const bottom = Math.max(...boxes.map(box => box.y + box.height));
    const fit = Math.min((width - 2 * FRAME_MARGIN) / (right - left), (height - 2 * FRAME_MARGIN) / (bottom - top));
    zoom = clamp(roundNumber(Math.floor(fit * 100) / 100, 2), MIN_ZOOM, 1);
    pan = {
      x: Math.round((width - (right - left) * zoom) / 2 - left * zoom),
      y: Math.round((height - (bottom - top) * zoom) / 2 - top * zoom),
    };
    applyWorldTransform();
  }
  fitButton.addEventListener('click', frameAllNodes);
  zoomOutButton.addEventListener('click', () => {
    zoom = clamp(roundNumber(zoom - ZOOM_STEP, 2), MIN_ZOOM, MAX_ZOOM);
    applyWorldTransform();
  });
  zoomInButton.addEventListener('click', () => {
    zoom = clamp(roundNumber(zoom + ZOOM_STEP, 2), MIN_ZOOM, MAX_ZOOM);
    applyWorldTransform();
  });

  // Scroll and trackpad swipes pan the graph; Ctrl or Cmd with the wheel (a trackpad pinch arrives that way) zooms.
  viewport.addEventListener('wheel', event => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const factor = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
      zoom = clamp(roundNumber(zoom + factor, 2), MIN_ZOOM, MAX_ZOOM);
    } else {
      const unit = event.deltaMode === 1 ? WHEEL_LINE_PIXELS : 1;
      const horizontalOnly = event.shiftKey && !event.deltaX;
      pan.x = Math.round(pan.x - (horizontalOnly ? event.deltaY : (event.deltaX ?? 0)) * unit);
      pan.y = Math.round(pan.y - (horizontalOnly ? 0 : (event.deltaY ?? 0)) * unit);
    }
    applyWorldTransform();
  });

  viewport.addEventListener('pointerdown', event => {
    setPaletteOpen(false);
    if (event.target !== viewport && event.target !== world && event.target !== wireSvg) return;
    if (connectingFrom) {
      if (snapTarget) completeConnection(snapTarget);
      else cancelConnection();
      return;
    }
    if (selectedLinkId) selectLink(null);
    if (selectedNodeId) {
      selectedNodeId = null;
      for (const card of nodesLayer.children) card.dataset.selected = 'false';
    }
    viewport.dataset.panning = 'true';
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = pan.x;
    const originY = pan.y;
    const onMove = moveEvent => {
      pan.x = Math.round(originX + (moveEvent.clientX - startX));
      pan.y = Math.round(originY + (moveEvent.clientY - startY));
      applyWorldTransform();
    };
    const onUp = () => {
      viewport.dataset.panning = 'false';
      documentReference.removeEventListener('pointermove', onMove);
      documentReference.removeEventListener('pointerup', onUp);
    };
    documentReference.addEventListener('pointermove', onMove);
    documentReference.addEventListener('pointerup', onUp);
  });

  viewport.addEventListener('pointermove', event => {
    if (!connectingFrom) return;
    pointerPreview = { clientX: event.clientX, clientY: event.clientY };
    if (dragGesture && Math.hypot(event.clientX - dragGesture.startX, event.clientY - dragGesture.startY) > DRAG_START_DISTANCE) {
      dragGesture.moved = true;
    }
    scheduleFrame();
  });

  // A press on an output that travels and lets go over a compatible input connects them; a plain click
  // leaves the wire in hand for a second click.
  // The listener lives on the document only while a press on an output is down, so a disposed Studio keeps none.
  function onGesturePointerUp() {
    documentReference.removeEventListener('pointerup', onGesturePointerUp);
    const gesture = dragGesture;
    dragGesture = null;
    if (!gesture?.moved || !connectingFrom) return;
    connectionStartedByPointer = false;
    flushPendingWires();
    if (snapTarget) completeConnection(snapTarget);
    else cancelConnection();
  }

  viewport.tabIndex = -1;
  viewport.addEventListener('keydown', event => {
    if (event.key === 'Escape') cancelConnection();
  });

  function removeSelection() {
    if (selectedLinkId) {
      graphs[activeDomain] = removeLink(graphs[activeDomain], selectedLinkId);
      selectedLinkId = null;
    } else if (selectedNodeId) {
      const node = findNode(graphs[activeDomain], selectedNodeId);
      if (!node || NODE_CATALOG[activeDomain][node.type]?.locked) return;
      graphs[activeDomain] = removeNodeFromGraph(graphs[activeDomain], node.id);
      selectedNodeId = null;
    } else {
      return;
    }
    commitActiveGraph();
    renderGraph();
  }

  // Delete and Backspace belong to the editor while the pointer is over it or focus is inside it: they remove the selected wire
  // or card, or do nothing, and never reach the Studio shortcut that deletes the selected scene object. A field being typed in keeps them.
  // The listener sits on the document in the capture phase so it runs before Studio's own, whichever element holds focus.
  let pointerInside = false;
  root.addEventListener('pointerenter', () => { pointerInside = true; });
  root.addEventListener('pointerleave', () => { pointerInside = false; });
  documentReference.addEventListener('keydown', event => {
    if (root.isConnected === false || event.defaultPrevented) return;
    const focused = documentReference.activeElement;
    const inside = pointerInside || root.contains(event.target) || Boolean(focused && root.contains(focused));
    if (!inside || isEditableTarget(event.target, event.key)) return;
    if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      frameAllNodes();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      removeSelection();
    }
  }, true);

  function sync() {
    const { recipe, selectedNode, materialId, material } = activeTargetContext();
    if (activeDomain === 'shader') {
      targetLabel.textContent = materialId ? `Material: ${materialId}` : 'No material in scene';
      const key = JSON.stringify({ id: materialId, material });
      if (syncedKeys.shader !== key && material) {
        syncedKeys.shader = key;
        graphs.shader = decompileMaterialToGraph(material);
      }
      setStatus(Boolean(material), material ? 'Synced' : 'No material');
    } else if (activeDomain === 'geometry') {
      targetLabel.textContent = selectedNode ? `Object: ${selectedNode.label || selectedNode.id}` : 'No object selected';
      const spec = selectedNode ? recipe.geometries.find(item => item.id === selectedNode.geometry) : null;
      const key = JSON.stringify({ id: selectedNode?.id ?? null, spec, material: selectedNode?.material ?? null });
      if (syncedKeys.geometry !== key) {
        syncedKeys.geometry = key;
        graphs.geometry = decompileNodeToGeometryGraph(recipe, selectedNode?.id ?? null);
      }
      setStatus(Boolean(selectedNode), selectedNode ? 'Synced' : 'Select object');
    } else {
      targetLabel.textContent = 'Scene Compositor';
      const key = JSON.stringify({ effects: recipe.effects, look: recipe.environment?.look, lines: recipe.environment?.lines });
      if (syncedKeys.compositor !== key) {
        syncedKeys.compositor = key;
        graphs.compositor = decompileEffectsToCompositorGraph(recipe);
      }
      setStatus(true, 'Synced');
    }
    renderGraph();
  }

  return {
    element: root,
    sync,
    getDomain: () => activeDomain,
    setDomain,
    getGraph: () => graphs[activeDomain],
    setGraph: nextGraph => {
      graphs[activeDomain] = nextGraph;
      commitActiveGraph();
      renderGraph();
    },
    runAiPreset,
  };
}
