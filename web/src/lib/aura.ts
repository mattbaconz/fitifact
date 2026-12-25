// The light around a photo, on the site and on the extension's card. It carries the photo's own colors past
// its edges and shows how well the photo fits: wide and drifting while something has to change, drawn in
// while it changes, mint once it fits, and gray when nothing can be done. The words beside it say all of
// that too.

export type Mood = "opens" | "checks" | "asks" | "works" | "fits" | "stuck";

/** How far the light reaches (in pixels around a photo of the card's size), how bright, even, gray, and mint it is, and how fast it drifts. */
const MOODS: Record<Mood, Record<"spill" | "glow" | "calm" | "gray" | "tinted" | "speed", number>> = {
  opens: { spill: 96, glow: 1, calm: 0, gray: 0, tinted: 0.35, speed: 2.2 },
  checks: { spill: 20, glow: 0.5, calm: 0.4, gray: 0.1, tinted: 0, speed: 1 },
  asks: { spill: 66, glow: 1, calm: 0, gray: 0, tinted: 0, speed: 1 },
  works: { spill: 30, glow: 1, calm: 0.4, gray: 0, tinted: 0.6, speed: 2.4 },
  fits: { spill: 50, glow: 0.92, calm: 0.45, gray: 0, tinted: 1, speed: 0.8 },
  stuck: { spill: 22, glow: 0.45, calm: 0.7, gray: 0.9, tinted: 0, speed: 0.35 },
};

const VERTEX = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;
uniform vec4 box;                                  // The photo: its center and half of its size.
uniform vec3 tint;
uniform float scale, time, spill, glow, calm, gray, tinted, gain, dull, paper, wave, bloom;
uniform sampler2D photo;
out vec4 color;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float slope(vec2 corner, vec2 p) {
  float turn = hash(corner) * 6.2832;
  return dot(vec2(cos(turn), sin(turn)), p - corner);
}
float noise(vec2 p) {                              // Of slopes: noise of plain values shows its grid as boxes.
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return 0.5 + mix(mix(slope(i, p), slope(i + vec2(1, 0), p), f.x), mix(slope(i + vec2(0, 1), p), slope(i + 1.0, p), f.x), f.y);
}
float fbm(vec2 p) { return (noise(p) + 0.5 * noise(mat2(0.8, -0.6, 0.6, 0.8) * p * 2.03 + 17.0)) / 1.5; }
float edge(vec2 p, vec2 half_size) {
  vec2 q = abs(p) - half_size + 14.0;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 14.0;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * scale - gl_FragCoord.y) / scale - box.xy;
  vec2 q = p * 0.0072, drift = vec2(time * 0.13, -time * 0.1);
  vec2 warp = vec2(fbm(q + drift), fbm(q * 1.13 + vec2(5.2, 1.3) - drift.yx)) - 0.5;
  vec2 u = p + warp * mix(150.0, 30.0, calm);
  float real = edge(p, box.zw);
  float d = max(mix(edge(u, box.zw), real, 0.25 + 0.45 * calm), 0.0);
  float light = exp(-pow(d / spill, 1.25)) * glow;

  // Past the photo its edges go on, and farther out the colors run into each other.
  vec2 s = u / box.zw;
  vec2 at = vec2(0.5, 0.46) + vec2(0.44, 0.4) * s / pow(1.0 + s * s * s * s, vec2(0.25));
  vec3 c = textureLod(photo, at, smoothstep(4.0, 130.0, d) * 2.0).rgb * gain;
  float top = max(max(c.r, c.g), c.b), luma = dot(c, vec3(0.3, 0.59, 0.11));
  // A dark part of the photo gives off little light, and a photo without colors gets Fitifact's own.
  light *= mix(mix(0.3, 1.0, smoothstep(0.05, 0.62, top)), 0.85, max(dull, tinted));
  c *= mix(1.0, 0.9 / max(top, 0.3), 0.55);
  c = clamp(mix(vec3(luma), c, mix(1.32, 0.12, gray)), 0.0, 1.0);
  float t = 0.5 + p.x / size.x * 0.9 + p.y / size.y * 0.25 + (warp.x - warp.y) * 0.9;
  // On a light page, a deep color would look like a shadow.
  vec3 deep = mix(vec3(0.09, 0.47, 0.50), vec3(0.36, 0.80, 0.84), paper);
  vec3 own = mix(mix(deep, vec3(0.50, 0.85, 0.68), smoothstep(0.1, 0.55, t)), vec3(0.96, 0.80, 0.55), smoothstep(0.55, 0.98, t));
  c = mix(c, mix(own, vec3(dot(own, vec3(0.33))), gray), dull * 0.88);
  c = mix(c, tint, tinted * smoothstep(-0.35, 0.45, warp.x + warp.y + 0.25));

  // One wave runs outward when it fits.
  float ring = exp(-pow((real - bloom * 230.0) / (14.0 + bloom * 60.0), 2.0)) * wave;
  c = mix(c, tint, clamp(ring, 0.0, 0.85));
  float a = clamp(light + ring * 0.6, 0.0, 1.0);
  // A little grain, so a dark screen shows no bands.
  a = clamp(a + (hash(gl_FragCoord.xy + fract(time)) - 0.5) / 128.0 * step(0.004, a), 0.0, 1.0);
  color = vec4(c * a, a);
}`;

/** A page that is left open stops moving, and costs nothing. */
const LONGEST = 30_000;
const WAVE = 1100;
/** The pixels that are enough for the colors of a photo. */
const SIDE = 24;
/** The light grows with a photo that is larger than this. */
const LARGE = 200;

/** Draws the light on the canvas, around the element that holds the photo. */
export function aura(canvas: HTMLCanvasElement, target: Element) {
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const now = { ...MOODS.checks, glow: 0 };
  const values: Record<string, number | number[]> = { gain: 1, dull: 1 };
  let mood: Mood = "checks";
  let time = 40;
  let changed = 0;
  let last = 0;
  let fits = 0;
  let frame = 0;
  let seen = true;
  let draw: (() => void) | null = null;

  const tick = (at: number) => {
    frame = 0;
    if (!draw || !seen) return;
    const idle = at - changed;
    if (still.matches) {
      Object.assign(now, MOODS[mood]);
    } else {
      frame = idle < LONGEST ? requestAnimationFrame(tick) : 0;
      // Thirty frames a second are enough for the drift, but not for a change.
      if (idle > 1500 && at - last < 33) return;
      const step = Math.min(at - last, 100) / 1000;
      for (const key of Object.keys(now) as Array<keyof typeof now>) now[key] += (MOODS[mood][key] - now[key]) * (1 - Math.exp(-step * 4));
      time += step * now.speed * Math.min(1, Math.max(0, (LONGEST - idle) / 3000));
      last = at;
    }
    const bloom = mood === "fits" && !still.matches ? (at - fits) / WAVE : 1;
    const area = canvas.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    // It is all blur, so half of the screen's resolution looks the same, and a large light needs even less.
    const scale = (Math.min(devicePixelRatio, 2) / 2) * Math.min(1, 800 / area.width);
    const [width, height] = [Math.round(area.width * scale), Math.round(area.height * scale)];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    const reach = Math.max(1, Math.min(box.width, box.height) / LARGE);
    const style = getComputedStyle(canvas);
    Object.assign(values, now, {
      time,
      scale: scale * reach,
      bloom: Math.max(0, bloom),
      wave: bloom < 0 || bloom > 1 ? 0 : (1 - bloom) ** 1.5,
      size: [area.width, area.height].map((side) => side / reach),
      box: [box.left + box.width / 2 - area.left, box.top + box.height / 2 - area.top, box.width / 2, box.height / 2].map((side) => side / reach),
      // The style sheet knows the theme.
      tint: style.color.match(/[\d.]+/g)!.slice(0, 3).map((part) => Number(part) / 255),
      paper: style.colorScheme === "light" ? 1 : 0,
    });
    draw();
    canvas.dataset.ready = "";
  };
  const wake = () => {
    changed = performance.now();
    frame ||= requestAnimationFrame(tick);
  };

  // Drawn by the processor alone, it would slow down the work that the card is there for.
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
  /** Without a shader, a still gradient of the style sheet takes its place. */
  const plain = () => {
    draw = null;
    delete canvas.dataset.ready;
    canvas.dataset.plain = "";
  };
  if (gl) {
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // Asking for the result too early would hold up the card until the shader is ready.
    const parallel = gl.getExtension("KHR_parallel_shader_compile");
    const linked = () => {
      if (gl.isContextLost()) return;
      if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
        setTimeout(linked, 30);
        return;
      }
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return plain();
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const at = gl.getAttribLocation(program, "at");
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
      const places = new Map<string, WebGLUniformLocation | null>();
      draw = () => {
        gl.viewport(0, 0, canvas.width, canvas.height);
        for (const [name, value] of Object.entries(values)) {
          if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
          const parts = [value].flat();
          gl[`uniform${parts.length as 1 | 2 | 3 | 4}fv`](places.get(name)!, parts);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };
      wake();
    };
    linked();
    canvas.addEventListener("webglcontextlost", plain);
  } else plain();

  still.addEventListener("change", wake);
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", wake);
  new MutationObserver(wake).observe(document.documentElement, { attributeFilter: ["data-theme"] });
  const sizes = new ResizeObserver(wake);
  sizes.observe(canvas);
  sizes.observe(target);
  // Scrolled out of view, it costs nothing.
  new IntersectionObserver(([entry]) => {
    seen = entry.isIntersecting;
    if (seen) wake();
  }).observe(canvas);
  document.documentElement.addEventListener("pointerenter", wake);

  return {
    /** Takes the colors of these pictures, which stand side by side. Without any, the light has Fitifact's own. */
    light(pictures: readonly CanvasImageSource[]) {
      const width = SIDE * Math.max(1, pictures.length);
      const paper = new OffscreenCanvas(width, SIDE).getContext("2d", { willReadFrequently: true })!;
      paper.imageSmoothingQuality = "high";
      // Only the colors matter, and those of one photo run into the next.
      paper.filter = `blur(${2 * pictures.length}px)`;
      pictures.forEach((picture, index) => paper.drawImage(picture, index * SIDE, 0, SIDE, SIDE));
      const few = paper.getImageData(0, 0, width, SIDE);
      let brightest = 1;
      let colorful = 0;
      for (let at = 0; at < few.data.length; at += 4) {
        const [red, green, blue] = few.data.subarray(at, at + 3);
        const high = Math.max(red, green, blue);
        brightest = Math.max(brightest, high);
        colorful += (high - Math.min(red, green, blue)) / 255 / (width * SIDE);
      }
      values.gain = Math.min(3, Math.max(1, 200 / brightest));
      values.dull = 1 - Math.min(1, Math.max(0, (colorful - 0.05) / 0.12));
      gl?.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, few);
      gl?.generateMipmap(gl.TEXTURE_2D);
      // New colors grow out of the photo. The one that fits looks like the one before it.
      if (mood !== "fits") now.glow = 0;
      wake();
    },
    set(next: Mood) {
      if (next === mood) return;
      // The ring around the photo closes first.
      if (next === "fits") fits = performance.now() + 240;
      mood = next;
      wake();
    },
  };
}
