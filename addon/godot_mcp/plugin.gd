@tool
extends EditorPlugin

const DEFAULT_PORT := 38900
const PORT_TRIES := 8

var _server := TCPServer.new()
var _peers: Array = []
var _token: String = ""
var _port: int = 0

func _enter_tree() -> void:
	_token = Crypto.new().generate_random_bytes(32).hex_encode()
	var last_err: int = FAILED
	for i in range(PORT_TRIES):
		var try_port: int = DEFAULT_PORT + i
		# Loopback only. This port accepts arbitrary GDScript via the eval op.
		last_err = _server.listen(try_port, "127.0.0.1")
		if last_err == OK:
			_port = try_port
			break
		# P39: 22 is ERR_ALREADY_IN_USE — a stale editor, or a socket still in
		# TIME_WAIT from one killed seconds ago. Keep trying, then report clearly.
		printerr("MCP_BRIDGE_PORT_BUSY: ", try_port, " err=", last_err)
	if last_err != OK:
		printerr("MCP_BRIDGE_ERROR: could not bind any port from ", DEFAULT_PORT, " err=", last_err)
		return
	_write_handshake()
	printerr("MCP_BRIDGE_LISTENING: ", _port)
	set_process(true)

func _handshake_path() -> String:
	return "res://.godot/mcp_bridge.json"

func _write_handshake() -> void:
	var f := FileAccess.open(_handshake_path(), FileAccess.WRITE)
	if f == null:
		printerr("MCP_BRIDGE_ERROR: cannot write handshake file")
		return
	f.store_string(JSON.stringify({
		"port": _port,
		"token": _token,
		"pid": OS.get_process_id(),
		"godot": Engine.get_version_info().string,
	}))
	f.close()

func _exit_tree() -> void:
	# A stale handshake file advertises a bridge that is gone; the client would
	# then report "port refused" instead of "no editor running".
	if FileAccess.file_exists(_handshake_path()):
		DirAccess.remove_absolute(ProjectSettings.globalize_path(_handshake_path()))
	_server.stop()
	_peers.clear()

func _reply(peer: StreamPeerTCP, obj: Dictionary) -> void:
	peer.put_data((JSON.stringify(obj) + "\n").to_utf8_buffer())

func _process(_delta: float) -> void:
	if _server.is_connection_available():
		_peers.append(_server.take_connection())
	for peer in _peers:
		var available: int = peer.get_available_bytes()
		if available <= 0:
			continue
		var raw: String = peer.get_utf8_string(available)
		for line in raw.split("\n", false):
			var text: String = String(line).strip_edges()
			if text == "":
				continue
			var parsed = JSON.parse_string(text)
			if not (parsed is Dictionary):
				_reply(peer, {"ok": false, "code": "bad_request", "error": "not a JSON object"})
				continue
			var cmd: Dictionary = parsed
			if String(cmd.get("token", "")) != _token:
				# Do not echo the expected token.
				_reply(peer, {"ok": false, "code": "unauthorized", "error": "token mismatch"})
				continue
			# One bad command must not take the listener down.
			var result: Dictionary = _dispatch(cmd)
			_reply(peer, result)

func _dispatch(cmd: Dictionary) -> Dictionary:
	var ei := get_editor_interface()
	var op: String = String(cmd.get("op", ""))
	match op:
		"editor_state":
			var root = ei.get_edited_scene_root()
			return {"ok": true, "open_scenes": ei.get_open_scenes(),
				"edited": str(root.name) if root != null else null,
				"godot": Engine.get_version_info().string, "pid": OS.get_process_id()}
		"selection":
			# P38: headless selection is ALWAYS empty. That is a real answer,
			# not a failure — the caller must be able to tell it apart from
			# the bridge being unavailable.
			var names: Array = []
			for n in ei.get_selection().get_selected_nodes():
				names.append(str(n.name))
			return {"ok": true, "selected": names}
		"scene_tree":
			var root2 = ei.get_edited_scene_root()
			if root2 == null:
				return {"ok": false, "code": "no_scene_open", "error": "no scene is open in the editor"}
			var out: Array = []
			_walk(root2, 0, out)
			return {"ok": true, "tree": out}
		"open_scene":
			var path: String = String(cmd.get("path", ""))
			if not ResourceLoader.exists(path):
				return {"ok": false, "code": "no_such_scene", "error": "no scene at " + path}
			ei.open_scene_from_path(path)
			return {"ok": true, "opened": path}
		"eval":
			return _eval(String(cmd.get("code", "")))
	return {"ok": false, "code": "unknown_op", "error": "unknown op: " + op}

func _walk(n: Node, depth: int, out: Array) -> void:
	out.append({"name": str(n.name), "class": n.get_class(), "depth": depth})
	for c in n.get_children():
		_walk(c, depth + 1, out)

func _eval(code: String) -> Dictionary:
	var script := GDScript.new()
	script.source_code = "@tool\nextends RefCounted\nfunc run():\n\t" + code
	var err: int = script.reload()
	if err != OK:
		# Measured: a syntax error yields 43 here and does NOT crash the editor.
		return {"ok": false, "code": "compile_failed", "error": "compile failed", "godot_error": err}
	var obj = script.new()
	return {"ok": true, "result": str(obj.run())}
