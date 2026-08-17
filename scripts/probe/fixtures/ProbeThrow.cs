using Godot;

public partial class ProbeThrow : Node
{
    [Export]
    public int Speed { get; set; } = 7;

    [Export(PropertyHint.Range, "0,1")]
    public float Intensity { get; set; } = 0.5f;

    [Signal]
    public delegate void BoomEventHandler(int power);

    public override void _Ready()
    {
        throw new System.InvalidOperationException("probe-boom");
    }
}
