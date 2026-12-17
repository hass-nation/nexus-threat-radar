// Procedural deep-space dust / starfield. No vertex buffer: each instance is
// a screen-space billboard placed at a deterministic direction on a large
// sphere around the scene. Drawn before Earth with depth writes off.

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
  @location(1) seed: f32,
  @location(2) tint: f32,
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

  // Uniform direction on the sphere.
  let z = hash11(fi * 1.137 + 2.3) * 2.0 - 1.0;
  let a = hash11(fi * 2.713 + 4.1) * 6.2831853;
  let r = sqrt(max(0.0, 1.0 - z * z));
  let dir = vec3f(r * cos(a), z, r * sin(a));

  let clip = u.viewProj * vec4f(dir * 42.0, 1.0);
  if (clip.w <= 0.01) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.corner = vec2f(2.0);
    out.seed = 0.0;
    out.tint = 0.0;
    return out;
  }
  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.3 || abs(ndc.y) > 1.3) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.corner = vec2f(2.0);
    out.seed = 0.0;
    out.tint = 0.0;
    return out;
  }

  let sizePx = (1.15 + 3.2 * pow(hash11(fi * 5.3 + 9.7), 4.0)) * u.sunDir.w;
  let ndcOffset = corner * (sizePx * 0.5 * 2.0) / u.viewport.xy;

  out.position = vec4f((ndc + ndcOffset) * clip.w, clip.z, clip.w);
  out.corner = corner;
  out.seed = hash11(fi * 7.1 + 1.9);
  out.tint = hash11(fi * 11.3 + 5.2);
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let rr = dot(in.corner, in.corner);
  let glow = exp(-rr * 5.0) * (1.0 - smoothstep(0.55, 1.0, sqrt(rr)));
  let core = exp(-rr * 26.0);
  let twinkle = 0.72 + 0.28 * sin(u.cameraPos.w * (0.45 + in.seed * 1.9) + in.seed * 55.0);
  let base = mix(vec3f(0.50, 0.92, 0.82), vec3f(1.0, 0.80, 0.52), smoothstep(0.80, 0.98, in.tint));
  let alpha = (glow * 0.42 + core * 0.75) * twinkle * mix(0.32, 1.0, in.seed);
  return vec4f(base * (0.65 + 0.35 * in.tint), clamp(alpha, 0.0, 1.0));
}
