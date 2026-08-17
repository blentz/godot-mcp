extends SceneTree

var frames := 0


func _initialize() -> void:
	if not InputMap.has_action("probe_fire"):
		InputMap.add_action("probe_fire")
		var ev := InputEventKey.new()
		ev.keycode = KEY_SPACE
		InputMap.action_add_event("probe_fire", ev)
	print("PROBE_ACTIONS: ", InputMap.get_actions().size())


func _process(_delta: float) -> bool:
	frames += 1
	if frames == 2:
		var ev := InputEventKey.new()
		ev.keycode = KEY_SPACE
		ev.pressed = true
		Input.parse_input_event(ev)
		print("PROBE_INJECTED at frame ", frames)
	if frames == 3:
		print(
			"PROBE_INPUT: pressed=",
			Input.is_action_pressed("probe_fire"),
			" just_pressed=",
			Input.is_action_just_pressed("probe_fire"),
			" strength=",
			Input.get_action_strength("probe_fire")
		)
	if frames == 4:
		var up := InputEventKey.new()
		up.keycode = KEY_SPACE
		up.pressed = false
		Input.parse_input_event(up)
	if frames == 5:
		print("PROBE_INPUT_RELEASED: pressed=", Input.is_action_pressed("probe_fire"))
	return frames >= 6
