// Pulsing outage annotation markers. Each marker is placed at the Natural
// Earth label point of a country listed in a Cloudflare Radar outage
// annotation. Markers on the far side of the globe are culled in the vertex
// shader using the horizon condition (dot(normal, eyeDir) > R / |eye|).
//
// Marker storage layout (32 bytes):
//   a = (unit position xyz, severity 0 = amber, 1 = crimson)
//   b = (phase, 0, 0, 0)

struct FrameUniforms {
  viewProj: mat4x4f,
  cameraPos: vec4f,   // xyz = eye, w = time (s)
  sunDir: vec4f,
  viewport: vec4f,
};

@group(0) @binding(0) var<uniform> u: FrameUniforms;

struct Marker {
  a: vec4f,
  b: vec4f,
};

@group(0) @binding(1) var<storage, read> markers: array<Marker>;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) corner: vec2f,
  @location(1) pulse: f32,
  @location(2) severity: f32,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VSOut {
  var out: VSOut;
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
  );
  let m = markers[iid];
  let normal = normalize(m.a.xyz);
  let camPos = u.cameraPos.xyz;
  let camDist = length(camPos);

  // Horizon visibility test for a point on the sphere as seen from the camera.
  let horizon = 1.0 / max(camDist, 1.001);
  let facing = dot(normal, camPos / max(camDist, 0.0001));

  let clip = u.viewProj * vec4f(normal * 1.012, 1.0);
  if (facing < horizon + 0.018 || clip.w <= 0.001) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.corner = vec2f(2.0);
    out.pulse = 0.0;
    out.severity = 0.0;
    return out;
  }

  let severity = clamp(m.a.w, 0.0, 1.0);
  let pulse = fract(u.cameraPos.w * (0.24 + 0.10 * m.b.x) + m.b.x);
  // Half-quad size in pixels grows with severity and pulse.
  let halfPx = (7.0 + 13.0 * pulse + 5.0 * severity) * u.sunDir.w;
  let ndcOffset = corners[vid] * (halfPx * 2.0) / u.viewport.xy;
  let ndc = clip.xy / clip.w + ndcOffset;

  out.position = vec4f(ndc * clip.w, clip.z, clip.w);
  out.corner = corners[vid];
  out.pulse = pulse;
  out.severity = severity;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let r = length(in.corner);
  let ringRadius = 0.28 + 0.64 * in.pulse;
  let ring = smoothstep(0.07, 0.0, abs(r - ringRadius)) * (1.0 - 0.82 * in.pulse);
  let inner = smoothstep(0.035, 0.0, abs(r - 0.25)) * 0.50;
  let core = exp(-r * r * 26.0) * 0.95;
  let alpha = clamp(ring * 0.95 + inner + core * 0.8, 0.0, 1.0);
  let color = mix(vec3f(1.0, 0.70, 0.28), vec3f(1.0, 0.22, 0.34), in.severity);
  return vec4f(color + vec3f(0.25, 0.12, 0.05) * core, alpha);
}
