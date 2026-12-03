export const vinylNoirFragment = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;
uniform float u_aspect;
uniform float u_turn;
uniform float u_driftTime;

const float TAU = 6.2831853;
const vec3 AMBER = vec3(1.0, 0.60, 0.30);
const vec3 GOLD = vec3(1.0, 0.77, 0.48);

float hash(vec2 point) {
  vec3 p = fract(vec3(point.xyx) * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float band(float value, float center, float width) {
  float distance = (value - center) / width;
  return exp(-distance * distance);
}

float grooveScuff(float radius, float center, float edge, float alignment) {
  float arc = smoothstep(0.85, 0.98, alignment);
  float trace = band(radius, center, 0.0012 + edge * 0.5);
  float nearbyGroove = band(radius, center + 0.006, 0.0022 + edge * 0.45);
  return arc * (trace + 0.38 * nearbyGroove);
}

float dust(vec2 point, float phase, float seed, float threshold) {
  vec2 cell = floor(point);
  float chance = hash(cell + seed);
  vec2 center = 0.29 + 0.42 * vec2(hash(cell + seed + 11.0), hash(cell + seed + 23.0));
  float sway = phase * (0.75 + chance * 0.5) + chance * TAU;
  center += 0.10 * vec2(sin(sway), cos(sway * 0.63));
  float radius = mix(0.053, 0.16, pow(hash(cell + seed + 61.0), 3.1));
  float glow = 0.72 + 0.28 * sin(sway + 1.4);
  vec2 local = fract(point);
  vec2 margin = min(local, 1.0 - local);
  return band(length(local - center), 0.0, radius) *
    smoothstep(0.0, 0.10, min(margin.x, margin.y)) *
    smoothstep(threshold, 1.0, chance) * glow;
}

vec3 room(vec2 uv) {
  vec2 haze = (uv - vec2(0.26, 1.06)) * vec2(1.40, 1.86);
  vec3 color = vec3(0.048, 0.035, 0.025) + 0.22 * AMBER * exp(-4.0 * dot(haze, haze));
  float path = 0.81 + uv.x * 0.24 + sin(uv.x * 12.0 - 0.8) * 0.038;
  float ribbon = uv.y - path;
  float falloff = (0.37 + 0.63 * band(uv.x, 0.28, 0.14)) *
    (1.0 - smoothstep(0.30, 0.64, uv.x));
  color += AMBER * falloff * (0.13 * band(ribbon, 0.0, 0.050) + 0.19 * band(ribbon, 0.0, 0.011));
  float glint = 0.28 + 0.033 * sin(0.42 * u_driftTime);
  color += GOLD * 0.20 * band(uv.x, glint, 0.047) * band(ribbon, 0.0, 0.013);

  vec2 field = vec2(uv.x * u_aspect, uv.y);
  vec2 distant = field - u_driftTime * vec2(0.0025, -0.0043);
  vec2 near = field - u_driftTime * vec2(0.0068, -0.0080);
  float sway = 0.31 * u_driftTime;
  float scatter = dust(distant * 68.0, sway, 9.0, 0.87) +
    0.66 * dust(near * 27.0 + 19.0, sway + 1.7, 36.0, 0.84);
  return color + GOLD * 0.34 * scatter * (1.0 - smoothstep(0.36, 0.79, uv.x)) * (0.48 + uv.y);
}

void main() {
  vec2 uv = v_uv;
  float phase = u_turn * TAU;
  vec3 color = room(uv);
  float centerX = mix(0.96, 0.89, smoothstep(0.70, 1.70, u_aspect));
  vec2 point = (uv - vec2(centerX, 0.19)) * vec2(u_aspect, 1.0);
  // Unproject the tilted surface. The foreground lip spans more of the frame.
  point = mat2(0.956, 0.292, -0.292, 0.956) * point;
  point.y /= 0.63;
  point /= clamp(u_aspect * 0.56, 0.58, 1.50);
  point /= max(0.35, 1.0 + 0.22 * point.y);
  float radius = length(point);
  float edge = max(fwidth(radius), 0.0005);
  float disc = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, radius);
  color *= 1.0 - 0.31 * band(radius, 1.0, 0.045);

  if (disc > 0.0) {
    vec2 direction = point / max(radius, 0.0001);
    float angle = atan(direction.y, direction.x) - phase;
    vec2 material = vec2(cos(angle), sin(angle));
    // The reflected light stays in the room. The spiral cut and finish turn beneath it.
    vec2 softbox = normalize(vec2(-0.66, 0.75) + point * vec2(0.17, -0.12));
    float alignment = max(dot(direction, softbox), 0.0);
    float broad = pow(alignment, 13.0) * (0.54 + 0.46 * band(radius, 0.76, 0.29));
    float streak = pow(alignment, 95.0) * band(radius, 0.65, 0.32);
    float bounce = pow(max(dot(direction, vec2(-0.99, -0.14)), 0.0), 13.0);

    float pitch = radius * 380.0 - angle / TAU;
    float fine = cos(TAU * pitch) * (1.0 - smoothstep(0.22, 0.68, edge * 380.0));
    float press = cos(TAU * radius * 117.0 + 1.3 * sin(radius * 341.0) + 0.8 * sin(radius * 211.0)) *
      (1.0 - smoothstep(0.25, 0.68, edge * 117.0));
    float finish = sin(radius * 233.0 + 3.3 * material.x + 1.2 * material.y) *
      sin(radius * 97.0 - 4.8 * material.y);
    float tracks = band(radius, 0.49, 0.009) + band(radius, 0.665, 0.008) +
      band(radius, 0.82, 0.012) + 0.65 * band(radius, 0.943, 0.010);
    float trackLips = band(radius, 0.478, 0.0019 + edge * 0.4) +
      band(radius, 0.654, 0.0015 + edge * 0.4) +
      band(radius, 0.807, 0.0020 + edge * 0.4) +
      0.65 * band(radius, 0.931, 0.0017 + edge * 0.4);
    // Uneven polish travels with the pressed grooves and changes how they catch the fixed light.
    float wearPattern = 0.50 + 0.21 * sin(angle * 7.0 + radius * 9.0) +
      0.15 * cos(angle * 11.0 - radius * 14.0) +
      0.10 * sin(angle * 17.0 + radius * 20.0 + sin(radius * 23.0));
    float polish = smoothstep(0.24, 0.78, wearPattern);
    float grooveVariation = 0.030 * fine + 0.029 * press + 0.017 * finish;
    float grazing = pow(max(dot(direction, vec2(0.04, 0.9992)), 0.0), 9.0);
    vec3 vinyl = vec3(0.037, 0.031, 0.029) + 0.045 * AMBER * bounce;
    vinyl += GOLD * broad * (0.147 + 0.168 * polish + (0.65 + 0.85 * polish) * grooveVariation);
    vinyl += GOLD * streak * (0.097 + 0.122 * polish + 1.7 * grooveVariation);
    vinyl += AMBER * grazing * band(radius, 0.78, 0.26) * (0.028 + 0.064 * polish);
    vinyl *= 1.0 - tracks * (0.29 + 0.12 * broad);
    vinyl += GOLD * (0.15 * broad + 0.27 * streak) * trackLips * (0.68 + 0.56 * polish);
    float scuff = grooveScuff(radius, 0.742, edge, dot(material, vec2(-0.80, 0.60)));
    scuff += 0.82 * grooveScuff(radius, 0.878, edge, dot(material, vec2(-0.37, 0.93)));
    scuff += 0.58 * grooveScuff(radius, 0.578, edge, dot(material, vec2(0.94, -0.34)));
    scuff += 0.67 * grooveScuff(radius, 0.951, edge, dot(material, vec2(0.44, -0.90)));
    vinyl += GOLD * scuff * (0.025 + 0.11 * broad + 0.058 * grazing);
    vinyl *= 1.0 - 0.5 * band(radius, 0.348, 0.015);
    vinyl += GOLD * band(radius, 0.987, 0.0028 + edge) * (0.03 + 0.20 * broad);

    float labelMask = 1.0 - smoothstep(0.29 - edge, 0.29 + edge, radius);
    float labelLight = 0.48 + 0.52 * smoothstep(-0.24, 0.20, -point.x + 0.24 * point.y);
    vec3 label = vec3(0.19, 0.113, 0.059) * labelLight;
    label += GOLD * (0.10 * labelLight * band(radius, 0.219, 0.22) + 0.003 * finish);
    label += GOLD * 0.28 * band(radius, 0.287, 0.002 + edge * 0.5) * (0.16 + broad);
    float inkRing = band(radius, 0.247, 0.0023 + edge * 0.5) +
      0.48 * band(radius, 0.228, 0.0016 + edge * 0.5);
    float inkArc = smoothstep(0.18, 0.22, dot(material, vec2(-0.68, 0.73)));
    label += GOLD * 0.29 * labelLight * inkRing * inkArc;
    vec2 ink = radius * vec2(dot(material, vec2(-0.95, 0.312)), dot(material, vec2(-0.312, -0.95)));
    float imprint = (1.0 - smoothstep(0.044, 0.050, abs(ink.y))) * band(ink.x, 0.163, 0.005);
    imprint += 0.65 * (1.0 - smoothstep(0.029, 0.035, abs(ink.y))) * band(ink.x, 0.141, 0.004);
    imprint += 0.46 * (1.0 - smoothstep(0.015, 0.021, abs(ink.y))) * band(ink.x, 0.122, 0.0035);
    label += GOLD * labelLight * (0.36 * imprint + 0.055 * inkArc * band(radius, 0.19, 0.075));
    label += GOLD * 0.13 * band(radius, 0.013, 0.002 + edge) * labelLight;
    label *= smoothstep(0.008, 0.011 + edge, radius);
    color = mix(color, mix(vinyl, label, labelMask), disc);
  }

  float vignette = 1.0 - 0.24 * smoothstep(0.24, 0.74, length(uv - vec2(0.53, 0.52)));
  color *= vignette;
  color += (hash(gl_FragCoord.xy) - 0.5) * 0.010;
  fragColor = vec4(color, 1.0);
}`
