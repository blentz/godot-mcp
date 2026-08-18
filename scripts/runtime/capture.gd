extends SceneTree

# Markers on stderr via printerr() so they interleave with Godot's own errors in one stream
# and correlate in a single pass — the conclusion Phase 2 reached after a cross-stream join
# misattributed an error to the wrong file.
var _target := 1
var _n := 0
var _ready := false

func _initialize() -> void:
	_target = int(OS.get_environment("MCP_FRAME"))
	if _target < 1:
		_target = 1  # P28: frame 0 always captures solid black
	var scene_path := OS.get_environment("MCP_SCENE")
	printerr("MCP_SHOT_SCENE: ", scene_path)
	var packed = load(scene_path)
	if packed == null:
		printerr("MCP_SHOT_ERROR: scene failed to load")
		return
	var inst = packed.instantiate()
	if inst == null:
		printerr("MCP_SHOT_ERROR: scene failed to instantiate")
		return
	# P27: THE trap. A SceneTree script replaces the main loop, so without this the root has no
	# children and every capture is a correctly-sized, non-null, cleanly-written blank PNG with
	# exit 0. Measured: solid black at frame 0, solid 4c4c4c after. Do not remove this.
	get_root().add_child(inst)
	_ready = true
	printerr("MCP_SHOT_LOADED: ", get_root().get_child_count())

func _process(_delta: float) -> bool:
	if not _ready:
		return true
	if _n < _target:
		_n += 1
		return false
	var tex := get_root().get_texture()
	if tex == null:
		# P29: this is the reliable proof the renderer was unavailable.
		printerr("MCP_SHOT_NULL: viewport texture is null")
		return true
	var img := tex.get_image()
	if img == null:
		printerr("MCP_SHOT_NULL: image is null")
		return true
	printerr("MCP_SHOT_SIZE: ", img.get_width(), "x", img.get_height())
	var counts := {}
	for y in range(0, img.get_height(), 8):
		for x in range(0, img.get_width(), 8):
			var c := img.get_pixel(x, y).to_html(false)
			counts[c] = counts.get(c, 0) + 1
	var dominant := ""
	var best := 0
	for c in counts:
		if counts[c] > best:
			best = counts[c]
			dominant = c
	printerr("MCP_SHOT_COLORS: ", counts.size(), "|", dominant)
	var out := OS.get_environment("MCP_OUT")
	var err := img.save_png(out)
	if err != OK:
		printerr("MCP_SHOT_ERROR: save_png failed with ", err)
		return true
	printerr("MCP_SHOT_WROTE: ", out)
	printerr("MCP_SHOT_DONE: ", _n)
	return true
