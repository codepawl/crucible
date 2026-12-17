"""Pure-Python unit tests for cook_blender.crucible_exchange (runs without Blender)."""
import json
import math
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from cook_blender import crucible_exchange as exchange  # noqa: E402


class CoordinateConversionTests(unittest.TestCase):
    def test_point_round_trip(self):
        blender_point = (1.5, -2.25, 3.75)
        crucible_point = exchange.blender_to_crucible_point(blender_point)
        self.assertEqual(crucible_point, [1.5, 3.75, 2.25])
        restored = exchange.crucible_to_blender_point(crucible_point)
        self.assertEqual(restored, list(blender_point))

    def test_quaternion_round_trip(self):
        angle = math.radians(37.0)
        blender_quat = (math.cos(angle / 2.0), math.sin(angle / 2.0) * 0.6, math.sin(angle / 2.0) * 0.8, 0.0)
        crucible_quat = exchange.blender_to_crucible_quaternion(blender_quat)
        restored = exchange.crucible_to_blender_quaternion(crucible_quat)
        for expected, actual in zip(blender_quat, restored):
            self.assertAlmostEqual(expected, actual, places=6)

    def test_scale_round_trip_and_positive_clamp(self):
        self.assertEqual(exchange.blender_to_crucible_scale((2.0, 3.0, 4.0)), [2.0, 4.0, 3.0])
        self.assertEqual(exchange.crucible_to_blender_scale([2.0, 4.0, 3.0]), [2.0, 3.0, 4.0])
        clamped = exchange.blender_to_crucible_scale((0.0, -2.0, 1.0))
        self.assertTrue(all(component > 0.0 for component in clamped))

    def test_camera_round_trip(self):
        cam_y = exchange.blender_camera_to_crucible(
            eye=(0.0, -6.0, 2.5),
            forward=(0.0, 0.9659, -0.2588),
            up=(0.0, 0.2588, 0.9659),
            fov_degrees=39.6,
            near=0.1,
            far=250.0,
        )
        self.assertEqual(cam_y["eye"], [0.0, 2.5, 6.0])
        cam_b = exchange.crucible_camera_to_blender(cam_y, width=1920, height=1080)
        self.assertEqual(cam_b["location"], [0.0, -6.0, 2.5])
        self.assertAlmostEqual(cam_b["clip_start"], 0.1, places=6)
        self.assertAlmostEqual(cam_b["clip_end"], 250.0, places=6)
        self.assertEqual(cam_b["projection"], "PERSP")
        self.assertGreater(cam_b["lens"], 20.0)


class PathSafetyTests(unittest.TestCase):
    def test_resolve_exchange_file_accepts_relative_subpath(self):
        with tempfile.TemporaryDirectory() as directory:
            resolved = exchange.resolve_exchange_file(directory, "parts/hero.glb")
            self.assertTrue(resolved.endswith(os.path.join("parts", "hero.glb")))

    def test_resolve_exchange_file_rejects_traversal_and_escapes(self):
        with tempfile.TemporaryDirectory() as directory:
            bad_paths = (
                "",
                "   ",
                "../secret.glb",
                "sub/../../secret.glb",
                "/etc/passwd.glb",
                "\\windows\\system.glb",
                "C:\\temp\\model.glb",
                "https://example.com/model.glb",
                "file:///tmp/model.glb",
                "bad\x00name.glb",
                "not_a_gltf.txt",
            )
            for bad in bad_paths:
                with self.assertRaises(ValueError, msg=f"expected failure for {bad!r}"):
                    exchange.resolve_exchange_file(directory, bad)

    def test_send_and_receive_path_resolution(self):
        with tempfile.TemporaryDirectory() as directory:
            glb_path, recipe_path = exchange.build_send_paths(directory, scene_name="My Scene")
            self.assertEqual(glb_path, os.path.join(os.path.abspath(directory), "My Scene.glb"))
            self.assertEqual(recipe_path, os.path.join(os.path.abspath(directory), "My Scene.cru"))

            # Explicit legacy .crucible.json and .json paths remain supported.
            legacy_glb, legacy_json = exchange.build_send_paths(os.path.join(directory, "Old.crucible.json"))
            self.assertEqual(legacy_glb, os.path.join(os.path.abspath(directory), "Old.glb"))
            self.assertEqual(legacy_json, os.path.join(os.path.abspath(directory), "Old.crucible.json"))

            with self.assertRaises(ValueError) as empty_err:
                exchange.resolve_receive_file(directory, scene_name="My Scene")
            self.assertIn("No .glb", str(empty_err.exception))

            legacy_path = os.path.join(os.path.abspath(directory), "My Scene.crucible.json")
            with open(legacy_path, "w", encoding="utf-8") as handle:
                handle.write("{}")
            self.assertEqual(exchange.resolve_receive_file(directory, scene_name="My Scene"), legacy_path)

            with open(recipe_path, "w", encoding="utf-8") as handle:
                handle.write("{}")
            self.assertEqual(exchange.resolve_receive_file(directory, scene_name="My Scene"), recipe_path)

            with open(glb_path, "wb") as handle:
                handle.write(b"glTF")
            self.assertEqual(exchange.resolve_receive_file(directory, scene_name="My Scene"), glb_path)


class SanitizationAndGlbTests(unittest.TestCase):
    def test_sanitize_node_properties_filters_invalid_and_reserved(self):
        raw = {
            "tag": "hero",
            "weight": 2.5,
            "flag": True,
            "vec": [1, 2, 3],
            "locked": True,
            "lockedAxes": ["x"],
            "_RNA_UI": {"x": 1},
            "nan_val": float("nan"),
            "too_long": "a" * 300,
        }
        cleaned = exchange.sanitize_node_properties(raw)
        self.assertEqual(cleaned, {"tag": "hero", "weight": 2.5, "flag": True, "vec": [1, 2, 3]})

    def test_sanitize_collections_breaks_cycles_and_drops_unknown_parents(self):
        raw = [
            {"id": "a", "parent": "b", "visible": True},
            {"id": "b", "parent": "a", "visible": False},
            {"id": "c", "parent": "missing"},
        ]
        cleaned = exchange.sanitize_collections(raw)
        by_id = {entry["id"]: entry for entry in cleaned}
        self.assertNotIn("parent", by_id["c"])
        self.assertFalse("parent" in by_id["a"] and "parent" in by_id["b"])

    def test_glb_extras_augmentation_and_metadata_read(self):
        gltf = {
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"name": "HeroCube", "extras": {"tag": "hero", "weight": 2.5, "locked": True}}],
        }
        raw_glb = exchange.write_glb_chunks(gltf, b"\x01\x02\x03")
        augmented = exchange.augment_glb_extras_bytes(
            raw_glb,
            node_collections={"HeroCube": ["Props"]},
            scene_collections=[{"id": "Props", "label": "Props", "visible": True}],
        )
        self.assertEqual(len(augmented) % 4, 0)
        parsed_gltf, parsed_bin = exchange.read_glb_chunks(augmented)
        self.assertEqual(parsed_bin, b"\x01\x02\x03\x00")
        node_extras = parsed_gltf["nodes"][0]["extras"]
        self.assertEqual(node_extras["properties"], {"tag": "hero", "weight": 2.5})
        self.assertEqual(node_extras["crucibleCollections"], ["Props"])
        self.assertEqual(parsed_gltf["scenes"][0]["extras"]["crucibleCollections"][0]["id"], "Props")

        with tempfile.TemporaryDirectory() as directory:
            glb_path = os.path.join(directory, "test.glb")
            with open(glb_path, "wb") as handle:
                handle.write(augmented)
            metadata = exchange.read_glb_bridge_metadata(glb_path)
            self.assertEqual(metadata["node_properties"], {"HeroCube": {"tag": "hero", "weight": 2.5}})
            self.assertEqual(metadata["node_collections"], {"HeroCube": ["Props"]})
            self.assertEqual(len(metadata["collections"]), 1)


class RecipeBuildAndParseTests(unittest.TestCase):
    def test_build_crucible_recipe_produces_inline_v2_without_asset_paths(self):
        snapshot = {
            "collections": [{"id": "Props", "label": "Props", "visible": True}],
            "materials": [{"name": "Clay", "color": [0.8, 0.2, 0.1], "metallic": 0.0, "roughness": 0.4}],
            "objects": [
                {
                    "name": "RigRoot",
                    "location": (1.0, 2.0, 3.0),
                    "rotation_quaternion": (1.0, 0.0, 0.0, 0.0),
                    "scale": (1.0, 1.0, 1.0),
                    "has_geometry": False,
                    "properties": {"kind": "group"},
                    "collections": ["Props"],
                },
                {
                    "name": "Block",
                    "parent": "RigRoot",
                    "location": (0.0, 0.0, 0.5),
                    "rotation_quaternion": (1.0, 0.0, 0.0, 0.0),
                    "scale": (2.0, 1.0, 3.0),
                    "has_geometry": True,
                    "geometry_key": "BlockMesh",
                    "local_bounds": ([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]),
                    "material": "Clay",
                    "properties": {"weight": 4.0},
                    "collections": ["Props"],
                },
            ],
            "camera": {
                "eye": (0.0, -5.0, 2.0),
                "forward": (0.0, 1.0, -0.2),
                "up": (0.0, 0.2, 1.0),
                "fov": 45.0,
                "near": 0.1,
                "far": 100.0,
            },
            "output": {"width": 1280, "height": 720, "fps": 30, "blender_unit": "CENTIMETERS"},
        }
        recipe = exchange.build_crucible_recipe(snapshot)
        self.assertEqual(recipe["format"], "crucible.scene")
        self.assertEqual(recipe["schemaVersion"], 2)
        self.assertEqual(recipe["output"]["units"], "cm")
        self.assertEqual(len(recipe["geometries"]), 1)
        self.assertEqual(recipe["geometries"][0]["type"], "box")
        for node in recipe["nodes"]:
            self.assertNotIn("asset", node)

        parsed = exchange.parse_crucible_recipe(recipe)
        self.assertIsNone(parsed["glb_path"])
        self.assertEqual(len(parsed["nodes"]), 2)
        self.assertEqual(parsed["nodes"][0]["location"], [1.0, 2.0, 3.0])
        self.assertEqual(parsed["nodes"][1]["scale"], [2.0, 1.0, 3.0])
        self.assertEqual(parsed["nodes"][1]["properties"], {"weight": 4.0})

    def test_parse_crucible_recipe_supports_all_primitives_and_sidecar_guard(self):
        for geo_def in (
            {"id": "g_box", "type": "box"},
            {"id": "g_sph", "type": "sphere", "segments": 8, "rings": 6},
            {"id": "g_ico", "type": "icoSphere", "subdivisions": 1},
            {"id": "g_cyl", "type": "cylinder", "segments": 8},
            {"id": "g_cone", "type": "cone", "radiusTop": 0.2, "radiusBottom": 1.0, "segments": 8},
            {"id": "g_tor", "type": "torus", "tubeRadius": 0.2, "segments": 12, "sides": 8},
            {"id": "g_grid", "type": "grid", "segments": 2},
            {"id": "g_circ", "type": "circle", "segments": 8, "innerRadius": 0.3},
            {
                "id": "g_mesh",
                "type": "mesh",
                "base": {"type": "box", "bevel": 0},
                "edits": [
                    {"op": "transform_selection", "select": {"all": True}, "scale": [2.0, 4.0, 6.0]},
                    {"op": "translate", "select": {"all": True}, "offset": [1.0, 2.0, 3.0]},
                ],
            },
        ):
            verts, faces, _ = exchange.build_primitive_mesh_data(geo_def)
            self.assertGreater(len(verts), 0, geo_def["id"])
            self.assertGreater(len(faces), 0, geo_def["id"])

        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(ValueError):
                exchange.parse_crucible_recipe({"format": "crucible.scene", "schemaVersion": 1, "glb": "../escape.glb"}, recipe_directory=directory)
            parsed = exchange.parse_crucible_recipe({"format": "crucible.scene", "schemaVersion": 1, "glb": "model.glb"}, recipe_directory=directory)
            self.assertTrue(parsed["glb_path"].endswith("model.glb"))

    def test_parse_v2_recipe_supports_inline_geo_and_euler_degrees(self):
        v2_recipe = {
            "format": "crucible.scene",
            "schemaVersion": 2,
            "nodes": [
                {
                    "id": "v2_box",
                    "translation": [1.0, 2.0, -3.0],
                    "rotation": [0.0, 90.0, 0.0],
                    "scale": [1.0, 1.0, 1.0],
                    "geo": {"type": "box", "width": 2.0, "height": 4.0, "depth": 6.0},
                },
                {
                    "id": "v2_capsule",
                    "geo": {"type": "capsule", "radius": 0.25, "height": 1.5},
                },
                {
                    "id": "v2_plane",
                    "geo": {"type": "plane", "width": 4.0, "depth": 2.0},
                },
            ],
        }
        parsed = exchange.parse_crucible_recipe(v2_recipe)
        self.assertEqual(len(parsed["nodes"]), 3)
        box_node = parsed["nodes"][0]
        self.assertEqual(box_node["location"], [1.0, 3.0, 2.0])
        # +90 deg around Y in Crucible Y-up == +90 deg around Z in Blender Z-up: (cos(45), 0, 0, sin(45))
        expected_half = math.sqrt(0.5)
        self.assertAlmostEqual(box_node["rotation_quaternion"][0], expected_half, places=5)
        self.assertAlmostEqual(box_node["rotation_quaternion"][1], 0.0, places=5)
        self.assertAlmostEqual(box_node["rotation_quaternion"][2], 0.0, places=5)
        self.assertAlmostEqual(box_node["rotation_quaternion"][3], expected_half, places=5)
        self.assertIsNotNone(box_node["geometry"])
        self.assertIn(box_node["geometry"], parsed["geometries"])

    def test_parse_rejects_non_finite_transforms_and_camera_values(self):
        bad_recipes = [
            {"format": "crucible.scene", "schemaVersion": 1, "nodes": [{"id": "n", "translation": [float("nan"), 0, 0]}]},
            {"format": "crucible.scene", "schemaVersion": 1, "nodes": [{"id": "n", "rotation": [0, float("inf"), 0, 1]}]},
            {"format": "crucible.scene", "schemaVersion": 1, "nodes": [{"id": "n", "rotation": [0, 0, 0, 0]}]},
            {"format": "crucible.scene", "schemaVersion": 1, "nodes": [{"id": "n", "scale": [1, float("-inf"), 1]}]},
            {"format": "crucible.scene", "schemaVersion": 1, "camera": {"eye": [0, float("nan"), 5]}},
            {"format": "crucible.scene", "schemaVersion": 1, "camera": {"fov": float("nan")}},
        ]
        for bad in bad_recipes:
            with self.assertRaises(ValueError):
                exchange.parse_crucible_recipe(bad)

    def test_read_glb_chunks_rejects_oversized_chunk_length(self):
        import struct

        json_bytes = b'{"asset":{"version":"2.0"}} '
        declared_total = 12 + 8 + len(json_bytes)
        bad_chunk_len = len(json_bytes) + 100
        malformed = struct.pack("<III", exchange.GLB_MAGIC, exchange.GLB_VERSION, declared_total)
        malformed += struct.pack("<II", bad_chunk_len, exchange.GLB_CHUNK_JSON) + json_bytes
        with self.assertRaises(ValueError) as raised:
            exchange.read_glb_chunks(malformed)
        self.assertIn("chunk length", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
