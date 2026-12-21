// Thick screen-space lines generated from a storage buffer of segments.
// Each segment becomes two triangles whose width is specified in logical
// pixels and scaled by the device pixel ratio (u.sunDir.w).
// kind: 0 = coastline (phosphor green), 1 = graticule (dim teal), 2 = H3 rim
// (amber), 3 = country border (soft green). Depth-tested against the Earth so
// far-side geometry is occluded.

struct FrameUniforms {
  viewProj: mat4x4f,
  cameraPos: vec4f,   // xyz = eye, w = time (s)
  sunDir: vec4f,      // xyz = direction to sun, w = pixel ratio
  viewport: vec4f,    // xy = physical pixels, zw = 1 / physical pixels
};

@group(0) @binding(0) var<uniform> u: FrameUniforms;

struct Segment {
  a: vec4f,   // xyz = start, w = kind
  b: vec4f,   // xyz = end, w = logical width in pixels
};

@group(0) @binding(1) var<storage, read> segments: array<Segment>;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) side: f32,
  @location(1) kind: f32,
  @location(2) world: vec3f,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VSOut {
  let seg = segments[iid];
  var out: VSOut;

  var cornerSide = array<f32, 6>(-1.0, 1.0, -1.0, -1.0, 1.0, 1.0);
  var cornerT = array<f32, 6>(0.0, 0.0, 1.0, 1.0, 0.0, 1.0);

  let useB = cornerT[vid] > 0.5;
  let base = select(seg.a.xyz, seg.b.xyz, useB);
  let other = select(seg.b.xyz, seg.a.xyz, useB);
  let side = cornerSide[vid];

  let clipBase = u.viewProj * vec4f(base, 1.0);
  let clipOther = u.viewProj * vec4f(other, 1.0);
  if (clipBase.w <= 0.001 || clipOther.w <= 0.001) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.side = 0.0;
    out.kind = 0.0;
    out.world = base;
    return out;
  }

  let widthPx = max(seg.b.w * u.sunDir.w, 0.5);
  let ndcBase = clipBase.xy / clipBase.w;
  let ndcOther = clipOther.xy / clipOther.w;
  let pxBase = ndcBase * 0.5 * u.viewport.xy;
  let pxOther = ndcOther * 0.5 * u.viewport.xy;
  var dir = pxOther - pxBase;
  let len = length(dir);
  let dirSafe = select(vec2f(1.0, 0.0), dir / max(len, 0.0001), len > 0.0001);
  let perp = vec2f(-dirSafe.y, dirSafe.x);

  // Offset in NDC: full segment width is widthPx logical pixels.
  let offsetNdc = perp * side * widthPx / u.viewport.xy;
  let ndc = ndcBase + offsetNdc;

  out.position = vec4f(ndc * clipBase.w, clipBase.z, clipBase.w);
  out.side = side;
  out.kind = seg.a.w;
  out.world = base;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let n = normalize(in.world);
  let sunDot = dot(n, normalize(u.sunDir.xyz));
  // Lines stay visible on the night side but are dimmer so the day side reads
  // as the lit hemisphere.
  let day = mix(0.46, 1.0, smoothstep(-0.38, 0.34, sunDot));

  var color = vec3f(0.44, 1.0, 0.62);
  var alpha = 0.92;
  if (in.kind > 0.5 && in.kind < 1.5) {
    color = vec3f(0.10, 0.56, 0.44);
    alpha = 0.27;
  } else if (in.kind >= 2.5) {
    color = vec3f(0.34, 0.86, 0.64);
    alpha = 0.52;
  } else if (in.kind >= 1.5) {
    color = vec3f(1.0, 0.64, 0.24);
    alpha = 0.68;
  }

  // Soft antialiased edge across the quad width.
  let edge = 1.0 - smoothstep(0.28, 1.0, abs(in.side));
  alpha *= edge * day;
  // Slight warm shift near the terminator.
  let term = smoothstep(-0.25, 0.06, sunDot) * (1.0 - smoothstep(0.02, 0.28, sunDot));
  if (in.kind < 0.5) {
    color = mix(color, vec3f(1.0, 0.72, 0.40), term * 0.35);
  }
  return vec4f(color, clamp(alpha, 0.0, 1.0));
}
