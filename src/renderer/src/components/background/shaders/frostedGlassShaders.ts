export const frostedGlassFragment = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;
uniform vec2 u_size;
uniform sampler2D u_current;
uniform sampler2D u_previous;
uniform float u_currentAspect;
uniform float u_previousAspect;
uniform float u_mix;
uniform float u_time;
uniform float u_waveTime;
uniform float u_energy;
uniform float u_brightness;
uniform float u_frost;
uniform float u_emboss;
uniform float u_wire;
uniform float u_disturbance;

// Scale the flat shader relative to the reference's Classic preset.
const float embossGain = 0.50 / 0.42;
const float refractionGain = 0.060 / 0.055;

float hash(vec2 p) {
  vec3 n = fract(vec3(p.xyx) * 0.1031);
  n += dot(n, n.yzx + 33.33);
  return fract((n.x + n.y) * n.z);
}

// Analytical gradient of smooth value noise for the fine roughness between pebbles.
vec2 reliefSlope(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 s = f * f * (3.0 - 2.0 * f);
  float a = hash(cell);
  float b = hash(cell + vec2(1.0, 0.0));
  float c = hash(cell + vec2(0.0, 1.0));
  float d = hash(cell + 1.0);
  return 6.0 * f * (1.0 - f) * vec2(mix(b - a, d - c, s.y), mix(c - a, d - b, s.x));
}

// The same staggered depressions drive the refraction and optical depth.
vec3 pebbleSurface(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec3 surface = vec3(0.0);
  for (int y = -1; y <= 1; ++y) {
    for (int x = -1; x <= 1; ++x) {
      vec2 neighbor = vec2(float(x), float(y));
      float seed = hash(cell + neighbor);
      vec2 center = neighbor + 0.5 + (vec2(seed, fract(seed * 19.17)) - 0.5) * 0.86;
      vec2 delta = f - center;
      float curvature = mix(1.35, 3.4, fract(seed * 37.29));
      float bump = max(0.0, 1.0 - dot(delta, delta) * curvature);
      float falloff = bump * bump;
      surface.xy += delta * falloff * mix(1.7, 3.1, seed);
      surface.z += bump * falloff;
    }
  }
  return surface;
}

vec3 frostedArtwork(sampler2D artwork, float aspect, vec2 position, vec2 refraction, float lod) {
  float ratio = u_size.x / (u_size.y * aspect);
  vec2 crop = min(vec2(ratio, 1.0 / ratio), 1.0);
  vec2 bend = refraction * crop;
  vec2 uv = 0.5 + position * crop + bend;
  // Trilinear filtering blends the adjacent mip levels at the local optical depth.
  // Refracted rays separate slightly by wavelength.
  float red = textureLod(artwork, uv + bend * 0.06, lod).r;
  float green = textureLod(artwork, uv, lod).g;
  float blue = textureLod(artwork, uv - bend * 0.06, lod).b;
  return vec3(red, green, blue);
}

vec3 refractionWaves(vec2 pane, vec2 uv) {
  const vec2 across = vec2(0.88, 0.475);
  const vec2 upward = vec2(-0.45, 0.893);
  float phaseTime = u_waveTime * 0.85;
  float first = 23.0 * dot(pane, across) - 1.10 * phaseTime
    + 1.3 * sin(9.0 * pane.y + 0.34 * phaseTime);
  float second = 31.0 * dot(pane, upward) + 1.28 * phaseTime
    + 0.85 * sin(8.2 * pane.x - 0.31 * phaseTime);
  vec2 bend = across * (0.72 * sin(first)) + upward * (0.40 * sin(second));
  float crest = 0.72 * cos(first) + 0.28 * cos(second);

  // Fade out toward the perimeter, keeping the artwork anchored along the edges.
  vec2 interior = smoothstep(vec2(0.02), vec2(0.19), min(uv, 1.0 - uv));
  float strength = 0.72 * u_disturbance * interior.x * interior.y * smoothstep(0.0, 0.85, u_time);
  return vec3(bend, crest) * strength;
}

float ggxDistribution(float alignment, float width) {
  float widthSquared = width * width;
  float denominator = 1.0 - alignment * alignment * (1.0 - widthSquared);
  return widthSquared / (3.141593 * denominator * denominator);
}

float surfaceReflection(vec2 slope, vec3 lightDirection, float glow) {
  vec3 normal = normalize(vec3(-slope * 0.74, 1.0));
  vec3 halfLight = normalize(lightDirection + vec3(0.0, 0.0, 1.0));
  float alignment = clamp(dot(normal, halfLight), 0.0, 1.0);
  float fresnel = 0.045 + 0.955 * pow(1.0 - halfLight.z, 5.0);
  float broad = ggxDistribution(alignment, 0.255);
  float crisp = ggxDistribution(alignment, 0.140);
  return (broad + 0.45 * crisp) * fresnel * (0.034 + 0.36 * glow);
}

vec3 embeddedWire(vec3 transmitted, vec2 pixel, vec2 slope, float glow) {
  // Refraction through the embossed surface nudges the apparent wire position.
  const float spacing = 22.0;
  vec2 position = pixel + vec2(8.0, 11.0) + slope * 0.78;
  vec2 distanceToWire = (fract(position / spacing + 0.5) - 0.5) * spacing;
  vec2 edge = max(0.42 * fwidth(position), vec2(0.34));
  vec2 core = 1.0 - smoothstep(0.43 - edge, 0.43 + edge, abs(distanceToWire));
  vec2 rim = 1.0 - smoothstep(vec2(0.08), 0.33 + edge, abs(distanceToWire + 0.21));
  float weld = core.x * core.y;
  float coverage = max(core.x, core.y) * 0.32 + weld * 0.07;
  float shine = max(rim.x, rim.y) * (0.25 + glow * 0.12);
  vec3 steel = transmitted * 0.59 + vec3(0.076, 0.089, 0.086) + vec3(0.31, 0.36, 0.34) * shine;
  return mix(transmitted, steel, coverage * u_wire);
}

void main() {
  vec2 pixel = v_uv * u_size;
  const mat2 rotate = mat2(0.707107, -0.707107, 0.707107, 0.707107);
  vec2 diagonal = rotate * pixel;
  vec3 pebble = pebbleSurface(diagonal / 9.5 + 23.7);
  vec2 slope = embossGain * u_emboss * (
    0.19 * reliefSlope(pixel / 5.8 + 7.1)
    + 0.91 * transpose(rotate) * pebble.xy
  );

  // The cover fit stays fixed as waves bend rays through the glass.
  float shortSide = min(u_size.x, u_size.y);
  vec2 centered = v_uv - 0.5;
  vec3 waves = refractionWaves(centered * u_size / shortSide, v_uv);
  vec2 embossBend = slope * refractionGain * min(15.0, shortSide * 0.030);
  vec2 waveBend = waves.xy * min(29.0, shortSide * 0.037);
  vec2 refraction = clamp((embossBend * (1.0 + 0.26 * waves.z) + waveBend) / u_size, -0.049, 0.049);
  float opticalDepth = mix(0.14, 0.83, smoothstep(0.02, 1.1, pebble.z));
  opticalDepth = mix(0.36, opticalDepth, min(u_emboss, 1.0));
  float blurLevel = (0.82 + 2.90 * pow(opticalDepth, 0.72) + 0.25 * waves.z) * u_frost;
  vec2 artworkPosition = centered * 0.83;
  vec3 scene = frostedArtwork(u_current, u_currentAspect, artworkPosition, refraction, blurLevel);
  if (u_mix < 1.0) {
    vec3 previous = frostedArtwork(u_previous, u_previousAspect, artworkPosition, refraction, blurLevel);
    scene = mix(previous, scene, u_mix);
  }

  vec2 lightCenter = vec2(0.14 + 0.045 * sin(u_time * 0.27), 0.19 + 0.030 * sin(u_time * 0.19));
  vec2 light = (v_uv - lightCenter) * vec2(2.85, 2.0);
  float glow = exp(-dot(light, light)) * (0.88 + 0.29 * u_energy);
  vec3 lightDirection = normalize(vec3(-0.48 + 0.35 * sin(u_time * 0.27), -0.42, 1.0));
  float reflection = surfaceReflection(slope + 0.12 * waves.xy, lightDirection, glow);

  float vignette = 1.0 - 0.53 * dot(centered, centered);
  float artworkLuma = dot(scene, vec3(0.2126, 0.7152, 0.0722));
  float transmission = mix(0.55, 0.49, smoothstep(0.67, 1.0, artworkLuma));
  vec3 transmitted = scene * vec3(0.96, 1.0, 0.985) * (transmission + 0.11 * glow) * vignette;
  transmitted += vec3(0.029, 0.037, 0.040);
  transmitted *= u_brightness;
  vec3 color = embeddedWire(transmitted, pixel, slope, glow);
  // The nearly neutral reflection belongs to the front surface and passes over the wire.
  float softReflection = glow * (0.086 + 0.060 * glow * glow);
  color += vec3(0.96, 1.0, 0.98) * (softReflection + reflection);
  color *= mix(0.88, 1.0, smoothstep(0.0, 0.18, v_uv.y));
  fragColor = vec4(color, 1.0);
}`
