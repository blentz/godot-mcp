extends SceneTree


func _names(arr) -> Array:
	var out := []
	for d in arr:
		out.append(str(d.get("name")) + " : type=" + str(d.get("type")) + " hint=" + str(d.get("hint")))
	return out


func _initialize() -> void:
	var cs := load("res://nodes/ProbeThrow.cs")
	print("PROBE_SCRIPT: ", cs)
	if cs != null:
		print("PROBE_BASE: ", cs.get_instance_base_type())
		print("PROBE_PROPS: ", _names(cs.get_script_property_list()))
		print("PROBE_SIGNALS: ", _names(cs.get_script_signal_list()))
		print("PROBE_METHODS_COUNT: ", cs.get_script_method_list().size())

	var real := load("res://nodes/FireGridNode.cs")
	if real != null:
		print("PROBE_REAL_BASE: ", real.get_instance_base_type())
		print("PROBE_REAL_PROPS: ", _names(real.get_script_property_list()))

	print("PROBE_BEFORE_THROW")
	var n = cs.new()
	root.add_child(n)
	print("PROBE_AFTER_THROW")
	quit()
