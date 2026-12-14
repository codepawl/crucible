// The spacing check of the Animate dock and its Motion & Constraints drawer, measured on the real page. The Studio scale is
// read from the page's own tokens (--studio-space-4/8/12), so a gap is wrong when it is not one of those values for its place:
//   inset      the dock header and the drawer sit 8 from the box that holds them
//   group      controls inside one group sit 4 apart (the two readouts sit 8 apart), and so do the three tool buttons
//   between    groups of the header sit 12 apart; the right-hand tools may sit further off by the one flexible space
//   cards      the drawer's cards sit 8 apart, share one top and one height, and end 8 above the drawer's bottom edge
//   viewport   an open drawer leaves the scene at least VIEWPORT_FLOOR px tall

import { createAgentMotionFixture } from './agent-motion-fixture.mjs';

export const VIEWPORT_FLOOR = 360;

// Runs in the page: the list of problems, empty when every gap is on the scale.
function collectAnimateSpacingProblems(options) {
  const problems = [];
  const root = document.querySelector('.crucible-studio');
  const token = name => parseFloat(getComputedStyle(root).getPropertyValue(name));
  const [inside, inset, between] = [token('--studio-space-4'), token('--studio-space-8'), token('--studio-space-12')];
  const rect = element => element.getBoundingClientRect();
  const shown = element => {
    const box = rect(element);
    return box.width > 0 && box.height > 0 && getComputedStyle(element).position !== 'absolute';
  };
  const name = element => element.className?.toString().replace(/crucible-studio-/g, '').split(/\s+/)[0] || element.tagName.toLowerCase();
  const expect = (where, actual, wanted) => {
    if (Math.abs(actual - wanted) > 0.5) problems.push(`${where}: ${Math.round(actual * 10) / 10} px, the scale says ${wanted}`);
  };
  const sameLine = (first, second) => Math.min(rect(first).bottom, rect(second).bottom) - Math.max(rect(first).top, rect(second).top) > 1;
  const pairs = container => {
    const children = [...container.children].filter(shown);
    return children.slice(1).map((child, index) => [children[index], child]);
  };

  const dock = document.querySelector('.crucible-studio-timeline-dock');
  const header = dock.querySelector('.crucible-studio-timeline-header');
  const headerBox = rect(header);
  const headerChildren = [...header.children].filter(shown);
  expect('header left inset', rect(headerChildren[0]).left - headerBox.left, inset);
  expect('header top inset', Math.min(...headerChildren.map(child => rect(child).top)) - headerBox.top, inset);
  expect('header bottom inset', headerBox.bottom - Math.max(...headerChildren.map(child => rect(child).bottom)), inset);

  // The one flexible space is the one in front of the right-hand tools (Settings, or Editors where Settings is folded away).
  const toolsStart = header.querySelector('.crucible-studio-timeline-settings-toggle');
  for (const [first, second] of pairs(header)) {
    if (!sameLine(first, second)) continue;
    const gap = rect(second).left - rect(first).right;
    if (second === toolsStart) {
      if (gap < between - 0.5) problems.push(`header: ${name(first)} to ${name(second)}: ${gap} px, at least ${between} px`);
      continue;
    }
    // Settings, Editors and Motion & Constraints are one group of tools, so they sit 4 apart.
    const bothTools = [first, second].every(element => element.matches('.crucible-studio-timeline-quiet, .crucible-studio-timeline-editors'));
    expect(`header: ${name(first)} to ${name(second)}`, gap, bothTools ? inside : between);
  }
  for (const group of headerChildren.filter(child => child.children.length > 1)) {
    const wanted = group.classList.contains('crucible-studio-timeline-readout') ? inset : inside;
    for (const [first, second] of pairs(group)) {
      if (sameLine(first, second)) expect(`${name(group)}: ${name(first)} to ${name(second)}`, rect(second).left - rect(first).right, wanted);
    }
  }

  const drawer = dock.querySelector('.crucible-studio-motion-drawer');
  if (options.drawerOpen && (!drawer || drawer.hidden)) problems.push('the Motion drawer did not open, so its spacing was not measured');
  if (options.drawerOpen && drawer && !drawer.hidden) {
    const dockBox = rect(dock);
    const drawerBox = rect(drawer);
    expect('drawer left edge from the dock', drawerBox.left - dockBox.left - 1, inset);
    expect('drawer right edge from the dock', dockBox.right - 1 - drawerBox.right, inset);
    const cards = [...drawer.querySelectorAll('.crucible-studio-motion-section')].filter(shown);
    const boxes = cards.map(rect);
    expect('first card from the drawer top', boxes[0].top - drawerBox.top, inset);
    if (drawer.scrollHeight <= drawer.clientHeight) expect('cards end above the drawer bottom', drawerBox.bottom - Math.max(...boxes.map(box => box.bottom)), inset);
    boxes.forEach((box, index) => {
      if (Math.abs(box.top - boxes[0].top) > 0.5 || Math.abs(box.height - boxes[0].height) > 0.5) problems.push(`card ${index} is ragged: top ${box.top} height ${box.height}, first card top ${boxes[0].top} height ${boxes[0].height}`);
    });
    for (const [first, second] of pairs(drawer)) {
      if (sameLine(first, second)) expect(`cards ${name(first)} to ${name(second)}`, rect(second).left - rect(first).right, inset);
      else expect('card rows', rect(second).top - rect(first).bottom, inset);
    }
    for (const card of cards) {
      for (const [first, second] of pairs(card)) expect(`card ${card.firstElementChild?.textContent.trim()}: ${name(first)} to ${name(second)}`, rect(second).top - rect(first).bottom, inset);
      const add = card.querySelector('.crucible-studio-motion-add');
      for (const [first, second] of add ? pairs(add) : []) {
        if (sameLine(first, second)) expect(`add row: ${name(first)} to ${name(second)}`, rect(second).left - rect(first).right, inside);
        else expect(`add row: ${name(first)} to ${name(second)}`, rect(second).top - rect(first).bottom, inside);
      }
    }
    const viewportBox = rect(document.querySelector('.crucible-studio-viewport'));
    if (viewportBox.height < options.viewportFloor - 0.5) problems.push(`the viewport is ${viewportBox.height} px tall with the drawer open, at least ${options.viewportFloor} px`);
  }
  return problems;
}

/** Opens the Animate workspace on a scene with keyed parts and returns what is off the scale, plus the page for stills. */
export async function probeAnimateSpacing(page, { drawerOpen }) {
  await page.evaluate(recipe => window.__studioPage.loadRecipe(recipe), createAgentMotionFixture());
  await page.evaluate(target => document.querySelector(target).click(), '.crucible-studio-workspaces button[data-workspace="animation"]');
  await page.evaluate(() => window.__studioPage.controller.selectNode('shoulder'));
  if (drawerOpen) await page.evaluate(target => document.querySelector(target).click(), '.crucible-studio-timeline-header button[aria-label="Motion & Constraints"]');
  // The dock sizes itself over a few frames, so wait until its height has stopped changing.
  let previousHeight = -1;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await page.waitForTimeout(100);
    const height = await page.evaluate(() => document.querySelector('.crucible-studio-timeline-dock').getBoundingClientRect().height);
    if (height === previousHeight) break;
    previousHeight = height;
  }
  return page.evaluate(`(${collectAnimateSpacingProblems.toString()})(${JSON.stringify({ drawerOpen, viewportFloor: VIEWPORT_FLOOR })})`);
}
