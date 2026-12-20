// Keep the physical extent and emission volume fixed across sampling densities.
export const ultra = new URLSearchParams(location.search).get('quality') === 'ultra';
export const sampling = ultra
  ? { size: [88, 56, 144], cellSize: 0.009, markers: 16, frequency: 96, iterations: 20 }
  : { size: [66, 42, 108], cellSize: 0.012, markers: 8, frequency: 48, iterations: 8 };
