"""Blender operators and 3D Viewport sidebar panel for two-way Crucible exchange."""
import json
import math
import os
import re

import bpy
from mathutils import Vector

from . import blender_conversions as conversions
from . import crucible_exchange as exchange

MESH_LIKE_TYPES = ("MESH", "CURVE", "SURFACE", "FONT", "META")


class CrucibleBridgeSettings(bpy.types.PropertyGroup):
    exchange_path: bpy.props.StringProperty(
        name="Exchange Path",
        description="Folder or file path (.glb, .cru, or .json) used when sending to or receiving from Crucible",
        default="",
        subtype="FILE_PATH",
    )
    selected_only: bpy.props.BoolProperty(
        name="Selected Only",
        description="Send only the active selection instead of the whole scene",
        default=False,
    )
    write_recipe: bpy.props.BoolProperty(
        name="Write .cru",
        description="Also write a self-contained inline crucible.scene v2 (.cru) recipe alongside the exported .glb",
        default=True,
    )


def _expand_blender_path(path):
    if not path:
        return ""
    abspath = getattr(getattr(bpy, "path", None), "abspath", None)
    return abspath(path) if callable(abspath) else path


def _preferences_exchange_directory():
    addons = getattr(getattr(bpy.context, "preferences", None), "addons", None)
    enabled = addons.get(__package__) if addons is not None else None
    preferences = getattr(enabled, "preferences", None)
    return getattr(preferences, "exchange_directory", "") if preferences is not None else ""


def resolve_exchange_target(scene, explicit_filepath=""):
    """Resolves the active exchange folder or file path from operator, scene, preferences, or environment."""
    if isinstance(explicit_filepath, str) and explicit_filepath.strip():
        return _expand_blender_path(explicit_filepath.strip())
    bridge = getattr(scene, "crucible_bridge", None)
    scene_path = getattr(bridge, "exchange_path", "") if bridge is not None else ""
    if isinstance(scene_path, str) and scene_path.strip():
        return _expand_blender_path(scene_path.strip())
    pref_path = _preferences_exchange_directory()
    if isinstance(pref_path, str) and pref_path.strip():
        return _expand_blender_path(pref_path.strip())
    env_path = os.environ.get("CRUCIBLE_EXCHANGE_DIR", "").strip()
    if env_path:
        return _expand_blender_path(env_path)
    return ""


def _operator_option_is_set(operator, field_name):
    properties = getattr(operator, "properties", None)
    is_property_set = getattr(properties, "is_property_set", None)
    if callable(is_property_set):
        return bool(is_property_set(field_name))
    options = getattr(operator, "options", None)
    is_set = getattr(options, "is_set", None)
    return bool(is_set(field_name)) if callable(is_set) else False


def _collect_collections(root_collection):
    """Collects non-root collections and object->collection memberships from `root_collection`."""
    collections = []
    object_collections = {}
    if root_collection is None:
        return collections, object_collections

    def walk(collection, parent_id):
        for child in getattr(collection, "children", ()):
            child_id = exchange.sanitize_identifier(child.name, max_length=exchange.MAXIMUM_COLLECTION_ID_LENGTH)
            visible = not bool(getattr(child, "hide_viewport", False))
            record = {"id": child_id, "label": child.name, "visible": visible}
            if parent_id is not None:
                record["parent"] = parent_id
            collections.append(record)
            for member in getattr(child, "objects", ()):
                object_collections.setdefault(member.name, []).append(child_id)
            walk(child, child_id)

    walk(root_collection, None)
    return collections, object_collections


def _extract_material_snapshot(material):
    """Extracts flat PBR values from a Blender material without touching shader look defaults."""
    color = [0.8, 0.8, 0.8]
    metallic = float(getattr(material, "metallic", 0.0))
    roughness = float(getattr(material, "roughness", 0.5))
    emission = 0.0
    emissive_color = None
    opacity = 1.0
    double_sided = not bool(getattr(material, "use_backface_culling", False))

    diffuse = getattr(material, "diffuse_color", None)
    if diffuse is not None and len(diffuse) >= 3:
        color = [float(diffuse[0]), float(diffuse[1]), float(diffuse[2])]
        if len(diffuse) >= 4:
            opacity = float(diffuse[3])

    node_tree = getattr(material, "node_tree", None)
    if node_tree is not None:
        principled = next((node for node in node_tree.nodes if getattr(node, "type", None) == "BSDF_PRINCIPLED"), None)
        if principled is not None:
            inputs = principled.inputs
            if "Base Color" in inputs:
                base_val = inputs["Base Color"].default_value
                color = [float(base_val[0]), float(base_val[1]), float(base_val[2])]
            if "Metallic" in inputs:
                metallic = float(inputs["Metallic"].default_value)
            if "Roughness" in inputs:
                roughness = float(inputs["Roughness"].default_value)
            if "Alpha" in inputs:
                opacity = float(inputs["Alpha"].default_value)
            if "Emission Strength" in inputs:
                emission = float(inputs["Emission Strength"].default_value)
            if "Emission Color" in inputs:
                em_val = inputs["Emission Color"].default_value
                emissive_color = [float(em_val[0]), float(em_val[1]), float(em_val[2])]

    return {
        "name": material.name,
        "color": color,
        "metallic": metallic,
        "roughness": roughness,
        "emission": emission,
        "emissiveColor": emissive_color,
        "opacity": opacity,
        "doubleSided": double_sided,
    }


def _object_local_trs(blender_object):
    """Reads local (location, quaternion_wxyz, scale) from a Blender object cleanly."""
    matrix_local = getattr(blender_object, "matrix_local", None)
    if matrix_local is not None and hasattr(matrix_local, "decompose"):
        location, rotation, scale = matrix_local.decompose()
        return (tuple(location), tuple(rotation), tuple(scale))
    location = tuple(getattr(blender_object, "location", (0.0, 0.0, 0.0)))
    rotation_mode = getattr(blender_object, "rotation_mode", "XYZ")
    if rotation_mode == "QUATERNION":
        rotation = tuple(getattr(blender_object, "rotation_quaternion", (1.0, 0.0, 0.0, 0.0)))
    elif hasattr(getattr(blender_object, "rotation_euler", None), "to_quaternion"):
        rotation = tuple(blender_object.rotation_euler.to_quaternion())
    else:
        rotation = (1.0, 0.0, 0.0, 0.0)
    scale = tuple(getattr(blender_object, "scale", (1.0, 1.0, 1.0)))
    return location, rotation, scale


def _object_world_trs(blender_object):
    """Reads world (location, quaternion_wxyz, scale) for objects whose parent is omitted."""
    matrix_world = getattr(blender_object, "matrix_world", None)
    if matrix_world is not None and hasattr(matrix_world, "decompose"):
        location, rotation, scale = matrix_world.decompose()
        return (tuple(location), tuple(rotation), tuple(scale))
    return _object_local_trs(blender_object)


def _object_geometry_key(blender_object):
    """Returns a geometry sharing key that stays per-object when modifiers are active."""
    modifiers = getattr(blender_object, "modifiers", ())
    has_active_modifier = any(
        bool(getattr(modifier, "show_viewport", False) or getattr(modifier, "show_render", False))
        for modifier in modifiers
    )
    if has_active_modifier:
        return blender_object.name
    return getattr(getattr(blender_object, "data", None), "name", None) or blender_object.name


def _object_local_bounds(blender_object):
    bound_box = getattr(blender_object, "bound_box", None)
    if not bound_box:
        return None
    points = [tuple(float(coord) for coord in corner) for corner in bound_box]
    min_corner = [min(point[axis] for point in points) for axis in range(3)]
    max_corner = [max(point[axis] for point in points) for axis in range(3)]
    return (min_corner, max_corner)


def _object_custom_properties(blender_object):
    items = getattr(blender_object, "items", None)
    if not callable(items):
        return {}
    raw = {}
    for key, value in items():
        if hasattr(value, "to_list"):
            value = value.to_list()
        elif hasattr(value, "to_dict"):
            continue
        raw[key] = value
    return raw


def _collect_scene_snapshot(scene, objects_to_export):
    """Collects a pure-Python snapshot of Blender objects, materials, collections, camera, and output."""
    collections, object_collections = _collect_collections(getattr(scene, "collection", None))
    materials_seen = {}
    materials = []
    object_records = []

    exported_names = {
        blender_object.name
        for blender_object in objects_to_export
        if getattr(blender_object, "type", "EMPTY") not in ("CAMERA", "LIGHT")
    }

    for blender_object in objects_to_export:
        obj_type = getattr(blender_object, "type", "EMPTY")
        if obj_type in ("CAMERA", "LIGHT"):
            continue
        has_geometry = obj_type in MESH_LIKE_TYPES
        parent_obj = getattr(blender_object, "parent", None)
        parent_in_export = parent_obj is not None and parent_obj.name in exported_names
        if parent_in_export:
            location, rotation_wxyz, scale = _object_local_trs(blender_object)
            exported_parent = parent_obj.name
        else:
            location, rotation_wxyz, scale = _object_world_trs(blender_object)
            exported_parent = None
        material_name = None
        if has_geometry:
            slots = getattr(blender_object, "material_slots", ())
            first_mat = slots[0].material if slots else None
            if first_mat is not None:
                material_name = first_mat.name
                if material_name not in materials_seen:
                    materials_seen[material_name] = True
                    materials.append(_extract_material_snapshot(first_mat))

        object_records.append({
            "name": blender_object.name,
            "label": blender_object.name,
            "parent": exported_parent,
            "location": location,
            "rotation_quaternion": rotation_wxyz,
            "scale": scale,
            "has_geometry": has_geometry,
            "geometry_key": _object_geometry_key(blender_object) if has_geometry else blender_object.name,
            "local_bounds": _object_local_bounds(blender_object) if has_geometry else None,
            "material": material_name,
            "visible": not bool(getattr(blender_object, "hide_viewport", False)),
            "properties": _object_custom_properties(blender_object),
            "collections": object_collections.get(blender_object.name, []),
        })

    render = getattr(scene, "render", None)
    scale_pct = float(getattr(render, "resolution_percentage", 100)) / 100.0 if render else 1.0
    width = max(1, int(getattr(render, "resolution_x", 1920) * scale_pct)) if render else 1920
    height = max(1, int(getattr(render, "resolution_y", 1080) * scale_pct)) if render else 1080
    fps = int(getattr(render, "fps", 24)) if render else 24
    unit_settings = getattr(scene, "unit_settings", None)
    blender_unit = getattr(unit_settings, "length_unit", "METERS") if unit_settings else "METERS"

    camera_snapshot = None
    camera_obj = getattr(scene, "camera", None)
    if camera_obj is not None and getattr(camera_obj, "data", None) is not None:
        cam_data = camera_obj.data
        world_matrix = camera_obj.matrix_world
        eye = tuple(world_matrix.translation)
        forward = tuple((world_matrix.to_3x3() @ Vector((0.0, 0.0, -1.0))).normalized())
        up = tuple((world_matrix.to_3x3() @ Vector((0.0, 1.0, 0.0))).normalized())
        fov_deg = 45.0
        if getattr(cam_data, "type", "PERSP") == "PERSP":
            sensor_width = conversions.effective_horizontal_sensor_width(
                cam_data.sensor_fit, cam_data.sensor_width, cam_data.sensor_height, width, height,
            )
            fov_deg = conversions.vertical_fov_degrees(sensor_width, cam_data.lens, width, height)
        camera_snapshot = {
            "eye": eye,
            "forward": forward,
            "up": up,
            "fov": fov_deg,
            "near": float(getattr(cam_data, "clip_start", 0.1)),
            "far": float(getattr(cam_data, "clip_end", 1000.0)),
            "projection": getattr(cam_data, "type", "PERSP"),
            "ortho_scale": float(getattr(cam_data, "ortho_scale", 10.0)),
        }

    return {
        "objects": object_records,
        "collections": collections,
        "materials": materials,
        "camera": camera_snapshot,
        "output": {"width": width, "height": height, "fps": fps, "blender_unit": blender_unit},
    }, collections, object_collections


def _ensure_blender_collections(scene, collection_records):
    """Creates or reuses Blender collections from Crucible collection records."""
    created = {}
    root = scene.collection
    for record in collection_records or ():
        cid = record["id"]
        label = record.get("label") or cid
        collection = bpy.data.collections.get(label) or bpy.data.collections.get(cid)
        if collection is None:
            collection = bpy.data.collections.new(label)
            root.children.link(collection)
        if record.get("visible") is False:
            collection.hide_viewport = True
            collection.hide_render = True
        created[cid] = collection

    for record in collection_records or ():
        parent_id = record.get("parent")
        if not parent_id or parent_id not in created:
            continue
        child_col = created[record["id"]]
        parent_col = created[parent_id]
        if child_col.name not in parent_col.children:
            if child_col.name in root.children:
                root.children.unlink(child_col)
            parent_col.children.link(child_col)
    return created


def _assign_object_collections(blender_object, collection_ids, collection_map, fallback_collection):
    if not collection_ids:
        if blender_object.name not in fallback_collection.objects:
            fallback_collection.objects.link(blender_object)
        return
    linked_any = False
    for cid in collection_ids:
        target_collection = collection_map.get(cid)
        if target_collection is None:
            target_collection = bpy.data.collections.new(cid)
            fallback_collection.children.link(target_collection)
            collection_map[cid] = target_collection
        if blender_object.name not in target_collection.objects:
            target_collection.objects.link(blender_object)
        linked_any = True
    if linked_any and blender_object.name in fallback_collection.objects:
        fallback_collection.objects.unlink(blender_object)


def _object_crucible_collections(scene_object, node_collections):
    """Resolves collection IDs from direct extras on the object, exact name, or suffixed duplicate base name."""
    if "crucibleCollections" in scene_object:
        raw_cols = scene_object["crucibleCollections"]
        if hasattr(raw_cols, "to_list"):
            raw_cols = raw_cols.to_list()
        if isinstance(raw_cols, (list, tuple)):
            return [str(cid) for cid in raw_cols if isinstance(cid, str) and cid]
    if scene_object.name in node_collections:
        return node_collections[scene_object.name]
    base_name = re.sub(r"\.\d{3,}$", "", scene_object.name)
    if base_name != scene_object.name and base_name in node_collections:
        return node_collections[base_name]
    return []


def _unpack_object_extras_properties(blender_object):
    """Unpacks glTF `extras.properties` IDPropertyGroup onto direct custom properties on `blender_object`."""
    if "crucibleCollections" in blender_object:
        del blender_object["crucibleCollections"]
    if "properties" not in blender_object:
        return
    raw_group = blender_object["properties"]
    if hasattr(raw_group, "to_dict"):
        entries = raw_group.to_dict()
    elif isinstance(raw_group, dict):
        entries = raw_group
    else:
        return
    for key, value in entries.items():
        if key not in exchange.RESERVED_PROPERTY_KEYS and isinstance(key, str) and key:
            blender_object[key] = value
    del blender_object["properties"]


def _apply_received_glb_metadata(scene, new_objects, metadata):
    """Applies preserved custom properties and collection placement to objects imported from GLB."""
    collection_map = _ensure_blender_collections(scene, metadata.get("collections") or ())
    node_collections = metadata.get("node_collections") or {}
    for scene_object in new_objects:
        col_ids = _object_crucible_collections(scene_object, node_collections)
        _unpack_object_extras_properties(scene_object)
        if col_ids:
            _assign_object_collections(scene_object, col_ids, collection_map, scene.collection)


def _create_blender_material(mat_record):
    material = bpy.data.materials.new(mat_record["id"])
    material.use_nodes = True
    color = mat_record["color"]
    opacity = mat_record["opacity"]
    material.diffuse_color = (color[0], color[1], color[2], opacity)
    material.metallic = mat_record["metallic"]
    material.roughness = mat_record["roughness"]
    material.use_backface_culling = not mat_record.get("doubleSided", False)
    node_tree = getattr(material, "node_tree", None)
    if node_tree is not None:
        principled = next((node for node in node_tree.nodes if getattr(node, "type", None) == "BSDF_PRINCIPLED"), None)
        if principled is not None:
            inputs = principled.inputs
            if "Base Color" in inputs:
                inputs["Base Color"].default_value = (color[0], color[1], color[2], 1.0)
            if "Metallic" in inputs:
                inputs["Metallic"].default_value = mat_record["metallic"]
            if "Roughness" in inputs:
                inputs["Roughness"].default_value = mat_record["roughness"]
            if "Alpha" in inputs:
                inputs["Alpha"].default_value = opacity
            if "Emission Strength" in inputs:
                inputs["Emission Strength"].default_value = mat_record["emission"]
            if "Emission Color" in inputs:
                em_color = mat_record["emissiveColor"]
                inputs["Emission Color"].default_value = (em_color[0], em_color[1], em_color[2], 1.0)
    return material


def _apply_recipe_output(scene, output):
    if not output:
        return
    units = output.get("units")
    if units in exchange.CRUCIBLE_UNIT_TO_BLENDER and getattr(scene, "unit_settings", None) is not None:
        scene.unit_settings.length_unit = exchange.CRUCIBLE_UNIT_TO_BLENDER[units]
    render = getattr(scene, "render", None)
    if render is not None:
        if "width" in output:
            render.resolution_x = int(output["width"])
        if "height" in output:
            render.resolution_y = int(output["height"])
        if "fps" in output:
            render.fps = int(output["fps"])


def _import_inline_crucible_recipe(context, parsed_recipe):
    """Creates Blender collections, materials, meshes, objects, and camera from a parsed crucible.scene recipe."""
    scene = context.scene
    _apply_recipe_output(scene, parsed_recipe.get("output"))
    collection_map = _ensure_blender_collections(scene, parsed_recipe.get("collections") or ())

    materials = {
        mat_id: _create_blender_material(mat_record)
        for mat_id, mat_record in parsed_recipe.get("materials", {}).items()
    }
    meshes = {}
    for geo_id, geo_record in parsed_recipe.get("geometries", {}).items():
        mesh = bpy.data.meshes.new(geo_id)
        mesh.from_pydata(geo_record["vertices"], [], geo_record["faces"])
        mesh.update()
        meshes[geo_id] = mesh

    created_objects = {}
    for node in parsed_recipe.get("nodes", ()):
        mesh_data = meshes.get(node["geometry"]) if node.get("geometry") else None
        blender_object = bpy.data.objects.new(node["label"], mesh_data)
        blender_object.rotation_mode = "QUATERNION"
        blender_object.location = tuple(node["location"])
        blender_object.rotation_quaternion = tuple(node["rotation_quaternion"])
        blender_object.scale = tuple(node["scale"])
        if mesh_data is not None and node.get("material") in materials:
            mat = materials[node["material"]]
            if mat.name not in mesh_data.materials:
                mesh_data.materials.append(mat)
        if not node.get("visible", True):
            blender_object.hide_viewport = True
            blender_object.hide_render = True
        for key, value in (node.get("properties") or {}).items():
            blender_object[key] = value
        _assign_object_collections(blender_object, node.get("collections") or (), collection_map, scene.collection)
        created_objects[node["id"]] = blender_object

    for node in parsed_recipe.get("nodes", ()):
        parent_id = node.get("parent")
        if parent_id and parent_id in created_objects:
            created_objects[node["id"]].parent = created_objects[parent_id]

    created_list = list(created_objects.values())
    camera_spec = parsed_recipe.get("camera")
    if camera_spec is not None:
        cam_data = bpy.data.cameras.new("CrucibleCamera")
        cam_data.lens = camera_spec["lens"]
        cam_data.sensor_width = camera_spec["sensor_width"]
        cam_data.clip_start = camera_spec["clip_start"]
        cam_data.clip_end = camera_spec["clip_end"]
        cam_data.type = camera_spec["projection"]
        if camera_spec["projection"] == "ORTHO":
            cam_data.ortho_scale = camera_spec["ortho_scale"]
        cam_object = bpy.data.objects.new("CrucibleCamera", cam_data)
        cam_object.rotation_mode = "QUATERNION"
        cam_object.location = tuple(camera_spec["location"])
        cam_object.rotation_quaternion = tuple(camera_spec["rotation_quaternion"])
        scene.collection.objects.link(cam_object)
        if scene.camera is None:
            scene.camera = cam_object
        created_list.append(cam_object)

    for scene_object in getattr(scene, "objects", ()):
        scene_object.select_set(False)
    for scene_object in created_list:
        scene_object.select_set(True)
    if created_list and getattr(context, "view_layer", None) is not None:
        context.view_layer.objects.active = created_list[0]
    return created_list


def _import_gltf_preserving_orientation(scene, filepath, extra_metadata=None):
    """Imports a .glb/.gltf via Blender's importer without applying any extra Y-up rotation."""
    existing_ids = {id(scene_object) for scene_object in bpy.data.objects}
    result = bpy.ops.import_scene.gltf(
        filepath=filepath,
        import_scene_extras=True,
        import_select_created_objects=True,
    )
    if isinstance(result, set) and "FINISHED" not in result:
        raise RuntimeError(f"glTF importer did not finish cleanly for '{filepath}': {result}")
    imported_objects = [scene_object for scene_object in bpy.data.objects if id(scene_object) not in existing_ids]
    glb_metadata = exchange.read_glb_bridge_metadata(filepath)
    if extra_metadata:
        if extra_metadata.get("collections") and not glb_metadata["collections"]:
            glb_metadata["collections"] = extra_metadata["collections"]
        if extra_metadata.get("output"):
            _apply_recipe_output(scene, extra_metadata["output"])
    _apply_received_glb_metadata(scene, imported_objects, glb_metadata)
    return imported_objects


class COOK_OT_send_to_crucible(bpy.types.Operator):
    """Export the Blender scene or active selection as GLB (and optional crucible.scene recipe) for Crucible"""

    bl_idname = "crucible.send_to_crucible"
    bl_label = "Send to Crucible"
    bl_options = {"REGISTER"}

    filepath: bpy.props.StringProperty(name="File Path", default="", subtype="FILE_PATH")
    selected_only: bpy.props.BoolProperty(name="Selected Only", default=False)
    write_recipe: bpy.props.BoolProperty(name="Write .cru", default=True)

    def execute(self, context):
        scene = context.scene
        bridge = getattr(scene, "crucible_bridge", None)
        use_selection = self.selected_only if _operator_option_is_set(self, "selected_only") else (
            bool(getattr(bridge, "selected_only", self.selected_only))
        )
        write_recipe = self.write_recipe if _operator_option_is_set(self, "write_recipe") else (
            bool(getattr(bridge, "write_recipe", self.write_recipe))
        )

        target_path = resolve_exchange_target(scene, self.filepath)
        try:
            glb_path, json_path = exchange.build_send_paths(
                target_path, scene_name=getattr(scene, "name", "scene"), write_recipe=write_recipe,
            )
            objects_to_export = list(context.selected_objects) if use_selection else list(scene.objects)
            if use_selection and not objects_to_export:
                raise ValueError("Selected Only is enabled, but no objects are selected. Select one or more objects or turn off Selected Only.")
            if not objects_to_export:
                raise ValueError("The scene has no objects to send to Crucible.")

            parent_dir = os.path.dirname(glb_path)
            if parent_dir:
                os.makedirs(parent_dir, exist_ok=True)

            result = bpy.ops.export_scene.gltf(
                filepath=glb_path,
                export_format="GLB",
                use_selection=use_selection,
                export_yup=True,
                export_apply=True,
                export_extras=True,
                export_cameras=True,
                export_lights=True,
                export_hierarchy_full_collections=False,
            )
            if isinstance(result, set) and "FINISHED" not in result:
                raise RuntimeError(f"glTF exporter returned {result} for '{glb_path}'.")

            snapshot, scene_collections, node_collections = _collect_scene_snapshot(scene, objects_to_export)
            exchange.augment_glb_extras_file(
                glb_path, node_collections=node_collections, scene_collections=scene_collections,
            )

            if json_path is not None:
                recipe = exchange.build_crucible_recipe(snapshot)
                with open(json_path, "w", encoding="utf-8") as handle:
                    json.dump(recipe, handle, indent=2)
                    handle.write("\n")
        except Exception as error:
            self.report({"ERROR"}, f"Crucible send failed: {error}")
            return {"CANCELLED"}

        summary = f"Sent {len(objects_to_export)} object(s) to {os.path.basename(glb_path)}"
        if json_path is not None:
            summary += f" and {os.path.basename(json_path)}"
        self.report({"INFO"}, summary)
        return {"FINISHED"}


class COOK_OT_receive_from_crucible(bpy.types.Operator):
    """Import a GLB or crucible.scene recipe from Crucible into Blender"""

    bl_idname = "crucible.receive_from_crucible"
    bl_label = "Receive from Crucible"
    bl_options = {"REGISTER", "UNDO"}

    filepath: bpy.props.StringProperty(name="File Path", default="", subtype="FILE_PATH")

    def execute(self, context):
        scene = context.scene
        target_path = resolve_exchange_target(scene, self.filepath)
        try:
            source_path = exchange.resolve_receive_file(target_path, scene_name=getattr(scene, "name", "scene"))
            extension = os.path.splitext(source_path)[1].lower()
            if extension in exchange.VALID_GLTF_EXTENSIONS:
                imported = _import_gltf_preserving_orientation(scene, source_path)
                notes = []
            elif extension in exchange.VALID_RECIPE_EXTENSIONS:
                with open(source_path, "r", encoding="utf-8") as handle:
                    payload = json.load(handle)
                parsed = exchange.parse_crucible_recipe(payload, recipe_directory=os.path.dirname(os.path.abspath(source_path)))
                notes = parsed.get("notes", [])
                if parsed.get("glb_path") is not None:
                    if not os.path.isfile(parsed["glb_path"]):
                        raise ValueError(f"Referenced sidecar file '{parsed['glb_path']}' does not exist.")
                    imported = _import_gltf_preserving_orientation(scene, parsed["glb_path"], extra_metadata=parsed)
                else:
                    imported = _import_inline_crucible_recipe(context, parsed)
            else:
                raise ValueError(f"Unsupported exchange file '{source_path}'. Expected .glb, .gltf, .cru, or .json.")
        except Exception as error:
            self.report({"ERROR"}, f"Crucible receive failed: {error}")
            return {"CANCELLED"}

        for note in notes:
            self.report({"WARNING"}, f"Crucible: {note}")
        self.report({"INFO"}, f"Received {len(imported)} object(s) from {os.path.basename(source_path)}")
        return {"FINISHED"}


class COOK_PT_crucible_bridge(bpy.types.Panel):
    """Two-way Crucible exchange panel in the 3D Viewport sidebar"""

    bl_label = "Crucible Bridge"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Crucible"

    def draw(self, context):
        layout = self.layout
        scene = context.scene
        bridge = getattr(scene, "crucible_bridge", None)
        if bridge is not None:
            layout.prop(bridge, "exchange_path")
            layout.prop(bridge, "selected_only")
            layout.prop(bridge, "write_recipe")
        column = layout.column(align=True)
        send_op = column.operator(COOK_OT_send_to_crucible.bl_idname, icon="EXPORT")
        receive_op = column.operator(COOK_OT_receive_from_crucible.bl_idname, icon="IMPORT")
        if bridge is not None:
            send_op.filepath = bridge.exchange_path
            send_op.selected_only = bridge.selected_only
            send_op.write_recipe = bridge.write_recipe
            receive_op.filepath = bridge.exchange_path


CLASSES = (
    CrucibleBridgeSettings,
    COOK_OT_send_to_crucible,
    COOK_OT_receive_from_crucible,
    COOK_PT_crucible_bridge,
)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.crucible_bridge = bpy.props.PointerProperty(type=CrucibleBridgeSettings)


def unregister():
    del bpy.types.Scene.crucible_bridge
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
