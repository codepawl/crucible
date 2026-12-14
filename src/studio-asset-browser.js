// The Assets tab (#3895): one list of what a scene can place, a search over it, and a drag from a row into the viewport.
// The list, the search and the operations are in studio-asset-items.js; this file is the panel and the drop preview.
import {
  ASSET_ORIGIN, ASSET_PAGE_SIZE, buildAssetOperations, dropPointFromRay, emptySearchText, gatherAssetItems, groupAssetItems,
  pageAssetItems, searchAssetItems,
} from './studio-asset-items.js';


const DROP_MIME = 'text/plain';

function viewportOf(panelElement) {
  return panelElement.closest?.('.crucible-studio')?.querySelector?.('.crucible-studio-viewport') ?? null;
}

/** Builds the Assets panel: { element, sync, dispose, items, search, add }. */
export function createAssetBrowserPanel(context) {
  const { documentReference, controller, builders, announce, announceError } = context;
  const { createElement, createIcon } = builders;
  const pageSize = context.assetPageSize ?? ASSET_PAGE_SIZE;
  const searchInput = createElement(documentReference, 'input', {
    className: 'crucible-studio-assets-search',
    type: 'search',
    attributes: { 'aria-label': 'Search what you can place', placeholder: 'Search shapes, generators and parts' },
  });
  const countLine = createElement(documentReference, 'p', { className: 'crucible-studio-assets-count', attributes: { 'aria-live': 'polite' } });
  const list = createElement(documentReference, 'div', { className: 'crucible-studio-assets-list', attributes: { role: 'listbox', 'aria-label': 'Things you can place' } });
  const topRow = createElement(documentReference, 'div', { className: 'crucible-studio-assets-top' }, searchInput, countLine);
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-assets' }, topRow, list);
  let allItems = [];
  let matches = [];
  let pageCount = 1;
  let activeIndex = 0;
  let draggedItem = null;
  let preview = null;
  let wiredViewport = null;
  let wiredRoot = null;
  let dragListeners = null;
  let disposed = false;

  const rowButtons = () => [...list.querySelectorAll('.crucible-studio-assets-row')];

  // The scene list marks the selection itself; this only brings the new row into view.
  function revealInSceneList(nodeId) {
    const root = element.closest?.('.crucible-studio');
    const row = Array.from(root?.querySelectorAll?.('.crucible-studio-tree-row') ?? []).find(entry => entry.dataset.selected === 'true');
    if (row) row.scrollIntoView?.({ block: 'nearest' });
  }

  function placeItem(item, point = ASSET_ORIGIN) {
    try {
      const { label, selectNodeId, operations } = buildAssetOperations(item, controller.exportRecipe(), point);
      controller.applyImportOperations(operations, { selectNodeId });
      announce?.(`Added ${label}`, undefined, 'success');
      if (selectNodeId) (documentReference.defaultView ?? globalThis).setTimeout?.(() => revealInSceneList(selectNodeId), 120);
      return selectNodeId;
    } catch (error) {
      announceError?.(error.message);
      return null;
    }
  }

  function renderRow(item, index) {
    const add = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-assets-add', textContent: 'Add', attributes: { 'aria-label': `Add ${item.name}`, tabindex: '-1' }, dataset: { assetAdd: item.id } });
    add.addEventListener('click', event => {
      event.stopPropagation();
      placeItem(item);
    });
    const tags = createElement(documentReference, 'span', { className: 'crucible-studio-assets-tags', textContent: item.tags.join(' ') });
    const name = createElement(documentReference, 'span', { className: 'crucible-studio-assets-name' }, createElement(documentReference, 'span', { className: 'crucible-studio-assets-title', textContent: item.name }), tags);
    const row = createElement(documentReference, 'div', {
      className: 'crucible-studio-assets-row',
      draggable: true,
      tabIndex: index === activeIndex ? 0 : -1,
      dataset: { assetId: item.id, active: String(index === activeIndex) },
      attributes: { role: 'option', 'aria-selected': String(index === activeIndex) },
    }, createIcon(documentReference, item.icon), name, add);
    row.addEventListener('click', () => {
      activeIndex = index;
      renderList();
    });
    row.addEventListener('dragstart', event => {
      draggedItem = item;
      event.dataTransfer?.setData?.(DROP_MIME, item.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
    });
    row.addEventListener('dragend', () => endDrag());
    return row;
  }

  function renderList() {
    const listHadFocus = list.contains(documentReference.activeElement);
    const { shown, hidden } = pageAssetItems(matches, pageCount, pageSize);
    const children = [];
    if (matches.length === 0) {
      children.push(createElement(documentReference, 'p', { className: 'crucible-studio-assets-empty', dataset: { assetsEmpty: 'true' }, textContent: emptySearchText(searchInput.value) }));
    }
    let index = 0;
    for (const { source, categories } of groupAssetItems(shown)) {
      for (const { category, items } of categories) {
        children.push(createElement(documentReference, 'p', { className: 'crucible-studio-assets-heading', textContent: `${source}, ${category}` }));
        for (const item of items) {
          children.push(renderRow(item, index));
          index += 1;
        }
      }
    }
    if (hidden > 0) {
      const more = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-assets-add', textContent: `Show ${Math.min(hidden, pageSize)} more of ${hidden} left`, dataset: { assetsMore: 'true' } });
      more.addEventListener('click', () => {
        pageCount += 1;
        renderList();
      });
      children.push(more);
    }
    list.replaceChildren(...children);
    if (listHadFocus) rowButtons()[activeIndex]?.focus?.();
    countLine.textContent = matches.length === allItems.length ? `${allItems.length} items` : `${matches.length} of ${allItems.length} items`;
  }

  function applySearch() {
    matches = searchAssetItems(allItems, searchInput.value);
    pageCount = 1;
    activeIndex = 0;
    renderList();
  }

  function moveActive(step) {
    const rows = rowButtons();
    if (rows.length === 0) return;
    const wanted = Math.max(0, activeIndex + step);
    if (wanted >= rows.length && pageAssetItems(matches, pageCount, pageSize).hidden > 0) pageCount += 1;
    activeIndex = Math.min(pageAssetItems(matches, pageCount, pageSize).shown.length - 1, wanted);
    renderList();
    rowButtons()[activeIndex]?.focus?.();
  }

  function shownItem(index) {
    return pageAssetItems(matches, pageCount, pageSize).shown[index] ?? null;
  }

  function isTypingKey(event) {
    return event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
  }

  element.addEventListener('keydown', event => {
    const fromSearch = event.target === searchInput;
    if (event.target.tagName === 'BUTTON' && (event.key === 'Enter' || event.key === ' ')) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault?.();
      // From the search box the first Down lands on the row that is already active, not one past it.
      moveActive(fromSearch ? 0 : event.key === 'ArrowDown' ? 1 : -1);
    } else if ((event.key === 'Home' || event.key === 'End') && !fromSearch) {
      event.preventDefault?.();
      moveActive(event.key === 'Home' ? -activeIndex : matches.length);
    } else if (event.key === 'Enter') {
      const item = shownItem(activeIndex);
      if (item) {
        event.preventDefault?.();
        placeItem(item);
      }
    } else if (event.key === 'Escape') {
      endDrag();
    } else if (!fromSearch && isTypingKey(event)) {
      // The key is added here, not left to the browser, so the first letter is never lost on the way to the search box.
      event.preventDefault?.();
      searchInput.focus();
      searchInput.value += event.key;
      applySearch();
    }
  });
  searchInput.addEventListener('input', applySearch);

  function endDrag() {
    draggedItem = null;
    preview?.remove?.();
    preview = null;
  }

  function pointerPixels(viewport, event) {
    const rectangle = viewport.getBoundingClientRect();
    const scaleX = rectangle.width > 0 ? controller.viewportWidth / rectangle.width : 1;
    const scaleY = rectangle.height > 0 ? controller.viewportHeight / rectangle.height : 1;
    return { x: (event.clientX - rectangle.left) * scaleX, y: (event.clientY - rectangle.top) * scaleY, local: { x: event.clientX - rectangle.left, y: event.clientY - rectangle.top } };
  }

  function dropPointAt(viewport, event) {
    const pixels = pointerPixels(viewport, event);
    const ray = controller.screenRay(pixels.x, pixels.y);
    const [hit] = controller.surfaceHitsAt([[pixels.x, pixels.y]], { pickable: true });
    return { point: dropPointFromRay(ray, hit), local: pixels.local };
  }

  function showPreview(viewport, drop) {
    if (!drop.point) {
      preview?.remove?.();
      preview = null;
      return;
    }
    preview ??= createElement(documentReference, 'div', { className: 'crucible-studio-assets-drop', textContent: draggedItem.name });
    if (!preview.parentNode) viewport.append(preview);
    preview.style.left = `${drop.local.x}px`;
    preview.style.top = `${drop.local.y}px`;
    preview.dataset.point = drop.point.map(value => value.toFixed(2)).join(' ');
  }

  // The listeners sit on Studio's root in the capture phase, so an asset drag is handled before the viewport's own "drop a
  // scene.json" listeners see it; a file drag has no dragged item and passes through untouched.
  function wireViewport() {
    const viewport = viewportOf(element);
    const root = element.closest?.('.crucible-studio');
    if (!viewport || !root || viewport === wiredViewport) return;
    wiredViewport = viewport;
    wiredRoot = root;
    // The drawer that holds this tab sits inside the viewport element, so a drag released over the list is not a drop on the scene.
    const overDrawer = event => Boolean(event.target?.closest?.('.crucible-studio-editor-drawer'));
    const handles = event => draggedItem && !overDrawer(event) && (event.target === viewport || viewport.contains?.(event.target));
    dragListeners = {
    dragover: event => {
      if (!handles(event)) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      showPreview(viewport, dropPointAt(viewport, event));
    },
    dragenter: event => {
      if (handles(event)) event.stopPropagation?.();
    },
    drop: event => {
      if (!handles(event)) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      const item = draggedItem;
      const { point } = dropPointAt(viewport, event);
      endDrag();
      if (point) placeItem(item, point);
    },
    };
    for (const [type, listener] of Object.entries(dragListeners)) root.addEventListener(type, listener, true);
  }

  function sync() {
    if (disposed) return;
    allItems = gatherAssetItems(controller.exportRecipe());
    matches = searchAssetItems(allItems, searchInput.value);
    activeIndex = Math.min(activeIndex, Math.max(0, matches.length - 1));
    renderList();
    wireViewport();
  }

  sync();
  return {
    element,
    sync,
    dispose: () => {
      disposed = true;
      endDrag();
      for (const [type, listener] of Object.entries(dragListeners ?? {})) wiredRoot.removeEventListener(type, listener, true);
      dragListeners = null;
    },
    listening: () => dragListeners !== null,
    add: (itemId, point) => {
      const item = allItems.find(entry => entry.id === itemId);
      if (!item) throw new RangeError(`No asset ${JSON.stringify(itemId)} in the list. Pass an id from the list, such as "shape:box".`);
      return placeItem(item, point);
    },
  };
}
