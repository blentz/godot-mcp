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
	# Review round 1, Minor #4: JSON.parse_string returns null both for genuinely invalid JSON
	# and for the valid-but-useless literal `null` — either way there is nothing to iterate.
	# A valid-but-wrong-shape value (an Object, int, float, String, bool) used to reach the `for`
	# loop below and die on a SCRIPT ERROR instead of a deliberate one; checked explicitly now.
	if sched_json == null or typeof(sched_json) != TYPE_ARRAY:
		printerr("MCP_RP_ERROR: schedule is not a valid JSON array")
		return
	for entry in sched_json:
		var f := int(entry.get("frame", 0))
		# Review round 1, Minor #5: a frame <= 0 can never fire (_n starts at 1), and used to be
		# silently absorbed into _sched with no trace in the marker stream at all. Still recorded
		# (in case a future frame counting scheme changes what "never fires" means), but now also
		# reported via the same MCP_RP_ERROR channel the summariser already treats as fatal, so a
		# caller cannot lose a scheduled action to this with zero signal.
		if f < 1:
			printerr("MCP_RP_ERROR: schedule entry has frame ", f, " (must be >= 1) and can never fire")
		if not _sched.has(f):
			_sched[f] = []
		_sched[f].append(entry)
	var dump_json = JSON.parse_string(OS.get_environment("MCP_DUMP"))
	if dump_json != null:
		_dump = dump_json

func _emit(action: String, pressed: bool, frame: int) -> void:
	# Review round 1, CRITICAL #1/#2: MCP_RP_EVENT used to be hand-assembled as
	# `frame|action|pressed|status`, pipe-joined. `action` is arbitrary data from the caller's
	# schedule (ultimately project.godot input action names, which Godot itself does not forbid
	# from containing "|"), so that format was both corruptible (a real "|" in `action` shifted
	# every field after it) AND an injection vector (`action = "nope|true|delivered"` forged a
	# `delivered` status the helper never actually reported — reproduced live against this exact
	# helper before this fix). A single JSON object per marker line closes both: `action` is a
	# JSON STRING VALUE, so any "|", quote, or newline inside it is escaped by JSON.stringify
	# rather than being read as a field separator or a line terminator — there is no position in
	# the encoded text a forged value can reach that lets it introduce a new key.
	var status: String
	if not InputMap.has_action(action):
		# P34: a bare project still has 91 built-in ui_* actions, so has_action
		# succeeding proves nothing — but failing is still conclusive.
		status = "no_such_action"
	else:
		var evs := InputMap.action_get_events(action)
		if evs.is_empty():
			status = "action_has_no_events"
		else:
			# P32: Input.action_press() would update action state but never reach _input.
			# Synthesizing a real event drives both paths. Do not "simplify" this.
			var ev := (evs[0] as InputEvent).duplicate()
			ev.pressed = pressed
			Input.parse_input_event(ev)
			status = "delivered"
	printerr("MCP_RP_EVENT: ", JSON.stringify({"frame": frame, "action": action, "pressed": pressed, "status": status}))

func _dump_state() -> void:
	for spec in _dump:
		var node_path := String(spec.get("node", "."))
		var target = _root_node if node_path == "." else _root_node.get_node_or_null(node_path)
		if target == null:
			# Review round 1, CRITICAL #2: `node_path` is caller data too (Godot permits "|" in a
			# real node NAME, so even reordering the old pipe-joined fields could not have made
			# this field safe) — same JSON-object fix as MCP_RP_EVENT above.
			#
			# Review round 2 (final phase review), Fix 3: `node_found` is now a STRUCTURAL key, out
			# of band from `property` — the sentinel string "<no_node>" used to live IN `property`,
			# which collided with a caller who genuinely wanted to dump a property actually named
			# "<no_node>" (measured live: it produced a false NODE_NOT_FOUND for a perfectly good
			# node). Same reasoning as the Critical #1/#2 pipe-delimiter fix: never encode control
			# information in a field that also carries caller data. `property` is `null` here —
			# there is no property being read when the node itself could not be resolved.
			printerr("MCP_RP_STATE: ", JSON.stringify({"node": node_path, "node_found": false, "property": null, "present": false, "value": null, "type": null}))
			continue
		for prop in spec.get("properties", []):
			var name := String(prop)
			# P33: null and absent both read as null through get(). Only `in` separates
			# them, so presence is reported explicitly rather than inferred from value.
			var present: bool = name in target
			if not present:
				printerr("MCP_RP_STATE: ", JSON.stringify({"node": node_path, "node_found": true, "property": name, "present": false, "value": null, "type": null}))
				continue
			var v = target.get(name)
			# Review round 1, CRITICAL #1: `value` is JSON.stringify(v) on ARBITRARY user/game
			# data (a String, Dictionary, or Array property can legitimately contain "|" — a save
			# key, a dialogue line, a tag) — reproduced live: `"a|b"`, `{"k|1":"v|2"}`, and
			# `["x|y",3]` all silently truncated `value` and fabricated a `type` out of value
			# fragments under the old pipe-joined format, with ok:true and zero findings. Nesting
			# it as a STRING VALUE inside the outer JSON object (rather than splicing it into a
			# delimited line) means the outer JSON.stringify below escapes it — no amount of "|"
			# inside `v`'s own serialization can produce a byte sequence that looks like a field
			# boundary to the outer parse.
			printerr("MCP_RP_STATE: ", JSON.stringify({"node": node_path, "node_found": true, "property": name, "present": true, "value": JSON.stringify(v), "type": type_string(typeof(v))}))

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
