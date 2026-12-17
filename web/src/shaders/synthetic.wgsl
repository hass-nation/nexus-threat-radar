// Synthetic benchmark primitives: a dense GPU-generated storm of orbital
// particles around the globe, drawn in one instanced call with no vertex
// buffer. This is ONLY used in clearly marked benchmark mode; it is not
// telemetry, is never derived from Cloudflare data, and never leaves the GPU.
//
// Each instance is one soft billboard quad (6 vertices). The instance count is
// the primitive count reported by the benchmark.

struct FrameUniforms {
  viewProj: mat4x4f,
  cameraPos: vec4f,   // xyz = eye, w = time (s)
  sunDir: vec4f,      // xyz = direction to sun, w = pixel ratio
  viewport: vec4f,    // xy = physical pixels, zw = 1 / physical pixels
};

@group(0) @binding(0) var<uniform> u: FrameUniforms;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) corner: vec2f,
  @location(1) hue: f32,
  @location(2) seed: f32,
};

fn hash11(n: f32) -> f32 {
  return fract(sin(n * 12.9898) * 43758.5453);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VSOut {
  var out: VSOut;
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
  );
  let corner = corners[vid];
  let fi = f32(iid) + 1.0;

  let h1 = hash11(fi * 0.731 + 1.7);
  let h2 = hash11(fi * 1.213 + 4.3);
  let h3 = hash11(fi * 1.937 + 7.1);
  let h4 = hash11(fi * 2.371 + 9.9);
  let h5 = hash11(fi * 3.113 + 13.7);
  let h6 = hash11(fi * 4.417 + 19.3);
  let h7 = hash11(fi * 5.731 + 23.9);
  let h8 = hash11(fi * 7.193 + 29.1);

  let time = u.cameraPos.w;
  let radius = mix(1.07, 2.85, pow(h1, 1.35));
  let direction = select(-1.0, 1.0, h4 > 0.5);
  let theta = h2 * 6.2831853 + time * mix(0.10, 0.36, h3) * direction;

  // Circular orbit in the XZ plane, tilted about X then spun about Y.
  let inc = (h5 - 0.5) * 2.9;
  let orbit = vec3f(cos(theta) * radius, 0.0, sin(theta) * radius);
  let tilted = vec3f(
    orbit.x,
    -orbit.z * sin(inc),
    orbit.z * cos(inc),
  );
  let yaw = h6 * 6.2831853;
  let world = vec3f(
    tilted.x * cos(yaw) + tilted.z * sin(yaw),
    tilted.y + 0.04 * sin(time * 0.6 + h7 * 9.0),
    -tilted.x * sin(yaw) + tilted.z * cos(yaw),
  );

  let clip = u.viewProj * vec4f(world, 1.0);
  if (clip.w <= 0.01) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.corner = vec2f(2.0);
    out.hue = 0.0;
    out.seed = 0.0;
    return out;
  }
  let ndc = clip.xy / clip.w;
  let sizePx = (0.9 + 2.4 * h7 * h7) * u.sunDir.w;
  let ndcOffset = corner * (sizePx * 0.5 * 2.0) / u.viewport.xy;

  out.position = vec4f((ndc + ndcOffset) * clip.w, clip.z, clip.w);
  out.corner = corner;
  out.hue = h8;
  out.seed = h3;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let rr = dot(in.corner, in.corner);
  let glow = exp(-rr * 5.5) * (1.0 - smoothstep(0.55, 1.0, sqrt(rr)));
  let green = vec3f(0.24, 1.0, 0.58);
  let amber = vec3f(1.0, 0.68, 0.26);
  let crimson = vec3f(1.0, 0.20, 0.34);
  var color = mix(green, amber, smoothstep(0.20, 0.55, in.hue));
  color = mix(color, crimson, smoothstep(0.62, 0.94, in.hue));
  let alpha = clamp(glow * (0.22 + 0.30 * fract(in.seed * 7.3 + 0.11)), 0.0, 1.0);
  return vec4f(color, alpha);
}
