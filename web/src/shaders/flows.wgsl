// Animated aggregate L7 flow arcs.
// Each instance is a curved (quadratic Bezier) great-circle arc from origin to
// target country label point, expanded into a thick screen-space ribbon by the
// vertex shader. Animated packets travel origin -> target. Values are aggregate
// percentages from Cloudflare Radar, not individual connections.
// 336 vertices per instance = 56 segments * 6 vertices (two triangles each).

struct FrameUniforms {
  viewProj: mat4x4f,
  cameraPos: vec4f,   // xyz = eye, w = time (s)
  sunDir: vec4f,      // xyz = direction to sun, w = pixel ratio
  viewport: vec4f,    // xy = physical pixels, zw = 1 / physical pixels
};

@group(0) @binding(0) var<uniform> u: FrameUniforms;

struct FlowArc {
  a: vec4f,   // xyz = origin unit position, w = normalised value
  b: vec4f,   // xyz = target unit position, w = deterministic phase
};

@group(0) @binding(1) var<storage, read> arcs: array<FlowArc>;

const SEGMENTS: u32 = 56u;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) t: f32,
  @location(1) side: f32,
  @location(2) value: f32,
  @location(3) seed: f32,
};

fn bezier(a: vec3f, c: vec3f, b: vec3f, t: f32) -> vec3f {
  let s = 1.0 - t;
  return a * (s * s) + c * (2.0 * s * t) + b * (t * t);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VSOut {
  let arc = arcs[iid];
  var out: VSOut;

  let na = normalize(arc.a.xyz);
  let nb = normalize(arc.b.xyz);
  let angle = acos(clamp(dot(na, nb), -1.0, 1.0));

  var mid = na + nb;
  if (length(mid) < 0.05) {
    let cand = cross(na, vec3f(0.0, 1.0, 0.0));
    mid = select(cross(na, vec3f(1.0, 0.0, 0.0)), cand, length(cand) > 0.05);
  }
  let lift = 1.065 + 0.36 * angle;
  let control = normalize(mid) * lift;
  let A = na * 1.004;
  let B = nb * 1.004;

  var cornerT = array<f32, 6>(0.0, 0.0, 1.0, 1.0, 0.0, 1.0);
  var cornerSide = array<f32, 6>(-1.0, 1.0, -1.0, -1.0, 1.0, 1.0);
  let seg = vid / 6u;
  let corner = vid % 6u;
  let side = cornerSide[corner];

  let tSeg0 = f32(seg) / f32(SEGMENTS);
  let tSeg1 = f32(seg + 1u) / f32(SEGMENTS);
  let t0 = select(tSeg0, tSeg1, cornerT[corner] > 0.5);
  let dt = 1.0 / f32(SEGMENTS);
  let t1 = clamp(t0 + select(dt, -dt, cornerT[corner] > 0.5), 0.0, 1.0);

  let p0 = bezier(A, control, B, t0);
  let p1 = bezier(A, control, B, t1);
  let clip0 = u.viewProj * vec4f(p0, 1.0);
  let clip1 = u.viewProj * vec4f(p1, 1.0);
  if (clip0.w <= 0.001 || clip1.w <= 0.001) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.t = 0.0;
    out.side = 0.0;
    out.value = 0.0;
    out.seed = 0.0;
    return out;
  }

  let ndc0 = clip0.xy / clip0.w;
  let ndc1 = clip1.xy / clip1.w;
  let px0 = ndc0 * 0.5 * u.viewport.xy;
  let px1 = ndc1 * 0.5 * u.viewport.xy;
  var dir = px1 - px0;
  let len = length(dir);
  let dirSafe = select(vec2f(1.0, 0.0), dir / max(len, 0.0001), len > 0.0001);
  let perp = vec2f(-dirSafe.y, dirSafe.x);

  let valueNorm = clamp(arc.a.w, 0.0, 1.0);
  let widthPx = (1.15 + 2.7 * valueNorm) * u.sunDir.w;
  let ndc = ndc0 + perp * side * widthPx / u.viewport.xy;

  out.position = vec4f(ndc * clip0.w, clip0.z, clip0.w);
  out.t = t0;
  out.side = side;
  out.value = valueNorm;
  out.seed = arc.b.w;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let time = u.cameraPos.w;
  let v = clamp(in.value, 0.0, 1.0);
  let base = 0.12 + 0.30 * v;

  // Packets flow from t=0 (origin) to t=1 (target).
  let speed = 0.15 + 0.20 * in.seed;
  let packetPos = fract(in.t * 1.35 - time * speed + in.seed * 3.0);
  let packet = exp(-pow((packetPos - 0.5) * 8.5, 2.0));
  let fine = 0.5 + 0.5 * sin(in.t * 72.0 - time * 5.0 + in.seed * 12.0);

  var color = mix(vec3f(1.0, 0.70, 0.28), vec3f(1.0, 0.22, 0.34), smoothstep(0.25, 0.90, v));
  color += vec3f(0.55, 0.28, 0.12) * packet;

  let edge = 1.0 - smoothstep(0.22, 1.0, abs(in.side));
  let alpha = edge * clamp((base + packet * 1.05) * (0.82 + 0.18 * fine) + 0.04, 0.0, 1.0);
  return vec4f(color, alpha);
}
