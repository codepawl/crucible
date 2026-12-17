"""Exporter checks that need Blender. Run from the repository root:

  blender -b --factory-startup --python-exit-code 1 --python packages/blender-addon/tests/test_exporter_in_blender.py

Exits non-zero on the first failed check, and prints one line per passed check.
"""
import base64
import json
import math
import os
import sys
import tempfile

TESTS_DIRECTORY = os.path.dirname(os.path.abspath(__file__))
ADDON_PARENT = os.path.abspath(os.path.join(TESTS_DIRECTORY, ".."))
sys.path.insert(0, ADDON_PARENT)
sys.path.insert(0, TESTS_DIRECTORY)

import bpy  # noqa: E402
import numpy  # noqa: E402

import scene_fixtures  # noqa: E402
import cook_blender  # noqa: E402
from cook_blender.scene_export import export_scene  # noqa: E402

CHECKS_PASSED = []


def check(condition, description):
    if not condition:
        raise AssertionError(f"FAILED: {description}")
    CHECKS_PASSED.append(description)
    print(f"PASS {description}", flush=True)


def export(scene, width=480, height=270):
    work_directory = tempfile.mkdtemp(prefix="cook-test-")
    depsgraph = bpy.context.evaluated_depsgraph_get()
    return export_scene(depsgraph, width, height, work_directory) + (work_directory,)


def decode_floats(encoded):
    return numpy.frombuffer(base64.b64decode(encoded["base64"]), dtype=numpy.float32)


def test_small_scene():
    scene = scene_fixtures.build_small_scene("small")
    description, lens, report, work_directory = export(scene)
    ball_parts = [part for part in description["parts"] if part["name"].startswith("Ball")]
    check(len(ball_parts) == 3, "three objects sharing one mesh give three parts")
    check(len({part["geometry"] for part in ball_parts}) == 1, "the three parts share one geometry, not three copies of the triangles")
    check(report["geometryCount"] == 3, "floor, ball and glow cube are the three geometries")
    check(len(description["environment"]["pointLights"]) == 1 and description["environment"]["keyColor"] != [0.0, 0.0, 0.0], "the point light and the sun are exported")
    check(description["world"]["type"] == "constant" and len(description["world"]["color"]) == 3, "a constant world keeps its colour")
    floor_part = next(part for part in description["parts"] if part["name"] == "Floor")
    floor_material = description["materials"][floor_part["material"]]
    check("map" in floor_material and floor_material["map"]["colorSpace"] == "srgb", "the floor's image on Base Color becomes an sRGB map")
    floor_geometry = description["geometries"][floor_part["geometry"]]
    check("uvs" in floor_geometry and len(decode_floats(floor_geometry["uvs"])) == 2 * len(decode_floats(floor_geometry["positions"])) // 3, "meshes carry one UV pair per vertex")
    glow_part = next(part for part in description["parts"] if part["name"] == "Glow")
    glow_material = description["materials"][glow_part["material"]]
    check(glow_material["emission"] == 15.0 and glow_material["emissiveColor"] == [1.0, 0.6000000238418579, 0.20000000298023224], "an emissive material keeps its strength and colour")
    check(len(description["images"]) == 1 and description["images"][0]["width"] == scene_fixtures.CHECKER_SIZE, "the image table holds the one checker image")
    checker_entry = description["images"][0]
    check("data" not in checker_entry and "/" not in checker_entry["assetFile"] and "\\" not in checker_entry["assetFile"], "an image is named by a file in the render folder, not embedded")
    checker_file = os.path.join(work_directory, checker_entry["assetFile"])
    check(os.path.getsize(checker_file) == scene_fixtures.CHECKER_SIZE * scene_fixtures.CHECKER_SIZE * 4, "the image file holds width x height x 4 bytes")
    check(abs(description["camera"]["fov"] - math.degrees(2 * math.atan(18.0 / 35.0 * 270 / 480))) < 1e-3, "the camera field of view is exported")
    check(not report["materialNotes"], "a fully supported scene reports no material notes")
    check(lens == {"enabled": False}, "a camera without depth of field has no lens entry")
    check(len(json.dumps(description)) > 1000, "the whole description is plain JSON")


def test_collection_instances():
    scene = scene_fixtures.build_small_scene("small")
    collection = bpy.data.collections.new("Props")
    bpy.context.scene.collection.children.link(collection)
    prop = bpy.data.objects.new("Prop", scene_fixtures.make_mesh("cube", "PropMesh"))
    collection.objects.link(prop)
    for index in range(4):
        empty = bpy.data.objects.new(f"Copy{index}", None)
        empty.instance_type = "COLLECTION"
        empty.instance_collection = collection
        empty.location = (index, 3.0, 0.0)
        scene.collection.objects.link(empty)
    collection.hide_render = False
    bpy.context.view_layer.update()
    description, _, report, _ = export(scene)
    prop_parts = [part for part in description["parts"] if part["name"].endswith("Prop")]
    check(len(prop_parts) >= 4, f"four collection instances give four parts (got {len(prop_parts)})")
    check(len({part["geometry"] for part in prop_parts}) == 1, "collection instances share one geometry")


def test_material_slots_and_notes():
    scene = scene_fixtures.build_small_scene("small")
    ball_mesh = bpy.data.meshes["BallMesh"]
    metal = scene_fixtures.make_principled_material("Metal", (0.9, 0.9, 0.9), 0.2, metallic=1.0)
    ball_mesh.materials.append(metal)
    for polygon in ball_mesh.polygons[: len(ball_mesh.polygons) // 2]:
        polygon.material_index = 1
    clay = bpy.data.materials["Clay"]
    nodes = clay.node_tree.nodes
    noise = nodes.new("ShaderNodeTexNoise")
    clay.node_tree.links.new(noise.outputs["Fac"], nodes["Principled BSDF"].inputs["Roughness"])
    clay.node_tree.links.new(noise.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
    principled = nodes["Principled BSDF"]
    principled.inputs["Sheen Weight"].default_value = 0.5
    bpy.context.view_layer.update()
    description, _, report, _ = export(scene)
    check(report["geometryCount"] == 4, "a mesh with two material slots splits into two geometries")
    notes = report["materialNotes"]["Clay"]
    check(any("Roughness" in note and "TEX_NOISE" in note for note in notes), "a procedural texture on Roughness is reported with its fallback")
    check(any("Base Color" in note for note in notes), "a procedural texture on Base Color is reported")
    check(any("Sheen" in note for note in notes), "an unread layer such as Sheen is reported")
    check(len(notes) == len(set(notes)), "each note is reported once per material")
    check(all(len(set(notes_for)) == len(notes_for) for notes_for in report["materialNotes"].values()), "no material repeats a note")


def test_other_surface_shaders():
    scene = scene_fixtures.build_small_scene("small")
    ball_mesh = bpy.data.meshes["BallMesh"]
    for name, node_type in (("DiffuseOnly", "ShaderNodeBsdfDiffuse"), ("EmissionOnly", "ShaderNodeEmission"), ("GlassOnly", "ShaderNodeBsdfGlass")):
        material = bpy.data.materials.new(name)
        material.use_nodes = True
        tree = material.node_tree
        shader = tree.nodes.new(node_type)
        tree.links.new(shader.outputs[0], tree.get_output_node("ALL").inputs["Surface"])
        ball_mesh.materials.append(material)
        if name == "DiffuseOnly":
            texture = tree.nodes.new("ShaderNodeTexImage")
            texture.image = scene_fixtures.make_checker_image("diffuse-checker")
            tree.links.new(texture.outputs["Color"], shader.inputs["Color"])
    for index, polygon in enumerate(ball_mesh.polygons):
        polygon.material_index = 1 + index % 3
    bpy.context.view_layer.update()
    description, _, report, _ = export(scene)
    json.dumps(description)
    check(any(material.get("map") for material in description["materials"]), "a Diffuse shader with an image gives a mapped material")
    check(any(material.get("emission", 0) > 0 and material["color"] == [0.0, 0.0, 0.0] for material in description["materials"]), "an Emission shader gives an emissive material")
    check(any("BSDF_GLASS" in note for note in report["materialNotes"]["GlassOnly"]), "a Glass shader is reported with its fallback")


def test_lights_and_camera():
    scene = scene_fixtures.build_small_scene("small")
    scene_fixtures.add_light(scene, "Spot", "SPOT", (0.0, 0.0, 4.0), 500.0)
    area = scene_fixtures.add_light(scene, "Panel", "AREA", (1.0, 0.0, 4.0), 200.0)
    area.data.size = 2.0
    scene_fixtures.add_light(scene, "Sun2", "SUN", (0.0, 0.0, 6.0), 1.0)
    scene.camera.data.dof.use_dof = True
    scene.camera.data.dof.focus_distance = 5.0
    scene.camera.data.dof.aperture_fstop = 2.8
    bpy.context.view_layer.update()
    description, lens, report, _ = export(scene)
    environment = description["environment"]
    check(len(environment["spotLights"]) == 1 and len(environment["areaLights"]) == 1, "spot and area lights are exported")
    check(any("Sun2" in note for note in report["notes"]), "a second sun is reported and ignored")
    check(lens["enabled"] and abs(lens["fStop"] - 2.8) < 1e-5 and abs(lens["focusDistance"] - 5.0) < 1e-5, "depth of field becomes a lens entry")
    scene.camera.data.type = "ORTHO"
    try:
        export(scene)
    except ValueError as error:
        check("Perspective" in str(error), "an orthographic camera is refused with the fix in the message")
    else:
        raise AssertionError("FAILED: an orthographic camera was accepted")


def test_portrait_camera_follows_sensor_fit_auto():
    scene = scene_fixtures.build_small_scene("small", 270, 480)
    scene.camera.data.dof.use_dof = True
    scene.camera.data.dof.focus_distance = 5.0
    description, lens, _, _ = export(scene, 270, 480)
    # AUTO puts the 36 mm sensor on the longer side, which is the height of a portrait frame.
    expected_fov = math.degrees(2 * math.atan(18.0 / 35.0))
    check(abs(description["camera"]["fov"] - expected_fov) < 1e-3, "a portrait AUTO camera has a vertical field of view from the 36 mm sensor")
    check(abs(lens["sensorWidth"] - 36.0 * 270 / 480) < 1e-6, "the depth of field lens uses the horizontal sensor width of a portrait frame")


def test_hdri_world():
    scene = scene_fixtures.build_small_scene("hdri")
    description, _, report, work_directory = export(scene)
    check(description["world"]["type"] == "hdri", "an environment image becomes an HDRI world")
    check("file" not in description["world"], "the HDRI is named by a file in the render folder, never by a path")
    hdr_path = os.path.join(work_directory, description["world"]["assetFile"])
    with open(hdr_path, "rb") as handle:
        magic = handle.read(10)
    check(magic == b"#?RADIANCE", "the HDRI is written as a Radiance file")


def test_world_without_a_background_uses_the_fallback():
    scene = scene_fixtures.build_small_scene("small")
    tree = scene.world.node_tree
    for node in list(tree.nodes):
        if node.type == "BACKGROUND":
            tree.nodes.remove(node)
    description, _, report, _ = export(scene)
    check(description["world"]["type"] == "constant", "a world with no Background node falls back to a constant colour")
    mix = tree.nodes.new("ShaderNodeMixShader")
    tree.links.new(mix.outputs[0], tree.get_output_node("ALL").inputs["Surface"])
    description, _, report, _ = export(scene)
    check(description["world"]["type"] == "constant" and any("world is not a constant" in note for note in report["notes"]), "a Mix Shader on the world output is reported and falls back")


def test_geometry_edge_cases():
    scene = scene_fixtures.build_small_scene("small")
    ball_mesh = bpy.data.meshes["BallMesh"]
    ball_mesh.materials.append(scene_fixtures.make_principled_material("Second", (0.1, 0.9, 0.1), 0.5))
    for polygon in ball_mesh.polygons:
        polygon.material_index = 7
    bpy.context.view_layer.update()
    description, _, report, _ = export(scene)
    ball_part = next(part for part in description["parts"] if part["name"] == "Ball0")
    second_index = next(index for index, material in enumerate(description["materials"]) if material["color"][1] > 0.8 and material["color"][0] < 0.2)
    check(ball_part["material"] == second_index, "a face index past the last slot uses the last slot's material")
    # Two metaballs in one family: only the basis converts, and the other must not abort the export.
    for object_name, location in (("Blob", (0.0, 4.0, 0.5)), ("Blob.001", (0.4, 4.0, 0.5))):
        metaball_data = bpy.data.metaballs.new(object_name)
        metaball_data.elements.new()
        metaball_object = bpy.data.objects.new(object_name, metaball_data)
        metaball_object.location = location
        scene.collection.objects.link(metaball_object)
    bpy.context.view_layer.update()
    export(scene)
    check(True, "two metaballs in one family do not abort the export")
    # A UV map made render-active is the one exported.
    floor_mesh = bpy.data.meshes["FloorMesh"]
    second_map = floor_mesh.uv_layers.new(name="Other")
    for loop in second_map.uv:
        loop.vector = (0.0, 0.0)
    floor_mesh.uv_layers.active_index = 1
    floor_mesh.uv_layers[0].active_render = True
    bpy.context.view_layer.update()
    description, _, report, _ = export(scene)
    floor_part = next(part for part in description["parts"] if part["name"] == "Floor")
    uvs = decode_floats(description["geometries"][floor_part["geometry"]]["uvs"])
    check(float(uvs.max()) > 0.5, "the render-active UV map is exported, not the one selected for editing")


def test_scene_notes_and_color_spaces():
    scene = scene_fixtures.build_small_scene("small")
    scene.render.film_transparent = True
    scene.render.pixel_aspect_x = 2.0
    lamp = bpy.data.lights["Lamp"]
    lamp.use_temperature = True
    lamp.use_shadow = False
    bpy.context.view_layer.update()
    description, _, report, _ = export(scene)
    joined = " ".join(report["notes"])
    for fragment in ("Transparent", "pixel aspect", "blackbody", "shadows off"):
        check(fragment in joined, f"the notes mention {fragment}")
    floor_material = bpy.data.materials["Floor"]
    image = floor_material.node_tree.nodes["Image Texture"].image
    image.colorspace_settings.name = "Linear Rec.709"
    description, _, _, _ = export(scene)
    floor_part = next(part for part in description["parts"] if part["name"] == "Floor")
    check(description["materials"][floor_part["material"]]["map"]["colorSpace"] == "linear", "an image tagged Linear Rec.709 is declared linear, not sRGB")


def test_geometry_nodes_instances():
    scene = scene_fixtures.build_small_scene("small")
    cube = bpy.data.objects.new("InstCube", scene_fixtures.make_mesh("cube", "InstCubeMesh"))
    sphere = bpy.data.objects.new("InstSphere", scene_fixtures.make_mesh("sphere", "InstSphereMesh"))
    for source in (cube, sphere):
        scene.collection.objects.link(source)
        source.hide_render = True
        source.location = (0.0, 0.0, -20.0)
    host = bpy.data.objects.new("Host", scene_fixtures.make_mesh("cube", "HostMesh"))
    scene.collection.objects.link(host)
    group = bpy.data.node_groups.new("Pair", "GeometryNodeTree")
    group.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    group.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    nodes = group.nodes
    group_output = nodes.new("NodeGroupOutput")
    join = nodes.new("GeometryNodeJoinGeometry")
    for source in (cube, sphere):
        info = nodes.new("GeometryNodeObjectInfo")
        info.transform_space = "RELATIVE"
        info.inputs["Object"].default_value = source
        info.inputs["As Instance"].default_value = True
        group.links.new(info.outputs["Geometry"], join.inputs["Geometry"])
    group.links.new(join.outputs["Geometry"], group_output.inputs["Geometry"])
    modifier = host.modifiers.new("Pair", "NODES")
    modifier.node_group = group
    bpy.context.view_layer.update()
    description, _, report, _ = export(scene)
    host_geometries = {part["geometry"] for part in description["parts"] if part["name"].endswith("Host") or part["name"].startswith("Host")}
    triangle_counts = {len(decode_floats(description["geometries"][index]["positions"])) for index in host_geometries}
    check(len(host_geometries) >= 2 and len(triangle_counts) >= 2, f"two different Geometry Nodes instances keep their own geometry (geometries {len(host_geometries)}, sizes {sorted(triangle_counts)})")


def test_bridge_send_and_receive_round_trip():
    cook_blender.register()
    try:
        scene = scene_fixtures.clear_scene()
        scene.name = "BridgeRoundTrip"
        scene.unit_settings.length_unit = "CENTIMETERS"
        props_col = bpy.data.collections.new("Props")
        scene.collection.children.link(props_col)

        stand_mesh = scene_fixtures.make_mesh("cube", "StandMesh")
        widget_mesh = scene_fixtures.make_mesh("sphere", "WidgetMesh")
        clay = scene_fixtures.make_principled_material("BridgeClay", (0.7, 0.3, 0.2), 0.35)
        stand_mesh.materials.append(clay)
        widget_mesh.materials.append(clay)

        stand = bpy.data.objects.new("Stand", stand_mesh)
        stand.location = (1.0, 2.0, 0.5)
        props_col.objects.link(stand)

        widget = bpy.data.objects.new("Widget", widget_mesh)
        widget.parent = stand
        widget.location = (0.0, 0.0, 1.0)
        widget["tag"] = "hero"
        widget["weight"] = 2.5
        props_col.objects.link(widget)

        ignored = bpy.data.objects.new("IgnoreMe", scene_fixtures.make_mesh("cube", "IgnoreMesh"))
        ignored.location = (-4.0, 0.0, 0.0)
        scene.collection.objects.link(ignored)

        camera_data = bpy.data.cameras.new("Cam")
        camera_obj = bpy.data.objects.new("Cam", camera_data)
        camera_obj.location = (0.0, -5.0, 2.0)
        camera_obj.rotation_euler = (math.radians(75.0), 0.0, 0.0)
        scene.collection.objects.link(camera_obj)
        scene.camera = camera_obj

        bpy.ops.object.select_all(action="DESELECT")
        stand.select_set(True)
        widget.select_set(True)
        bpy.context.view_layer.objects.active = stand
        bpy.context.view_layer.update()

        with tempfile.TemporaryDirectory() as exchange_dir:
            scene.crucible_bridge.exchange_path = exchange_dir
            scene.crucible_bridge.selected_only = True
            scene.crucible_bridge.write_recipe = True
            send_result = bpy.ops.crucible.send_to_crucible()
            check(send_result == {"FINISHED"}, "send_to_crucible finishes cleanly")

            glb_path = os.path.join(exchange_dir, "BridgeRoundTrip.glb")
            recipe_path = os.path.join(exchange_dir, "BridgeRoundTrip.cru")
            check(os.path.isfile(glb_path) and os.path.getsize(glb_path) > 0, "send_to_crucible writes the GLB")
            check(os.path.isfile(recipe_path), "send_to_crucible writes the inline .cru recipe")

            with open(recipe_path, "r", encoding="utf-8") as handle:
                recipe = json.load(handle)
            check(recipe["schemaVersion"] == 2, "send_to_crucible writes schemaVersion 2")
            node_ids = {node["id"] for node in recipe["nodes"]}
            check(node_ids == {"Stand", "Widget"}, f"selected_only excludes unselected objects (got {sorted(node_ids)})")
            check(recipe["output"]["units"] == "cm", "recipe preserves Blender length unit")
            check("camera" in recipe, "recipe carries the scene camera")
            check(all("asset" not in node for node in recipe["nodes"]), "inline recipe never emits file-path asset.id entries")

            # Receive GLB into a fresh scene and verify Z-up placement, custom properties, and collection placement.
            scene = scene_fixtures.clear_scene()
            bpy.ops.crucible.receive_from_crucible(filepath=glb_path)
            received_stand = bpy.data.objects.get("Stand")
            received_widget = bpy.data.objects.get("Widget")
            check(received_stand is not None and received_widget is not None, "receive_from_crucible (.glb) imports both objects")
            check(abs(received_stand.location.x - 1.0) < 1e-4 and abs(received_stand.location.y - 2.0) < 1e-4 and abs(received_stand.location.z - 0.5) < 1e-4, "receive_from_crucible (.glb) keeps Z-up coordinates without double rotation")
            check(received_widget.get("tag") == "hero" and abs(float(received_widget.get("weight", 0.0)) - 2.5) < 1e-5, "receive_from_crucible (.glb) unpacks custom properties")
            check("properties" not in received_widget, "receive_from_crucible (.glb) removes the synthetic properties wrapper")
            props_received = bpy.data.collections.get("Props")
            check(props_received is not None and "Stand" in props_received.objects and "Widget" in props_received.objects, "receive_from_crucible (.glb) preserves collection placement")

            # Receive inline .cru into a fresh scene and verify Y-up -> Z-up, parenting, units, camera, and properties.
            scene = scene_fixtures.clear_scene()
            bpy.ops.crucible.receive_from_crucible(filepath=recipe_path)
            json_stand = bpy.data.objects.get("Stand")
            json_widget = bpy.data.objects.get("Widget")
            check(json_stand is not None and json_widget is not None, "receive_from_crucible (.cru) builds inline objects")
            check(json_widget.parent == json_stand, "receive_from_crucible (.cru) preserves parent hierarchy")
            check(abs(json_stand.location.x - 1.0) < 1e-4 and abs(json_stand.location.y - 2.0) < 1e-4 and abs(json_stand.location.z - 0.5) < 1e-4, "receive_from_crucible (.cru) converts Y-up back to Blender Z-up")
            check(json_widget.get("tag") == "hero" and abs(float(json_widget.get("weight", 0.0)) - 2.5) < 1e-5, "receive_from_crucible (.cru) restores custom properties")
            check(scene.unit_settings.length_unit == "CENTIMETERS", "receive_from_crucible (.cru) restores scene units")
            check(bpy.data.objects.get("CrucibleCamera") is not None, "receive_from_crucible (.cru) creates the camera")

            # Regression 1 & 2: operator kwargs override scene.crucible_bridge, and selected child without parent uses world TRS.
            scene.crucible_bridge.selected_only = False
            scene.crucible_bridge.write_recipe = False
            bpy.ops.object.select_all(action="DESELECT")
            json_widget.select_set(True)
            bpy.context.view_layer.objects.active = json_widget
            bpy.context.view_layer.update()
            child_only_json = os.path.join(exchange_dir, "ChildOnly.crucible.json")
            bpy.ops.crucible.send_to_crucible(filepath=child_only_json, selected_only=True, write_recipe=True)
            check(os.path.isfile(child_only_json), "send_to_crucible honors write_recipe=True kwarg when scene toggle is False")
            with open(child_only_json, "r", encoding="utf-8") as handle:
                child_recipe = json.load(handle)
            check(len(child_recipe["nodes"]) == 1 and child_recipe["nodes"][0]["id"] == "Widget", "send_to_crucible honors selected_only=True kwarg when scene toggle is False")
            # Stand=(1,2,0.5) + Widget=(0,0,1) -> Z-up (1, 2, 1.5) -> Y-up [1, 1.5, -2]
            widget_trans = child_recipe["nodes"][0]["translation"]
            check(abs(widget_trans[0] - 1.0) < 1e-4 and abs(widget_trans[1] - 1.5) < 1e-4 and abs(widget_trans[2] - (-2.0)) < 1e-4, "selected child with omitted parent exports world transform in recipe")

            # Regression 3: re-importing GLB into a scene with existing Stand/Widget (.001 suffix) preserves collection placement.
            bpy.ops.crucible.receive_from_crucible(filepath=glb_path)
            dup_widget = bpy.data.objects.get("Widget.001")
            props_col_after = bpy.data.collections.get("Props")
            check(dup_widget is not None, "re-importing GLB creates suffixed duplicate Widget.001")
            check(props_col_after is not None and "Widget.001" in props_col_after.objects, "re-imported .001 duplicate preserves collection placement")
            check(dup_widget.get("tag") == "hero", "re-imported .001 duplicate preserves custom properties")
    finally:
        cook_blender.unregister()


def main():
    for test in (test_small_scene, test_collection_instances, test_material_slots_and_notes, test_other_surface_shaders, test_lights_and_camera, test_portrait_camera_follows_sensor_fit_auto, test_hdri_world, test_world_without_a_background_uses_the_fallback, test_geometry_edge_cases, test_scene_notes_and_color_spaces, test_geometry_nodes_instances, test_bridge_send_and_receive_round_trip):
        test()
    print(f"{len(CHECKS_PASSED)} checks passed", flush=True)


main()
