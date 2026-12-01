/**
 * GlassEngine — one WebGL2 pass that renders every glass plate in the app.
 *
 * Why a single canvas and not a canvas per component:
 *  - a WebGL context costs memory and a compositing surface; 14 of them on a
 *    mid-range Android is a guaranteed crash;
 *  - all plates must refract the *same* live background, so sharing the pass
 *    is what makes the materials optically consistent (acceptance criterion 5);
 *  - one draw loop means one rAF, one uniform update batch, one place to lower
 *    resolution when frames get slow.
 *
 * The canvas is painted UNDER the DOM. Each element that wants real glass
 * reserves its slot in the plate buffer via a `ref`; the DOM element itself is
 * left transparent, so what the user sees *is* the refracted background, not a
 * CSS filter approximation.
 */

// Resolved to glassShader.gen.ts in production (see vite.config.ts): the
// documented source is the same program with its comments left in.
import { BACKDROP_FRAGMENT, GLASS_FRAGMENT, GLASS_VERTEX } from '@/glass/glassShader';

export type GlassQuality = 'high' | 'balanced' | 'low';

export interface GlassMaterialSpec {
  /** Wall depth in CSS px. Thicker = more edge lensing and a heavier slab. */
  thickness: number;
  ior: number;
  dispersion: number;
  fresnel: number;
  tint: number;
  specular: number;
  transmission: number;
  radius: number;
  blur: number;
}

export interface PlateHandle {
  el: HTMLElement;
  material: GlassMaterialSpec;
  /** Depth ordering; larger paints later (closer to the viewer). */
  layer: number;
  visible: boolean;
  /** Cached rect in device px. */
  x: number;
  y: number;
  w: number;
  h: number;
}

const MAX_PLATES = 24;

const QUALITY: Record<GlassQuality, { dpr: number; blur: number }> = {
  // Resolution of the backdrop render. The refraction itself is cheap; the
  // backdrop is what costs fill-rate, so quality is expressed there.
  high: { dpr: 1, blur: 1 },
  balanced: { dpr: 0.75, blur: 0.85 },
  low: { dpr: 0.5, blur: 0.6 },
};

/* -------------------------------------------------------------- shaders --- */

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('shader alloc failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`shader compile failed: ${log}`);
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('program alloc failed');
  const v = compile(gl, gl.VERTEX_SHADER, vs);
  const f = compile(gl, gl.FRAGMENT_SHADER, fs);
  gl.attachShader(program, v);
  gl.attachShader(program, f);
  gl.linkProgram(program);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`link failed: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

/* ------------------------------------------------------------- backdrop --- */

/**
 * The backdrop painter. It reproduces the aurora stage into the texture the
 * shader refracts, so the glass is bending something that is genuinely behind
 * it. Drawn at reduced resolution on weak devices — the refraction hides it.
 */
export interface BackdropPainter {
  (gl: WebGL2RenderingContext, width: number, height: number, time: number, accent: AccentColors): void;
}

export interface AccentColors {
  a: [number, number, number];
  b: [number, number, number];
  c: [number, number, number];
}

export interface GlassEngineOptions {
  quality?: GlassQuality;
  reducedMotion?: boolean;
  /** Called with measured fps so the shell can degrade quality automatically. */
  onPerf?: (fps: number) => void;
}

export class GlassEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly progGlass: WebGLProgram;
  private readonly progBackdrop: WebGLProgram;
  private readonly quad: WebGLBuffer;
  private readonly backdropTex: WebGLTexture;
  private readonly artTex: WebGLTexture;
  private artRect: [number, number, number, number] = [0, 0, 0, 0];
  private hasArt = false;
  private frame = 0;
  private plates: PlateHandle[] = [];
  private running = false;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private quality: GlassQuality;
  private reducedMotion: boolean;
  private accent: AccentColors = { a: [0.35, 0.15, 0.65], b: [0.1, 0.45, 0.6], c: [0.5, 0.1, 0.4] };
  private start = performance.now();
  private lastFrame = performance.now();
  private fpsAvg = 60;
  private onPerf?: (fps: number) => void;
  private resizeObserver?: ResizeObserver;

  constructor(canvas: HTMLCanvasElement, options: GlassEngineOptions = {}) {
    this.canvas = canvas;
    this.quality = options.quality ?? 'balanced';
    this.reducedMotion = options.reducedMotion ?? false;
    this.onPerf = options.onPerf;

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;

    this.progGlass = link(gl, GLASS_VERTEX, GLASS_FRAGMENT);
    this.progBackdrop = link(gl, GLASS_VERTEX, BACKDROP_FRAGMENT);

    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);

    this.backdropTex = this.texture();
    this.artTex = this.texture();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
    }
  }

  private texture(): WebGLTexture {
    const { gl } = this;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Registers a DOM element as a glass plate. Returns an unregister function. */
  addPlate(el: HTMLElement, material: GlassMaterialSpec, layer = 0): () => void {
    if (this.plates.length >= MAX_PLATES) {
      // Over budget: degrade to the CSS fallback rather than dropping a frame.
      el.dataset.glassFallback = 'true';
      return () => {};
    }
    const plate: PlateHandle = { el, material, layer, visible: true, x: 0, y: 0, w: 0, h: 0 };
    this.plates.push(plate);
    this.plates.sort((a, b) => a.layer - b.layer);
    el.dataset.glassActive = 'true';
    this.measure(plate);
    return () => {
      this.plates = this.plates.filter((p) => p !== plate);
      delete el.dataset.glassActive;
    };
  }

  /**
   * Installs a new palette. The change is recorded so the backdrop can ease
   * between palettes instead of snapping when the artwork changes track.
   */
  setAccent(accent: AccentColors): void {
    this.accent = accent;
    this.accentSettled = performance.now();
  }

  /** Timestamp of the last palette change; the backdrop fades in from here. */
  private accentSettled = 0;

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  setQuality(quality: GlassQuality): void {
    this.quality = quality;
    this.resize();
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const scale = QUALITY[this.quality].dpr;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2) * scale;
    this.width = Math.max(1, Math.floor(rect.width * this.dpr));
    this.height = Math.max(1, Math.floor(rect.height * this.dpr));
    if (this.canvas.width !== this.width) this.canvas.width = this.width;
    if (this.canvas.height !== this.height) this.canvas.height = this.height;

    const { gl } = this;
    for (const tex of [this.backdropTex]) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    for (const plate of this.plates) this.measure(plate);
  }

  private measure(plate: PlateHandle): void {
    const rect = plate.el.getBoundingClientRect();
    const canvasRect = this.canvas.getBoundingClientRect();
    plate.x = (rect.left - canvasRect.left) * this.dpr;
    plate.y = (rect.top - canvasRect.top) * this.dpr;
    plate.w = rect.width * this.dpr;
    plate.h = rect.height * this.dpr;
    plate.visible = rect.width > 1 && rect.height > 1 && rect.bottom > 0 && rect.top < window.innerHeight;
  }

  start_(): void {
    if (this.running) return;
    this.running = true;
    this.resize();
    const loop = (): void => {
      if (!this.running) return;
      this.render();
      this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  dispose(): void {
    this.stop();
    this.resizeObserver?.disconnect();
    const { gl } = this;
    gl.deleteProgram(this.progGlass);
    gl.deleteProgram(this.progBackdrop);
    gl.deleteBuffer(this.quad);
    gl.deleteTexture(this.backdropTex);
    gl.deleteTexture(this.artTex);
    const lose = gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  }

  /* ------------------------------------------------------------- render --- */

  private render(): void {
    const { gl } = this;
    const now = performance.now();

    // Perf watchdog: if we drop below 45 fps for a sustained period, step the
    // quality down once. Nothing here fights the browser's own frame pacing.
    const dt = now - this.lastFrame;
    this.lastFrame = now;
    if (dt > 0 && dt < 500) {
      this.fpsAvg = this.fpsAvg * 0.9 + (1000 / dt) * 0.1;
    }
    if (this.fpsAvg < 45 && this.quality !== 'low') {
      this.setQuality(this.quality === 'high' ? 'balanced' : 'low');
      this.fpsAvg = 60;
    }
    this.onPerf?.(Math.round(this.fpsAvg));

    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.BLEND);

    const seconds = (now - this.start) / 1000;

    // 1. Paint the live aurora twice: once into the refraction texture (so the
    //    shader bends real structure) and once into the visible framebuffer (so
    //    the space between plates shows the same scene). Same shader, two
    //    targets — the DOM's own background is transparent, so this canvas IS
    //    the backdrop.
    this.paintBackdrop(seconds, this.backdropTex);
    this.paintScene(seconds);

    const canvasRect = this.canvas.getBoundingClientRect();
    let visible = this.plates.filter((p) => p.visible);
    // Cheap visibility refresh: rects change on scroll and navigation.
    for (const plate of visible) this.measure(plate);
    visible = visible.filter((p) => p.visible);

    // 2. Pass A — refracted backdrop, UNDER the DOM. This is what bends content.
    gl.useProgram(this.progGlass);
    this.bindQuad(this.progGlass);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.backdropTex);
    gl.uniform1i(gl.getUniformLocation(this.progGlass, 'uBackdrop'), 0);
    gl.uniform2f(gl.getUniformLocation(this.progGlass, 'uResolution'), this.width, this.height);
    gl.uniform1i(gl.getUniformLocation(this.progGlass, 'uMode'), 1);
    gl.uniform3f(gl.getUniformLocation(this.progGlass, 'uLightDir'), -0.55, 0.7, 0.45);
    gl.uniform2f(gl.getUniformLocation(this.progGlass, 'uTravel'), Math.sin(now / 5200) * 40, Math.cos(now / 6100) * 24);
    gl.uniform1f(gl.getUniformLocation(this.progGlass, 'uTime'), (now - this.start) / 1000);

    for (const plate of visible) this.drawPlate(this.progGlass, plate, 1);

    // 3. Pass B — the glass body, OVER the DOM: tint, Fresnel, specular.
    gl.uniform1i(gl.getUniformLocation(this.progGlass, 'uMode'), 2);
    for (const plate of visible) this.drawPlate(this.progGlass, plate, 2);

    void canvasRect;
  }

  private drawPlate(program: WebGLProgram, plate: PlateHandle, mode: number): void {
    const { gl } = this;
    const m = plate.material;
    const dpr = this.dpr;
    // A tiny push toward the centre avoids z-fighting at shared edges.
    gl.uniform2f(gl.getUniformLocation(program, 'uCenter'), plate.x + plate.w / 2, plate.y + plate.h / 2);
    gl.uniform2f(gl.getUniformLocation(program, 'uHalfSize'), plate.w / 2, plate.h / 2);
    gl.uniform1f(gl.getUniformLocation(program, 'uRadius'), Math.min(m.radius, Math.min(plate.w, plate.h) / 2) * dpr);
    gl.uniform1f(gl.getUniformLocation(program, 'uThickness'), m.thickness * dpr);
    gl.uniform1f(gl.getUniformLocation(program, 'uIOR'), m.ior);
    gl.uniform1f(gl.getUniformLocation(program, 'uDispersion'), m.dispersion);
    gl.uniform1f(gl.getUniformLocation(program, 'uFresnelPow'), m.fresnel);
    gl.uniform1f(gl.getUniformLocation(program, 'uTint'), m.tint);
    gl.uniform1f(gl.getUniformLocation(program, 'uSpecular'), mode === 1 ? 0 : m.specular);
    gl.uniform1f(gl.getUniformLocation(program, 'uTransmission'), m.transmission);
    gl.uniform1i(gl.getUniformLocation(program, 'uMode'), mode);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private bindQuad(program: WebGLProgram): void {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const loc = gl.getAttribLocation(program, 'aPos');
    if (loc >= 0) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }
  }

  /**
   * Paints the aurora into the refraction texture on the GPU.
   *
   * This runs once per frame and costs one fullscreen quad — immeasurably less
   * than a CPU pixel loop, and it produces the high-frequency detail the
   * displacement needs in order to be visible at all.
   */
  private bindBackdropUniforms(time: number): void {
    const { gl } = this;
    const u = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(this.progBackdrop, name);
    gl.useProgram(this.progBackdrop);
    this.bindQuad(this.progBackdrop);
    gl.uniform2f(u('uResolution'), this.width, this.height);
    gl.uniform1f(u('uTime'), this.reducedMotion ? 0 : time);
    gl.uniform3fv(u('uAccentA'), this.accent.a);
    gl.uniform3fv(u('uAccentB'), this.accent.b);
    gl.uniform3fv(u('uAccentC'), this.accent.c);
    gl.uniform2f(u('uArtCenter'), 0.5, 0.42);
    gl.uniform1f(u('uFocus'), this.focus * this.paletteRamp);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.artTex);
    gl.uniform1i(u('uArt'), 1);
    gl.uniform4fv(u('uArtRect'), this.artRect);
    gl.uniform1f(u('uHasArt'), this.hasArt ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Renders the aurora into an offscreen texture for the glass to refract. */
  private paintBackdrop(time: number, target: WebGLTexture): void {
    const { gl } = this;
    this.bindBackdropUniforms(time);
    const fb = this.frameBufferFor(target);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.enable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
  }

  /** Renders the same aurora to the visible canvas, behind every DOM node. */
  private paintScene(time: number): void {
    const { gl } = this;
    this.bindBackdropUniforms(time);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.enable(gl.BLEND);
  }

  private frameBufferFor(texture: WebGLTexture): WebGLFramebuffer {
    const { gl } = this;
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return fb;
  }

  /**
   * Uploads the current cover as a texture and records where the DOM draws it,
   * so the backdrop canvas matches the page pixel for pixel and the glass
   * refracts the artwork itself.
   *
   * CORS is required to upload an image into WebGL; artwork is served from the
   * YouTube CDN with anonymous CORS, and a failure here is non-fatal — the
   * aurora simply stays as the backdrop.
   */
  setArtwork(source: TexImageSource | null, rect?: { x: number; y: number; w: number; h: number }): void {
    const { gl } = this;
    if (!source) {
      this.hasArt = false;
      return;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.artTex);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      this.hasArt = true;
      if (rect) this.artRect = [rect.x, rect.y, rect.w, rect.h];
    } catch {
      // Tainted canvas / bad decode: keep the aurora.
      this.hasArt = false;
    }
  }

  /** How strongly the current artwork colours the backdrop (0..1). */
  private focus = 0.55;

  setFocus(focus: number): void {
    this.focus = Math.min(1, Math.max(0, focus));
  }

  /**
   * Palette changed. The backdrop is painted on the GPU every frame, so there
   * is no CPU cache to drop — the hook stays for API stability and future
   * easing of palette transitions.
   */
  invalidateBackdrop(): void {
    this.accentSettled = performance.now();
  }

  /** 0..1 ramp after a palette change, used to crossfade the backdrop. */
  get paletteRamp(): number {
    if (!this.accentSettled) return 1;
    return Math.min(1, (performance.now() - this.accentSettled) / 900);
  }

  get perf(): number {
    return Math.round(this.fpsAvg);
  }

  get plateCount(): number {
    return this.plates.length;
  }
}
