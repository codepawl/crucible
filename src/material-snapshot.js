// Lets renderer.updateParts skip the material checks for a part whose material still holds the values that passed them.
// The fields are written out one by one: a loop over field names reads each one through a megamorphic keyed load, which costs
// more than the checks it saves. tests/update-parts-fast-path.test.js keeps the lists in step with the renderer's material fields.

/** Material fields that the renderer compares with the batch a part was committed to. */
export const SNAPSHOT_VALUE_FIELDS = Object.freeze(['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap', 'tag', 'alphaMode', 'alphaCutoff', 'opacity', 'doubleSided', 'depthTest', 'throughGlass', 'occlusionStrength', 'moss', 'boxMapScale', 'boxMapAxis', 'lightMapScale', 'layerMaps', 'heightMap', 'heightScale', 'heightFade', 'heightSteps', 'lightMask', 'clearcoat', 'clearcoatRoughness', 'transmission', 'thickness', 'ior', 'dispersion', 'sheenRoughness', 'specular', 'anisotropy', 'anisotropyRotation', 'iridescence', 'iridescenceIor', 'iridescenceThickness', 'attenuationDistance', 'toon', 'toonColors', 'toonEdge', 'emissionFresnel', 'softEdge']);

/** Fields holding an array or descriptor, which can change in place. A material that sets one is never snapshotted. */
export const SNAPSHOT_REFERENCE_FIELDS = Object.freeze(['detailNormalMap', 'detailNormalScale', 'detailUvScale', 'detailRoughnessStrength', 'mossColor', 'lightMap', 'attenuationColor', 'sheenColor', 'specularColor', 'subsurface', 'wear', 'surfaceCover', 'emissionMask', 'retro', 'waterGlint', 'toonRim', 'toonBase']);

function hasNoReferenceFields(material) {
  return material.detailNormalMap === undefined &&
    material.detailNormalScale === undefined &&
    material.detailUvScale === undefined &&
    material.detailRoughnessStrength === undefined &&
    material.mossColor === undefined &&
    material.lightMap === undefined &&
    material.attenuationColor === undefined &&
    material.sheenColor === undefined &&
    material.specularColor === undefined &&
    material.subsurface === undefined &&
    material.wear === undefined &&
    material.surfaceCover === undefined &&
    material.emissionMask === undefined &&
    material.retro === undefined &&
    material.waterGlint === undefined &&
    material.toonRim === undefined &&
    material.toonBase === undefined;
}

export class MaterialSnapshot {
  /** Null for descriptors and arrays other than the two normal scales. */
  static of(material) {
    return hasNoReferenceFields(material) ? new MaterialSnapshot(material) : null;
  }

  constructor(material) {
    // glTF supplies this pair even for the default scale. Keep both numbers so an in-place edit is visible.
    this.normalScaleX = material.normalScale?.[0] ?? 1;
    this.normalScaleY = material.normalScale?.[1] ?? 1;
    this.map = material.map;
    this.normalMap = material.normalMap;
    this.metallicRoughnessMap = material.metallicRoughnessMap;
    this.occlusionMap = material.occlusionMap;
    this.emissiveMap = material.emissiveMap;
    this.tag = material.tag;
    this.alphaMode = material.alphaMode;
    this.alphaCutoff = material.alphaCutoff;
    this.opacity = material.opacity;
    this.doubleSided = material.doubleSided;
    this.depthTest = material.depthTest;
    this.throughGlass = material.throughGlass;
    this.occlusionStrength = material.occlusionStrength;
    this.moss = material.moss;
    this.boxMapScale = material.boxMapScale;
    this.boxMapAxis = material.boxMapAxis;
    this.lightMapScale = material.lightMapScale;
    this.layerMaps = material.layerMaps;
    this.heightMap = material.heightMap;
    this.heightScale = material.heightScale;
    this.heightFade = material.heightFade;
    this.heightSteps = material.heightSteps;
    this.lightMask = material.lightMask;
    this.clearcoat = material.clearcoat;
    this.clearcoatRoughness = material.clearcoatRoughness;
    this.transmission = material.transmission;
    this.thickness = material.thickness;
    this.ior = material.ior;
    this.dispersion = material.dispersion;
    this.sheenRoughness = material.sheenRoughness;
    this.specular = material.specular;
    this.anisotropy = material.anisotropy;
    this.anisotropyRotation = material.anisotropyRotation;
    this.iridescence = material.iridescence;
    this.iridescenceIor = material.iridescenceIor;
    this.iridescenceThickness = material.iridescenceThickness;
    this.attenuationDistance = material.attenuationDistance;
    this.toon = material.toon;
    this.toonColors = material.toonColors;
    this.toonEdge = material.toonEdge;
    this.emissionFresnel = material.emissionFresnel;
    this.softEdge = material.softEdge;
  }

  matches(material) {
    const scale = material.normalScale;
    return hasNoReferenceFields(material) &&
      (scale == null || scale.length === 2) &&
      this.normalScaleX === (scale == null ? 1 : scale[0]) &&
      this.normalScaleY === (scale == null ? 1 : scale[1]) &&
      this.map === material.map &&
      this.normalMap === material.normalMap &&
      this.metallicRoughnessMap === material.metallicRoughnessMap &&
      this.occlusionMap === material.occlusionMap &&
      this.emissiveMap === material.emissiveMap &&
      this.tag === material.tag &&
      this.alphaMode === material.alphaMode &&
      this.alphaCutoff === material.alphaCutoff &&
      this.opacity === material.opacity &&
      this.doubleSided === material.doubleSided &&
      this.depthTest === material.depthTest &&
      this.throughGlass === material.throughGlass &&
      this.occlusionStrength === material.occlusionStrength &&
      this.moss === material.moss &&
      this.boxMapScale === material.boxMapScale &&
      this.boxMapAxis === material.boxMapAxis &&
      this.lightMapScale === material.lightMapScale &&
      this.layerMaps === material.layerMaps &&
      this.heightMap === material.heightMap &&
      this.heightScale === material.heightScale &&
      this.heightFade === material.heightFade &&
      this.heightSteps === material.heightSteps &&
      this.lightMask === material.lightMask &&
      this.clearcoat === material.clearcoat &&
      this.clearcoatRoughness === material.clearcoatRoughness &&
      this.transmission === material.transmission &&
      this.thickness === material.thickness &&
      this.ior === material.ior &&
      this.dispersion === material.dispersion &&
      this.sheenRoughness === material.sheenRoughness &&
      this.specular === material.specular &&
      this.anisotropy === material.anisotropy &&
      this.anisotropyRotation === material.anisotropyRotation &&
      this.iridescence === material.iridescence &&
      this.iridescenceIor === material.iridescenceIor &&
      this.iridescenceThickness === material.iridescenceThickness &&
      this.attenuationDistance === material.attenuationDistance &&
      this.toon === material.toon &&
      this.toonColors === material.toonColors &&
      this.toonEdge === material.toonEdge &&
      this.emissionFresnel === material.emissionFresnel &&
      this.softEdge === material.softEdge;
  }
}
