"""Drives the engine and scene_export call sites with a faked bpy and mathutils, so no Blender is needed."""
import math
import os
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

FAKE_MODULE_NAMES = ("bpy", "mathutils", "cook_blender.engine", "cook_blender.scene_export", "cook_blender.bridge_ops")
REAL_MODULES = {}


class Vector:
    def __init__(self, values):
        self.values = tuple(float(value) for value in values)

    @property
    def z(self):
        return self.values[2]

    def __iter__(self):
        return iter(self.values)

    def __getitem__(self, index):
        return self.values[index]

    def __add__(self, other):
        return Vector(a + b for a, b in zip(self.values, other.values))

    def __sub__(self, other):
        return Vector(a - b for a, b in zip(self.values, other.values))

    def __mul__(self, factor):
        return Vector(a * factor for a in self.values)

    def dot(self, other):
        return sum(a * b for a, b in zip(self.values, other.values))

    def copy(self):
        return Vector(self.values)

    def normalized(self):
        length = math.sqrt(self.dot(self))
        return Vector(a / length for a in self.values) if length > 0.0 else Vector(self.values)


class IdentityMatrix:
    def __init__(self, translation=(0.0, 0.0, 0.0)):
        self.translation = Vector(translation)

    def to_3x3(self):
        return self

    def __matmul__(self, vector):
        return vector

    def __iter__(self):
        return iter([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])


class FakeBase:
    def __init__(self):
        self.errors = []
        self.stats = []

    def report(self, kinds, message):
        pass

    def update_stats(self, *arguments):
        pass

    def error_set(self, message):
        self.errors.append(message)

    def test_break(self):
        return False


class FakeOperatorBase:
    def __init__(self):
        self.reports = []
        self.filepath = ""
        self.selected_only = False
        self.write_recipe = True

    def report(self, kinds, message):
        self.reports.append((set(kinds), message))


def install_fakes():
    fake_types = types.SimpleNamespace(
        PropertyGroup=object,
        AddonPreferences=object,
        RenderEngine=FakeBase,
        Panel=object,
        Operator=FakeOperatorBase,
        Scene=type("Scene", (), {}),
        Object=type("Object", (), {}),
        Collection=type("Collection", (), {}),
    )
    fake_bpy = types.ModuleType("bpy")
    fake_bpy.types = fake_types
    fake_bpy.props = mock.MagicMock()
    fake_bpy.utils = mock.MagicMock()
    fake_bpy.path = types.SimpleNamespace(abspath=lambda path: "ABSOLUTE:" + path)
    fake_bpy.context = mock.MagicMock()
    fake_bpy.context.preferences.addons.get.return_value = None
    fake_bpy.ops = mock.MagicMock()
    fake_bpy.data = mock.MagicMock()
    fake_mathutils = types.ModuleType("mathutils")
    fake_mathutils.Matrix = IdentityMatrix
    fake_mathutils.Vector = Vector
    for name in FAKE_MODULE_NAMES:
        REAL_MODULES[name] = sys.modules.pop(name, None)
    sys.modules["bpy"] = fake_bpy
    sys.modules["mathutils"] = fake_mathutils


def setUpModule():
    install_fakes()


def tearDownModule():
    for name in FAKE_MODULE_NAMES:
        sys.modules.pop(name, None)
        if REAL_MODULES.get(name) is not None:
            sys.modules[name] = REAL_MODULES[name]


def fake_depsgraph(environment_cap=0.0):
    scene = mock.MagicMock()
    scene.render.resolution_x = 8
    scene.render.resolution_y = 8
    scene.render.resolution_percentage = 100
    scene.cook.environment_cap = environment_cap
    scene.cook.samples = 1
    scene.cook.max_bounces = 1
    scene.cook.seed = 0
    scene.cook.pixel_filter = "box"
    scene.cook.filter_width = 1.0
    return mock.Mock(scene=scene)


class EngineCallSiteTests(unittest.TestCase):
    def setUp(self):
        from cook_blender import engine
        self.engine = engine
        self.render_engine = engine.CookRenderEngine()
        self.addCleanup(mock.patch.stopall)

    def test_the_engine_gives_the_tracer_folder_check_blenders_path_expander(self):
        stop = RuntimeError("stop after the folder check")
        with mock.patch.object(self.engine.native_runner, "resolve_native_directory", side_effect=stop) as resolve:
            self.render_engine.render(fake_depsgraph())
        self.assertIs(resolve.call_args.kwargs["expand_path"], sys.modules["bpy"].path.abspath)

    def test_a_non_finite_environment_cap_is_refused_on_the_render_path(self):
        description = {"camera": {"fov": 40.0}}
        for value in (float("nan"), float("inf")):
            render_engine = self.engine.CookRenderEngine()
            with tempfile.TemporaryDirectory() as directory:
                with mock.patch.object(self.engine.native_runner, "resolve_native_directory", return_value=directory), \
                        mock.patch.object(self.engine.native_runner, "resolve_node_executable", return_value="node"), \
                        mock.patch.object(self.engine, "export_scene", return_value=(description, {}, {})), \
                        mock.patch.object(self.engine.CookRenderEngine, "report_export"), \
                        mock.patch.object(self.engine.native_runner, "run_with_cancel") as run:
                    render_engine.render(fake_depsgraph(value))
            run.assert_not_called()
            self.assertEqual(len(render_engine.errors), 1)
            self.assertIn("environment cap", render_engine.errors[0])


def fake_mesh_scene(clip_start, clip_end):
    camera_data = mock.MagicMock(type="PERSP", sensor_fit="AUTO", sensor_width=36.0, sensor_height=24.0, lens=50.0, shift_x=0.0, shift_y=0.0)
    camera_data.clip_start = clip_start
    camera_data.clip_end = clip_end
    camera_data.dof.use_dof = False
    camera_object = mock.MagicMock(data=camera_data, matrix_world=IdentityMatrix())
    camera_object.name = "Camera"
    scene = mock.MagicMock()
    scene.camera.evaluated_get.return_value = camera_object
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1.0
    scene.render.film_transparent = False
    scene.name = "Scene"
    return scene, camera_object


def fake_mesh_instance():
    original = mock.MagicMock(type="MESH", hide_render=False, is_holdout=False, is_shadow_catcher=False, modifiers=[])
    original.name = "Cube"
    original.data.name = "CubeMesh"
    evaluated = mock.MagicMock(type="MESH", original=original)
    return mock.MagicMock(object=evaluated, is_instance=False, parent=None, show_self=True)


class SceneExportCallSiteTests(unittest.TestCase):
    def setUp(self):
        from cook_blender import scene_export
        self.scene_export = scene_export
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.addCleanup(mock.patch.stopall)

    def test_the_exported_far_plane_is_the_cameras_clip_end(self):
        scene, camera_object = fake_mesh_scene(0.1, 100.0)
        camera_entry, _ = self.scene_export.build_camera_entries(scene, 8, 8, {}, camera_object=camera_object, honor_roll=True)
        self.assertEqual(camera_entry["far"], 100.0)

    def test_a_scene_of_empty_meshes_gets_the_no_triangles_message(self):
        scene, _ = fake_mesh_scene(0.1, 100.0)
        depsgraph = mock.MagicMock(scene=scene, object_instances=[fake_mesh_instance()])
        with mock.patch.object(self.scene_export, "mesh_to_triangle_groups", return_value={}), \
                mock.patch.object(self.scene_export, "evaluated_mesh_digest", return_value=(0, "digest")):
            with self.assertRaises(ValueError) as raised:
                self.scene_export.export_scene(depsgraph, 8, 8, self.directory.name)
        self.assertIn("no triangles", str(raised.exception))
        self.assertNotIn("enabled for rendering", str(raised.exception))


class FakeBlenderObject:
    def __init__(self, name, obj_type="MESH", location=(0.0, 0.0, 0.0), props=None):
        self.name = name
        self.type = obj_type
        self.location = location
        self.rotation_mode = "QUATERNION"
        self.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        self.scale = (1.0, 1.0, 1.0)
        self.parent = None
        self.hide_viewport = False
        self.hide_render = False
        self.material_slots = []
        self.data = mock.Mock(name=f"{name}Data", materials=[])
        self.data.name = f"{name}Data"
        self.bound_box = [(-0.5, -0.5, -0.5), (0.5, 0.5, 0.5)]
        self.modifiers = []
        self._props = dict(props or {})
        self.selected = False

    def items(self):
        return list(self._props.items())

    def __contains__(self, key):
        return key in self._props

    def __getitem__(self, key):
        return self._props[key]

    def __setitem__(self, key, value):
        self._props[key] = value

    def __delitem__(self, key):
        del self._props[key]

    def select_set(self, flag):
        self.selected = bool(flag)


class FakeCollectionObjects(list):
    def link(self, item):
        if item not in self:
            self.append(item)

    def unlink(self, item):
        if item in self:
            self.remove(item)


class FakeDataCollection(list):
    def __init__(self, new_factory):
        super().__init__()
        self.new = mock.Mock(side_effect=new_factory)


class BridgeOpsCallSiteTests(unittest.TestCase):
    def setUp(self):
        from cook_blender import bridge_ops
        self.bridge_ops = bridge_ops
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.addCleanup(mock.patch.stopall)
        sys.modules["bpy"].path.abspath = lambda path: path
        sys.modules["bpy"].data = mock.MagicMock()

    def _make_context(self, objects=(), selected=()):
        scene = mock.MagicMock()
        scene.name = "BridgeScene"
        scene.camera = None
        scene.objects = list(objects)
        scene.render.resolution_x = 1280
        scene.render.resolution_y = 720
        scene.render.resolution_percentage = 100
        scene.render.fps = 24
        scene.unit_settings.length_unit = "METERS"
        scene.crucible_bridge.exchange_path = ""
        scene.crucible_bridge.selected_only = False
        scene.crucible_bridge.write_recipe = True
        scene.collection.children = FakeCollectionObjects()
        scene.collection.objects = FakeCollectionObjects(objects)
        context = mock.MagicMock()
        context.scene = scene
        context.selected_objects = list(selected)
        return context

    def test_send_refuses_missing_path_with_actionable_error(self):
        op = self.bridge_ops.COOK_OT_send_to_crucible()
        context = self._make_context(objects=[FakeBlenderObject("Cube")])
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("CRUCIBLE_EXCHANGE_DIR", None)
            result = op.execute(context)
        self.assertEqual(result, {"CANCELLED"})
        self.assertEqual(op.reports[-1][0], {"ERROR"})
        self.assertIn("Exchange path", op.reports[-1][1])

    def test_send_selected_only_refuses_empty_selection(self):
        op = self.bridge_ops.COOK_OT_send_to_crucible()
        op.filepath = self.directory.name
        op.selected_only = True
        op.properties = mock.Mock(is_property_set=lambda name: name in ("selected_only",))
        context = self._make_context(objects=[FakeBlenderObject("Cube")], selected=[])
        result = op.execute(context)
        self.assertEqual(result, {"CANCELLED"})
        self.assertIn("no objects are selected", op.reports[-1][1])

    def test_send_exports_glb_with_yup_and_apply_plus_inline_recipe(self):
        from cook_blender import crucible_exchange as exchange

        cube = FakeBlenderObject("Hero", location=(1.0, 2.0, 3.0), props={"tag": "hero"})
        context = self._make_context(objects=[cube], selected=[cube])
        op = self.bridge_ops.COOK_OT_send_to_crucible()
        op.filepath = self.directory.name
        op.selected_only = True
        op.write_recipe = True
        op.properties = mock.Mock(is_property_set=lambda name: name in ("selected_only", "write_recipe"))

        def fake_export_gltf(**kwargs):
            glb_bytes = exchange.write_glb_chunks({
                "asset": {"version": "2.0"},
                "scene": 0,
                "scenes": [{"nodes": [0]}],
                "nodes": [{"name": "Hero", "extras": {"tag": "hero"}}],
            })
            with open(kwargs["filepath"], "wb") as handle:
                handle.write(glb_bytes)
            return {"FINISHED"}

        fake_bpy = sys.modules["bpy"]
        fake_bpy.ops.export_scene.gltf.side_effect = fake_export_gltf
        result = op.execute(context)
        self.assertEqual(result, {"FINISHED"})
        kwargs = fake_bpy.ops.export_scene.gltf.call_args.kwargs
        self.assertTrue(kwargs["export_yup"])
        self.assertTrue(kwargs["export_apply"])
        self.assertTrue(kwargs["use_selection"])
        recipe_path = os.path.join(self.directory.name, "BridgeScene.cru")
        self.assertTrue(os.path.isfile(recipe_path))
        with open(recipe_path, "r", encoding="utf-8") as handle:
            import json
            recipe = json.load(handle)
        self.assertEqual(recipe["format"], "crucible.scene")
        self.assertEqual(recipe["schemaVersion"], 2)
        self.assertEqual(recipe["nodes"][0]["properties"], {"tag": "hero"})

    def test_receive_glb_unpacks_extras_without_double_rotation(self):
        from cook_blender import crucible_exchange as exchange

        glb_path = os.path.join(self.directory.name, "incoming.glb")
        glb_bytes = exchange.write_glb_chunks({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0], "extras": {"crucibleCollections": [{"id": "Props", "label": "Props", "visible": True}]}}],
            "nodes": [{"name": "Crate", "extras": {"properties": {"weight": 3.5}, "crucibleCollections": ["Props"]}}],
        })
        with open(glb_path, "wb") as handle:
            handle.write(glb_bytes)

        imported_obj = FakeBlenderObject("Crate", location=(1.0, 2.0, 3.0), props={"properties": {"weight": 3.5}})
        fake_bpy = sys.modules["bpy"]
        fake_bpy.data.objects = FakeDataCollection(lambda name, data: FakeBlenderObject(name))
        created_collection = mock.MagicMock()
        created_collection.name = "Props"
        created_collection.objects = FakeCollectionObjects()
        created_collection.children = FakeCollectionObjects()
        fake_bpy.data.collections.get.return_value = None
        fake_bpy.data.collections.new.return_value = created_collection

        def fake_import_gltf(**kwargs):
            fake_bpy.data.objects.append(imported_obj)
            return {"FINISHED"}

        fake_bpy.ops.import_scene.gltf.side_effect = fake_import_gltf
        context = self._make_context()
        op = self.bridge_ops.COOK_OT_receive_from_crucible()
        op.filepath = glb_path
        result = op.execute(context)
        self.assertEqual(result, {"FINISHED"})
        self.assertEqual(imported_obj.location, (1.0, 2.0, 3.0))
        self.assertEqual(imported_obj["weight"], 3.5)
        self.assertNotIn("properties", imported_obj)
        self.assertIn(imported_obj, created_collection.objects)

    def test_receive_json_rejects_sidecar_path_traversal(self):
        import json

        recipe_path = os.path.join(self.directory.name, "bad.crucible.json")
        with open(recipe_path, "w", encoding="utf-8") as handle:
            json.dump({"format": "crucible.scene", "schemaVersion": 1, "glb": "../../secret.glb"}, handle)

        fake_bpy = sys.modules["bpy"]
        fake_bpy.ops.import_scene.gltf.reset_mock()
        context = self._make_context()
        op = self.bridge_ops.COOK_OT_receive_from_crucible()
        op.filepath = recipe_path
        result = op.execute(context)
        self.assertEqual(result, {"CANCELLED"})
        self.assertEqual(op.reports[-1][0], {"ERROR"})
        self.assertIn("..", op.reports[-1][1])
        fake_bpy.ops.import_scene.gltf.assert_not_called()

    def test_receive_cru_and_legacy_json_inline_creates_objects_with_yup_to_zup_and_properties(self):
        import json

        for filename, schema_version in (("inline.cru", 2), ("inline.crucible.json", 1)):
            recipe_path = os.path.join(self.directory.name, filename)
            with open(recipe_path, "w", encoding="utf-8") as handle:
                json.dump({
                    "format": "crucible.scene",
                    "schemaVersion": schema_version,
                    "geometries": [{"id": "box_geo", "type": "box", "bevel": 0}],
                    "materials": [{"id": "clay", "color": [0.8, 0.2, 0.1], "metallic": 0.0, "roughness": 0.4}],
                    "collections": [{"id": "props", "label": "Props", "visible": True}],
                    "nodes": [{
                        "id": "Crate",
                        "translation": [1.0, 3.0, -2.0],
                        "rotation": [0.0, 0.0, 0.0, 1.0],
                        "scale": [1.0, 2.0, 1.0],
                        "geometry": "box_geo",
                        "material": "clay",
                        "collections": ["props"],
                        "properties": {"tag": "crate"},
                    }],
                }, handle)

            fake_bpy = sys.modules["bpy"]
            created_objects = []
            created_collection = mock.MagicMock()
            created_collection.name = "Props"
            created_collection.objects = FakeCollectionObjects()
            created_collection.children = FakeCollectionObjects()
            fake_bpy.data.collections.get.return_value = None
            fake_bpy.data.collections.new.return_value = created_collection
            fake_bpy.data.meshes.new.side_effect = lambda name: mock.MagicMock(name=name, materials=[])
            fake_bpy.data.materials.new.side_effect = lambda name: mock.MagicMock(name=name, node_tree=None)

            def new_object(name, data):
                created_object = FakeBlenderObject(name)
                created_object.data = data
                created_objects.append(created_object)
                return created_object

            fake_bpy.data.objects = FakeDataCollection(new_object)
            context = self._make_context()
            operator = self.bridge_ops.COOK_OT_receive_from_crucible()
            operator.filepath = recipe_path
            result = operator.execute(context)
            self.assertEqual(result, {"FINISHED"}, filename)
            self.assertEqual(len(created_objects), 1, filename)
            self.assertEqual(created_objects[0].location, (1.0, 2.0, 3.0), filename)
            self.assertEqual(created_objects[0]["tag"], "crate", filename)
            self.assertIn(created_objects[0], created_collection.objects, filename)

    def test_selected_child_without_parent_exports_world_trs_and_distinct_modifier_keys(self):
        parent = FakeBlenderObject("Parent", location=(10.0, 0.0, 0.0))
        child = FakeBlenderObject("Child", location=(0.0, 2.0, 1.0))
        child.parent = parent
        child.matrix_world = mock.Mock(decompose=lambda: ((10.0, 2.0, 1.0), (1.0, 0.0, 0.0, 0.0), (1.0, 1.0, 1.0)))
        shared_a = FakeBlenderObject("SharedA")
        shared_b = FakeBlenderObject("SharedB")
        shared_a.data = shared_b.data
        shared_b.modifiers = [mock.Mock(show_viewport=True, show_render=True)]
        context = self._make_context(objects=[parent, child, shared_a, shared_b], selected=[child, shared_a, shared_b])
        snapshot, _, _ = self.bridge_ops._collect_scene_snapshot(context.scene, [child, shared_a, shared_b])
        child_rec = next(record for record in snapshot["objects"] if record["name"] == "Child")
        self.assertIsNone(child_rec["parent"])
        self.assertEqual(child_rec["location"], (10.0, 2.0, 1.0))
        rec_a = next(record for record in snapshot["objects"] if record["name"] == "SharedA")
        rec_b = next(record for record in snapshot["objects"] if record["name"] == "SharedB")
        self.assertNotEqual(rec_a["geometry_key"], rec_b["geometry_key"])

    def test_receive_glb_suffixed_duplicate_preserves_collection_placement(self):
        from cook_blender import crucible_exchange as exchange

        glb_path = os.path.join(self.directory.name, "dup.glb")
        glb_bytes = exchange.write_glb_chunks({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0], "extras": {"crucibleCollections": [{"id": "Props", "label": "Props", "visible": True}]}}],
            "nodes": [{"name": "Crate", "extras": {"crucibleCollections": ["Props"]}}],
        })
        with open(glb_path, "wb") as handle:
            handle.write(glb_bytes)

        existing = FakeBlenderObject("Crate")
        duplicate = FakeBlenderObject("Crate.001")
        fake_bpy = sys.modules["bpy"]
        fake_bpy.data.objects = FakeDataCollection(lambda name, data: FakeBlenderObject(name))
        fake_bpy.data.objects.append(existing)
        props_col = mock.MagicMock()
        props_col.name = "Props"
        props_col.objects = FakeCollectionObjects([existing])
        props_col.children = FakeCollectionObjects()
        fake_bpy.data.collections.get.return_value = props_col

        def fake_import_gltf(**kwargs):
            fake_bpy.data.objects.append(duplicate)
            return {"FINISHED"}

        fake_bpy.ops.import_scene.gltf.side_effect = fake_import_gltf
        context = self._make_context()
        op = self.bridge_ops.COOK_OT_receive_from_crucible()
        op.filepath = glb_path
        result = op.execute(context)
        self.assertEqual(result, {"FINISHED"})
        self.assertIn(duplicate, props_col.objects)

    def test_panel_draws_controls_and_buttons(self):
        panel = self.bridge_ops.COOK_PT_crucible_bridge()
        panel.layout = mock.MagicMock()
        context = self._make_context()
        panel.draw(context)
        self.assertEqual(panel.layout.prop.call_count, 3)
        self.assertEqual(panel.layout.column.return_value.operator.call_count, 2)


if __name__ == "__main__":
    unittest.main()
