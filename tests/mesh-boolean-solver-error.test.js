import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { meshFromGeometry } from '../src/mesh.js';
import { loadMeshBooleans, meshBoolean, setManifoldModuleLoader } from '../src/mesh-boolean.js';
import { transformMesh } from '../src/mesh-recipe.js';

class ManifoldError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ManifoldError';
  }
}

let throwMode = 'none';
let originalDeleteCalled = false;

setManifoldModuleLoader(async () => {
  const realFactory = (await import('manifold-3d')).default;
  return {
    default: async options => {
      const module = await realFactory(options);
      const originalSetup = module.setup.bind(module);
      module.setup = () => {
        originalSetup();
        const RealMesh = module.Mesh;
        const RealManifold = module.Manifold;
        module.Mesh = function CompatFakeMesh(config) {
          const instance = new RealMesh(config);
          if (throwMode === 'inplace-merge') {
            return {
              merge() {
                return true;
              },
              delete() {
                originalDeleteCalled = true;
              },
              __wrapped: instance.merge(),
            };
          }
          return instance;
        };
        module.Manifold = function CompatFakeManifold(input) {
          if (throwMode === 'mesh-error' || (throwMode === 'cutter-error' && input.faceID[0] > 0)) {
            throw new ManifoldError('Not manifold');
          }
          if (throwMode === 'manifold-error') {
            return { status: () => 0, subtract() { throw new ManifoldError('Not manifold'); } };
          }
          if (throwMode === 'unexpected-error') {
            throw new TypeError('Unexpected failure');
          }
          return new RealManifold(input.__wrapped ?? input);
        };
      };
      return module;
    },
  };
});

await loadMeshBooleans();

test('meshBoolean wraps ManifoldError into RangeError, rethrows unexpected errors, and supports in-place merge', () => {
  const base = meshFromGeometry(box(0, 1));
  const shifted = transformMesh(meshFromGeometry(box(0, 1)), { translation: [0.5, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

  for (const label of ['mesh', 'cutter']) {
    throwMode = `${label}-error`;
    assert.throws(
      () => meshBoolean(base, shifted, 'difference'),
      error => error instanceof RangeError && error.message.includes(`rejected the ${label} for difference (Not manifold)`) && error.message.includes('mesh_inspect'),
    );
  }

  throwMode = 'manifold-error';
  assert.throws(
    () => meshBoolean(base, shifted, 'difference'),
    error => error instanceof RangeError && /The difference failed in the solver \(Not manifold\); rescale extremely small or large parts\./.test(error.message),
  );

  throwMode = 'unexpected-error';
  assert.throws(() => meshBoolean(base, shifted, 'difference'), TypeError);

  throwMode = 'inplace-merge';
  originalDeleteCalled = false;
  const result = meshBoolean(base, shifted, 'difference');
  assert.equal(result.mesh.faceCount, 6);
  assert.equal(originalDeleteCalled, true);
});
