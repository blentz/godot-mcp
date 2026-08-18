extends SceneTree

# Builds a MeshLibrary from a scene's top-level children: any child that is a MeshInstance3D, or
# has one as a direct child, becomes one library item named after the child, with the mesh and (if
# a sibling CollisionShape3D is present) its collision shape. This mirrors how the Godot editor's
# own MeshLibrary-from-scene import works, without requiring the editor (EditorInterface is not
# available in a plain --script run — everything here uses only runtime APIs).
#
# Args (after the `--` separator, via OS.get_cmdline_user_args()):
#   <scene res:// path> <output res:// path> [item name to include ...]
# With no item names given, every eligible child is included.
#
# Reports progress as MCP_MESH_* markers rather than requiring the caller to scrape prose: item
# names on stdout as they're added, the saved path and total on success (stdout), and any failure
# — including "no meshes found", which is a deliberate failure here rather than an empty library —
# as MCP_MESH_ERROR on stderr.
func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() < 2:
		printerr("MCP_MESH_ERROR: usage: export_mesh_library.gd <scene> <output> [item_name ...]")
		quit(1)
		return

	var scene_path: String = args[0]
	var output_path: String = args[1]
	var only: Array = args.slice(2)

	if not FileAccess.file_exists(scene_path):
		printerr("MCP_MESH_ERROR: scene not found: ", scene_path)
		quit(1)
		return

	var packed: PackedScene = load(scene_path)
	if packed == null:
		printerr("MCP_MESH_ERROR: failed to load scene: ", scene_path)
		quit(1)
		return

	var root := packed.instantiate()
	var lib := MeshLibrary.new()
	var item_id := 0

	for child in root.get_children():
		if only.size() > 0 and not only.has(child.name):
			continue
		var mesh_instance: MeshInstance3D = _find_mesh_instance(child)
		if mesh_instance == null or mesh_instance.mesh == null:
			continue

		lib.create_item(item_id)
		lib.set_item_name(item_id, child.name)
		lib.set_item_mesh(item_id, mesh_instance.mesh)

		for shape_child in child.get_children():
			if shape_child is CollisionShape3D and shape_child.shape != null:
				lib.set_item_shapes(item_id, [shape_child.shape])
				break

		print("MCP_MESH_ITEM: ", child.name)
		item_id += 1

	root.free()

	if item_id == 0:
		printerr("MCP_MESH_ERROR: no meshes found in scene: ", scene_path)
		quit(1)
		return

	var out_dir := output_path.get_base_dir()
	if out_dir != "res://" and not DirAccess.dir_exists_absolute(out_dir):
		DirAccess.make_dir_recursive_absolute(out_dir)

	var err := ResourceSaver.save(lib, output_path)
	if err != OK:
		printerr("MCP_MESH_ERROR: failed to save mesh library (code ", err, "): ", output_path)
		quit(1)
		return

	print("MCP_MESH_SAVED: ", output_path)
	print("MCP_MESH_TOTAL: ", item_id)
	quit(0)


func _find_mesh_instance(node: Node) -> MeshInstance3D:
	if node is MeshInstance3D:
		return node
	for child in node.get_children():
		if child is MeshInstance3D:
			return child
	return null
