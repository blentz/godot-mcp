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
		# P23: the first entry is a category header naming the class itself, type 0 (Nil).
		# Emitting it would invent a property named after the class.
		if int(d.get("type", 0)) == 0 and String(d.get("name", "")) != "":
			continue
		printerr("MCP_INFO_PROP: ", d.get("name"), "|", d.get("type"), "|", d.get("hint"), "|", type_string(int(d.get("type", 0))))
	for d in scr.get_script_signal_list():
		printerr("MCP_INFO_SIGNAL: ", d.get("name"))
	printerr("MCP_INFO_METHODS: ", scr.get_script_method_list().size())
	printerr("MCP_INFO_DONE: 1")
	quit()
