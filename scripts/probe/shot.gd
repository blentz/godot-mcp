extends SceneTree

var frames := 0


func _initialize() -> void:
	var cr := ColorRect.new()
	cr.color = Color(1.0, 0.0, 0.0)
	cr.size = Vector2(320, 240)
	cr.position = Vector2(0, 0)
	root.add_child(cr)
	print("PROBE: driver=", DisplayServer.get_name(), " rendering=", RenderingServer.get_video_adapter_name())


func _process(_delta: float) -> bool:
	frames += 1
	if frames < 4:
		return false
	var out := OS.get_environment("PROBE_OUT")
	var tex := root.get_texture()
	if tex == null:
		print("PROBE_RESULT: null_texture")
		return true
	var img := tex.get_image()
	if img == null:
		print("PROBE_RESULT: null_image")
		return true
	var err := img.save_png(out)
	print("PROBE_RESULT: size=", img.get_size(), " save_err=", err, " distinct=", _distinct(img))
	return true


func _distinct(img: Image) -> int:
	var seen := {}
	var w := img.get_width()
	var h := img.get_height()
	if w == 0 or h == 0:
		return 0
	for i in range(20):
		var x := (i * 37) % w
		var y := (i * 53) % h
		seen[img.get_pixel(x, y).to_rgba32()] = true
	return seen.size()
