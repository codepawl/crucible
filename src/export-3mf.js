// 3MF export: the file most slicers prefer for 3D printing, because it carries its unit. The package is a store-only zip with the core
// 3MF parts: [Content_Types].xml, _rels/.rels and 3D/3dmodel.model (one object per part, millimetres, Z up). It writes triangles only.

import { formatNumber, worldMeshParts } from './export-mesh.js';
import { filterRenderableParts } from './export-render-filter.js';

const MAX_NAME_CHARACTERS = 64;
const CORE_NAMESPACE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const MODEL_RELATIONSHIP = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const MODEL_PATH = '3D/3dmodel.model';
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';
// 1980-01-01 00:00:00 in zip date and time fields, so the same parts always give the same bytes.
const ZIP_FIXED_TIME = 0;
const ZIP_FIXED_DATE = (1 << 5) | 1;
const ZIP_VERSION = 20;
const ZIP_STORED = 0;
const MAX_ZIP_BYTES = 0xffffffff;
const MAX_ZIP_ENTRIES = 0xffff;

const textEncoder = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let value = 0; value < 256; value++) {
    let remainder = value;
    for (let bit = 0; bit < 8; bit++) remainder = remainder & 1 ? (remainder >>> 1) ^ 0xedb88320 : remainder >>> 1;
    table[value] = remainder >>> 0;
  }
  return table;
})();

/** The CRC-32 (zip and PNG polynomial) of `bytes` as an unsigned integer. */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function localHeader(nameBytes, entry) {
  const header = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, ZIP_VERSION, true);
  view.setUint16(8, ZIP_STORED, true);
  view.setUint16(10, ZIP_FIXED_TIME, true);
  view.setUint16(12, ZIP_FIXED_DATE, true);
  view.setUint32(14, entry.crc, true);
  view.setUint32(18, entry.bytes.length, true);
  view.setUint32(22, entry.bytes.length, true);
  view.setUint16(26, nameBytes.length, true);
  header.set(nameBytes, 30);
  return header;
}

function centralHeader(nameBytes, entry, localOffset) {
  const header = new Uint8Array(46 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, ZIP_VERSION, true);
  view.setUint16(6, ZIP_VERSION, true);
  view.setUint16(10, ZIP_STORED, true);
  view.setUint16(12, ZIP_FIXED_TIME, true);
  view.setUint16(14, ZIP_FIXED_DATE, true);
  view.setUint32(16, entry.crc, true);
  view.setUint32(20, entry.bytes.length, true);
  view.setUint32(24, entry.bytes.length, true);
  view.setUint16(28, nameBytes.length, true);
  view.setUint32(42, localOffset, true);
  header.set(nameBytes, 46);
  return header;
}

/**
 * Writes `entries` (`[{ name, bytes }]`, ASCII names, in the order given) as a zip file with no compression, fixed timestamps and CRC-32 checks.
 * Returns a `Uint8Array`. Refuses a package that would need zip64 (4 GiB or 65,535 entries).
 */
export function writeStoredZip(entries) {
  const prepared = entries.map(({ name, bytes }) => ({ nameBytes: textEncoder.encode(name), bytes, crc: crc32(bytes) }));
  if (prepared.length > MAX_ZIP_ENTRIES) throw new RangeError(`A zip file holds at most ${MAX_ZIP_ENTRIES} entries here; pass fewer files.`);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of prepared) {
    const header = localHeader(entry.nameBytes, entry);
    central.push(centralHeader(entry.nameBytes, entry, offset));
    chunks.push(header, entry.bytes);
    offset += header.length + entry.bytes.length;
  }
  const centralSize = central.reduce((total, chunk) => total + chunk.length, 0);
  if (offset + centralSize + 22 > MAX_ZIP_BYTES) throw new RangeError('The zip file would pass 4 GiB. Pass fewer or smaller files.');
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, prepared.length, true);
  view.setUint16(10, prepared.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, offset, true);
  const zip = new Uint8Array(offset + centralSize + 22);
  let cursor = 0;
  for (const chunk of [...chunks, ...central, end]) {
    zip.set(chunk, cursor);
    cursor += chunk.length;
  }
  return zip;
}

// Control characters and unpaired surrogates are not allowed in XML 1.0 text; the rest of a name is escaped, not dropped.
function xmlText(text) {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\t\n\r]/g, character => `&#${character.codePointAt(0)};`);
}

function objectName(part, index) {
  const name = Array.from(String(part.name ?? '')).slice(0, MAX_NAME_CHARACTERS).join('');
  return xmlText(name) || `part_${index}`;
}

const LINES_PER_CHUNK = 20000;

// Spreading a large array into push overflows the call stack, so lines are added one at a time and joined in chunks.
function joinInChunks(build) {
  const chunks = [];
  let pending = [];
  const add = line => {
    pending.push(line);
    if (pending.length < LINES_PER_CHUNK) return;
    chunks.push(pending.join('\n'));
    pending = [];
  };
  build(add);
  if (pending.length > 0) chunks.push(pending.join('\n'));
  return chunks;
}

// The core specification forbids a triangle that repeats a vertex, so those are dropped.
function withoutDegenerateTriangles({ world, triangles }, name, index) {
  const kept = new Uint32Array(triangles.length);
  let keptLength = 0;
  for (let corner = 0; corner < triangles.length; corner += 3) {
    const first = triangles[corner];
    const second = triangles[corner + 1];
    const third = triangles[corner + 2];
    if (first === second || second === third || first === third) continue;
    kept[keptLength++] = first;
    kept[keptLength++] = second;
    kept[keptLength++] = third;
  }
  if (keptLength === 0) {
    throw new TypeError(`3MF export found no triangle with three different vertices on part ${index} (${name}). Pass a part with a real triangle.`);
  }
  return { world, triangles: kept.subarray(0, keptLength) };
}

function objectChunks({ world, triangles }, objectId, name) {
  return joinInChunks(add => {
    add(`  <object id="${objectId}" name="${name}" type="model">`);
    add('   <mesh>');
    add('    <vertices>');
    for (let vertex = 0; vertex < world.length; vertex += 3) {
      add(`     <vertex x="${formatNumber(world[vertex])}" y="${formatNumber(world[vertex + 1])}" z="${formatNumber(world[vertex + 2])}"/>`);
    }
    add('    </vertices>');
    add('    <triangles>');
    for (let corner = 0; corner < triangles.length; corner += 3) {
      add(`     <triangle v1="${triangles[corner]}" v2="${triangles[corner + 1]}" v3="${triangles[corner + 2]}"/>`);
    }
    add('    </triangles>');
    add('   </mesh>');
    add('  </object>');
  });
}

function modelXml(parts, sourceParts) {
  const chunks = [`${XML_DECLARATION}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE_NAMESPACE}">\n <metadata name="Application">Crucible</metadata>\n <resources>`];
  parts.forEach((part, index) => {
    for (const chunk of objectChunks(part, index + 1, objectName(sourceParts[index], index))) chunks.push(chunk);
  });
  chunks.push(' </resources>\n <build>');
  parts.forEach((part, index) => chunks.push(`  <item objectid="${index + 1}"/>`));
  chunks.push(' </build>\n</model>');
  return `${chunks.join('\n')}\n`;
}

const CONTENT_TYPES_XML = `${XML_DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
`;

const RELATIONSHIPS_XML = `${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/${MODEL_PATH}" Id="rel0" Type="${MODEL_RELATIONSHIP}"/>
</Relationships>
`;

/**
 * Returns a 3MF package as a `Uint8Array`: one object per part, named after it, with every vertex in world space.
 * The file is always in millimetres with Z up (the scene's Y up is turned a quarter turn), so `options` takes nothing.
 */
export function export3mf(parts) {
  parts = filterRenderableParts(parts, '3MF');
  const prepared = worldMeshParts(parts, '3MF', { unit: 'mm', up: 'z' })
    .map((part, index) => withoutDegenerateTriangles(part, objectName(parts[index], index), index));
  return writeStoredZip([
    { name: '[Content_Types].xml', bytes: textEncoder.encode(CONTENT_TYPES_XML) },
    { name: '_rels/.rels', bytes: textEncoder.encode(RELATIONSHIPS_XML) },
    { name: MODEL_PATH, bytes: textEncoder.encode(modelXml(prepared, parts)) },
  ]);
}
