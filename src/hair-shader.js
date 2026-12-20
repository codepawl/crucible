import { MAX_POINT_LIGHTS } from './light-limits.js';
import { materialTags, shaderTransforms } from './shader-registry.js';

/** The value of `material.tag === 'hair'` in the instance data (13 is the impostor card of the vegetation addon). */
export const HAIR_TAG = 14;

// The hair tag: the vertex normal carries the strand tangent (root to tip), not a surface normal (hair-ribbons.js).
// Kajiya-Kay diffuse (the sine of the tangent to light angle) plus Scheuermann's two shifted specular lobes standing in
// for Marschner's R (white, sharp) and TRT (tinted by the hair, broader), and a forward scatter lobe for TT when the
// light is behind the strand. An approximation for real time, not an energy conserving fibre model.
// A lobe is as wide along the strand as the roughness squared, in radians, as in Karis's hair shading: smooth hair has
// a sharp streak, and a matt coat a broad dim sheen that never whitens a patch of fur the wind has laid flat.
const HAIR_LIBRARY = `float strandSpecular(vec3 tangent, vec3 halfway, float exponent) {
  float along = dot(tangent, halfway);
  float sine = sqrt(max(1.0 - along * along, 0.0));
  return pow(sine, exponent) * smoothstep(-1.0, 0.0, along);
}

vec3 hairLight(vec3 tangent, vec3 across, vec3 viewDirection, vec3 toLight, vec3 lightRadiance, vec3 color, float roughness) {
  float tangentLight = dot(tangent, toLight);
  float diffuse = sqrt(max(1.0 - tangentLight * tangentLight, 0.0));
  // A strand on the far side of the bundle still passes some light, so the wrap keeps it from going black.
  float facing = clamp(dot(across, toLight) * 0.5 + 0.5, 0.0, 1.0);
  diffuse *= mix(0.35, 1.0, facing);
  vec3 halfway = normalize(toLight + viewDirection);
  float lobeWidth = max(roughness * roughness, 0.04);
  // A Gaussian of that width is the sine to the power 1 / width^2.
  float exponentR = 1.0 / (lobeWidth * lobeWidth);
  float exponentTRT = exponentR * 0.3;
  // sqrt(exponent / 2 pi) keeps a lobe's energy the same as it narrows (a Gaussian of width 1 / sqrt(exponent)).
  float specularR = strandSpecular(normalize(tangent - across * 0.08), halfway, exponentR) * sqrt(exponentR / (2.0 * PI));
  float specularTRT = strandSpecular(normalize(tangent + across * 0.14), halfway, exponentTRT) * sqrt(exponentTRT / (2.0 * PI));
  // The cuticle reflects 4.6% of the light (index 1.55) and a quarter of that leaves toward any one side of the strand.
  vec3 specular = vec3(0.0115) * specularR + color * 0.07 * specularTRT;
  float backlit = pow(clamp(dot(-viewDirection, toLight), 0.0, 1.0), 5.0);
  vec3 transmission = sqrt(color) * color * backlit * 0.9;
  return (color / PI * diffuse + specular * facing + transmission) * lightRadiance;
}

vec3 hairRadiance(vec3 color, float roughness) {
  vec3 tangent = normalize(worldNormal);
  vec3 viewDirection = normalize(eye - worldPosition);
  vec3 across = viewDirection - tangent * dot(viewDirection, tangent);
  across = dot(across, across) > 1e-8 ? normalize(across) : vec3(0.0, 1.0, 0.0);
  vec3 toLight = normalize(lightDirection);
  float visibility = shadowBlind > 0.5 ? 1.0 : shadowVisibility(across);
  vec3 radiance = hairLight(tangent, across, viewDirection, toLight, keyColor * visibility, color, roughness);
  if (FILL_ON) {
    radiance += hairLight(tangent, across, viewDirection, normalize(vec3(4.0, 2.0, -3.0)), mix(fillLightColors[0].rgb, vec3(0.12, 0.17, 0.20) * daylight, worldMode) * fillIntensity, color, roughness);
    radiance += hairLight(tangent, across, viewDirection, normalize(vec3(1.0, 2.0, 5.0)), fillLightColors[1].rgb * mix(1.0, 0.25 * daylight, worldMode) * fillIntensity, color, roughness);
  }
  // Point lights reach hair unshadowed: a rim light behind the head is what shows the forward scatter.
  for (int index = 0; index < ${MAX_POINT_LIGHTS}; index++) {
    if (index >= pointLightCount) break;
    vec3 offset = pointLightPositions[index].xyz - worldPosition;
    float distanceSquared = dot(offset, offset);
    if (distanceSquared < 1e-12 || pointLightColors[index].w == 0.0) continue;
    float attenuation = localAttenuation(distanceSquared, pointLightPositions[index].w, pointLightRadii[index]);
    radiance += hairLight(tangent, across, viewDirection, offset * inversesqrt(distanceSquared), pointLightColors[index].rgb * pointLightColors[index].w * attenuation, color, roughness);
  }
  vec3 ambientLight = ENVIRONMENT_ENABLED ? environmentDiffuse(across) + ambientColor * 0.5 : mix(vec3(0.16, 0.20, 0.22), vec3(0.19, 0.25, 0.30) * max(daylight, 0.08), worldMode);
  return radiance + color * ambientLight * ambientIntensity;
}
`;

// Runs once the surface values are read and the render passes and the unlit tag have returned: hair takes its own light
// and skips the surface shading below it.
const HAIR_BRANCH = `  if (surface.w == ${HAIR_TAG}.0) {
    vec3 hairColor = displayRadiance(hairRadiance(color, roughness) + emission);
    outputColor = vec4(alphaMode > 1.5 && alphaMode < 2.5 ? hairColor * alpha : hairColor, alpha);
    return;
  }
`;

const MAIN_START = '\nvoid main() {';
const SURFACE_SHADING_START = '  vec3 specularNormal = normal;\n';

/**
 * Adds the hair shading to the main fragment shader, which is the one source with the surface shading line it hooks into;
 * every other source passes through. Importing this module installs it as a transform that startProgram applies, and adds
 * the tag, so shaders.js and the renderer carry none of it (the impostor card works the same way).
 */
export function addHairCode(source) {
  const mainStart = source.lastIndexOf(MAIN_START);
  const shadingStart = source.indexOf(SURFACE_SHADING_START, mainStart);
  if (mainStart === -1 || shadingStart === -1 || source.includes('vec3 hairRadiance(')) return source;
  return `${source.slice(0, mainStart)}\n${HAIR_LIBRARY}${source.slice(mainStart, shadingStart)}${HAIR_BRANCH}${source.slice(shadingStart)}`;
}

materialTags.hair = HAIR_TAG;
shaderTransforms.push(addHairCode);
