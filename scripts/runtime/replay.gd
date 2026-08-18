extends SceneTree

var _n := 0
var _frames := 1
var _sched := {}      # frame -> Array of {action, pressed}
var _dump := []
var _root_node = null

func _initialize() -> void:
	_frames = maxi(1, int(OS.get_environment("MCP_FRAMES")))
	var scene_path := OS.get_environment("MCP_SCENE")
	printerr("MCP_RP_SCENE: ", scene_path)
	var packed = load(scene_path)
	if packed == null:
		printerr("MCP_RP_LOADERR: scene failed to load")
		return
	_root_node = packed.instantiate()
	if _root_node == null:
		printerr("MCP_RP_LOADERR: scene failed to instantiate")
		return
	# P27: a SceneTree script replaces the main loop, so without this the tree is empty
	# and every replay acts on nothing while still reporting plausible output.
	get_root().add_child(_root_node)
	printerr("MCP_RP_LOADED: ", get_root().get_child_count())

	var sched_json = JSON.parse_string(OS.get_environment("MCP_SCHEDULE"))
	if sched_json == null:
		printerr("MCP_RP_ERROR: schedule is not valid JSON")
		return
	for entry in sched_json:
		var f := int(entry.get("frame", 0))
		if not _sched.has(f):
			_sched[f] = []
		_sched[f].append(entry)
	var dump_json = JSON.parse_string(OS.get_environment("MCP_DUMP"))
	if dump_json != null:
		_dump = dump_json

func _emit(action: String, pressed: bool, frame: int) -> void:
	if not InputMap.has_action(action):
		# P34: a bare project still has 91 built-in ui_* actions, so has_action
		# succeeding proves nothing — but failing is still conclusive.
		printerr("MCP_RP_EVENT: ", frame, "|", action, "|", pressed, "|no_such_action")
		return
	var evs := InputMap.action_get_events(action)
	if evs.is_empty():
		printerr("MCP_RP_EVENT: ", frame, "|", action, "|", pressed, "|action_has_no_events")
		return
	# P32: Input.action_press() would update action state but never reach _input.
	# Synthesizing a real event drives both paths. Do not "simplify" this.
	var ev := (evs[0] as InputEvent).duplicate()
	ev.pressed = pressed
	Input.parse_input_event(ev)
	printerr("MCP_RP_EVENT: ", frame, "|", action, "|", pressed, "|delivered")

func _dump_state() -> void:
	for spec in _dump:
		var node_path := String(spec.get("node", "."))
		var target = _root_node if node_path == "." else _root_node.get_node_or_null(node_path)
		if target == null:
			printerr("MCP_RP_STATE: ", node_path, "|<no_node>|false||")
			continue
		for prop in spec.get("properties", []):
			var name := String(prop)
			# P33: null and absent both read as null through get(). Only `in` separates
			# them, so presence is reported explicitly rather than inferred from value.
			var present: bool = name in target
			if not present:
				printerr("MCP_RP_STATE: ", node_path, "|", name, "|false||")
				continue
			var v = target.get(name)
			printerr("MCP_RP_STATE: ", node_path, "|", name, "|true|", JSON.stringify(v), "|", type_string(typeof(v)))

func _process(_delta: float) -> bool:
	_n += 1
	if _root_node == null:
		return true
	if _sched.has(_n):
		for entry in _sched[_n]:
			_emit(String(entry.get("action", "")), bool(entry.get("pressed", true)), _n)
	if _n >= _frames:
		_dump_state()
		printerr("MCP_RP_FRAMES: ", _n)
		printerr("MCP_RP_DONE: 1")
		return true
	return false
