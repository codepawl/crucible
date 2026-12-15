import { setRetopoAccelerator } from '../../src/mesh-retopo.js';
import { setDecimateAccelerator } from '../../src/mesh-decimate.js';
import { setSimplifyAccelerator } from '../../src/geometry-simplify.js';
import { setSegmentAccelerator } from '../../src/agent-mesh-parts.js';
import { setMeshPackOptAccelerator } from '../../src/export-meshopt.js';
import { setMeshMapBakeAccelerator } from '../../src/mesh-map-bake.js';
import { setDefaultAcceleratorSetters } from './src/accelerators.mjs';

setDefaultAcceleratorSetters({
  setRetopoAccelerator,
  setDecimateAccelerator,
  setSimplifyAccelerator,
  setSegmentAccelerator,
  setMeshPackOptAccelerator,
  setMeshMapBakeAccelerator,
});

export {
  createMeshWasmKernel,
  createMeshWasmKernelSync,
  loadMeshWasmKernel,
  loadMeshWasmKernelSync,
  defaultMeshWasmPath,
  isSimdSupported,
  detectMeshWasmCapabilities,
  createMeshWasmPool,
  installMeshWasmAccelerators,
  uninstallMeshWasmAccelerators,
  createRetopoAccelerator,
  createDecimateAccelerator,
  createSimplifyAccelerator,
  createSegmentAccelerator,
  createPackOptAccelerator,
  createMapBakeAccelerator,
  createKernelOffloadPageKernels,
} from './src/index.mjs';
