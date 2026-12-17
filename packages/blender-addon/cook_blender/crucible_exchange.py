"""Pure-Python Crucible exchange helpers: coordinates, glTF extras, and crucible.scene v2 recipe conversion.

This module intentionally imports no `bpy` or `mathutils`, so pytest can verify every conversion,
path security guard, GLB chunk helper, and primitive mesh builder without Blender.
"""
import json
import math
import os
import re
import struct

from . import blender_conversions as conversions

CRUCIBLE_SCENE_FORMAT = "crucible.scene"
CRUCIBLE_SCENE_SCHEMA_VERSION = 2
SUPPORTED_RECIPE_VERSIONS = (1, 2)

GLB_MAGIC = 0x46546C67
GLB_VERSION = 2
GLB_CHUNK_JSON = 0x4E4F534A
GLB_CHUNK_BIN = 0x004E4942

BLENDER_UNIT_TO_CRUCIBLE = {
    "METERS": "m",
    "CENTIMETERS": "cm",
    "MILLIMETERS": "mm",
    "FEET": "ft",
    "INCHES": "in",
}
CRUCIBLE_UNIT_TO_BLENDER = {value: key for key, value in BLENDER_UNIT_TO_CRUCIBLE.items()}

MAXIMUM_NODE_PROPERTIES = 32
MAXIMUM_PROPERTY_KEY_LENGTH = 64
MAXIMUM_PROPERTY_STRING_LENGTH = 256
MAXIMUM_PROPERTY_VECTOR_LENGTH = 16
RESERVED_PROPERTY_KEYS = frozenset({"locked", "lockedAxes", "__proto__", "_RNA_UI", "cycles", "properties"})
INTERNAL_GLB_EXTRAS_KEYS = frozenset({"targetNames", "sunAngularRadius", "areaLight", "crucibleCollections", "properties"})

MAXIMUM_COLLECTIONS = 32
MAXIMUM_NODE_COLLECTIONS = 4
MAXIMUM_COLLECTION_DEPTH = 8
MAXIMUM_COLLECTION_ID_LENGTH = 64
MAXIMUM_COLLECTION_LABEL_LENGTH = 128

MAXIMUM_OUTPUT_SIDE = 3840
MAXIMUM_OUTPUT_PIXELS = 3840 * 2160
MAXIMUM_OUTPUT_FPS = 60
MINIMUM_OUTPUT_SIDE = 64

VALID_GLTF_EXTENSIONS = (".glb", ".gltf")
VALID_RECIPE_EXTENSIONS = (".cru", ".json")
VALID_EXCHANGE_EXTENSIONS = (".glb", ".gltf", ".cru", ".json")


# ---- Coordinates and transforms ----

def blender_to_crucible_point(vector):
    """Converts a Blender Z-up (x, y, z) position or direction to Crucible Y-up [x, z, -y]."""
    return conversions.to_yup(vector)


def crucible_to_blender_point(vector):
    """Converts a Crucible Y-up (x, y, z) position or direction to Blender Z-up [x, -z, y]."""
    checked = _require_finite_vector(vector, 3, "point")
    return [checked[0], -checked[2], checked[1]]


def _require_finite_number(value, label="value"):
    if not _is_finite_number(value):
        raise ValueError(f"Expected a finite number for {label}, got {value!r}.")
    return float(value)


def _require_finite_vector(values, length, label="vector"):
    if not isinstance(values, (list, tuple)) or len(values) != length:
        raise ValueError(f"Expected {length} numbers for {label}, got {values!r}.")
    return [_require_finite_number(item, f"{label}[{index}]") for index, item in enumerate(values)]


def _quat_multiply_xyzw(first, second):
    ax, ay, az, aw = first
    bx, by, bz, bw = second
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]


def crucible_euler_xyz_degrees_to_yup_quaternion(euler_degrees):
    """Converts Crucible v2 [rx, ry, rz] Euler degrees (XYZ intrinsic/R=Rz*Ry*Rx) to Y-up [x, y, z, w]."""
    rx, ry, rz = _require_finite_vector(euler_degrees, 3, "rotation")
    half_x = math.radians(rx) * 0.5
    half_y = math.radians(ry) * 0.5
    half_z = math.radians(rz) * 0.5
    qx = (math.sin(half_x), 0.0, 0.0, math.cos(half_x))
    qy = (0.0, math.sin(half_y), 0.0, math.cos(half_y))
    qz = (0.0, 0.0, math.sin(half_z), math.cos(half_z))
    return _quat_multiply_xyzw(_quat_multiply_xyzw(qz, qy), qx)


def normalize_quaternion(values):
    """Normalizes a 4-component quaternion, falling back to identity when near zero."""
    checked = _require_finite_vector(values, 4, "quaternion")
    length = math.sqrt(sum(component ** 2 for component in checked))
    if length <= 1e-12:
        return [1.0, 0.0, 0.0, 0.0]
    return [component / length for component in checked]


def blender_to_crucible_quaternion(wxyz):
    """Converts a Blender quaternion (w, x, y, z) to a Crucible/glTF quaternion [x, y, z, w]."""
    w, x, y, z = _require_finite_vector(wxyz, 4, "rotation_quaternion")
    length = math.sqrt(w * w + x * x + y * y + z * z)
    if length <= 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    return [x / length, z / length, -y / length, w / length]


def crucible_to_blender_quaternion(rotation_values):
    """Converts a Crucible [x, y, z, w] quaternion or v2 [rx, ry, rz] Euler degrees to Blender [w, x, y, z]."""
    if not isinstance(rotation_values, (list, tuple)):
        raise ValueError(f"Expected 3 Euler degrees or 4 quaternion components for rotation, got {rotation_values!r}.")
    if len(rotation_values) == 3:
        xyzw = crucible_euler_xyz_degrees_to_yup_quaternion(rotation_values)
    elif len(rotation_values) == 4:
        xyzw = _require_finite_vector(rotation_values, 4, "rotation")
    else:
        raise ValueError(f"Expected 3 Euler degrees or 4 quaternion components for rotation, got {rotation_values!r}.")
    x, y, z, w = xyzw
    length = math.sqrt(w * w + x * x + y * y + z * z)
    if length <= 1e-12:
        raise ValueError(f"Crucible rotation quaternion cannot be zero: {rotation_values!r}.")
    return [w / length, x / length, -z / length, y / length]


def blender_to_crucible_scale(xyz, minimum=1e-6):
    """Converts a Blender local scale (sx, sy, sz) to positive Crucible Y-up [sx, sz, sy]."""
    sx, sy, sz = _require_finite_vector(xyz, 3, "scale")
    return [
        max(minimum, abs(sx) if abs(sx) > 0 else minimum),
        max(minimum, abs(sz) if abs(sz) > 0 else minimum),
        max(minimum, abs(sy) if abs(sy) > 0 else minimum),
    ]


def crucible_to_blender_scale(xyz):
    """Converts a Crucible Y-up scale [sx, sy, sz] to Blender Z-up [sx, sz, sy]."""
    checked = _require_finite_vector(xyz, 3, "scale")
    return [checked[0], checked[2], checked[1]]


def _cross(first, second):
    return [
        first[1] * second[2] - first[2] * second[1],
        first[2] * second[0] - first[0] * second[2],
        first[0] * second[1] - first[1] * second[0],
    ]


def _normalize_vector(vector, fallback):
    length = math.sqrt(sum(float(component) ** 2 for component in vector))
    if not math.isfinite(length) or length <= 1e-12:
        return list(fallback)
    return [float(component) / length for component in vector]


def rotation_matrix_to_blender_quaternion(x_axis, y_axis, z_axis):
    """Converts orthonormal basis columns (x_axis, y_axis, z_axis) to a Blender (w, x, y, z) quaternion."""
    m00, m10, m20 = x_axis
    m01, m11, m21 = y_axis
    m02, m12, m22 = z_axis
    trace = m00 + m11 + m22
    if trace > 0.0:
        scale = math.sqrt(trace + 1.0) * 2.0
        qw = 0.25 * scale
        qx = (m21 - m12) / scale
        qy = (m02 - m20) / scale
        qz = (m10 - m01) / scale
    elif m00 > m11 and m00 > m22:
        scale = math.sqrt(1.0 + m00 - m11 - m22) * 2.0
        qw = (m21 - m12) / scale
        qx = 0.25 * scale
        qy = (m01 + m10) / scale
        qz = (m02 + m20) / scale
    elif m11 > m22:
        scale = math.sqrt(1.0 + m11 - m00 - m22) * 2.0
        qw = (m02 - m20) / scale
        qx = (m01 + m10) / scale
        qy = 0.25 * scale
        qz = (m12 + m21) / scale
    else:
        scale = math.sqrt(1.0 + m22 - m00 - m11) * 2.0
        qw = (m10 - m01) / scale
        qx = (m02 + m20) / scale
        qy = (m12 + m21) / scale
        qz = 0.25 * scale
    return normalize_quaternion((qw, qx, qy, qz))


def blender_camera_to_crucible(
    eye,
    forward,
    up,
    fov_degrees=45.0,
    near=0.1,
    far=1000.0,
    projection="PERSP",
    ortho_scale=None,
):
    """Builds a valid crucible.scene camera dictionary from Blender Z-up camera vectors."""
    eye_y = blender_to_crucible_point(eye)
    forward_y = _normalize_vector(blender_to_crucible_point(forward), (0.0, 0.0, -1.0))
    target_y = [eye_y[axis] + forward_y[axis] for axis in range(3)]
    up_y = _normalize_vector(blender_to_crucible_point(up), (0.0, 1.0, 0.0))
    if math.sqrt(sum(component * component for component in _cross(forward_y, up_y))) <= 1e-6:
        up_y = [0.0, 1.0, 0.0] if abs(forward_y[1]) < 0.99 else [0.0, 0.0, -1.0]
    safe_near = max(1e-4, float(near))
    safe_far = conversions.far_clip(safe_near, float(far))
    entry = {
        "eye": eye_y,
        "target": target_y,
        "up": up_y,
        "near": safe_near,
        "far": safe_far,
    }
    if projection == "ORTHO" and ortho_scale is not None and float(ortho_scale) > 0.0:
        entry["projection"] = "orthographic"
        entry["orthoScale"] = float(ortho_scale)
    else:
        entry["fov"] = max(1.0, min(179.0, float(fov_degrees)))
    return entry


def crucible_camera_to_blender(camera_dict, width=1920, height=1080, sensor_width=36.0):
    """Converts a crucible.scene camera dictionary into Blender Z-up location, quaternion, and lens settings."""
    if not isinstance(camera_dict, dict):
        raise ValueError("Crucible camera entry must be an object.")
    eye = crucible_to_blender_point(camera_dict.get("eye", (4.0, 3.0, 5.0)))
    target = crucible_to_blender_point(camera_dict.get("target", (0.0, 0.0, 0.0)))
    up_hint = _normalize_vector(crucible_to_blender_point(camera_dict.get("up", (0.0, 1.0, 0.0))), (0.0, 0.0, 1.0))

    forward = _normalize_vector([target[axis] - eye[axis] for axis in range(3)], (0.0, 1.0, 0.0))
    z_axis = [-forward[0], -forward[1], -forward[2]]
    x_axis = _cross(up_hint, z_axis)
    if math.sqrt(sum(component * component for component in x_axis)) <= 1e-6:
        fallback_up = (0.0, 0.0, 1.0) if abs(z_axis[2]) < 0.99 else (0.0, 1.0, 0.0)
        x_axis = _cross(fallback_up, z_axis)
    x_axis = _normalize_vector(x_axis, (1.0, 0.0, 0.0))
    y_axis = _normalize_vector(_cross(z_axis, x_axis), (0.0, 0.0, 1.0))
    quaternion = rotation_matrix_to_blender_quaternion(x_axis, y_axis, z_axis)

    near = max(1e-4, _require_finite_number(camera_dict.get("near", 0.1), "camera.near"))
    far = conversions.far_clip(near, _require_finite_number(camera_dict.get("far", 1000.0), "camera.far"))
    projection = "ORTHO" if camera_dict.get("projection") == "orthographic" else "PERSP"
    ortho_scale = _require_finite_number(camera_dict.get("orthoScale", 10.0), "camera.orthoScale")
    if ortho_scale <= 0.0:
        raise ValueError(f"camera.orthoScale must be positive, got {ortho_scale!r}.")

    if "focalLength" in camera_dict:
        lens_mm = max(1.0, _require_finite_number(camera_dict["focalLength"], "camera.focalLength"))
        cam_sensor_width = _require_finite_number(camera_dict.get("sensorWidth", sensor_width), "camera.sensorWidth")
    else:
        fov_raw = _require_finite_number(camera_dict.get("fov", 45.0), "camera.fov")
        fov_degrees = max(1.0, min(179.0, fov_raw))
        half_tangent_y = math.tan(math.radians(fov_degrees) / 2.0)
        safe_width = max(1, int(width))
        safe_height = max(1, int(height))
        cam_sensor_width = float(sensor_width)
        if safe_width >= safe_height:
            half_tangent_x = half_tangent_y * safe_width / safe_height
            lens_mm = cam_sensor_width / (2.0 * half_tangent_x)
        else:
            lens_mm = cam_sensor_width / (2.0 * half_tangent_y)

    return {
        "location": eye,
        "rotation_quaternion": quaternion,
        "lens": lens_mm,
        "sensor_width": cam_sensor_width,
        "clip_start": near,
        "clip_end": far,
        "projection": projection,
        "ortho_scale": ortho_scale,
    }


# ---- Path safety and exchange path helpers ----

def sanitize_identifier(name, fallback="item", max_length=128):
    """Sanitizes a name into a safe, non-empty identifier within max_length."""
    text = str(name or "").strip()
    if not text:
        text = fallback
    return text[:max_length]


def sanitize_filename_stem(name, fallback="scene"):
    """Turns a scene or object name into a safe bare filename stem without directory separators."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", str(name or "").strip())
    cleaned = cleaned.strip(". ")
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned[:96]


def resolve_exchange_file(base_directory, relative_path, allowed_extensions=VALID_GLTF_EXTENSIONS):
    """Resolves `relative_path` strictly inside `base_directory`, rejecting traversal or absolute escapes."""
    if not isinstance(base_directory, str) or not base_directory.strip():
        raise ValueError("Cannot resolve sidecar file: the recipe directory path is empty.")
    if not isinstance(relative_path, str) or not relative_path.strip():
        raise ValueError("Sidecar file path must be a non-empty relative path.")
    if "\x00" in relative_path:
        raise ValueError(f"Invalid sidecar file path {relative_path!r}: NUL bytes are not allowed.")
    if "://" in relative_path or relative_path.startswith("file:"):
        raise ValueError(f"Invalid sidecar file path {relative_path!r}: remote or URI paths are not allowed.")
    if re.match(r"^[A-Za-z]:", relative_path) or relative_path.startswith(("/", "\\")):
        raise ValueError(f"Invalid sidecar file path {relative_path!r}: absolute paths are not allowed; use a path inside the recipe folder.")
    normalized_parts = relative_path.replace("\\", "/").split("/")
    if any(part == ".." for part in normalized_parts):
        raise ValueError(f"Invalid sidecar file path {relative_path!r}: parent directory traversal ('..') is not allowed.")

    base_real = os.path.realpath(os.path.abspath(base_directory))
    candidate_path = os.path.realpath(os.path.join(base_real, *normalized_parts))
    if os.path.commonpath([base_real, candidate_path]) != base_real or candidate_path == base_real:
        raise ValueError(f"Sidecar file path {relative_path!r} resolves outside the recipe folder {base_directory!r}.")

    if allowed_extensions:
        extension = os.path.splitext(candidate_path)[1].lower()
        if extension not in allowed_extensions:
            allowed_text = ", ".join(allowed_extensions)
            raise ValueError(f"Sidecar file {relative_path!r} has unsupported extension {extension or '(none)'}; expected {allowed_text}.")
    return candidate_path


def build_send_paths(target_path, scene_name="scene", write_recipe=True):
    """Computes (glb_path, recipe_path_or_none) from an exchange folder or explicit file path."""
    if not isinstance(target_path, str) or not target_path.strip():
        raise ValueError("No exchange folder or file path is set. Set Exchange path in the Crucible panel or Add-on Preferences.")
    if "\x00" in target_path:
        raise ValueError("Exchange path contains an invalid NUL byte.")
    cleaned = os.path.abspath(target_path.strip())
    stem = sanitize_filename_stem(scene_name, fallback="scene")

    if os.path.isdir(cleaned) or target_path.strip().endswith(("/", "\\")):
        glb_path = os.path.join(cleaned, f"{stem}.glb")
        recipe_path = os.path.join(cleaned, f"{stem}.cru") if write_recipe else None
        return glb_path, recipe_path

    lowered = cleaned.lower()
    if lowered.endswith(".cru"):
        base = cleaned[: -len(".cru")]
        return f"{base}.glb", (cleaned if write_recipe else None)
    if lowered.endswith(".crucible.json"):
        base = cleaned[: -len(".crucible.json")]
        return f"{base}.glb", (cleaned if write_recipe else None)
    if lowered.endswith(".json"):
        base = cleaned[: -len(".json")]
        return f"{base}.glb", (cleaned if write_recipe else None)
    if lowered.endswith(".glb"):
        base = cleaned[: -len(".glb")]
        return cleaned, (f"{base}.cru" if write_recipe else None)
    if lowered.endswith(".gltf"):
        base = cleaned[: -len(".gltf")]
        return f"{base}.glb", (f"{base}.cru" if write_recipe else None)

    return f"{cleaned}.glb", (f"{cleaned}.cru" if write_recipe else None)


def resolve_receive_file(target_path, scene_name="scene"):
    """Finds the .glb, .gltf, .cru, or .json file to receive from an exchange folder or explicit file path."""
    if not isinstance(target_path, str) or not target_path.strip():
        raise ValueError("No exchange folder or file path is set. Set Exchange path in the Crucible panel or Add-on Preferences.")
    if "\x00" in target_path:
        raise ValueError("Exchange path contains an invalid NUL byte.")
    cleaned = os.path.abspath(target_path.strip())

    if os.path.isdir(cleaned):
        stem = sanitize_filename_stem(scene_name, fallback="scene")
        preferred = [
            os.path.join(cleaned, f"{stem}.glb"),
            os.path.join(cleaned, f"{stem}.cru"),
            os.path.join(cleaned, f"{stem}.crucible.json"),
            os.path.join(cleaned, "scene.glb"),
            os.path.join(cleaned, "scene.cru"),
            os.path.join(cleaned, "scene.crucible.json"),
            os.path.join(cleaned, "scene.json"),
        ]
        for candidate in preferred:
            if os.path.isfile(candidate):
                return candidate
        entries = sorted(
            os.path.join(cleaned, entry)
            for entry in os.listdir(cleaned)
            if os.path.isfile(os.path.join(cleaned, entry)) and os.path.splitext(entry)[1].lower() in VALID_EXCHANGE_EXTENSIONS
        )
        if entries:
            return entries[0]
        raise ValueError(f"No .glb, .gltf, .cru, or .json file found in exchange folder '{cleaned}'. Send a scene first or choose a file.")

    if not os.path.isfile(cleaned):
        raise ValueError(f"Exchange file '{cleaned}' does not exist. Check the Exchange path or send a scene first.")
    extension = os.path.splitext(cleaned)[1].lower()
    if extension not in VALID_EXCHANGE_EXTENSIONS:
        raise ValueError(f"Unsupported exchange file '{cleaned}' ({extension or 'no extension'}). Expected .glb, .gltf, .cru, or .json.")
    return cleaned


# ---- Properties, collections, output, and materials sanitization ----

def _is_finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def sanitize_node_properties(raw_properties, extra_reserved=()):
    """Filters custom properties to the subset Crucible recipes and glTF extras.properties accept."""
    if not isinstance(raw_properties, dict):
        return None
    reserved = RESERVED_PROPERTY_KEYS | frozenset(extra_reserved)
    cleaned = {}
    for raw_key, value in raw_properties.items():
        if len(cleaned) >= MAXIMUM_NODE_PROPERTIES:
            break
        if not isinstance(raw_key, str) or not raw_key or len(raw_key) > MAXIMUM_PROPERTY_KEY_LENGTH:
            continue
        if raw_key in reserved or raw_key.startswith("_"):
            continue
        if isinstance(value, bool):
            cleaned[raw_key] = value
        elif _is_finite_number(value):
            cleaned[raw_key] = float(value) if isinstance(value, float) else int(value)
        elif isinstance(value, str):
            if len(value) <= MAXIMUM_PROPERTY_STRING_LENGTH:
                cleaned[raw_key] = value
        elif isinstance(value, (list, tuple)):
            if len(value) <= MAXIMUM_PROPERTY_VECTOR_LENGTH and all(_is_finite_number(item) for item in value):
                cleaned[raw_key] = [float(item) if isinstance(item, float) else int(item) for item in value]
    return cleaned or None


def sanitize_collections(raw_collections):
    """Normalizes collection records to Crucible's limits (<=32 collections, unique IDs, acyclic depth <=8)."""
    if not raw_collections:
        return []
    records = []
    seen_ids = set()
    for index, raw in enumerate(raw_collections):
        if len(records) >= MAXIMUM_COLLECTIONS:
            break
        if not isinstance(raw, dict):
            continue
        cid = sanitize_identifier(raw.get("id") or raw.get("label") or f"collection-{index}", max_length=MAXIMUM_COLLECTION_ID_LENGTH)
        if cid in seen_ids:
            continue
        seen_ids.add(cid)
        entry = {"id": cid}
        label = raw.get("label")
        if isinstance(label, str) and label.strip():
            entry["label"] = label.strip()[:MAXIMUM_COLLECTION_LABEL_LENGTH]
        if "visible" in raw:
            entry["visible"] = bool(raw["visible"])
        parent = raw.get("parent")
        if isinstance(parent, str) and parent.strip():
            entry["parent"] = parent.strip()[:MAXIMUM_COLLECTION_ID_LENGTH]
        records.append(entry)

    known_ids = {record["id"] for record in records}
    by_id = {record["id"]: record for record in records}
    for record in records:
        parent_id = record.get("parent")
        if parent_id is not None and parent_id not in known_ids:
            del record["parent"]
            continue
        chain = [record["id"]]
        cursor = parent_id
        while cursor is not None:
            if cursor in chain or len(chain) >= MAXIMUM_COLLECTION_DEPTH:
                del record["parent"]
                break
            chain.append(cursor)
            cursor = by_id[cursor].get("parent")
    return records


def normalize_output_record(width=1920, height=1080, fps=24, blender_unit="METERS"):
    """Normalizes scene resolution, fps, and unit name into Crucible's `output` block."""
    safe_width = max(MINIMUM_OUTPUT_SIDE, min(MAXIMUM_OUTPUT_SIDE, int(round(width))))
    safe_height = max(MINIMUM_OUTPUT_SIDE, min(MAXIMUM_OUTPUT_SIDE, int(round(height))))
    while safe_width * safe_height > MAXIMUM_OUTPUT_PIXELS and (safe_width > MINIMUM_OUTPUT_SIDE or safe_height > MINIMUM_OUTPUT_SIDE):
        safe_width = max(MINIMUM_OUTPUT_SIDE, safe_width // 2)
        safe_height = max(MINIMUM_OUTPUT_SIDE, safe_height // 2)
    safe_fps = max(1, min(MAXIMUM_OUTPUT_FPS, int(round(fps))))
    units = BLENDER_UNIT_TO_CRUCIBLE.get(str(blender_unit or "METERS").upper(), "m")
    return {"width": safe_width, "height": safe_height, "fps": safe_fps, "units": units}


def _clamp_unit_float(value, default=0.5):
    if not _is_finite_number(value):
        return default
    return max(0.0, min(1.0, float(value)))


def _clamp_color3(values, default=(0.5, 0.5, 0.5)):
    if not isinstance(values, (list, tuple)) or len(values) < 3:
        return list(default)
    return [_clamp_unit_float(values[axis], default[axis]) for axis in range(3)]


# ---- Binary GLB chunk helpers (pure Python) ----

def read_glb_chunks(glb_bytes):
    """Parses GLB v2 bytes into (gltf_dict, bin_bytes_or_none)."""
    if not isinstance(glb_bytes, (bytes, bytearray)) or len(glb_bytes) < 20:
        raise ValueError("Invalid GLB data: file is smaller than a 20-byte glTF binary header.")
    magic, version, total_length = struct.unpack_from("<III", glb_bytes, 0)
    if magic != GLB_MAGIC or version != GLB_VERSION:
        raise ValueError("Invalid GLB data: missing glTF 2.0 binary magic header.")
    if total_length > len(glb_bytes):
        raise ValueError("Invalid GLB data: declared length exceeds file size.")
    offset = 12
    json_dict = None
    bin_chunk = None
    while offset < total_length:
        if offset + 8 > total_length:
            raise ValueError("Invalid GLB data: truncated chunk header.")
        chunk_length, chunk_type = struct.unpack_from("<II", glb_bytes, offset)
        offset += 8
        if chunk_length > total_length - offset:
            raise ValueError("Invalid GLB data: chunk length exceeds declared total length.")
        chunk_data = bytes(glb_bytes[offset:offset + chunk_length])
        offset += chunk_length
        if chunk_type == GLB_CHUNK_JSON and json_dict is None:
            parsed_json = json.loads(chunk_data.decode("utf-8"))
            if not isinstance(parsed_json, dict):
                raise ValueError("Invalid GLB data: root JSON chunk must be an object.")
            json_dict = parsed_json
        elif chunk_type == GLB_CHUNK_BIN and bin_chunk is None:
            bin_chunk = chunk_data
    if json_dict is None:
        raise ValueError("Invalid GLB data: missing JSON chunk.")
    return json_dict, bin_chunk


def write_glb_chunks(gltf_dict, bin_chunk=None):
    """Serializes (gltf_dict, optional bin_chunk) back into valid 4-byte-aligned GLB v2 bytes."""
    json_bytes = json.dumps(gltf_dict, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "
    chunks = [struct.pack("<II", len(json_bytes), GLB_CHUNK_JSON) + json_bytes]
    if bin_chunk is not None:
        bin_bytes = bytes(bin_chunk)
        while len(bin_bytes) % 4 != 0:
            bin_bytes += b"\x00"
        chunks.append(struct.pack("<II", len(bin_bytes), GLB_CHUNK_BIN) + bin_bytes)
    payload = b"".join(chunks)
    header = struct.pack("<III", GLB_MAGIC, GLB_VERSION, 12 + len(payload))
    return header + payload


def augment_glb_extras_bytes(glb_bytes, node_collections=None, scene_collections=None):
    """Mirrors glTF node custom extras into `extras.properties` and attaches optional collection metadata."""
    gltf_dict, bin_chunk = read_glb_chunks(glb_bytes)
    node_collections = node_collections or {}
    changed = False

    for node in gltf_dict.get("nodes") or ():
        if not isinstance(node, dict):
            continue
        extras = node.get("extras")
        if isinstance(extras, dict):
            raw_custom = {key: value for key, value in extras.items() if key not in INTERNAL_GLB_EXTRAS_KEYS}
            props = sanitize_node_properties(raw_custom)
            if props and extras.get("properties") != props:
                extras["properties"] = props
                changed = True
        node_name = node.get("name")
        if node_name and node_name in node_collections:
            col_ids = [cid for cid in node_collections[node_name][:MAXIMUM_NODE_COLLECTIONS] if isinstance(cid, str) and cid]
            if col_ids:
                node_extras = node.setdefault("extras", {})
                if isinstance(node_extras, dict):
                    node_extras["crucibleCollections"] = col_ids
                    changed = True

    cleaned_collections = sanitize_collections(scene_collections)
    if cleaned_collections:
        scenes = gltf_dict.setdefault("scenes", [{"nodes": []}])
        if scenes and isinstance(scenes[0], dict):
            scene_extras = scenes[0].setdefault("extras", {})
            if isinstance(scene_extras, dict):
                scene_extras["crucibleCollections"] = cleaned_collections
                changed = True

    return write_glb_chunks(gltf_dict, bin_chunk) if changed else glb_bytes


def augment_glb_extras_file(glb_path, node_collections=None, scene_collections=None):
    """Reads `glb_path`, normalizes extras/collections metadata, and rewrites it if modified."""
    with open(glb_path, "rb") as handle:
        original = handle.read()
    updated = augment_glb_extras_bytes(original, node_collections=node_collections, scene_collections=scene_collections)
    if updated != original:
        with open(glb_path, "wb") as handle:
            handle.write(updated)


def read_glb_bridge_metadata(glb_path):
    """Reads Crucible collection and node property metadata embedded in a GLB file's extras."""
    if not str(glb_path).lower().endswith(".glb") or not os.path.isfile(glb_path):
        return {"collections": [], "node_collections": {}, "node_properties": {}}
    with open(glb_path, "rb") as handle:
        gltf_dict, _ = read_glb_chunks(handle.read())
    collections = []
    scenes = gltf_dict.get("scenes") or []
    if scenes and isinstance(scenes[0], dict):
        scene_extras = scenes[0].get("extras") or {}
        if isinstance(scene_extras, dict):
            collections = sanitize_collections(scene_extras.get("crucibleCollections") or [])
    node_collections = {}
    node_properties = {}
    for node in gltf_dict.get("nodes") or ():
        if not isinstance(node, dict):
            continue
        name = node.get("name")
        extras = node.get("extras")
        if not name or not isinstance(extras, dict):
            continue
        if isinstance(extras.get("crucibleCollections"), list):
            node_collections[name] = [str(cid) for cid in extras["crucibleCollections"][:MAXIMUM_NODE_COLLECTIONS]]
        props = sanitize_node_properties(extras.get("properties"))
        if props:
            node_properties[name] = props
    return {
        "collections": collections,
        "node_collections": node_collections,
        "node_properties": node_properties,
    }


# ---- crucible.scene v2 recipe builder (Blender -> Crucible) ----

def _inline_box_geometry_from_bounds(geometry_id, local_bounds):
    """Builds a self-contained inline crucible.scene v2 box/mesh geometry from Blender local bounds [(min), (max)]."""
    if not local_bounds or len(local_bounds) != 2:
        return {"id": geometry_id, "type": "box", "bevel": 0}
    min_b, max_b = local_bounds
    size_b = [max(1e-4, abs(float(max_b[axis]) - float(min_b[axis]))) for axis in range(3)]
    center_b = [(float(min_b[axis]) + float(max_b[axis])) * 0.5 for axis in range(3)]
    size_y = [size_b[0], size_b[2], size_b[1]]
    center_y = blender_to_crucible_point(center_b)

    is_unit = all(abs(axis_size - 1.0) <= 1e-5 for axis_size in size_y)
    is_centered = all(abs(coord) <= 1e-5 for coord in center_y)
    if is_centered:
        if is_unit:
            return {"id": geometry_id, "type": "box", "bevel": 0}
        return {"id": geometry_id, "type": "box", "width": size_y[0], "height": size_y[1], "depth": size_y[2], "bevel": 0}

    edits = []
    if not is_unit:
        edits.append({"op": "transform_selection", "select": {"all": True}, "scale": size_y})
    edits.append({"op": "translate", "select": {"all": True}, "offset": center_y})
    return {
        "id": geometry_id,
        "type": "mesh",
        "base": {"type": "box", "bevel": 0},
        "edits": edits,
    }


def _unique_id(preferred, used_ids, fallback="item"):
    base = sanitize_identifier(preferred, fallback=fallback)
    candidate = base
    suffix = 1
    while candidate in used_ids:
        tail = f"-{suffix}"
        candidate = f"{base[:128 - len(tail)]}{tail}"
        suffix += 1
    used_ids.add(candidate)
    return candidate


def build_crucible_recipe(snapshot):
    """Builds a self-contained inline crucible.scene v2 recipe dict from a pure-Python scene snapshot.

    Never emits file-path `asset.id` references; every geometry is an inline primitive or mesh record.
    """
    if not isinstance(snapshot, dict):
        raise ValueError("Scene snapshot must be a dictionary.")

    used_geo_ids = set()
    used_mat_ids = set()
    used_node_ids = set()
    material_id_map = {}
    materials = []

    for raw_mat in snapshot.get("materials") or ():
        source_name = raw_mat.get("id") or raw_mat.get("name") or "material"
        mat_id = _unique_id(source_name, used_mat_ids, fallback="material")
        material_id_map[source_name] = mat_id
        entry = {
            "id": mat_id,
            "color": _clamp_color3(raw_mat.get("color"), default=(0.8, 0.8, 0.8)),
            "metallic": _clamp_unit_float(raw_mat.get("metallic"), default=0.0),
            "roughness": _clamp_unit_float(raw_mat.get("roughness"), default=0.5),
        }
        emission = float(raw_mat.get("emission", 0.0)) if _is_finite_number(raw_mat.get("emission")) else 0.0
        if emission > 0.0:
            entry["emission"] = emission
            if raw_mat.get("emissiveColor") is not None:
                entry["emissiveColor"] = [max(0.0, float(channel)) for channel in raw_mat["emissiveColor"][:3]]
        opacity = _clamp_unit_float(raw_mat.get("opacity"), default=1.0)
        if opacity < 1.0:
            entry["opacity"] = opacity
        if raw_mat.get("doubleSided") is True:
            entry["doubleSided"] = True
        materials.append(entry)

    collections = sanitize_collections(snapshot.get("collections") or [])
    known_collection_ids = {col["id"] for col in collections}
    collection_name_to_id = {}
    for col in collections:
        collection_name_to_id[col["id"]] = col["id"]
        if "label" in col:
            collection_name_to_id[col["label"]] = col["id"]

    geometries = []
    geometry_id_by_key = {}
    nodes = []
    object_name_to_node_id = {}

    raw_objects = list(snapshot.get("objects") or ())
    for raw_obj in raw_objects:
        obj_name = raw_obj.get("name") or "object"
        object_name_to_node_id[obj_name] = _unique_id(obj_name, used_node_ids, fallback="node")

    for raw_obj in raw_objects:
        obj_name = raw_obj.get("name") or "object"
        node_id = object_name_to_node_id[obj_name]
        node = {
            "id": node_id,
            "translation": blender_to_crucible_point(raw_obj.get("location", (0.0, 0.0, 0.0))),
            "rotation": blender_to_crucible_quaternion(raw_obj.get("rotation_quaternion", (1.0, 0.0, 0.0, 0.0))),
            "scale": blender_to_crucible_scale(raw_obj.get("scale", (1.0, 1.0, 1.0))),
        }
        if raw_obj.get("label") and raw_obj["label"] != node_id:
            node["label"] = str(raw_obj["label"])[:256]
        parent_name = raw_obj.get("parent")
        if parent_name and parent_name in object_name_to_node_id:
            node["parent"] = object_name_to_node_id[parent_name]
        if raw_obj.get("visible") is False:
            node["visible"] = False

        if raw_obj.get("has_geometry"):
            geom_key = raw_obj.get("geometry_key") or obj_name
            if geom_key not in geometry_id_by_key:
                geom_id = _unique_id(geom_key, used_geo_ids, fallback="geo")
                geometry_id_by_key[geom_key] = geom_id
                geometries.append(_inline_box_geometry_from_bounds(geom_id, raw_obj.get("local_bounds")))
            node["geometry"] = geometry_id_by_key[geom_key]

            mat_name = raw_obj.get("material")
            if mat_name and mat_name in material_id_map:
                node["material"] = material_id_map[mat_name]
            else:
                if "default" not in material_id_map:
                    default_id = _unique_id("default", used_mat_ids, fallback="default")
                    material_id_map["default"] = default_id
                    materials.append({"id": default_id, "color": [0.8, 0.8, 0.8], "metallic": 0.0, "roughness": 0.5})
                node["material"] = material_id_map["default"]

        props = sanitize_node_properties(raw_obj.get("properties"))
        if props:
            node["properties"] = props

        node_cols = []
        for raw_col in raw_obj.get("collections") or ():
            cid = collection_name_to_id.get(raw_col)
            if cid and cid in known_collection_ids and cid not in node_cols:
                node_cols.append(cid)
            if len(node_cols) >= MAXIMUM_NODE_COLLECTIONS:
                break
        if node_cols:
            node["collections"] = node_cols

        nodes.append(node)

    recipe = {
        "format": CRUCIBLE_SCENE_FORMAT,
        "schemaVersion": CRUCIBLE_SCENE_SCHEMA_VERSION,
        "geometries": geometries,
        "materials": materials,
        "nodes": nodes,
    }
    if collections:
        recipe["collections"] = collections
    if snapshot.get("camera"):
        cam = snapshot["camera"]
        recipe["camera"] = blender_camera_to_crucible(
            cam.get("eye", (4.0, -5.0, 3.0)),
            cam.get("forward", (0.0, 1.0, 0.0)),
            cam.get("up", (0.0, 0.0, 1.0)),
            fov_degrees=cam.get("fov", 45.0),
            near=cam.get("near", 0.1),
            far=cam.get("far", 1000.0),
            projection=cam.get("projection", "PERSP"),
            ortho_scale=cam.get("ortho_scale"),
        )
    if snapshot.get("output"):
        out = snapshot["output"]
        recipe["output"] = normalize_output_record(
            width=out.get("width", 1920),
            height=out.get("height", 1080),
            fps=out.get("fps", 24),
            blender_unit=out.get("blender_unit", "METERS"),
        )
    return recipe


# ---- Pure-Python primitive mesh builders (Crucible Y-up -> Blender Z-up) ----

def _make_box_yup(bevel=0.0, width=1.0, height=1.0, depth=1.0):
    # Centered box [-w/2, w/2] x [-h/2, h/2] x [-d/2, d/2] in Y-up (converted to Z-up afterwards).
    hx = max(1e-6, float(width) * 0.5)
    hy = max(1e-6, float(height) * 0.5)
    hz = max(1e-6, float(depth) * 0.5)
    vertices = [
        (-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
        (-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz),
    ]
    faces = [
        (0, 3, 2, 1),
        (4, 5, 6, 7),
        (0, 1, 5, 4),
        (2, 3, 7, 6),
        (1, 2, 6, 5),
        (3, 0, 4, 7),
    ]
    return vertices, faces


def _make_plane_xz_yup(width=1.0, depth=1.0, segments=1):
    # v2 plane in XZ at y=0 facing +Y.
    steps = max(1, min(64, int(segments)))
    w_val = max(1e-6, float(width))
    d_val = max(1e-6, float(depth))
    vertices = []
    for row in range(steps + 1):
        z = (row / steps - 0.5) * d_val
        for col in range(steps + 1):
            x = (col / steps - 0.5) * w_val
            vertices.append((x, 0.0, z))
    faces = []
    stride = steps + 1
    for row in range(steps):
        for col in range(steps):
            corner_0 = row * stride + col
            corner_1 = corner_0 + 1
            corner_2 = corner_0 + stride + 1
            corner_3 = corner_0 + stride
            faces.append((corner_0, corner_3, corner_2, corner_1))
    return vertices, faces


def _make_grid_yup(segments=1):
    steps = max(1, min(64, int(segments)))
    vertices = []
    for row in range(steps + 1):
        y = 0.5 - row / steps
        for col in range(steps + 1):
            x = col / steps - 0.5
            vertices.append((x, y, 0.0))
    faces = []
    stride = steps + 1
    for row in range(steps):
        for col in range(steps):
            corner_0 = row * stride + col
            corner_1 = corner_0 + 1
            corner_2 = corner_0 + stride + 1
            corner_3 = corner_0 + stride
            faces.append((corner_0, corner_1, corner_2, corner_3))
    return vertices, faces


def _make_sphere_yup(segments=24, rings=16):
    segs = max(3, min(128, int(segments)))
    ring_count = max(2, min(128, int(rings)))
    vertices = [(0.0, 1.0, 0.0)]
    for ring in range(1, ring_count):
        phi = math.pi * ring / ring_count
        sin_p = math.sin(phi)
        cos_p = math.cos(phi)
        for seg in range(segs):
            theta = 2.0 * math.pi * seg / segs
            vertices.append((sin_p * math.cos(theta), cos_p, sin_p * math.sin(theta)))
    south = len(vertices)
    vertices.append((0.0, -1.0, 0.0))

    faces = []
    for seg in range(segs):
        nxt = (seg + 1) % segs
        faces.append((0, 1 + nxt, 1 + seg))
    for ring in range(ring_count - 2):
        row_a = 1 + ring * segs
        row_b = row_a + segs
        for seg in range(segs):
            nxt = (seg + 1) % segs
            faces.append((row_a + seg, row_a + nxt, row_b + nxt, row_b + seg))
    last_row = 1 + (ring_count - 2) * segs
    for seg in range(segs):
        nxt = (seg + 1) % segs
        faces.append((south, last_row + seg, last_row + nxt))
    return vertices, faces


def _make_icosphere_yup(subdivisions=2):
    subs = max(0, min(4, int(subdivisions)))
    golden = (1.0 + math.sqrt(5.0)) / 2.0
    raw = [
        (-1, golden, 0), (1, golden, 0), (-1, -golden, 0), (1, -golden, 0),
        (0, -1, golden), (0, 1, golden), (0, -1, -golden), (0, 1, -golden),
        (golden, 0, -1), (golden, 0, 1), (-golden, 0, -1), (-golden, 0, 1),
    ]
    vertices = []
    for x, y, z in raw:
        length = math.sqrt(x * x + y * y + z * z)
        vertices.append((x / length, y / length, z / length))
    faces = [
        (0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11),
        (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
        (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9),
        (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1),
    ]
    for _ in range(subs):
        midpoints = {}

        def midpoint(first, second):
            key = (first, second) if first < second else (second, first)
            if key in midpoints:
                return midpoints[key]
            mx = vertices[first][0] + vertices[second][0]
            my = vertices[first][1] + vertices[second][1]
            mz = vertices[first][2] + vertices[second][2]
            length = math.sqrt(mx * mx + my * my + mz * mz)
            vertex_index = len(vertices)
            vertices.append((mx / length, my / length, mz / length))
            midpoints[key] = vertex_index
            return vertex_index

        next_faces = []
        for vertex_a, vertex_b, vertex_c in faces:
            mid_ab = midpoint(vertex_a, vertex_b)
            mid_bc = midpoint(vertex_b, vertex_c)
            mid_ca = midpoint(vertex_c, vertex_a)
            next_faces.extend([
                (vertex_a, mid_ab, mid_ca),
                (vertex_b, mid_bc, mid_ab),
                (vertex_c, mid_ca, mid_bc),
                (mid_ab, mid_bc, mid_ca),
            ])
        faces = next_faces
    return vertices, faces


def _make_cone_yup(radius_top=0.0, radius_bottom=1.0, segments=32, height=1.0):
    segs = max(3, min(128, int(segments)))
    r_top = max(0.0, float(radius_top))
    r_bot = max(0.0, float(radius_bottom))
    half_h = max(1e-6, float(height) * 0.5)
    if r_top + r_bot <= 0.0:
        r_bot = 1.0
    vertices = []
    faces = []
    if r_top == 0.0:
        top_idx = 0
        vertices.append((0.0, half_h, 0.0))
        bot_start = 1
        for seg in range(segs):
            angle = 2.0 * math.pi * seg / segs
            vertices.append((r_bot * math.cos(angle), -half_h, r_bot * math.sin(angle)))
        bot_center = len(vertices)
        vertices.append((0.0, -half_h, 0.0))
        for seg in range(segs):
            nxt = (seg + 1) % segs
            faces.append((top_idx, bot_start + nxt, bot_start + seg))
            faces.append((bot_center, bot_start + seg, bot_start + nxt))
    elif r_bot == 0.0:
        bot_idx = 0
        vertices.append((0.0, -half_h, 0.0))
        top_start = 1
        for seg in range(segs):
            angle = 2.0 * math.pi * seg / segs
            vertices.append((r_top * math.cos(angle), half_h, r_top * math.sin(angle)))
        top_center = len(vertices)
        vertices.append((0.0, half_h, 0.0))
        for seg in range(segs):
            nxt = (seg + 1) % segs
            faces.append((bot_idx, top_start + seg, top_start + nxt))
            faces.append((top_center, top_start + nxt, top_start + seg))
    else:
        for seg in range(segs):
            angle = 2.0 * math.pi * seg / segs
            vertices.append((r_top * math.cos(angle), half_h, r_top * math.sin(angle)))
        for seg in range(segs):
            angle = 2.0 * math.pi * seg / segs
            vertices.append((r_bot * math.cos(angle), -half_h, r_bot * math.sin(angle)))
        top_center = len(vertices)
        vertices.append((0.0, half_h, 0.0))
        bot_center = len(vertices)
        vertices.append((0.0, -half_h, 0.0))
        for seg in range(segs):
            nxt = (seg + 1) % segs
            faces.append((seg, nxt, segs + nxt, segs + seg))
            faces.append((top_center, nxt, seg))
            faces.append((bot_center, segs + seg, segs + nxt))
    return vertices, faces


def _make_capsule_yup(radius=0.25, height=1.0, segments=24, rings=6):
    rad = max(1e-4, float(radius))
    total_h = max(2.0 * rad, float(height))
    half_barrel = max(0.0, (total_h - 2.0 * rad) * 0.5)
    segs = max(3, min(128, int(segments)))
    ring_steps = max(2, min(64, int(rings)))
    profile = []
    for step in range(ring_steps + 1):
        phi = (step / ring_steps) * (math.pi * 0.5)
        profile.append((half_barrel + rad * math.cos(phi), rad * math.sin(phi)))
    for step in range(0 if half_barrel > 0.0 else 1, ring_steps + 1):
        phi = math.pi * 0.5 + (step / ring_steps) * (math.pi * 0.5)
        profile.append((-half_barrel + rad * math.cos(phi), rad * math.sin(phi)))

    vertices = [(0.0, total_h * 0.5, 0.0)]
    for y_val, ring_r in profile[1:-1]:
        for seg in range(segs):
            angle = 2.0 * math.pi * seg / segs
            vertices.append((ring_r * math.cos(angle), y_val, ring_r * math.sin(angle)))
    south = len(vertices)
    vertices.append((0.0, -total_h * 0.5, 0.0))

    middle_rings = len(profile) - 2
    faces = []
    for seg in range(segs):
        nxt = (seg + 1) % segs
        faces.append((0, 1 + nxt, 1 + seg))
    for ring in range(middle_rings - 1):
        row_a = 1 + ring * segs
        row_b = row_a + segs
        for seg in range(segs):
            nxt = (seg + 1) % segs
            faces.append((row_a + seg, row_a + nxt, row_b + nxt, row_b + seg))
    last_row = 1 + (middle_rings - 1) * segs
    for seg in range(segs):
        nxt = (seg + 1) % segs
        faces.append((south, last_row + seg, last_row + nxt))
    return vertices, faces


def _make_torus_yup(tube_radius=0.08, segments=32, sides=16):
    segs = max(3, min(128, int(segments)))
    side_count = max(3, min(64, int(sides)))
    minor = max(1e-4, float(tube_radius))
    vertices = []
    for seg in range(segs):
        angle = 2.0 * math.pi * seg / segs
        ca, sa = math.cos(angle), math.sin(angle)
        for side in range(side_count):
            tube_angle = 2.0 * math.pi * side / side_count
            radial = 1.0 + minor * math.cos(tube_angle)
            vertices.append((radial * ca, radial * sa, minor * math.sin(tube_angle)))
    faces = []
    for seg in range(segs):
        next_seg = (seg + 1) % segs
        for side in range(side_count):
            next_side = (side + 1) % side_count
            corner_0 = seg * side_count + side
            corner_1 = next_seg * side_count + side
            corner_2 = next_seg * side_count + next_side
            corner_3 = seg * side_count + next_side
            faces.append((corner_0, corner_1, corner_2, corner_3))
    return vertices, faces


def _make_circle_yup(segments=32, inner_radius=0.0):
    segs = max(3, min(128, int(segments)))
    inner = max(0.0, min(0.999, float(inner_radius)))
    vertices = []
    faces = []
    if inner > 0.0:
        for seg in range(segs):
            angle = 2.0 * math.pi * seg / segs
            vertices.append((inner * math.cos(angle), inner * math.sin(angle), 0.0))
        for seg in range(segs):
            angle = 2.0 * math.pi * seg / segs
            vertices.append((math.cos(angle), math.sin(angle), 0.0))
        for seg in range(segs):
            nxt = (seg + 1) % segs
            faces.append((seg, segs + seg, segs + nxt, nxt))
    else:
        vertices.append((0.0, 0.0, 0.0))
        for seg in range(segs):
            angle = 2.0 * math.pi * seg / segs
            vertices.append((math.cos(angle), math.sin(angle), 0.0))
        for seg in range(segs):
            nxt = (seg + 1) % segs
            faces.append((0, 1 + seg, 1 + nxt))
    return vertices, faces


def _is_select_all(select_rule):
    return select_rule == "all" or (isinstance(select_rule, dict) and select_rule.get("all") is True)


def _apply_simple_edits_yup(vertices, edits):
    """Applies basic inline transform_selection / translate edits to Y-up vertices."""
    verts = list(vertices)
    notes = []
    for edit in edits or ():
        if not isinstance(edit, dict):
            continue
        op = edit.get("op")
        select_rule = edit.get("select", {"all": True})
        if op == "transform_selection" and _is_select_all(select_rule):
            scale = edit.get("scale", 1.0)
            if isinstance(scale, (int, float)):
                sx = sy = sz = float(scale)
            else:
                sx, sy, sz = (float(scale[0]), float(scale[1]), float(scale[2]))
            pivot = edit.get("pivot", (0.0, 0.0, 0.0))
            px, py, pz = (float(pivot[0]), float(pivot[1]), float(pivot[2]))
            verts = [((vx - px) * sx + px, (vy - py) * sy + py, (vz - pz) * sz + pz) for vx, vy, vz in verts]
        elif op == "translate" and _is_select_all(select_rule):
            offset_x, offset_y, offset_z = (float(component) for component in edit.get("offset", (0.0, 0.0, 0.0)))
            verts = [(vx + offset_x, vy + offset_y, vz + offset_z) for vx, vy, vz in verts]
        else:
            notes.append(f"procedural mesh edit '{op}' was approximated by its base shape")
    return verts, notes


def build_primitive_mesh_data(geometry_def, schema_version=1):
    """Generates Blender Z-up `(vertices, faces, notes)` for a crucible.scene geometry definition."""
    if not isinstance(geometry_def, dict):
        raise ValueError("Geometry definition must be an object.")
    geo_type = geometry_def.get("type", "box")
    notes = []

    if geo_type == "mesh":
        base = geometry_def.get("base") or {"type": "box"}
        vertices_y, faces, base_notes = build_primitive_mesh_data_yup(base, schema_version=schema_version)
        notes.extend(base_notes)
        vertices_y, edit_notes = _apply_simple_edits_yup(vertices_y, geometry_def.get("edits"))
        notes.extend(edit_notes)
        if geometry_def.get("stack"):
            notes.append(f"mesh '{geometry_def.get('id', '')}' stack modifiers were approximated by its base shape")
    else:
        vertices_y, faces, base_notes = build_primitive_mesh_data_yup(geometry_def, schema_version=schema_version)
        notes.extend(base_notes)

    vertices_b = [tuple(crucible_to_blender_point(vertex)) for vertex in vertices_y]
    return vertices_b, faces, notes


def build_primitive_mesh_data_yup(geometry_def, schema_version=1):
    """Generates Crucible Y-up `(vertices, faces, notes)` for a v1 or v2 primitive definition."""
    geo_type = geometry_def.get("type", "box")
    notes = []
    if geo_type in ("box", "cube"):
        verts, faces = _make_box_yup(
            geometry_def.get("bevel", 0.0),
            width=geometry_def.get("width", 1.0),
            height=geometry_def.get("height", 1.0),
            depth=geometry_def.get("depth", 1.0),
        )
    elif geo_type == "grid":
        verts, faces = _make_grid_yup(geometry_def.get("segments", 16))
    elif geo_type == "plane":
        if schema_version == 2 or "width" in geometry_def or "depth" in geometry_def:
            verts, faces = _make_plane_xz_yup(
                width=geometry_def.get("width", 1.0),
                depth=geometry_def.get("depth", 1.0),
                segments=geometry_def.get("segments", 1),
            )
        else:
            verts, faces = _make_grid_yup(geometry_def.get("segments", 16))
    elif geo_type == "sphere":
        radius = float(geometry_def.get("radius", 1.0))
        verts, faces = _make_sphere_yup(geometry_def.get("segments", 32), geometry_def.get("rings", 16))
        if radius != 1.0:
            verts = [(vx * radius, vy * radius, vz * radius) for vx, vy, vz in verts]
    elif geo_type == "icoSphere":
        radius = float(geometry_def.get("radius", 1.0))
        verts, faces = _make_icosphere_yup(geometry_def.get("subdivisions", 2))
        if radius != 1.0:
            verts = [(vx * radius, vy * radius, vz * radius) for vx, vy, vz in verts]
    elif geo_type == "cylinder":
        default_radius = 0.5 if schema_version == 2 else 1.0
        radius = float(geometry_def.get("radius", default_radius))
        height = float(geometry_def.get("height", 1.0))
        verts, faces = _make_cone_yup(radius, radius, geometry_def.get("segments", 32), height=height)
    elif geo_type == "cone":
        default_bottom = 0.5 if schema_version == 2 else 1.0
        verts, faces = _make_cone_yup(
            geometry_def.get("radiusTop", 0.0),
            geometry_def.get("radiusBottom", default_bottom),
            geometry_def.get("segments", 32),
            height=geometry_def.get("height", 1.0),
        )
    elif geo_type == "capsule":
        verts, faces = _make_capsule_yup(
            radius=geometry_def.get("radius", 0.25),
            height=geometry_def.get("height", 1.0),
            segments=geometry_def.get("segments", 24),
            rings=geometry_def.get("rings", 6),
        )
    elif geo_type == "torus":
        verts, faces = _make_torus_yup(geometry_def.get("tubeRadius", 0.08), geometry_def.get("segments", 32), geometry_def.get("sides", 16))
    elif geo_type == "circle":
        verts, faces = _make_circle_yup(geometry_def.get("segments", 32), geometry_def.get("innerRadius", 0.0))
    else:
        verts, faces = _make_box_yup(0.0)
        notes.append(f"geometry type '{geo_type}' is procedural-only; imported as a unit box placeholder")
    return verts, faces, notes


# ---- crucible.scene recipe parser (Crucible -> Blender) ----

def parse_crucible_recipe(data, recipe_directory=None):
    """Parses a crucible.scene JSON payload into a normalized Blender-ready import plan.

    If the payload explicitly names a relative sidecar `.glb` / `.gltf` file (`glb` or `assetFile`),
    resolves it strictly inside `recipe_directory` (refusing `..` traversal or absolute paths).
    """
    if not isinstance(data, dict):
        raise ValueError("Crucible recipe JSON must be a JSON object.")

    sidecar_path = data.get("glb") or data.get("assetFile")
    resolved_glb = None
    if sidecar_path is not None:
        if recipe_directory is None:
            raise ValueError("Recipe names a sidecar file, but no recipe directory was provided to resolve it safely.")
        resolved_glb = resolve_exchange_file(recipe_directory, sidecar_path, allowed_extensions=VALID_GLTF_EXTENSIONS)

    fmt = data.get("format")
    version = data.get("schemaVersion")
    if fmt != CRUCIBLE_SCENE_FORMAT:
        if resolved_glb is None:
            raise ValueError(f"Expected format {CRUCIBLE_SCENE_FORMAT!r}, got {fmt!r}.")
    elif version not in SUPPORTED_RECIPE_VERSIONS:
        raise ValueError(f"Unsupported crucible.scene schemaVersion {version!r}; expected 1 or 2.")

    schema_ver = version if version in SUPPORTED_RECIPE_VERSIONS else 1
    notes = []
    geometries = {}
    for raw_geo in data.get("geometries") or ():
        if not isinstance(raw_geo, dict) or not raw_geo.get("id"):
            continue
        gid = str(raw_geo["id"])
        vertices, faces, geo_notes = build_primitive_mesh_data(raw_geo, schema_version=schema_ver)
        notes.extend(geo_notes)
        geometries[gid] = {
            "id": gid,
            "definition": raw_geo,
            "vertices": vertices,
            "faces": faces,
        }

    materials = {}
    for raw_mat in data.get("materials") or ():
        if not isinstance(raw_mat, dict) or not raw_mat.get("id"):
            continue
        mid = str(raw_mat["id"])
        materials[mid] = {
            "id": mid,
            "color": _clamp_color3(raw_mat.get("color"), default=(0.5, 0.5, 0.5)),
            "metallic": _clamp_unit_float(raw_mat.get("metallic"), default=0.0),
            "roughness": _clamp_unit_float(raw_mat.get("roughness"), default=0.5),
            "emission": float(raw_mat.get("emission", 0.0)) if _is_finite_number(raw_mat.get("emission")) else 0.0,
            "emissiveColor": _clamp_color3(raw_mat.get("emissiveColor"), default=_clamp_color3(raw_mat.get("color"), default=(1.0, 1.0, 1.0))),
            "opacity": _clamp_unit_float(raw_mat.get("opacity"), default=1.0),
            "doubleSided": bool(raw_mat.get("doubleSided", False)),
        }

    collections = sanitize_collections(data.get("collections") or [])

    nodes = []
    for raw_node in data.get("nodes") or ():
        if not isinstance(raw_node, dict) or not raw_node.get("id"):
            continue
        node_id = str(raw_node["id"])
        if isinstance(raw_node.get("asset"), dict) and raw_node["asset"].get("id"):
            notes.append(f"node '{node_id}' references a catalog asset ID ({raw_node['asset']['id'][:12]}...); inline primitive/mesh or .glb export is needed for full geometry")
        geometry_id = raw_node.get("geometry")
        if geometry_id is None and isinstance(raw_node.get("geo"), dict):
            inline_gid = f"__geo_{node_id}"
            suffix = 1
            while inline_gid in geometries:
                inline_gid = f"__geo_{node_id}_{suffix}"
                suffix += 1
            vertices, faces, geo_notes = build_primitive_mesh_data(raw_node["geo"], schema_version=schema_ver)
            notes.extend(geo_notes)
            geometries[inline_gid] = {
                "id": inline_gid,
                "definition": raw_node["geo"],
                "vertices": vertices,
                "faces": faces,
            }
            geometry_id = inline_gid

        translation = crucible_to_blender_point(raw_node.get("translation", (0.0, 0.0, 0.0)))
        rotation = crucible_to_blender_quaternion(raw_node.get("rotation", (0.0, 0.0, 0.0, 1.0)))
        scale = crucible_to_blender_scale(raw_node.get("scale", (1.0, 1.0, 1.0)))
        props = sanitize_node_properties(raw_node.get("properties"))
        node_cols = [str(cid) for cid in (raw_node.get("collections") or ())[:MAXIMUM_NODE_COLLECTIONS]]
        nodes.append({
            "id": node_id,
            "label": str(raw_node.get("label") or node_id),
            "parent": raw_node.get("parent"),
            "location": translation,
            "rotation_quaternion": rotation,
            "scale": scale,
            "geometry": geometry_id,
            "material": raw_node.get("material"),
            "visible": raw_node.get("visible", True) is not False,
            "properties": props or {},
            "collections": node_cols,
        })

    output = data.get("output") if isinstance(data.get("output"), dict) else None
    camera_raw = data.get("camera") if isinstance(data.get("camera"), dict) else None
    camera = None
    if camera_raw:
        out_w = int(output.get("width", 1920)) if output else 1920
        out_h = int(output.get("height", 1080)) if output else 1080
        camera = crucible_camera_to_blender(camera_raw, width=out_w, height=out_h)

    return {
        "glb_path": resolved_glb,
        "geometries": geometries,
        "materials": materials,
        "collections": collections,
        "nodes": nodes,
        "camera": camera,
        "output": output,
        "notes": notes,
    }
