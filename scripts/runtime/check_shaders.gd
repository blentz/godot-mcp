extends SceneTree

# Loading a shader is not enough to compile it — assigning it to a ShaderMaterial is.
# Compilation errors then arrive on stderr in the form parseGodotOutput understands.
#
# The MCP_SHADER_CHECK marker is printed with printerr(), NOT print(), so it lands on the SAME
# stream (stderr) as any SHADER ERROR that shader goes on to produce. Two separately-buffered
# streams (stdout for the marker, stderr for the error) carry no shared ordering a caller could
# reconstruct afterwards — putting both on one stream is what makes "the most recently printed
# marker before this error" a question that can actually be answered.
func _initialize() -> void:
	var found := 0
	for p in _all_shaders("res://"):
		found += 1
		printerr("MCP_SHADER_CHECK: ", p)
		var sh: Shader = load(p)
		if sh == null:
			printerr("SHADER ERROR: could not load shader")
			printerr("          at: (null) (", p, ":1)")
			continue
		var m := ShaderMaterial.new()
		m.shader = sh
	print("MCP_SHADER_TOTAL: ", found)
	quit()


func _all_shaders(dir_path: String) -> Array:
	var out := []
	var d := DirAccess.open(dir_path)
	if d == null:
		return out
	d.list_dir_begin()
	var name := d.get_next()
	while name != "":
		if name.begins_with("."):
			name = d.get_next()
			continue
		var full := dir_path.path_join(name)
		if d.current_is_dir():
			out.append_array(_all_shaders(full))
		elif name.ends_with(".gdshader"):
			out.append(full)
		name = d.get_next()
	d.list_dir_end()
	return out
