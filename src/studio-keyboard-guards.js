import { registerStudioStyle } from './studio-registry.js';

// Keys that reach Studio but were not meant as its shortcuts, and the viewport's focus ring that only a Tab should show.

// Vietnamese Telex tools that rewrite what was typed (UniKey, EVKey and the like) swallow the second "a" of "aa" and send a
// Backspace followed at once by "â". That Backspace must not delete the selection, so a delete from Backspace waits this long
// and is dropped when a typed character arrives in the meantime. A person never types a character that fast after Backspace.
export const INPUT_METHOD_WAIT_MILLISECONDS = 40;

const isTypedCharacter = event => typeof event.key === 'string' && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;

/**
 * `isComposing(event)` is true for a key an input method is still composing (`isComposing`, or keyCode 229 where a browser does
 * not report it). `deleteAfterBackspace(runDelete)` runs the delete after INPUT_METHOD_WAIT_MILLISECONDS unless `noteKey(event)`
 * saw a typed character first; call `noteKey` on every keydown. `dispose()` drops a delete still waiting.
 */
export function createInputMethodGuard({ wait = (callback, milliseconds) => setTimeout(callback, milliseconds), cancel = clearTimeout } = {}) {
  let waitingDelete = null;
  const dropWaitingDelete = () => {
    if (waitingDelete !== null) cancel(waitingDelete);
    waitingDelete = null;
  };
  return {
    isComposing: event => Boolean(event.isComposing) || event.keyCode === 229,
    noteKey(event) {
      if (isTypedCharacter(event)) dropWaitingDelete();
    },
    deleteAfterBackspace(runDelete) {
      dropWaitingDelete();
      waitingDelete = wait(() => {
        waitingDelete = null;
        runDelete();
      }, INPUT_METHOD_WAIT_MILLISECONDS);
    },
    dispose: dropWaitingDelete,
  };
}

/**
 * Marks how the viewport canvas got focus in `data-focus-from`: 'pointer' after a click, 'keyboard' otherwise. A shortcut
 * pressed over a clicked viewport would otherwise light the focus ring around the whole picture and leave it there.
 * `readInput()` returns the last kind of input ('keyboard' or 'pointer'). Returns the function that stops watching.
 */
export function watchCanvasFocusSource(canvas, readInput) {
  const markPointer = () => {
    canvas.dataset.focusFrom = 'pointer';
  };
  const markFromLastInput = () => {
    // Focus given before any input (a script, a screen reader) shows the ring, as :focus-visible does.
    canvas.dataset.focusFrom = readInput() === 'pointer' ? 'pointer' : 'keyboard';
  };
  canvas.dataset.focusFrom = 'pointer';
  canvas.addEventListener('pointerdown', markPointer);
  canvas.addEventListener('focus', markFromLastInput);
  return () => {
    canvas.removeEventListener('pointerdown', markPointer);
    canvas.removeEventListener('focus', markFromLastInput);
  };
}

registerStudioStyle(`
.crucible-studio .crucible-studio-canvas[data-focus-from="pointer"]:focus-visible { outline: none; }
`);
