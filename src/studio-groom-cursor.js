// The ring that shows where the groom brush lands and how far it reaches (#3881): a circle over the viewport, sized to the brush
// radius at the point under the pointer, in the same trace colour as the sculpt cursor.

const MIN_RING_PIXELS = 6;
const MAX_RING_PIXELS = 300;

function rightOfCamera(camera) {
  if (!camera?.eye || !camera?.target) return [1, 0, 0];
  const forward = camera.target.map((value, axis) => value - camera.eye[axis]);
  const up = camera.up ?? [0, 1, 0];
  const right = [forward[1] * up[2] - forward[2] * up[1], forward[2] * up[0] - forward[0] * up[2], forward[0] * up[1] - forward[1] * up[0]];
  const length = Math.hypot(...right) || 1;
  return right.map(value => value / length);
}

/** The ring's screen radius in pixels for a brush of `radius` world units at `worldPoint`. */
export function ringPixelRadius(controller, worldPoint, radius) {
  const project = controller.worldPointProjector?.();
  if (!project) return null;
  const right = rightOfCamera(controller.viewCamera);
  const center = project(worldPoint);
  const edge = project(worldPoint.map((value, axis) => value + right[axis] * radius));
  if (!center.visible || !edge.visible) return null;
  return Math.min(MAX_RING_PIXELS, Math.max(MIN_RING_PIXELS, Math.hypot(edge.x - center.x, edge.y - center.y)));
}

/** A ring element inside `viewport`; `show` places it at viewport pixels, `hide` removes it from view, `dispose` takes it out. */
export function createGroomCursor(viewport) {
  const ring = viewport.ownerDocument.createElement('div');
  ring.className = 'crucible-studio-groom-cursor';
  // Inline, because this module loads after the page's stylesheet is built, so a registered style would never reach the page.
  ring.style.cssText = 'position: absolute; box-sizing: border-box; border: 1.5px solid var(--studio-trace); border-radius: 50%; pointer-events: none; z-index: 3;';
  ring.hidden = true;
  ring.setAttribute('aria-hidden', 'true');
  viewport.append(ring);
  return {
    show(pixelX, pixelY, pixelRadius) {
      ring.style.left = `${(pixelX - pixelRadius).toFixed(1)}px`;
      ring.style.top = `${(pixelY - pixelRadius).toFixed(1)}px`;
      ring.style.width = `${(pixelRadius * 2).toFixed(1)}px`;
      ring.style.height = `${(pixelRadius * 2).toFixed(1)}px`;
      ring.hidden = false;
    },
    hide() {
      ring.hidden = true;
    },
    dispose() {
      ring.remove();
    },
  };
}
