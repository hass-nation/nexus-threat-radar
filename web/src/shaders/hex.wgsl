// Hexagonal H3 threat-density overlay.
// Vertex layout (stride 20 bytes): position vec3f, density f32, edge f32.
// edge is 0 at the hex centre and 1 on the H3 boundary, producing a soft fill
// under the crisp H3 rim drawn by the line pipeline. Colour ramps from
// phosphor green through amber to crimson as the country-level aggregate share
// (normalised across the current snapshot) increases.

struct FrameUniforms {
  viewProj: mat4x4f,
  cameraPos: vec4f,
  sunDir: vec4f,
  viewport: vec4f,
};

@group(0) @binding(0) var<uniform> u: FrameUniforms;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) density: f32,
  @location(1) edge: f32,
  @location(2) world: vec3f,
};

@vertex
fn vs(
  @location(0) position: vec3f,
  @location(1) density: f32,
  @location(2) edge: f32,
) -> VSOut {
  var out: VSOut;
  out.position = u.viewProj * vec4f(position, 1.0);
  out.density = density;
  out.edge = edge;
  out.world = position;
  return out;
}

fn heatRamp(t: f32) -> vec3f {
  let green = vec3f(0.24, 1.0, 0.55);
  let amber = vec3f(1.0, 0.68, 0.24);
  let crimson = vec3f(1.0, 0.20, 0.32);
  if (t < 0.5) {
    return mix(green, amber, smoothstep(0.04, 0.50, t));
  }
  return mix(amber, crimson, smoothstep(0.50, 0.92, t));
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let t = clamp(in.density, 0.0, 1.0);
  let n = normalize(in.world);
  let sunDot = dot(n, normalize(u.sunDir.xyz));
  let day = mix(0.55, 1.0, smoothstep(-0.35, 0.3, sunDot));

  let color = heatRamp(t) * day;
  // Stronger cells are more opaque; a low floor keeps small shares present.
  let body = 0.07 + 0.46 * pow(t, 1.15);
  let radial = mix(1.0, 0.40, smoothstep(0.25, 1.0, in.edge));
  let alpha = clamp(body * radial, 0.0, 0.72);
  return vec4f(color, alpha);
}
