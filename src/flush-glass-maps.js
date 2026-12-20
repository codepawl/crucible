// Keep the additional samplers out of the untextured liquid program.
const MAPS = ['glassColor', 'glassNormal', null, 'glassOcclusion', 'glassEmission'];

export function bindGlassMaps(renderer, batch) {
  const gl = renderer.context;
  const location = name => gl.getUniformLocation(renderer.liquidProgram, name);
  const top = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 4;
  for (const [index, name] of MAPS.entries()) {
    if (!name) continue;
    const map = batch.mapState[index];
    const unit = top - index;
    renderer.backend.bindTextureUnit(unit, batch.textures[index]);
    gl.uniform1i(location(name), unit);
    gl.uniform1f(location(name + 'Uv'), map ? 1 + (map.uvChannel ?? 0) : 0);
  }
  gl.uniform3f(location('glassScale'), batch.mapState[5], batch.mapState[6], batch.mapState[7]);
}

const DECLARATIONS = MAPS.filter(Boolean).map(name =>
  `uniform highp sampler2D ${name};\nuniform float ${name}Uv;`).join('\n') + `
uniform vec3 glassScale;
vec2 glassCoords(float channel) {
  return channel > 1.5 ? lightmapUV : textureUV;
}
vec3 glassMappedNormal(vec3 n) {
  vec2 uv = glassCoords(glassNormalUv);
  vec3 dx = dFdx(worldPosition);
  vec3 dy = dFdy(worldPosition);
  vec2 u = dFdx(uv);
  vec2 v = dFdy(uv);
  vec3 t = cross(dy, n) * u.x + cross(n, dx) * v.x;
  vec3 b = cross(dy, n) * u.y + cross(n, dx) * v.y;
  float scale = max(dot(t, t), dot(b, b));
  vec3 sampleNormal = texture(glassNormal, uv).xyz * 2.0 - 1.0;
  if (glassNormalUv == 0.0 || scale < 1e-20) return n;
  return normalize(n * sampleNormal.z + (t * sampleNormal.x * glassScale.x + b * sampleNormal.y * glassScale.y) * inversesqrt(scale));
}
`;

export function mapGlass(fragment) {
  return fragment.replace('void main() {', DECLARATIONS + 'void main() {')
    .replace('if (!gl_FrontFacing) normal = -normal;', 'if (!gl_FrontFacing) normal = -normal; normal = glassMappedNormal(normal);')
    .replace('vec3 color = baseColor * vertexTint;', `vec3 color = baseColor * vertexTint;
  if (glassColorUv > 0.0) color *= texture(glassColor, glassCoords(glassColorUv)).rgb;
  float occlusion = glassOcclusionUv > 0.0 ? mix(1.0, texture(glassOcclusion, glassCoords(glassOcclusionUv)).r, glassScale.z) : 1.0;`)
    .replace('glassCoverage * (ambientLight(normal)', 'glassCoverage * (occlusion * ambientLight(normal)')
    .replace('surfaceLight += surfaceEmission(normal, viewDirection);', 'surfaceLight += surfaceEmission(normal, viewDirection) * (glassEmissionUv > 0.0 ? texture(glassEmission, glassCoords(glassEmissionUv)).rgb : vec3(1.0));');
}
