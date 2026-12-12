import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NODE_BODY_PADDING,
  NODE_BORDER,
  NODE_CARD_WIDTH,
  NODE_CATALOG,
  NODE_EDITOR_CSS,
  NODE_HEAD_HEIGHT,
  SOCKET_BOX_HEIGHT,
  SOCKET_DOT_SIZE,
  SOCKET_OFFSET_TOP,
  SOCKET_ROW_HEIGHT,
} from '../src/studio-node-editor-catalog.js';
import { MIN_TANGENT, linksTouching, nearestSocket, socketAnchor, wirePath } from '../src/studio-node-wires.js';

const definition = {
  inputs: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
  outputs: [{ id: 'x' }, { id: 'y' }],
};

function parsePath(path) {
  return path.split(/\s+(?=[MC])/).map(token => {
    const numbers = token.slice(1).trim().split(/[\s,]+/).map(Number);
    const points = [];
    for (let index = 0; index < numbers.length; index += 2) points.push([numbers[index], numbers[index + 1]]);
    return { command: token[0], points };
  });
}

function endpoints(path) {
  const segments = parsePath(path);
  const first = segments[0].points[0];
  const lastSegment = segments.at(-1);
  const last = lastSegment.points.at(-1);
  return { first, last, segments };
}

test('a socket anchor is the dot centre: card edge in x, one fixed row per socket in y, outputs listed before inputs', () => {
  const node = { x: 100, y: 40 };
  assert.deepEqual(socketAnchor(definition, node, 'x', 'out'), { x: 100 + NODE_CARD_WIDTH, y: 40 + SOCKET_OFFSET_TOP });
  assert.deepEqual(socketAnchor(definition, node, 'y', 'out'), { x: 100 + NODE_CARD_WIDTH, y: 40 + SOCKET_OFFSET_TOP + SOCKET_ROW_HEIGHT });
  assert.deepEqual(socketAnchor(definition, node, 'a', 'in'), { x: 100, y: 40 + SOCKET_OFFSET_TOP + 2 * SOCKET_ROW_HEIGHT });
  assert.deepEqual(socketAnchor(definition, node, 'c', 'in'), { x: 100, y: 40 + SOCKET_OFFSET_TOP + 4 * SOCKET_ROW_HEIGHT });
});

test('the anchor constants add up to the card layout the stylesheet draws', () => {
  assert.equal(SOCKET_OFFSET_TOP, NODE_BORDER + NODE_HEAD_HEIGHT + NODE_BODY_PADDING + SOCKET_BOX_HEIGHT / 2);
  assert.ok(NODE_EDITOR_CSS.includes(`inline-size: ${NODE_CARD_WIDTH}px;`), 'card width comes from NODE_CARD_WIDTH');
  assert.ok(NODE_EDITOR_CSS.includes(`block-size: ${NODE_HEAD_HEIGHT}px;`), 'head height comes from NODE_HEAD_HEIGHT');
  assert.ok(NODE_EDITOR_CSS.includes(`block-size: ${SOCKET_BOX_HEIGHT}px;`), 'socket row height comes from SOCKET_BOX_HEIGHT');
  const dotOffset = NODE_BORDER + NODE_BODY_PADDING + SOCKET_DOT_SIZE / 2;
  assert.ok(NODE_EDITOR_CSS.includes(`inset-inline-start: -${dotOffset}px;`), 'the dot centre sits on the card edge');
});

test('every catalog socket resolves to a distinct row inside its card', () => {
  for (const [domain, catalog] of Object.entries(NODE_CATALOG)) {
    for (const [type, entry] of Object.entries(catalog)) {
      const anchors = [
        ...entry.outputs.map(socket => socketAnchor(entry, { x: 0, y: 0 }, socket.id, 'out')),
        ...entry.inputs.map(socket => socketAnchor(entry, { x: 0, y: 0 }, socket.id, 'in')),
      ];
      const rows = new Set(anchors.map(anchor => anchor.y));
      assert.equal(rows.size, anchors.length, `${domain}.${type} sockets share a row`);
    }
  }
});

const cases = {
  forward: [{ x: 0, y: 0 }, { x: 300, y: 80 }],
  backward: [{ x: 300, y: 50 }, { x: 40, y: 60 }],
  vertical: [{ x: 100, y: 0 }, { x: 110, y: 400 }],
  zeroLength: [{ x: 50, y: 50 }, { x: 50, y: 50 }],
  short: [{ x: 0, y: 0 }, { x: 12, y: 6 }],
};

for (const [name, [from, to]] of Object.entries(cases)) {
  test(`wire path (${name}) starts on the output and ends on the input as one continuous path`, () => {
    const path = wirePath(from, to);
    assert.equal((path.match(/M/g) ?? []).length, 1, 'a single move command');
    const { first, last, segments } = endpoints(path);
    assert.deepEqual(first, [from.x, from.y]);
    assert.deepEqual(last, [to.x, to.y]);
    let cursor = first;
    for (const segment of segments.slice(1)) {
      assert.equal(segment.command, 'C');
      assert.equal(segment.points.length, 3, 'one cubic is three points');
      cursor = segment.points[2];
    }
    assert.deepEqual(cursor, [to.x, to.y], 'segments chain from end to end');
    assert.ok(!path.includes('NaN'));
  });
}

test('both ends leave their socket horizontally with at least the minimum handle', () => {
  for (const [from, to] of [cases.forward, cases.short, cases.vertical]) {
    const { segments } = endpoints(wirePath(from, to));
    const firstHandle = segments[1].points[0];
    const lastSegment = segments.at(-1).points;
    assert.equal(firstHandle[1], from.y, 'first handle is level with the output');
    assert.ok(firstHandle[0] - from.x >= MIN_TANGENT - 1e-9, 'first handle reaches out');
    assert.equal(lastSegment[1][1], to.y, 'last handle is level with the input');
    assert.ok(to.x - lastSegment[1][0] >= MIN_TANGENT - 1e-9, 'last handle reaches in');
  }
});

test('a backward link clears its sockets vertically instead of folding onto a line', () => {
  const { segments } = endpoints(wirePath(cases.backward[0], cases.backward[1]));
  assert.equal(segments.length, 3, 'two cubics joined at a mid point');
  const mid = segments[1].points[2];
  assert.ok(Math.abs(mid[1] - 55) >= 30, 'mid point sits well off the line between the sockets');
  const outHandle = segments[1].points[1];
  const inHandle = segments[2].points[0];
  assert.equal(outHandle[1], mid[1], 'the join is horizontal on the incoming side');
  assert.equal(inHandle[1], mid[1], 'and on the outgoing side, so the path stays smooth');
});

test('only the links touching moved nodes are selected for redraw', () => {
  const graph = {
    links: [
      { id: 'one', fromNode: 'a', toNode: 'b' },
      { id: 'two', fromNode: 'b', toNode: 'c' },
      { id: 'three', fromNode: 'd', toNode: 'e' },
    ],
  };
  assert.deepEqual(linksTouching(graph, ['b']), ['one', 'two']);
  assert.deepEqual(linksTouching(graph, new Set(['e'])), ['three']);
  assert.deepEqual(linksTouching(graph, ['z']), []);
});

test('the nearest socket inside the snap radius wins and a far pointer snaps to nothing', () => {
  const candidates = [
    { nodeId: 'a', socketId: 'in', x: 100, y: 100 },
    { nodeId: 'b', socketId: 'in', x: 110, y: 104 },
  ];
  assert.equal(nearestSocket(candidates, { x: 108, y: 103 }, 28).nodeId, 'b');
  assert.equal(nearestSocket(candidates, { x: 400, y: 400 }, 28), null);
});
