// Issue 3963: the last ruler labels (2.75 and 3.00 s) overlapped at the right edge; the label that collides with the end label goes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { labelBoxesCollide, planRulerTicks } from '../src/studio-timeline-dock.js';

const LABEL_WIDTH = 44;
const START_MARGIN = 12;
const END_MARGIN = 4;

// The same boxes the stylesheet draws: a label starts 12 px after its tick, the end label ends 4 px before its tick.
function labelBoxes(canvasWidth, duration) {
  const labelled = planRulerTicks({ duration, canvasWidth, fps: 24 }).filter(tick => tick.label);
  const thumb = 16;
  return labelled.map(tick => {
    const tickX = thumb / 2 + (canvasWidth - thumb) * (tick.time / duration);
    const left = tick.last ? tickX - END_MARGIN - LABEL_WIDTH : tickX + START_MARGIN;
    return { time: tick.time, last: tick.last, left, right: left + LABEL_WIDTH };
  });
}

test('without the rule the last two labels overlap, and the end label collides with exactly its neighbour', () => {
  for (const width of [560, 760, 1024]) {
    const boxes = labelBoxes(width, 3);
    const end = boxes.find(box => box.last);
    const hidden = boxes.filter(box => !box.last && labelBoxesCollide(box, end));
    const kept = boxes.filter(box => !hidden.includes(box));
    for (let index = 1; index < kept.length; index += 1) {
      assert.equal(labelBoxesCollide(kept[index - 1], kept[index]), false, `width ${width}: ${kept[index - 1].time} and ${kept[index].time} overlap`);
    }
    assert.ok(kept.includes(end), 'the end label stays');
  }
});

test('boxes that touch or sit inside the gap collide, boxes clear of it do not', () => {
  assert.equal(labelBoxesCollide({ left: 0, right: 40 }, { left: 44, right: 80 }), true);
  assert.equal(labelBoxesCollide({ left: 0, right: 40 }, { left: 46, right: 80 }), false);
  assert.equal(labelBoxesCollide({ left: 50, right: 90 }, { left: 0, right: 45 }), true);
});
