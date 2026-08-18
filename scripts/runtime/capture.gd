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
	# Review round 1, Major #1/#2: a load/instantiate failure gets its OWN marker name
	# (MCP_SHOT_LOADERR), never the same name a later save_png failure uses. `scene_path` is the one
	# value here a caller controls, and it is echoed verbatim into MCP_SHOT_SCENE above — a forged
	# marker embedded in it (or reproduced again by Godot's own "Resource file not found: <path>"
	# error text) can land anywhere in the stream, including a spot that makes it LOOK like a later,
	# successful marker. A distinct name for "load/instantiate genuinely failed" is what lets the
	# summariser trust the fact by NAME rather than by position, regardless of what forged content
	# precedes it.
	if packed == null:
		printerr("MCP_SHOT_LOADERR: scene failed to load")
		return
	var inst = packed.instantiate()
	if inst == null:
		printerr("MCP_SHOT_LOADERR: scene failed to instantiate")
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
	# Review round 1, Minor #5: sampled every 8th pixel on both axes — 1-in-64 of the image, not
	# exhaustive. A small amount of content (a thin UI line, a single sprite) can legitimately land
	# entirely between sample points and report as a single colour. See ScreenshotReport's doc
	# comment on distinctColors/dominantColor/looksBlank for the caller-facing side of this.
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
		# Distinct name from MCP_SHOT_LOADERR above — this is a save failure AFTER a genuine render,
		# never to be confused with (or reported as) a load failure. See that marker's comment.
		printerr("MCP_SHOT_SAVEERR: save_png failed with ", err)
		return true
	printerr("MCP_SHOT_WROTE: ", out)
	printerr("MCP_SHOT_DONE: ", _n)
	return true
