import { describe, it, expect } from "vitest";
import { parseDoctoolXml } from "../../src/docs/index.js";

// Trimmed from real `--doctool` output for Node2D.
const NODE2D_XML = `<?xml version="1.0" encoding="UTF-8" ?>
<class name="Node2D" inherits="CanvasItem" api_type="core">
  <brief_description>A 2D game object, inherited by all 2D-related nodes.</brief_description>
  <methods>
    <method name="apply_scale">
      <return type="void" />
      <param index="0" name="ratio" type="Vector2" />
      <description>Multiplies the current scale by the ratio vector.</description>
    </method>
    <method name="get_angle_to" qualifiers="const">
      <return type="float" />
      <param index="0" name="point" type="Vector2" />
      <description>Returns the angle between the node and the point in radians.</description>
    </method>
  </methods>
  <members>
    <member name="position" type="Vector2" default="Vector2(0, 0)">Position, relative to the parent node.</member>
  </members>
  <signals>
    <signal name="dummy_signal"><description>Not real, present to pin signal parsing.</description></signal>
  </signals>
</class>`;

describe("parseDoctoolXml", () => {
  it("reads the class name and what it inherits", () => {
    const d = parseDoctoolXml(NODE2D_XML);
    expect(d.name).toBe("Node2D");
    expect(d.inherits).toBe("CanvasItem");
    expect(d.brief).toContain("2D game object");
  });

  it("reads methods with return types and parameters", () => {
    const d = parseDoctoolXml(NODE2D_XML);
    const m = d.methods.find((x) => x.name === "get_angle_to")!;
    expect(m.returns).toBe("float");
    expect(m.params).toEqual([{ name: "point", type: "Vector2" }]);
    expect(m.description).toContain("angle between");
  });

  it("reads properties and signals", () => {
    const d = parseDoctoolXml(NODE2D_XML);
    expect(d.properties.find((p) => p.name === "position")!.type).toBe("Vector2");
    expect(d.signals.map((s) => s.name)).toEqual(["dummy_signal"]);
  });

  it("does not crash on a class with no methods, members or signals", () => {
    const d = parseDoctoolXml(`<class name="Empty" inherits="Object"></class>`);
    expect(d).toMatchObject({ name: "Empty", methods: [], properties: [], signals: [] });
  });
});
