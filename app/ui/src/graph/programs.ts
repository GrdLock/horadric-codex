// WebGL programs for the reference graph: shaded "orb" nodes with a soft glow, an optional ring and a hit area
// larger than the disc, and curved links that blend from the source's colour to the target's and end in an
// arrow head at the target's edge. Both write premultiplied colours (sigma blends with ONE, ONE_MINUS_SRC_ALPHA),
// so their translucent parts composite correctly over the transparent canvas.
import type { Attributes } from 'graphology-types';
import { EdgeProgram, NodeProgram, type ProgramInfo } from 'sigma/rendering';
import type { EdgeDisplayData, NodeDisplayData, RenderParams } from 'sigma/types';
import { floatColor } from 'sigma/utils';

/** Extra display data the graph's reducers add to nodes. */
export interface OrbData {
  /** Ring colour (root, selection, pin, path); none when absent. */
  ring?: string;
  /** Glow strength, 0–1. */
  glow?: number;
}

/** Extra display data the graph's reducers add to links. */
export interface CurveData {
  /** Bend, as a fraction of the link's length (sideways, to the left of source → target). */
  curve?: number;
  /** Opacity, 0–1. */
  alpha?: number;
  /** Multiplies the colour (below 1 darkens it, for light backgrounds). */
  shade?: number;
  /** Drawn dashed (an implied link: tied by name, not by a reference field). */
  dashed?: boolean;
}

/** How far links bend by default. */
export const DEFAULT_CURVE = 0.16;
const NO_RING = floatColor('rgba(0,0,0,0)');

const { FLOAT, UNSIGNED_BYTE } = WebGLRenderingContext;

// ---- nodes ---------------------------------------------------------------------------------------------------

const NODE_VERTEX = /* glsl */ `
attribute vec4 a_id;
attribute vec4 a_color;
attribute vec4 a_ring;
attribute vec2 a_position;
attribute float a_size;
attribute float a_glow;
attribute float a_angle;

uniform mat3 u_matrix;
uniform float u_sizeRatio;
uniform float u_correctionRatio;

varying vec4 v_color;
varying vec4 v_ring;
varying vec2 v_diff;
varying float v_radius;
varying float v_px;
varying float v_glow;

const float bias = 255.0 / 254.0;

void main() {
  // graph units per screen pixel
  float px = 2.0 * u_correctionRatio;
  float radius = a_size / u_sizeRatio * px;
  // the triangle's inscribed circle holds the glow and the ring
  float outer = radius * 1.6 + 7.0 * px;
  vec2 diff = 2.0 * outer * vec2(cos(a_angle), sin(a_angle));
  gl_Position = vec4((u_matrix * vec3(a_position + diff, 1.0)).xy, 0.0, 1.0);
  v_diff = diff;
  v_radius = radius;
  v_px = px;
  v_glow = a_glow;
  v_ring = a_ring;
  #ifdef PICKING_MODE
  v_color = a_id;
  v_color.a *= bias;
  #else
  v_color = a_color;
  #endif
}
`;

const NODE_FRAGMENT = /* glsl */ `
precision highp float;

varying vec4 v_color;
varying vec4 v_ring;
varying vec2 v_diff;
varying float v_radius;
varying float v_px;
varying float v_glow;

void main() {
  float d = length(v_diff);
  float r = v_radius;
  float px = v_px;
  #ifdef PICKING_MODE
  // a hit area a little larger than the disc, so small files are easy to point at
  float reach = max(r * 1.35, r + 5.0 * px);
  gl_FragColor = d <= reach ? v_color : vec4(0.0);
  #else
  vec3 base = v_color.rgb;
  vec4 c = vec4(0.0);
  // soft glow around the disc
  float reach = r * 1.6 + 5.0 * px;
  if (d > r) {
    float g = clamp(1.0 - (d - r) / (reach - r), 0.0, 1.0);
    float a = v_glow * g * g * 0.6;
    c = vec4(base * a, a);
  }
  // ring just outside the disc
  if (v_ring.a > 0.0) {
    float r0 = r + 1.5 * px;
    float r1 = r + 4.5 * px;
    float a = clamp(min(d - r0, r1 - d) / px + 0.5, 0.0, 1.0) * v_ring.a;
    c = vec4(v_ring.rgb * a, a) + c * (1.0 - a);
  }
  // the disc, shaded like a lit sphere with a darker rim
  float cover = clamp((r - d) / px + 0.5, 0.0, 1.0);
  if (cover > 0.0) {
    vec2 p = v_diff / r;
    float rr = length(p);
    vec3 shade = mix(min(base * 1.22 + 0.07, 1.0), base * 0.6, smoothstep(0.05, 1.0, rr));
    float spec = pow(max(0.0, 1.0 - length(p - vec2(-0.34, 0.4)) / 0.62), 2.2) * 0.5;
    shade += vec3(spec);
    float rim = max(1.2 * px, r * 0.1);
    shade = mix(shade, base * 0.38, smoothstep(r - rim - px, r - rim, d) * 0.9);
    float a = cover * v_color.a;
    c = vec4(clamp(shade, 0.0, 1.0) * a, a) + c * (1.0 - a);
  }
  gl_FragColor = c;
  #endif
}
`;

const NODE_UNIFORMS = ['u_matrix', 'u_sizeRatio', 'u_correctionRatio'] as const;

export class NodeOrbProgram<
  N extends Attributes = Attributes,
  E extends Attributes = Attributes,
  G extends Attributes = Attributes,
> extends NodeProgram<(typeof NODE_UNIFORMS)[number], N, E, G> {
  getDefinition() {
    return {
      VERTICES: 3,
      VERTEX_SHADER_SOURCE: NODE_VERTEX,
      FRAGMENT_SHADER_SOURCE: NODE_FRAGMENT,
      METHOD: WebGLRenderingContext.TRIANGLES,
      UNIFORMS: NODE_UNIFORMS,
      ATTRIBUTES: [
        { name: 'a_position', size: 2, type: FLOAT },
        { name: 'a_size', size: 1, type: FLOAT },
        { name: 'a_glow', size: 1, type: FLOAT },
        { name: 'a_color', size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: 'a_ring', size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: 'a_id', size: 4, type: UNSIGNED_BYTE, normalized: true },
      ],
      CONSTANT_ATTRIBUTES: [{ name: 'a_angle', size: 1, type: FLOAT }],
      CONSTANT_DATA: [[0], [(2 * Math.PI) / 3], [(4 * Math.PI) / 3]],
    };
  }

  processVisibleItem(nodeIndex: number, startIndex: number, data: NodeDisplayData & OrbData) {
    const a = this.array;
    let i = startIndex;
    a[i++] = data.x;
    a[i++] = data.y;
    a[i++] = data.size;
    a[i++] = data.glow ?? 0;
    a[i++] = floatColor(data.color);
    a[i++] = data.ring ? floatColor(data.ring) : NO_RING;
    a[i++] = nodeIndex;
  }

  setUniforms(params: RenderParams, { gl, uniformLocations }: ProgramInfo) {
    gl.uniformMatrix3fv(uniformLocations.u_matrix, false, params.matrix);
    gl.uniform1f(uniformLocations.u_sizeRatio, params.sizeRatio);
    gl.uniform1f(uniformLocations.u_correctionRatio, params.correctionRatio);
  }
}

// ---- links ---------------------------------------------------------------------------------------------------

/** Segments along each curve; enough to look smooth at any zoom. */
const SEGMENTS = 20;

const EDGE_VERTEX = /* glsl */ `
attribute vec4 a_id;
attribute vec4 a_colorS;
attribute vec4 a_colorT;
attribute vec2 a_source;
attribute vec2 a_target;
attribute float a_sourceSize;
attribute float a_targetSize;
attribute float a_thickness;
attribute float a_curve;
attribute float a_alpha;
attribute float a_shade;
attribute float a_dash;
attribute float a_t;
attribute float a_side;
attribute float a_head;

uniform mat3 u_matrix;
uniform float u_sizeRatio;
uniform float u_correctionRatio;
uniform float u_minEdgeThickness;

varying vec4 v_color;
varying float v_dist;
varying float v_half;
varying float v_along;
varying float v_dash;

const float bias = 255.0 / 254.0;

vec2 bez(vec2 a, vec2 b, vec2 c, float t) {
  float u = 1.0 - t;
  return u * u * a + 2.0 * u * t * b + t * t * c;
}

vec2 bezd(vec2 a, vec2 b, vec2 c, float t) {
  return 2.0 * (1.0 - t) * (b - a) + 2.0 * t * (c - b);
}

void main() {
  float px = 2.0 * u_correctionRatio;
  float thick = max(a_thickness / u_sizeRatio, u_minEdgeThickness);
  #ifdef PICKING_MODE
  thick = max(thick, 8.0);
  #endif
  float halfW = thick * 0.5;
  vec2 d = a_target - a_source;
  float len = max(length(d), 1e-9);
  vec2 n = vec2(-d.y, d.x) / len;
  vec2 ctrl = (a_source + a_target) * 0.5 + n * len * a_curve;
  float arc = len * (1.0 + 2.667 * a_curve * a_curve);
  // start at the source's edge, stop the line where the arrow head begins
  float rs = a_sourceSize / u_sizeRatio * px;
  float rt = a_targetSize / u_sizeRatio * px;
  float headLen = max(thick * 4.0, 8.0) * px;
  float headHalf = max(thick * 1.8, 3.5) * px;
  float t0 = clamp(rs / arc, 0.0, 0.5);
  float tTip = clamp(1.0 - (rt + 1.5 * px) / arc, 0.5, 1.0);
  float t1 = clamp(tTip - headLen / arc, t0, 1.0);
  vec2 pos;
  float t;
  if (a_head > 0.5) {
    vec2 base = bez(a_source, ctrl, a_target, t1);
    vec2 tip = bez(a_source, ctrl, a_target, tTip);
    vec2 dir = tip - base;
    float dl = length(dir);
    dir = dl > 0.0 ? dir / dl : d / len;
    vec2 nn = vec2(-dir.y, dir.x);
    pos = a_t > 0.5 ? tip : base + nn * headHalf * a_side;
    t = 1.0;
    v_dist = 0.0;
    v_half = 1000.0;
  } else {
    t = mix(t0, t1, a_t);
    vec2 p = bez(a_source, ctrl, a_target, t);
    vec2 tg = bezd(a_source, ctrl, a_target, t);
    float tl = length(tg);
    vec2 nn = tl > 0.0 ? vec2(-tg.y, tg.x) / tl : n;
    // one extra pixel on each side for antialiasing
    float w = halfW + 1.0;
    pos = p + nn * w * px * a_side;
    v_dist = w * a_side;
    v_half = halfW;
  }
  gl_Position = vec4((u_matrix * vec3(pos, 1.0)).xy, 0.0, 1.0);
  // distance along the line in pixels, for dashes
  v_along = t * arc / px;
  v_dash = a_head > 0.5 ? 0.0 : a_dash;
  #ifdef PICKING_MODE
  v_color = a_id;
  v_color.a *= bias;
  #else
  v_color = mix(a_colorS, a_colorT, smoothstep(0.0, 1.0, t));
  v_color.rgb *= a_shade;
  // fainter at the source, fuller toward the target: the direction reads at a glance
  v_color.a *= a_alpha * mix(0.45, 1.0, t);
  #endif
}
`;

const EDGE_FRAGMENT = /* glsl */ `
precision mediump float;

varying vec4 v_color;
varying float v_dist;
varying float v_half;
varying float v_along;
varying float v_dash;

void main() {
  #ifdef PICKING_MODE
  gl_FragColor = v_color;
  #else
  // dashed links: 6 px drawn, 5 px skipped
  if (v_dash > 0.5 && mod(v_along, 11.0) > 6.0) discard;
  float a = clamp(v_half + 0.5 - abs(v_dist), 0.0, 1.0) * v_color.a;
  gl_FragColor = vec4(v_color.rgb * a, a);
  #endif
}
`;

const EDGE_UNIFORMS = ['u_matrix', 'u_sizeRatio', 'u_correctionRatio', 'u_minEdgeThickness'] as const;

/** Per-vertex constants: [t along the line, side, 1 for the arrow head]. Two triangles per segment, then the head. */
function curveVertices(): number[][] {
  const out: number[][] = [];
  for (let s = 0; s < SEGMENTS; s++) {
    const a = s / SEGMENTS;
    const b = (s + 1) / SEGMENTS;
    out.push([a, -1, 0], [a, 1, 0], [b, 1, 0], [a, -1, 0], [b, 1, 0], [b, -1, 0]);
  }
  out.push([0, -1, 1], [0, 1, 1], [1, 0, 1]);
  return out;
}

const CURVE_VERTICES = curveVertices();

export class EdgeCurveProgram<
  N extends Attributes = Attributes,
  E extends Attributes = Attributes,
  G extends Attributes = Attributes,
> extends EdgeProgram<(typeof EDGE_UNIFORMS)[number], N, E, G> {
  getDefinition() {
    return {
      VERTICES: CURVE_VERTICES.length,
      VERTEX_SHADER_SOURCE: EDGE_VERTEX,
      FRAGMENT_SHADER_SOURCE: EDGE_FRAGMENT,
      METHOD: WebGLRenderingContext.TRIANGLES,
      UNIFORMS: EDGE_UNIFORMS,
      ATTRIBUTES: [
        { name: 'a_source', size: 2, type: FLOAT },
        { name: 'a_target', size: 2, type: FLOAT },
        { name: 'a_sourceSize', size: 1, type: FLOAT },
        { name: 'a_targetSize', size: 1, type: FLOAT },
        { name: 'a_thickness', size: 1, type: FLOAT },
        { name: 'a_curve', size: 1, type: FLOAT },
        { name: 'a_alpha', size: 1, type: FLOAT },
        { name: 'a_shade', size: 1, type: FLOAT },
        { name: 'a_dash', size: 1, type: FLOAT },
        { name: 'a_colorS', size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: 'a_colorT', size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: 'a_id', size: 4, type: UNSIGNED_BYTE, normalized: true },
      ],
      CONSTANT_ATTRIBUTES: [
        { name: 'a_t', size: 1, type: FLOAT },
        { name: 'a_side', size: 1, type: FLOAT },
        { name: 'a_head', size: 1, type: FLOAT },
      ],
      CONSTANT_DATA: CURVE_VERTICES,
    };
  }

  processVisibleItem(
    edgeIndex: number,
    startIndex: number,
    source: NodeDisplayData,
    target: NodeDisplayData,
    data: EdgeDisplayData & CurveData,
  ) {
    const a = this.array;
    // a link from a file to itself has no line to draw
    const self = source.x === target.x && source.y === target.y;
    const solid = data.color ? floatColor(data.color) : null;
    let i = startIndex;
    a[i++] = source.x;
    a[i++] = source.y;
    a[i++] = target.x;
    a[i++] = target.y;
    a[i++] = source.size;
    a[i++] = target.size;
    a[i++] = data.size || 1;
    a[i++] = data.curve ?? DEFAULT_CURVE;
    a[i++] = self ? 0 : (data.alpha ?? 0.6);
    a[i++] = data.shade ?? 1;
    a[i++] = data.dashed ? 1 : 0;
    a[i++] = solid ?? floatColor(source.color);
    a[i++] = solid ?? floatColor(target.color);
    a[i++] = edgeIndex;
  }

  setUniforms(params: RenderParams, { gl, uniformLocations }: ProgramInfo) {
    gl.uniformMatrix3fv(uniformLocations.u_matrix, false, params.matrix);
    gl.uniform1f(uniformLocations.u_sizeRatio, params.sizeRatio);
    gl.uniform1f(uniformLocations.u_correctionRatio, params.correctionRatio);
    gl.uniform1f(uniformLocations.u_minEdgeThickness, params.minEdgeThickness);
  }
}
