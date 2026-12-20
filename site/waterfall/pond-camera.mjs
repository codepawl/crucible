import { mat4, vec3 } from 'gl-matrix';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
function ease(value) {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
}

// The film starts above the ledges, then follows the stream to the frog.
export function composition(view, seconds, aspect) {
  if (view === 'falls') {
    const pan = ease(seconds / 7.9);
    const aim = [-0.167 + 0.017 * pan, 0.344 - 0.006 * pan, -10.455];
    const eye = [
      aim[0] - 0.179 + 0.182 * pan,
      aim[1] + 0.114 - 0.054 * pan,
      aim[2] + 0.438 - 0.054 * Math.sin(pan * Math.PI),
    ];
    return { eye, aim, fov: 28 };
  }
  const time = view === 'pond' ? 1.2 : view === 'frog' ? 7 : seconds;
  const progress = ease((time - 0.45) / 2.55);
  const approach = ease((time - 3) / 3.9);
  const eye = [
    -0.51 + 0.19 * progress + 0.07 * approach,
    0.54 - 0.157 * progress - 0.092 * approach,
    -9.29 - 0.32 * progress - 0.255 * approach,
  ];
  const aim = [-0.048 - 0.016 * progress - 0.037 * approach, 0.224 - 0.06 * progress - 0.055 * approach, -10.39 + 0.112 * approach];
  const crop = clamp(0.86 / aspect, 0.64, 1);
  const fov = (33 - 2 * progress - 2 * approach) * (crop + (1 - crop) * approach * 0.55);
  return { eye, aim, fov };
}

export function pondCamera(canvas, view, orbit, change) {
  let manual;
  let current;
  const pointers = new Map();
  canvas.style.touchAction = 'none';
  canvas.style.cursor = 'grab';

  function pose() {
    const { aim, radius, heading, pitch, fov } = manual;
    const distance = radius * Math.cos(pitch);
    const eye = [
      aim[0] + distance * Math.sin(heading),
      aim[1] + radius * Math.sin(pitch),
      aim[2] + distance * Math.cos(heading),
    ];
    return { aim, eye, fov };
  }

  function adjust(dx, dy, pan, zoom = 1) {
    if (!current) return;
    if (!manual) {
      const delta = vec3.subtract([], current.eye, current.aim);
      const radius = vec3.length(delta);
      manual = {
        aim: [...current.aim], fov: current.fov, radius,
        heading: Math.atan2(delta[0], delta[2]),
        pitch: Math.asin(delta[1] / radius),
      };
    }
    const scale = 1 / Math.max(canvas.clientHeight, 1);
    const { heading, pitch, radius, aim, fov } = manual;
    if (pan) {
      const units = 2 * radius * Math.tan(fov * Math.PI / 360) * scale;
      aim[0] = clamp(aim[0] - units * (dx * Math.cos(heading) + dy * Math.sin(heading) * Math.sin(pitch)), -0.29, 0.1);
      aim[1] = clamp(aim[1] + units * dy * Math.cos(pitch), 0.1, 0.44);
      aim[2] = clamp(aim[2] + units * (dx * Math.sin(heading) - dy * Math.cos(heading) * Math.sin(pitch)), -10.63, -10.1);
    } else {
      manual.heading = clamp(heading - 2 * dx * scale, -1.3, 1.15);
      manual.pitch = clamp(pitch + 1.6 * dy * scale, 0.05, 1.33);
    }
    manual.radius = clamp(radius * zoom, 0.13, 1.55);
    change();
  }

  function reset() {
    manual = null;
    orbit = 0;
    change();
  }
  canvas.oncontextmenu = event => event.preventDefault();
  canvas.onpointerdown = event => {
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    canvas.style.cursor = 'grabbing';
  };
  canvas.onlostpointercapture = event => {
    pointers.delete(event.pointerId);
    if (!pointers.size) canvas.style.cursor = 'grab';
  };
  canvas.onpointermove = event => {
    const last = pointers.get(event.pointerId);
    if (!last) return;
    const next = [event.clientX, event.clientY];
    const dx = next[0] - last[0];
    const dy = next[1] - last[1];
    if (!dx && !dy) return;
    pointers.set(event.pointerId, next);
    if (pointers.size === 2) {
      const other = [...pointers.values()].find(point => point !== next);
      const distance = point => Math.max(1, Math.hypot(point[0] - other[0], point[1] - other[1]));
      adjust(dx / 2, dy / 2, true, distance(last) / distance(next));
    } else adjust(dx, dy, event.shiftKey || Boolean(event.buttons & 6));
  };
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    adjust(0, 0, false, Math.exp(clamp(event.deltaY * (event.deltaMode ? 0.04 : 0.0013), -0.5, 0.5)));
  }, { passive: false });
  canvas.ondblclick = reset;
  canvas.onkeydown = event => {
    const move = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[event.key];
    if (move) adjust(...move, event.shiftKey);
    else if (event.key === '+' || event.key === '=') adjust(0, 0, false, 0.9);
    else if (event.key === '-') adjust(0, 0, false, 1.1);
    else if (event.key === 'Home') reset();
    else return;
    event.preventDefault();
  };
  return {
    reset,
    select(next) {
      view = next;
      reset();
    },
    project(time, aspect) {
      current = manual ? pose() : composition(view, time, aspect);
      const { eye, aim, fov } = current;
      if (!manual && orbit) {
        const x = eye[0] - aim[0];
        const z = eye[2] - aim[2];
        eye[0] = aim[0] + x * Math.cos(orbit) + z * Math.sin(orbit);
        eye[2] = aim[2] + z * Math.cos(orbit) - x * Math.sin(orbit);
      }
      const projection = mat4.perspectiveZO([], fov * Math.PI / 180, aspect, 0.01, 8);
      const vp = mat4.multiply([], projection, mat4.lookAt([], eye, aim, [0, 1, 0]));
      return { eye, vp };
    },
  };
}
