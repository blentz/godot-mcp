extends SceneTree

# Markers go to stderr via printerr() so they interleave with Godot's own errors in one
# stream and can be correlated in a single pass — the result Phase 2 arrived at after a
# cross-stream positional join misattributed a shader error to the wrong file.
func _initialize() -> void:
	var path := OS.get_environment("MCP_SCRIPT_PATH")
	printerr("MCP_INFO_PATH: ", path)
	var scr = load(path)
	if scr == null:
		printerr("MCP_INFO_LOADED: false")
		quit()
		return
	printerr("MCP_INFO_LOADED: true")
	# P24: with no built assembly this is the empty string while everything else is empty
	# too, and nothing throws. It is the only reliable signal that introspection failed.
	printerr("MCP_INFO_BASE: ", scr.get_instance_base_type())
	for d in scr.get_script_property_list():
		# P23, corrected per Task 2 review round 1 (Critical/Major #2, same defect class): the
		# first entry is a category header naming the class itself, type 0 (Nil) with usage
		# PROPERTY_USAGE_CATEGORY (128). Filtering on `type == 0` alone was over-broad — an
		# untyped script var (`var loose_var`) is ALSO type 0, but with usage
		# PROPERTY_USAGE_SCRIPT_VARIABLE (4096) | PROPERTY_USAGE_NIL_IS_VARIANT (131072) — a
		# genuine, settable property that the old filter wrongly discarded. Usage is the only
		# field that distinguishes the two. Also excludes @export_group/@export_subgroup headers
		# (PROPERTY_USAGE_GROUP/SUBGROUP), which a script's own property list can carry too, for
		# the same reason property_check.gd filters all three on the ClassDB side.
		if (int(d.get("usage", 0)) & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP)) != 0:
			continue
		printerr("MCP_INFO_PROP: ", d.get("name"), "|", d.get("type"), "|", d.get("hint"), "|", type_string(int(d.get("type", 0))))
	for d in scr.get_script_signal_list():
		printerr("MCP_INFO_SIGNAL: ", d.get("name"))
	printerr("MCP_INFO_METHODS: ", scr.get_script_method_list().size())
	printerr("MCP_INFO_DONE: 1")
	quit()
