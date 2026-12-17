// NEXUS Earth + atmosphere pass.
// A single full-screen triangle reconstructs a camera ray per pixel through
// the inverse view-projection matrix. The ray is intersected with the planet
// and a stylised single-scattering atmosphere (Rayleigh + Mie densities along
// the view ray, with a short secondary march toward the sun for transmittance).
// Colours are tuned to NEXUS phosphor teal/green with an amber terminator; this
// is an aesthetic model, not a scientific radiative-transfer product.

struct EarthUniforms {
  viewProj: mat4x4f,
  invViewProj: mat4x4f,
  cameraPos: vec4f,   // xyz = eye, w = time (s)
  sunDir: vec4f,      // xyz = direction to sun, w = pixel ratio
  viewport: vec4f,    // xy = physical pixels, zw = 1 / physical pixels
};

@group(0) @binding(0) var<uniform> u: EarthUniforms;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) ndc: vec2f,
};

struct FSOut {
  @builtin(frag_depth) depth: f32,
  @location(0) color: vec4f,
};

const PI: f32 = 3.141592653589793;
const PLANET_RADIUS: f32 = 1.0;
const ATMO_RADIUS: f32 = 1.085;
const H_RAYLEIGH: f32 = 0.020;
const H_MIE: f32 = 0.008;
const BETA_RAYLEIGH: vec3f = vec3f(0.16, 0.72, 0.56);
const BETA_MIE: vec3f = vec3f(0.62, 0.50, 0.28) * 0.22;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VSOut {
  var corners = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0),
  );
  let xy = corners[vid];
  var out: VSOut;
  out.position = vec4f(xy, 0.0, 1.0);
  out.ndc = xy;
  return out;
}

// Returns (near, far) hit distances. A miss returns (-1, -1).
fn raySphere(ro: vec3f, rd: vec3f, radius: f32) -> vec2f {
  let b = dot(ro, rd);
  let c = dot(ro, ro) - radius * radius;
  let h = b * b - c;
  if (h < 0.0) {
    return vec2f(-1.0, -1.0);
  }
  let s = sqrt(h);
  return vec2f(-b - s, -b + s);
}

fn phaseRayleigh(mu: f32) -> f32 {
  return (3.0 / (16.0 * PI)) * (1.0 + mu * mu);
}

fn phaseMie(mu: f32, g: f32) -> f32 {
  let g2 = g * g;
  return (3.0 / (8.0 * PI)) * ((1.0 - g2) * (1.0 + mu * mu)) /
    ((2.0 + g2) * pow(max(1.0 + g2 - 2.0 * g * mu, 0.0001), 1.5));
}

fn hash21(p: vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

fn fbm(p: vec2f) -> f32 {
  var value = 0.0;
  var amp = 0.5;
  var q = p;
  for (var i = 0; i < 4; i = i + 1) {
    value += amp * vnoise(q);
    q = q * 2.07 + vec2f(13.7, 7.1);
    amp *= 0.5;
  }
  return value;
}

// Optical depth of the atmosphere between p and space toward the sun.
// Three coarse samples are enough for a soft, smoothly varying shadow.
fn sunOpticalDepth(p: vec3f, sunDir: vec3f) -> vec2f {
  var odR = 0.0;
  var odM = 0.0;
  let top = raySphere(p, sunDir, ATMO_RADIUS);
  if (top.y <= 0.0) {
    return vec2f(0.0, 0.0);
  }
  let dist = max(top.y, 0.0);
  let ds = dist / 3.0;
  var t = ds * 0.5;
  for (var i = 0; i < 3; i = i + 1) {
    let q = p + sunDir * t;
    let alt = max(length(q) - PLANET_RADIUS, 0.0);
    let dR = exp(-alt / H_RAYLEIGH);
    let dM = exp(-alt / H_MIE);
    odR += dR * ds;
    odM += dM * ds;
    t += ds;
  }
  return vec2f(odR, odM);
}

fn integrateAtmosphere(ro: vec3f, rd: vec3f, tGround: f32, sunDir: vec3f, mu: f32) -> vec3f {
  let shell = raySphere(ro, rd, ATMO_RADIUS);
  if (shell.y <= 0.0) {
    return vec3f(0.0);
  }
  let tStart = max(shell.x, 0.0);
  var tEnd = shell.y;
  let hitsGround = tGround > 0.0;
  if (hitsGround) {
    tEnd = min(tEnd, tGround);
  }
  if (tEnd <= tStart) {
    return vec3f(0.0);
  }

  let pR = phaseRayleigh(mu);
  let pM = phaseMie(mu, 0.76);
  let extR = BETA_RAYLEIGH;
  let extM = BETA_MIE * 1.15;

  let steps = 10;
  let dt = (tEnd - tStart) / f32(steps);
  var sumR = vec3f(0.0);
  var sumM = vec3f(0.0);
  var t = tStart + dt * 0.5;
  for (var i = 0; i < steps; i = i + 1) {
    let q = ro + rd * t;
    let radius = length(q);
    let alt = max(radius - PLANET_RADIUS, 0.0);
    let densR = exp(-alt / H_RAYLEIGH);
    let densM = exp(-alt / H_MIE);

    // Planet shadow: is the sun below the local horizon at this sample?
    let sunDotUp = dot(q / max(radius, 0.0001), sunDir);
    let lit = smoothstep(-0.10, 0.12, sunDotUp);

    let od = sunOpticalDepth(q, sunDir);
    let trans = exp(-(vec3f(od.x) * extR + vec3f(od.y) * extM));

    sumR += vec3f(densR) * trans * dt * lit;
    sumM += vec3f(densM) * trans * dt * lit;
    t += dt;
  }

  let sunTint = vec3f(1.0, 0.93, 0.80);
  return (sumR * BETA_RAYLEIGH * pR * 6.2 + sumM * BETA_MIE * pM * 8.5) * sunTint;
}

fn shadeSurface(n: vec3f, rd: vec3f, sunDir: vec3f, time: f32) -> vec3f {
  let viewDir = -rd;
  let nDotL = max(dot(n, sunDir), 0.0);
  let day = smoothstep(-0.16, 0.24, dot(n, sunDir));
  let lat = asin(clamp(n.y, -1.0, 1.0));
  let lon = atan2(n.x, n.z);

  // Deep teal ocean with slow, low-contrast procedural currents. The globe is
  // intentionally darker than a photographic Earth; coastlines, heat hexes and
  // arcs are the information layer and must remain legible on top.
  let current = fbm(vec2f(lon * 2.6 + time * 0.004, lat * 4.2));
  let fine = fbm(vec2f(lon * 9.0 - lat * 3.0, lat * 11.0 + 4.0));
  var albedo = vec3f(0.006, 0.018, 0.020);
  albedo += vec3f(0.006, 0.030, 0.026) * current;
  albedo += vec3f(0.004, 0.012, 0.014) * fine;

  var color = albedo * (0.10 + 2.1 * nDotL);

  // Cool rim ambient keeps the night side readable without flattening it.
  let rim = pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), 3.0);
  color += vec3f(0.015, 0.075, 0.065) * rim * (0.25 + 0.75 * day);

  // Specular glint on the day side.
  let halfVec = normalize(sunDir + viewDir);
  let spec = pow(max(dot(n, halfVec), 0.0), 110.0);
  color += vec3f(0.32, 0.55, 0.46) * spec * 0.55 * day;

  // Amber terminator band.
  let term = smoothstep(-0.10, 0.04, dot(n, sunDir)) * (1.0 - smoothstep(0.03, 0.26, dot(n, sunDir)));
  color += vec3f(0.28, 0.13, 0.035) * term * 0.55;

  return color;
}

@fragment
fn fs(in: VSOut) -> FSOut {
  let ro = u.cameraPos.xyz;
  let nearW = u.invViewProj * vec4f(in.ndc, 0.0, 1.0);
  let farW = u.invViewProj * vec4f(in.ndc, 1.0, 1.0);
  let farP = farW.xyz / farW.w;
  let rd = normalize(farP - ro);
  let sunDir = normalize(u.sunDir.xyz);
  let mu = dot(rd, sunDir);

  let planet = raySphere(ro, rd, PLANET_RADIUS);
  let tGround = select(-1.0, planet.x, planet.x > 0.0);
  let hitsGround = tGround > 0.0;

  var out: FSOut;

  // Analytic limb halo, used both for atmosphere-only rays and as a subtle
  // outer bloom around the planet. Distance of closest approach to origin:
  let b = dot(ro, rd);
  let closest = ro + rd * (-b);
  let impact = length(closest);
  let haloBand = clamp((ATMO_RADIUS - impact) / (ATMO_RADIUS - PLANET_RADIUS), 0.0, 1.0);
  let sunFacing = smoothstep(-0.55, 0.35, dot(normalize(closest), sunDir));
  let haloColor = mix(vec3f(0.90, 0.46, 0.16), vec3f(0.14, 0.72, 0.55), sunFacing);

  let inscatter = integrateAtmosphere(ro, rd, tGround, sunDir, mu);

  if (hitsGround) {
    let hit = ro + rd * tGround;
    let n = normalize(hit);
    var color = shadeSurface(n, rd, sunDir, u.cameraPos.w);
    color += inscatter;
    // Faint outer halo hugging the silhouette.
    let limb = pow(1.0 - clamp(dot(n, -rd), 0.0, 1.0), 4.0);
    color += haloColor * limb * 0.30;

    // Filmic-ish tone curve + gamma. The canvas format is typically
    // bgra8unorm (not -srgb), so encode manually.
    color = vec3f(1.0) - exp(-color * 1.35);
    color = pow(max(color, vec3f(0.0)), vec3f(0.4545));

    let clip = u.viewProj * vec4f(hit, 1.0);
    let depth = clamp(clip.z / clip.w, 0.0, 1.0);
    out.depth = depth;
    out.color = vec4f(color, 1.0);
    return out;
  }

  // Rays that miss the planet only contribute the halo / atmosphere limb.
  let halo = pow(haloBand, 3.4) * (0.55 + 0.45 * sunFacing);
  var color = inscatter + haloColor * halo * 0.55;
  let lum = max(color.r, max(color.g, color.b));
  let alpha = clamp(pow(lum, 0.62) * 0.95 + halo * 0.34, 0.0, 0.92);
  color = vec3f(1.0) - exp(-color * 1.35);
  color = pow(max(color, vec3f(0.0)), vec3f(0.4545));

  out.depth = 1.0;
  out.color = vec4f(color, alpha);
  return out;
}
