extends SceneTree

# P35 regression harness: loads whatever project.godot is at --path and reports, for the action
# named by the MCP_ACTION env var, exactly what a real InputMap loaded from it — the only thing
# that actually matters, since a written file can parse and even report has_action() == true while
# binding zero events (see docs/capability-matrix.md P35). Every field printed here is read back
# from the live InputEventKey Godot itself constructed, not re-derived from the file text.


func _initialize() -> void:
	var action := OS.get_environment("MCP_ACTION")
	print("MCP_HAS_ACTION: ", InputMap.has_action(action))
	var events := InputMap.action_get_events(action)
	print("MCP_EVENT_COUNT: ", events.size())
	for i in range(events.size()):
		var e = events[i]
		if e is InputEventKey:
			print("MCP_EVENT_", i, "_KEYCODE: ", e.keycode)
			print("MCP_EVENT_", i, "_PHYSICAL: ", e.physical_keycode)
			print("MCP_EVENT_", i, "_DEVICE: ", e.device)
			print("MCP_EVENT_", i, "_ALT: ", e.alt_pressed)
			print("MCP_EVENT_", i, "_SHIFT: ", e.shift_pressed)
			print("MCP_EVENT_", i, "_CTRL: ", e.ctrl_pressed)
			print("MCP_EVENT_", i, "_META: ", e.meta_pressed)
		else:
			print("MCP_EVENT_", i, "_CLASS: ", e.get_class())
	quit()
