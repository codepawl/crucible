// Sheen lobe of the WebGPU lit shader: a port of `sheenLayer` in src/shaders.js, so cloth and velvet look the same on both
// backends (#4363). Its per-part scalars sit in one vec4 of the instance record, because batches group by geometry and
// state, not by material, and two parts of one batch can carry different sheens.

/** Float offset of the sheen vec4 in an instance record, after the coat vec4: colour red, green, blue, then roughness. */
export const SHEEN_INSTANCE_OFFSET = 48;

// The defaults of `materialLayerValue` in src/material-layers.js, which this entry leaves out to keep its bundle small.
const NO_SHEEN_COLOR = Object.freeze([0, 0, 0]);

/** The material's sheen colour and roughness, read with the defaults `materialLayerState` uses for WebGL2. */
export function sheenLobeValues(material) {
  const [red, green, blue] = material.sheenColor ?? NO_SHEEN_COLOR;
  return [red, green, blue, material.sheenRoughness ?? 0];
}

/**
 * The Charlie distribution with the Neubelt visibility term (KHR_materials_sheen) for the key light, plus a rim of
 * ambient light. The base is dimmed by the strongest sheen channel, as in WebGL2. It reads `frame`, `PI` and
 * `environmentDiffuse` of the lit shader.
 */
export const SHEEN_WGSL = `
fn sheenLayer(
  baseRadiance: vec3<f32>,
  normal: vec3<f32>,
  viewDirection: vec3<f32>,
  visibility: f32,
  sheenColor: vec3<f32>,
  sheenRoughness: f32,
) -> vec3<f32> {
  let roughness = clamp(sheenRoughness, 0.07, 1.0);
  let inverseAlpha = 1.0 / (roughness * roughness);
  let lightVector = normalize(frame.lightDirectionAndBias.xyz);
  let halfway = normalize(viewDirection + lightVector);
  let normalLight = max(dot(normal, lightVector), 0.0);
  let normalView = max(dot(normal, viewDirection), 0.001);
  let sine = sqrt(max(1.0 - pow(max(dot(normal, halfway), 0.0), 2.0), 0.0));
  let distribution = (2.0 + inverseAlpha) * pow(sine, inverseAlpha) / (2.0 * PI);
  let visibilityTerm = 1.0 / (4.0 * (normalLight + normalView - normalLight * normalView));
  let keyTerm = sheenColor * distribution * visibilityTerm * normalLight * frame.keyColorAndFill.xyz * visibility;
  let worldMode = frame.ambientAndWorld.y;
  let daylight = frame.ambientAndWorld.z;
  var ambientTerm = mix(vec3<f32>(0.16, 0.20, 0.22), vec3<f32>(0.19, 0.25, 0.30) * max(daylight, 0.08), worldMode);
  if (frame.hdrAndEnvironment.y > 0.5) {
    ambientTerm = environmentDiffuse(normal);
  }
  let rimTerm = sheenColor * ambientTerm * pow(1.0 - normalView, 3.0) * frame.ambientAndWorld.x;
  let shadowedBase = 1.0 - 0.2 * max(sheenColor.r, max(sheenColor.g, sheenColor.b));
  return baseRadiance * shadowedBase + keyTerm + rimTerm;
}
`;

/** The statement the lit shader runs after its lights and before the emission: the sheen over everything gathered so far. */
export const SHEEN_CALL_WGSL = `  if (any(instance.sheenLobe.xyz != vec3<f32>(0.0))) {
    radiance = sheenLayer(radiance, normal, viewDirection, visibility, instance.sheenLobe.xyz, instance.sheenLobe.w);
  }
`;
