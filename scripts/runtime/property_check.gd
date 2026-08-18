extends SceneTree

# Review round 1, Critical + Major #2: `type == 0` is the wrong filter key in both directions.
# Measured on a real Node2D: ClassDB group/subgroup headers ("Transform", "Visibility", …) are
# type 0 with usage PROPERTY_USAGE_GROUP (64) or PROPERTY_USAGE_SUBGROUP (256) — `type == 0` alone
# let every one of them answer `exists: true`. An untyped script var (`var loose_var`) is ALSO
# type 0, but with usage PROPERTY_USAGE_SCRIPT_VARIABLE (4096) | PROPERTY_USAGE_NIL_IS_VARIANT
# (131072) = 135168 — a genuine, settable property that `type == 0` wrongly discarded. The
# category header a script's own property list begins with (Task 1's P23 case, e.g. a
# `class_name Widget` header) is usage PROPERTY_USAGE_CATEGORY (128). All three are usage flags,
# not a function of `type` at all — filtering on usage is the only test that gets all three right.
func _is_header(usage: int) -> bool:
	return (usage & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP)) != 0

func _has_class_prop(cls: String, prop: String) -> Dictionary:
	# P25: ClassDB.class_has_property() does not exist in 4.7. false = include inherited.
	for d in ClassDB.class_get_property_list(cls, false):
		if _is_header(int(d.get("usage", 0))):
			continue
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
		root.free()
		quit()
		return

	var cls: String = node.get_class()
	printerr("MCP_CHECK_TYPE: ", cls)

	var scr = node.get_script()
	if scr != null:
		for d in scr.get_script_property_list():
			# P23 + review Critical/Major#2: skip category/group/subgroup headers, but NOT a
			# genuine untyped ("type" == 0) script variable — see _is_header's doc comment.
			if _is_header(int(d.get("usage", 0))):
				continue
			if String(d.get("name", "")) == prop:
				printerr("MCP_CHECK_FOUND: script|", d.get("type"), "|", type_string(int(d.get("type", 0))))
				printerr("MCP_CHECK_DONE: 1")
				root.free()
				quit()
				return

	var found := _has_class_prop(cls, prop)
	if not found.is_empty():
		printerr("MCP_CHECK_FOUND: class|", found.get("type"), "|", type_string(int(found.get("type", 0))))
		printerr("MCP_CHECK_DONE: 1")
		root.free()
		quit()
		return

	# Not found — offer near names so the caller can see a typo rather than a bare "no". Review
	# Minor #6: gathered into a Dictionary (keys, insertion-ordered) rather than an Array so a
	# script property that shadows a same-named class property is not suggested twice, and so the
	# same _is_header filter that keeps headers out of the yes/no answer also keeps them out of
	# the suggestion pool.
	var seen := {}
	if scr != null:
		for d in scr.get_script_property_list():
			if _is_header(int(d.get("usage", 0))):
				continue
			var n := String(d.get("name", ""))
			if n != "":
				seen[n] = true
	for d in ClassDB.class_get_property_list(cls, false):
		if _is_header(int(d.get("usage", 0))):
			continue
		var n := String(d.get("name", ""))
		if n != "":
			seen[n] = true
	var names := seen.keys()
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
		var s: float = low.similarity(String(n).to_lower())
		if s >= 0.6:
			scored.append([s, n])
	scored.sort_custom(func(a, b): return a[0] > b[0])
	for i in range(min(5, scored.size())):
		printerr("MCP_CHECK_NEAR: ", scored[i][1])
	printerr("MCP_CHECK_FOUND: none||")
	printerr("MCP_CHECK_DONE: 1")
	root.free()
	quit()
