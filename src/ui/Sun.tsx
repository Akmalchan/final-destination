import { useEffect, useRef } from 'react';
import { stillMotion } from './live/canvas.ts';

const VERT = `attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`;

/** A star seen in extreme ultraviolet: dark, burning surface, bright edge, plasma arcs and a corona that keeps blowing outward. */
const FRAG = `
precision highp float;
uniform vec2 uSize; uniform float uTime; uniform vec3 uSun;

vec3 hash(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return -1. + 2. * fract(sin(p) * 43758.5453123);
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6. - 15.) + 10.);
  return mix(mix(mix(dot(hash(i), f), dot(hash(i + vec3(1,0,0)), f - vec3(1,0,0)), u.x),
                 mix(dot(hash(i + vec3(0,1,0)), f - vec3(0,1,0)), dot(hash(i + vec3(1,1,0)), f - vec3(1,1,0)), u.x), u.y),
             mix(mix(dot(hash(i + vec3(0,0,1)), f - vec3(0,0,1)), dot(hash(i + vec3(1,0,1)), f - vec3(1,0,1)), u.x),
                 mix(dot(hash(i + vec3(0,1,1)), f - vec3(0,1,1)), dot(hash(i + vec3(1,1,1)), f - vec3(1,1,1)), u.x), u.y), u.z);
}
float fbm(vec3 p) { float s = 0., a = .5; for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + 11.7; a *= .5; } return s; }
float ridge(vec3 p) { float s = 0., a = .5; for (int i = 0; i < 4; i++) { float n = 1. - abs(noise(p)) * 2.; s += a * n * n; p = p * 2.1 + 7.3; a *= .5; } return s; }

vec3 heat(float t) {
  vec3 c = mix(vec3(.02, .004, .002), vec3(.42, .06, .012), smoothstep(0., .35, t));
  c = mix(c, vec3(1., .33, .05), smoothstep(.3, .7, t));
  c = mix(c, vec3(1., .74, .32), smoothstep(.65, 1.1, t));
  return mix(c, vec3(1., .96, .86), smoothstep(1.05, 1.9, t));
}

void main() {
  vec2 p = (gl_FragCoord.xy - uSun.xy) / uSun.z;
  float r = length(p), t = uTime;
  vec3 dir = vec3(p / max(r, 1e-3), 0.);
  vec3 col = vec3(0.);
  float edge = 2.5 / uSun.z;

  if (r < 1. + edge) {
    float z = sqrt(max(0., 1. - r * r));
    vec3 s = vec3(p, z);
    float a = t * .025; s.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * s.xz;
    vec3 warp = vec3(fbm(s * 2.2 + t * .03), fbm(s * 2.2 + 5.2 - t * .025), fbm(s * 2.2 + 9.1));
    float cells = fbm(s * 5. + warp * 2.6 + t * .04);
    float veins = ridge(s * 3.1 + warp * 1.7 - t * .02);
    float active = smoothstep(.12, .5, fbm(s * 1.7 + 3.3) + .18);
    float rim = pow(1. - z, 2.6);
    float h = .17 + cells * .5 + veins * veins * (.22 + active * .75) + rim * .95;
    col = heat(h) * (.62 + rim * .9) * smoothstep(1. + edge, 1. - edge, r);
  }

  float d = max(r - 1., 0.);
  float out_ = smoothstep(1. - edge, 1. + edge, r);
  float flow = fbm(vec3(dir.xy * 2.4, r * 1.3 - t * .11));
  float rays = ridge(vec3(dir.xy * 5.5, r * .32 - t * .07));
  float gust = .75 + .45 * noise(vec3(dir.xy * 1.6, t * .13));
  float corona = exp(-d * 2.6) * (.34 + flow * .55 + rays * .5) * gust;
  float halo = exp(-d * 9.) * .62 + .11 / (1. + d * d * 9.);
  float arcs = smoothstep(.62, 1.02, ridge(vec3(p * 3.3, t * .05)) + .16 * gust) * exp(-d * 7.);
  float streak = pow(rays, 3.) * exp(-d * 1.15) * .5 * gust;
  float glow = max(0., corona * .75 + halo + arcs * .9 + streak);
  col += (heat(glow * 1.15) * glow * 1.15) * out_;
  col += vec3(1., .38, .1) * exp(-abs(r - 1.) * 34.) * .38;

  col = col * (2.51 * col + .03) / (col * (2.43 * col + .59) + .14);
  col *= smoothstep(0., .3, gl_FragCoord.y / uSize.y);
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.;
  col = clamp(col, 0., 1.);
  gl_FragColor = vec4(col, max(col.r, max(col.g, col.b)));
}`;

/** Draws only while it is on screen, about 30 times a second. Without WebGL, or for people who turned motion off, it stays still. */
export function Sun() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' });
    if (!gl) return;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { console.error('sun shader', gl.getShaderInfoLog(shader)); return; }
      gl.attachShader(program, shader);
    }
    gl.bindAttribLocation(program, 0, 'p');
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const at = (name: string) => gl.getUniformLocation(program, name);
    const [size, time, sun] = [at('uSize'), at('uTime'), at('uSun')];

    let frame = 0;
    let last = 0;
    const draw = (now: number) => {
      gl.uniform1f(time, 40 + now / 1000);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const fit = () => {
      // The sun is soft, so about 0.8 megapixels is enough at any window size.
      const scale = Math.min(devicePixelRatio, 1, Math.sqrt(8e5 / Math.max(1, canvas.clientWidth * canvas.clientHeight)));
      const w = Math.max(1, Math.round(canvas.clientWidth * scale));
      const h = Math.max(1, Math.round(canvas.clientHeight * scale));
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(size, w, h);
      gl.uniform3f(sun, w * 0.7, h * 0.56, Math.min(h * 0.36, w * 0.24));
      draw(last);
    };
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      if (now - last < 24) return;
      last = now;
      draw(now);
    };
    const resize = new ResizeObserver(fit);
    resize.observe(canvas);
    const seen = new IntersectionObserver(([e]) => {
      cancelAnimationFrame(frame);
      if (e.isIntersecting && !stillMotion()) frame = requestAnimationFrame(loop);
    });
    seen.observe(canvas);
    return () => { cancelAnimationFrame(frame); resize.disconnect(); seen.disconnect(); };
  }, []);
  return <canvas ref={ref} className="l-sun" aria-hidden="true" />;
}
