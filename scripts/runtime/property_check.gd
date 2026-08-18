extends SceneTree

func _has_class_prop(cls: String, prop: String) -> Dictionary:
	# P25: ClassDB.class_has_property() does not exist in 4.7. false = include inherited.
	for d in ClassDB.class_get_property_list(cls, false):
		if String(d.get("name", "")) == prop:
			return d
	return {}

func _initialize() -> void:
	var scene := OS.get_environment("MCP_SCENE")
	var node_path := OS.get_environment("MCP_NODE")
	var prop := OS.get_environment("MCP_PROP")
	printerr("MCP_CHECK_NODE: ", node_path)
	printerr("MCP_CHECK_PROP: ", prop)

	var packed = load(scene)
	if packed == null:
		printerr("MCP_CHECK_ERROR: scene failed to load")
		quit()
		return
	var root = packed.instantiate()
	var node = root if node_path == "." else root.get_node_or_null(node_path)
	if node == null:
		printerr("MCP_CHECK_ERROR: no such node")
		quit()
		return

	var cls: String = node.get_class()
	printerr("MCP_CHECK_TYPE: ", cls)

	var scr = node.get_script()
	if scr != null:
		for d in scr.get_script_property_list():
			# P23: skip the type-0 category header naming the class. Measured on a real
			# project: FloorController has NO exports, yet its property list is
			# ["FloorController"]. Without this filter, asking whether the property
			# "FloorController" exists on that node answers yes.
			if int(d.get("type", 0)) == 0:
				continue
			if String(d.get("name", "")) == prop:
				printerr("MCP_CHECK_FOUND: script|", d.get("type"), "|", type_string(int(d.get("type", 0))))
				printerr("MCP_CHECK_DONE: 1")
				quit()
				return

	var found := _has_class_prop(cls, prop)
	if not found.is_empty():
		printerr("MCP_CHECK_FOUND: class|", found.get("type"), "|", type_string(int(found.get("type", 0))))
		printerr("MCP_CHECK_DONE: 1")
		quit()
		return

	# Not found — offer near names so the caller can see a typo rather than a bare "no".
	var names := []
	if scr != null:
		for d in scr.get_script_property_list():
			if int(d.get("type", 0)) == 0:
				continue
			names.append(String(d.get("name", "")))
	for d in ClassDB.class_get_property_list(cls, false):
		names.append(String(d.get("name", "")))
	# Substring matching does NOT catch typos: measured, "position".contains("positon")
	# is false and so is the reverse, so the most common real case would suggest nothing.
	# String.similarity() (Sorensen-Dice) separates cleanly on measured pairs:
	#   positon~position 0.769, postion~position 0.769, visable~visible 0.667,
	#   speed~Speed 1.000 (case), modulate~modulate_self 0.737,
	#   rotation~position 0.429, xyz~position 0.000
	# 0.6 admits every typo above and rejects every unrelated name above.
	var low := prop.to_lower()
	var scored := []
	for n in names:
		if n == "":
			continue
		var s: float = low.similarity(n.to_lower())
		if s >= 0.6:
			scored.append([s, n])
	scored.sort_custom(func(a, b): return a[0] > b[0])
	for i in range(min(5, scored.size())):
		printerr("MCP_CHECK_NEAR: ", scored[i][1])
	printerr("MCP_CHECK_FOUND: none||")
	printerr("MCP_CHECK_DONE: 1")
	quit()
