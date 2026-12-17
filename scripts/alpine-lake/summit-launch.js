import { sphere, box } from '../../src/geometry.js';
const { sin, cos } = Math;
export function buildLaunch({ uploadMesh, appendShape, pipe, quad, random }) {
  // Mahogany runabout. A curved transom, rising sheer and a flared bow.
  const mahogany = [-3, 0, 0],
    chrome = [-4, 0, 0],
    glass = [-5, 0, 0],
    deck = [-6, 0, 0];
  const hide = [0.736, 0.658, 0.513],
    petrol = [0.032, 0.173, 0.181],
    rubber = [0.036, 0.048, 0.056];
  const ball = sphere(40, 26),
    cushion = box(0.17, 7);
  const oval = (center, w, h, depth, color, angle = 0) => appendShape(ball, ...center, w, h, depth, color, angle);
  const seat = (center, w, h, depth, color, angle = 0) => appendShape(cushion, ...center, w, h, depth, color, angle);
  function surface(rows, cols, pointAt, color) {
    let prev;
    for (let j = 0; j <= rows; j++) {
      const row = [];
      for (let i = 0; i <= cols; i++) {
        row.push(pointAt(j / rows, i / cols));
        if (i && j) quad(prev[i - 1], prev[i], row[i], row[i - 1], color);
      }
      prev = row;
    }
  }
  function rim(t, u, v = 1) {
    const w = (0.888 + 0.175 * sin(t * 3.65)) * (1 - t ** 3.65) ** 0.76;
    return [
      w * u * (0.79 + 0.21 * sin(v * 1.77)),
      -0.29 + 0.83 * v + 0.235 * t ** 3 + 0.045 * (1 - u * u) * v,
      2.44 - 5.25 * t - 0.13 * u * u * (1 - t) ** 4 + 0.33 * (1 - v) * t ** 3,
    ];
  }
  for (let side of [-1, 1]) {
    surface(144, 22, (t, v) => rim(t, side, v), mahogany);
    surface(144, 3, (t, v) => rim(t, side * (0.84 + 0.16 * v)), deck);
    for (const [v, r, color] of [
      [0.42, 0.011, hide],
      [0.94, 0.018, chrome],
      [1, 0.014, chrome],
    ]) {
      for (let i = 0; i < 106; i++) pipe(rim(i / 106, side, v), rim((i + 1) / 106, side, v), r, color, r, 7);
    }
  }
  surface(50, 22, (u, v) => rim(0, 2 * u - 1, v), mahogany);
  for (const [start, length] of [
    [0, 0.23],
    [0.653, 0.347],
  ])
    surface(64, 48, (t, u) => rim(start + length * t, 1.68 * u - 0.84), deck);
  for (let i = 0; i < 50; i++) pipe(rim(0, i / 25 - 1, 0.94), rim(0, (i + 1) / 25 - 1, 0.94), 0.02, chrome);
  for (const side of [-1, 1]) {
    seat([side * 0.817, 0.399, 0.119], 0.08, 0.296, 2.106, mahogany);
    pipe([side * 0.843, 0.56, 1.19], [side * 0.775, 0.59, -0.93], 0.017, chrome);
    const x = side * 0.605;
    for (let z of [1.79, 2.07]) pipe([x, 0.56, z], [x, 0.617, z], 0.025, chrome);
    pipe([x, 0.62, 1.73], [x, 0.62, 2.135], 0.025, chrome);
    for (let i = 0; i < 6; i++) seat([side * 0.54, 0.577, 1.38 + 0.044 * i], 0.19, 0.026, 0.023, chrome);
    for (let [r, color, z] of [
      [0.088, chrome, 2.41],
      [0.064, rubber, 2.436],
    ])
      pipe([x, 0.178, 2.35], [x, 0.178, z], r, color, r, 30);
    oval([side * 0.755, 0.389, 2.352], 0.077, 0.033, 0.025, chrome);
    oval([side * 0.755, 0.389, 2.374], 0.053, 0.021, 0.014, [0.72, 0.024, 0.011]);
  }
  for (let i = 0; i < 5; i++) seat([0, 0.305 + i * 0.021, 2.45], 0.38 - i * 0.058, 0.014, 0.025, chrome);
  seat([0, 0.16, 0.1], 1.63, 0.17, 2.29, mahogany);
  for (let i = -6; i <= 6; i++) seat([i * 0.118, 0.26, 0.18], 0.115, 0.033, 2.1, deck);
  for (let side of [-1, 1]) {
    seat([side * 0.801, 0.544, 0.622], 0.096, 0.061, 0.45, petrol);
    seat([side * 0.793, 0.578, 0.62], 0.06, 0.016, 0.27, chrome);
  }
  for (let z of [1.15, 0.082]) {
    for (let i = 0; i < 16; i++) {
      const x = (i - 7.5) * 0.099;
      seat([x, 0.565, z + 0.025 * x * x], 0.104, 0.408 - 0.043 * x * x, 0.151, hide);
      seat([x, 0.354, z - 0.278], 0.102, 0.11, 0.51, petrol);
    }
    seat([0, 0.62, z + 0.064], 1.61, 0.145, 0.049, petrol);
    seat([0, 0.773, z + 0.025], 1.596, 0.048, 0.154, hide);
    for (let x of [-0.61, 0.61]) oval([x, 0.62, z + 0.095], 0.021, 0.021, 0.012, chrome);
  }
  function screen(u, v) {
    const x = 2 * u - 1;
    return [0.842 * x, 0.615 + (0.376 - 0.149 * x * x) * v, -1.015 + 0.357 * x * x + 0.192 * v];
  }

  for (let j = 0; j <= 1; j++)
    for (let i = 0; i < 48; i++) pipe(screen(i / 48, j), screen((i + 1) / 48, j), 0.014, chrome);
  for (let x of [0, 0.5, 1]) pipe(screen(x, 0), screen(x, 1), 0.018, chrome);
  seat([0, 0.565, -0.847], 1.495, 0.225, 0.24, mahogany);
  for (let x of [-0.49, -0.25, 0.29, 0.49]) {
    oval([x, 0.6, -0.72], 0.078, 0.078, 0.026, chrome);
    oval([x, 0.6, -0.7], 0.064, 0.064, 0.018, rubber);
  }
  const wheel = (a) => [0.375 + 0.169 * cos(a), 0.72 + 0.158 * sin(a), -0.562 + 0.061 * sin(a)];
  for (let i = 0; i < 48; i++) pipe(wheel(i * 0.1309), wheel((i + 1) * 0.1309), 0.015, hide);
  for (let i = 0; i < 3; i++) pipe([0.375, 0.72, -0.562], wheel(i * 2.094), 0.011, chrome);
  oval([0, 0.835, -2.558], 0.051, 0.042, 0.105, chrome);
  for (let side of [-1, 1]) {
    const x = 0.725 * side;
    pipe([x, 0.577, 1.37], [x, 0.614, 1.37], 0.021, chrome);
    pipe([x, 0.56, 2.14], [x, 0.614, 2.14], 0.021, chrome);
    pipe([x, 0.614, 1.37], [x, 0.614, 2.14], 0.015, chrome);
  }
  for (const z of [1.15, 0.082]) {
    for (let i = 0; i < 60; i++) {
      const x = (i / 60 - 0.5) * 1.5;
      pipe([x, 0.778, z + 0.097], [x + 0.015, 0.778, z + 0.097], 0.0029, [0.41, 0.245, 0.122], 0.0029, 5);
    }
    seat([0, 0.62, z + 0.092], 0.168, 0.067, 0.012, chrome);
    seat([0, 0.62, z + 0.1], 0.141, 0.041, 0.012, mahogany);
  }
  for (let x of [-0.49, -0.25, 0.29, 0.49]) {
    for (let i = 0; i < 11; i++) {
      const a = i * 0.427 - 0.48;
      pipe(
        [x + 0.045 * cos(a), 0.6 + 0.045 * sin(a), -0.683],
        [x + 0.056 * cos(a), 0.6 + 0.056 * sin(a), -0.682],
        0.002,
        hide,
        0.002,
        5,
      );
    }
    pipe([x, 0.6, -0.681], [x - 0.017, 0.645, -0.681], 0.003, [0.96, 0.17, 0.058], 0.0015);
  }
  const boat = uploadMesh();

  // Separate draws let the seated driver lean and look around while the hull rolls.
  const skin = [-7, 0, 0],
    hair = [0.116, 0.067, 0.041],
    fabric = [-8, 0, 0],
    vest = [-9, 0, 0];
  const cx = 0.375;
  for (let side of [-1, 1]) {
    pipe([cx + side * 0.102, 0.436, -0.16], [cx + side * 0.136, 0.438, -0.626], 0.107, fabric, 0.078, 26);
  }
  function loft(rings, color) {
    for (let i = 0; i < rings.length - 1; i++) {
      const a = rings[i],
        b = rings[i + 1];
      surface(
        4,
        56,
        (u, v) => {
          const [y, w, depth, z] = a.map((n, k) => n + (b[k] - n) * u);
          return [cx + w * sin(v * 6.283185), y, z + depth * cos(v * 6.283185)];
        },
        color,
      );
    }
  }
  loft(
    [
      [0.395, 0.129, 0.12, -0.15],
      [0.49, 0.185, 0.14, -0.14],
      [0.64, 0.18, 0.145, -0.144],
      [0.88, 0.228, 0.136, -0.17],
      [0.96, 0.195, 0.123, -0.18],
      [1.014, 0.085, 0.082, -0.184],
    ],
    fabric,
  );
  for (const [y, w] of [
    [0.594, 0.194],
    [0.715, 0.206],
    [0.832, 0.225],
  ]) {
    loft(
      [
        [y - 0.063, w * 0.92, 0.151, -0.147],
        [y - 0.047, w, 0.165, -0.147],
        [y + 0.04, w + 0.012, 0.163, -0.155],
        [y + 0.06, w, 0.151, -0.16],
      ],
      vest,
    );
  }
  for (let side of [-1, 1]) {
    const x = cx + side * 0.135;
    seat([x, 0.906, -0.15], 0.088, 0.154, 0.249, vest, -side * 0.21);
    pipe([x, 0.6, 0.013], [x, 0.925, -0.026], 0.016, rubber);
    for (let stitch = 0; stitch < 11; stitch++) {
      const y = 0.62 + stitch * 0.025;
      const depth = 0.013 - (y - 0.6) * 0.12 + 0.013;
      pipe([x + 0.01, y, depth], [x + 0.01, y + 0.012, depth - 0.0014], 0.0011, hide, 0.0011, 5);
    }
    seat([x, 0.824, 0.013], 0.06, 0.053, 0.028, hide);
    const shoulder = [cx + side * 0.219, 0.877, -0.174],
      elbow = [cx + side * 0.276, 0.674, -0.289],
      hand = wheel(side > 0 ? 0.48 : 2.66);
    oval(shoulder, 0.085, 0.083, 0.113, fabric);
    // Sleeve folds compress toward the bent elbow.
    surface(
      38,
      32,
      (u, v) => {
        const angle = v * Math.PI * 2;
        const gather = Math.sin(36 * u + 1.7 * sin(angle * 2)) + 0.54 * sin(71 * u + angle);
        const radius = 0.085 - 0.025 * u + 0.006 * gather * u;
        return [
          shoulder[0] + u * (elbow[0] - shoulder[0]) + radius * cos(angle),
          shoulder[1] + u * (elbow[1] - shoulder[1]) - 0.49 * radius * sin(angle),
          shoulder[2] + u * (elbow[2] - shoulder[2]) + 0.87 * radius * sin(angle),
        ];
      },
      fabric,
    );
    oval(elbow, 0.064, 0.07, 0.068, fabric);
    pipe(elbow, hand, 0.068, fabric, 0.039, 32);
    for (let k = 0; k < 4; k++) {
      const t = 0.18 + 0.17 * k;
      const at = (amount) => elbow.map((v, i) => v * (1 - amount) + hand[i] * amount);
      pipe(at(t), at(t + 0.046), 0.074 - 0.035 * t, [0.12, 0.23, 0.308], 0.07 - 0.036 * t);
    }
    oval(hand, 0.047, 0.057, 0.057, skin);
    for (let i = 0; i < 4; i++)
      oval([hand[0] + side * (i - 1.5) * 0.014, hand[1] + 0.018, hand[2] - 0.029], 0.012, 0.024, 0.038, skin);
  }
  seat([cx, 0.77, 0.022], 0.426, 0.046, 0.03, rubber);
  seat([cx, 0.774, 0.041], 0.067, 0.042, 0.019, chrome);
  seat([cx, 0.861, 0.009], 0.126, 0.026, 0.013, hide);
  pipe([cx, 0.93, -0.183], [cx, 1.104, -0.205], 0.068, skin);
  loft(
    [
      [0.925, 0.131, 0.108, -0.15],
      [0.981, 0.12, 0.109, -0.156],
      [1.025, 0.093, 0.086, -0.157],
    ],
    fabric,
  );
  const body = uploadMesh();
  loft(
    [
      [1.015, 0.052, 0.054, -0.246],
      [1.041, 0.075, 0.085, -0.225],
      [1.062, 0.083, 0.098, -0.22],
      [1.087, 0.089, 0.106, -0.217],
      [1.109, 0.092, 0.112, -0.215],
      [1.174, 0.097, 0.109, -0.21],
      [1.219, 0.071, 0.082, -0.205],
      [1.243, 0.01, 0.01, -0.2],
    ],
    skin,
  );
  // The bridge tapers into the brow. The lower rings overlap the upper lip.
  loft(
    [
      [1.087, 0.006, 0.01, -0.315],
      [1.094, 0.015, 0.024, -0.319],
      [1.103, 0.014, 0.027, -0.319],
      [1.115, 0.012, 0.021, -0.318],
      [1.147, 0.008, 0.012, -0.316],
      [1.158, 0.006, 0.009, -0.311],
    ],
    skin,
  );
  for (const side of [-1, 1]) {
    oval([cx + side * 0.012, 1.099, -0.325], 0.009, 0.007, 0.011, skin);
    oval([cx + side * 0.011, 1.095, -0.331], 0.004, 0.0025, 0.004, [0.235, 0.097, 0.06]);
  }
  oval([cx, 1.052, -0.298], 0.039, 0.022, 0.018, skin);
  oval([cx, 1.072, -0.317], 0.026, 0.003, 0.005, [0.41, 0.157, 0.102]);
  oval([cx, 1.068, -0.316], 0.022, 0.003, 0.005, [0.574, 0.266, 0.18]);
  pipe([cx - 0.024, 1.147, -0.326], [cx + 0.024, 1.147, -0.326], 0.003, rubber);
  oval([cx, 1.168, -0.18], 0.102, 0.106, 0.109, hair);
  for (let i = 0; i < 42; i++) {
    const a = (i / 41 - 0.5) * 3.36;
    oval(
      [cx + 0.091 * sin(a), 1.112 + random() * 0.024, -0.191 + 0.096 * cos(a)],
      0.016,
      0.052 + random() * 0.017,
      0.02,
      hair,
      a * 0.19,
    );
  }
  for (let side of [-1, 1]) {
    oval([cx + side * 0.098, 1.108, -0.207], 0.018, 0.035, 0.022, skin);
    oval([cx + side * 0.112, 1.109, -0.21], 0.004, 0.017, 0.009, [0.531, 0.255, 0.148]);
    oval([cx + side * 0.047, 1.144, -0.314], 0.048, 0.032, 0.014, rubber);
    pipe([cx + side * 0.075, 1.15, -0.313], [cx + side * 0.102, 1.137, -0.198], 0.005, rubber);
  }
  for (let i = 0; i < 250; i++) {
    const angle = (random() - 0.5) * 3.45;
    const length = 0.054 + 0.087 * random();
    const strand = [0.095 + 0.135 * random(), 0.05 + 0.073 * random(), 0.021 + 0.044 * random()];
    const point = (t) => {
      const a = angle + 0.051 * sin(t * 4 + angle * 3) + t * 0.13;
      return [
        cx + (0.096 + 0.014 * t) * sin(a),
        1.184 - length * t,
        -0.196 + (0.119 - 0.022 * t * t) * cos(a) + 0.009 * sin(3.14 * t),
      ];
    };
    for (let j = 0; j < 5; j++)
      pipe(point(j / 5), point((j + 1) / 5), 0.0048 - j * 0.00077, strand, 0.0041 - j * 0.00077, 5);
  }
  const cap = [-10, 0, 0];
  oval([cx, 1.207, -0.21], 0.115, 0.085, 0.134, cap);
  oval([cx, 1.18, -0.326], 0.113, 0.009, 0.108, cap);
  oval([cx, 1.294, -0.21], 0.011, 0.009, 0.011, hide);
  for (let i = 0; i < 6; i++) {
    const a = i * 1.0472;
    const at = (t) => [cx + 0.115 * cos(t) * sin(a), 1.207 + 0.086 * sin(t), -0.21 + 0.134 * cos(t) * cos(a)];
    for (let j = 0; j < 16; j++) pipe(at(j * 0.098), at((j + 1) * 0.098), 0.0017, [0.52, 0.076, 0.02], 0.0017, 6);
  }
  seat([cx, 1.194, -0.077], 0.072, 0.017, 0.009, rubber);
  const head = uploadMesh();
  surface(56, 7, screen, glass);
  const windshield = uploadMesh();

  return { boat, body, head, windshield };
}
