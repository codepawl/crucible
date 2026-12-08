import { mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';
import { viewportClipPlanes } from './studio-viewport-aids.js';

export function cameraMatrices(camera, aspect, worldMode, frameFit = null) {
  const view = mat4.lookAt(mat4.create(), camera.eye, camera.target, camera.up ?? [0, 1, 0]);
  const projection = mat4.create();
  applyProjection(
    projection,
    {
      projection: camera.projection ?? 'perspective',
      fov: camera.fov,
      focalLength: camera.focalLength,
      sensorWidth: camera.sensorWidth,
      orthoScale: camera.orthoScale,
      shift: camera.shift,
      frameFit,
      // The same planes the viewport draws with, so what shows can be picked and outlined however far the view is.
      ...viewportClipPlanes({ ...camera, far: camera.far ?? (worldMode ? 600 : 100) }),
    },
    aspect,
    { world: worldMode },
  );
  const viewProjection = mat4.multiply(mat4.create(), projection, view);
  return { view, projection, viewProjection };
}

export function projectPointWithMatrix(viewProjection, point, width, height) {
  const worldX = point[0];
  const worldY = point[1];
  const worldZ = point[2];
  const clipX = viewProjection[0] * worldX + viewProjection[4] * worldY + viewProjection[8] * worldZ + viewProjection[12];
  const clipY = viewProjection[1] * worldX + viewProjection[5] * worldY + viewProjection[9] * worldZ + viewProjection[13];
  const clipZ = viewProjection[2] * worldX + viewProjection[6] * worldY + viewProjection[10] * worldZ + viewProjection[14];
  const clipW = viewProjection[3] * worldX + viewProjection[7] * worldY + viewProjection[11] * worldZ + viewProjection[15];
  if (clipW <= 1e-6) {
    return { x: 0, y: 0, depth: 1, visible: false };
  }
  const normalizedX = clipX / clipW;
  const normalizedY = clipY / clipW;
  const normalizedZ = clipZ / clipW;
  return {
    x: (normalizedX * 0.5 + 0.5) * width,
    y: (0.5 - normalizedY * 0.5) * height,
    depth: normalizedZ,
    visible: normalizedZ >= -1 && normalizedZ <= 1,
  };
}

// Andrew's monotone chain over [x, y] points, returned counter-clockwise without the repeated first point.
export function convexHull(points) {
  const sorted = [...points].sort((first, second) => first[0] - second[0] || first[1] - second[1]);
  if (sorted.length < 3) {
    return sorted;
  }
  const turn = (origin, first, second) => (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (second[0] - origin[0]);
  const buildChain = ordered => {
    const chain = [];
    for (const candidate of ordered) {
      while (chain.length >= 2 && turn(chain[chain.length - 2], chain[chain.length - 1], candidate) <= 0) {
        chain.pop();
      }
      chain.push(candidate);
    }
    chain.pop();
    return chain;
  };
  return [...buildChain(sorted), ...buildChain([...sorted].reverse())];
}
