/* 方块皮肤站 · 3D 皮肤预览（原生 WebGL，零依赖）
   支持 64×64 / 64×32 皮肤、Slim 模型、帽子/外套叠加层和披风，拖拽旋转、滚轮缩放。 */
(function () {
  'use strict';

  // ------------------------------------------------------------ 矩阵

  const mat4 = {
    identity: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    multiply(a, b) {
      const out = new Float32Array(16);
      for (let c = 0; c < 4; c += 1) {
        for (let r = 0; r < 4; r += 1) {
          let sum = 0;
          for (let k = 0; k < 4; k += 1) sum += a[k * 4 + r] * b[c * 4 + k];
          out[c * 4 + r] = sum;
        }
      }
      return out;
    },
    perspective(fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy / 2);
      const nf = 1 / (near - far);
      return new Float32Array([
        f / aspect, 0, 0, 0,
        0, f, 0, 0,
        0, 0, (far + near) * nf, -1,
        0, 0, 2 * far * near * nf, 0,
      ]);
    },
    lookAt(eye, center, up) {
      let zx = eye[0] - center[0];
      let zy = eye[1] - center[1];
      let zz = eye[2] - center[2];
      let len = Math.hypot(zx, zy, zz) || 1;
      zx /= len;
      zy /= len;
      zz /= len;
      let xx = up[1] * zz - up[2] * zy;
      let xy = up[2] * zx - up[0] * zz;
      let xz = up[0] * zy - up[1] * zx;
      len = Math.hypot(xx, xy, xz) || 1;
      xx /= len;
      xy /= len;
      xz /= len;
      const yx = zy * xz - zz * xy;
      const yy = zz * xx - zx * xz;
      const yz = zx * xy - zy * xx;
      return new Float32Array([
        xx, yx, zx, 0,
        xy, yy, zy, 0,
        xz, yz, zz, 0,
        -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
        -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
        -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
        1,
      ]);
    },
    /** 绕 Y 轴旋转，再绕 X 轴抬头，并整体平移到 (0, 16, 0) 附近 */
    player(yaw, pitch) {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      // R = Rx * Ry（先转头，再点头）
      return new Float32Array([
        cy, sp * sy, -cp * sy, 0,
        0, cp, sp, 0,
        sy, -sp * cy, cp * cy, 0,
        0, 0, 0, 1,
      ]);
    },
  };

  // ------------------------------------------------------------ 几何

  const FACES = [
    { n: [0, 0, 1], uv: (u, v, w, h, d) => [u + d, v + d, w, h], corners: (w, h, d) => [
      [-w / 2, h / 2, d / 2], [w / 2, h / 2, d / 2], [w / 2, -h / 2, d / 2], [-w / 2, -h / 2, d / 2],
    ] },
    { n: [0, 0, -1], uv: (u, v, w, h, d) => [u + 2 * d + w, v + d, w, h], corners: (w, h, d) => [
      [w / 2, h / 2, -d / 2], [-w / 2, h / 2, -d / 2], [-w / 2, -h / 2, -d / 2], [w / 2, -h / 2, -d / 2],
    ] },
    { n: [1, 0, 0], uv: (u, v, w, h, d) => [u, v + d, d, h], corners: (w, h, d) => [
      [w / 2, h / 2, d / 2], [w / 2, h / 2, -d / 2], [w / 2, -h / 2, -d / 2], [w / 2, -h / 2, d / 2],
    ] },
    { n: [-1, 0, 0], uv: (u, v, w, h, d) => [u + d + w, v + d, d, h], corners: (w, h, d) => [
      [-w / 2, h / 2, -d / 2], [-w / 2, h / 2, d / 2], [-w / 2, -h / 2, d / 2], [-w / 2, -h / 2, -d / 2],
    ] },
    { n: [0, 1, 0], uv: (u, v, w, h, d) => [u + d, v, w, d], corners: (w, h, d) => [
      [-w / 2, h / 2, -d / 2], [w / 2, h / 2, -d / 2], [w / 2, h / 2, d / 2], [-w / 2, h / 2, d / 2],
    ] },
    { n: [0, -1, 0], uv: (u, v, w, h, d) => [u + d + w, v, w, d], corners: (w, h, d) => [
      [-w / 2, -h / 2, d / 2], [w / 2, -h / 2, d / 2], [w / 2, -h / 2, -d / 2], [-w / 2, -h / 2, -d / 2],
    ] },
  ];

  /** 生成一个长方体（中心点 + 尺寸 + 贴图布局），返回顶点数据 */
  function cuboid({ u, v, w, h, d, cx, cy, cz, inflate = 0, texW, texH, mirror = false }) {
    const positions = [];
    const uvs = [];
    const normals = [];
    const indices = [];
    const W = w + inflate * 2;
    const H = h + inflate * 2;
    const D = d + inflate * 2;

    for (const face of FACES) {
      const [x, y, fw, fh] = face.uv(u, v, w, h, d);
      const corners = face.corners(W, H, D);
      const base = positions.length / 3;
      const vTop = 1 - y / texH;
      const vBottom = 1 - (y + fh) / texH;
      const u0 = x / texW;
      const u1 = (x + fw) / texW;
      // 四个角按 TL / TR / BR / BL 对应贴图的四个角
      const uvCorners = [
        [u0, vTop],
        [u1, vTop],
        [u1, vBottom],
        [u0, vBottom],
      ];
      if (mirror) {
        // 64×32 老皮肤没有独立的左臂 / 左腿，用右半边镜像出来
        for (const point of uvCorners) point[0] = 1 - point[0];
      }
      corners.forEach((corner, i) => {
        positions.push(corner[0] + cx, corner[1] + cy, corner[2] + cz);
        uvs.push(uvCorners[i][0], uvCorners[i][1]);
        normals.push(face.n[0], face.n[1], face.n[2]);
      });
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return { positions, uvs, normals, indices };
  }

  function merge(parts) {
    const positions = [];
    const uvs = [];
    const normals = [];
    const indices = [];
    for (const part of parts) {
      const base = positions.length / 3;
      positions.push(...part.positions);
      uvs.push(...part.uvs);
      normals.push(...part.normals);
      for (const index of part.indices) indices.push(index + base);
    }
    return { positions, uvs, normals, indices };
  }

  /** 皮肤贴图标准布局（64×64 与 64×32 的前 64×32 部分一致） */
  function buildSkinMesh(model, withOverlay, legacy = false) {
    const slim = model === 'slim';
    const armW = slim ? 3 : 4;
    const armX = slim ? 5.5 : 6;
    const texH = legacy ? 32 : 64;
    const base = [
      // 头
      cuboid({ u: 0, v: 0, w: 8, h: 8, d: 8, cx: 0, cy: 28, cz: 0, texW: 64, texH }),
      // 身体
      cuboid({ u: 16, v: 16, w: 8, h: 12, d: 4, cx: 0, cy: 18, cz: 0, texW: 64, texH }),
      // 右臂
      cuboid({ u: 40, v: 16, w: armW, h: 12, d: 4, cx: -armX, cy: 18, cz: 0, texW: 64, texH }),
      // 左臂：老皮肤镜像右臂，新皮肤有独立贴图区
      legacy
        ? cuboid({ u: 40, v: 16, w: armW, h: 12, d: 4, cx: armX, cy: 18, cz: 0, texW: 64, texH, mirror: true })
        : cuboid({ u: 32, v: 48, w: armW, h: 12, d: 4, cx: armX, cy: 18, cz: 0, texW: 64, texH }),
      // 右腿
      cuboid({ u: 0, v: 16, w: 4, h: 12, d: 4, cx: -2, cy: 6, cz: 0, texW: 64, texH }),
      // 左腿
      legacy
        ? cuboid({ u: 0, v: 16, w: 4, h: 12, d: 4, cx: 2, cy: 6, cz: 0, texW: 64, texH, mirror: true })
        : cuboid({ u: 16, v: 48, w: 4, h: 12, d: 4, cx: 2, cy: 6, cz: 0, texW: 64, texH }),
    ];
    if (!withOverlay || legacy) return merge(base);

    const overlay = [
      cuboid({ u: 32, v: 0, w: 8, h: 8, d: 8, cx: 0, cy: 28, cz: 0, inflate: 0.55, texW: 64, texH }),
      cuboid({ u: 16, v: 32, w: 8, h: 12, d: 4, cx: 0, cy: 18, cz: 0, inflate: 0.55, texW: 64, texH }),
      cuboid({ u: 40, v: 32, w: armW, h: 12, d: 4, cx: -armX, cy: 18, cz: 0, inflate: 0.55, texW: 64, texH }),
      cuboid({ u: 48, v: 48, w: armW, h: 12, d: 4, cx: armX, cy: 18, cz: 0, inflate: 0.55, texW: 64, texH }),
      cuboid({ u: 0, v: 32, w: 4, h: 12, d: 4, cx: -2, cy: 6, cz: 0, inflate: 0.55, texW: 64, texH }),
      cuboid({ u: 0, v: 48, w: 4, h: 12, d: 4, cx: 2, cy: 6, cz: 0, inflate: 0.55, texW: 64, texH }),
    ];
    return merge(overlay);
  }

  function buildCapeMesh() {
    return cuboid({ u: 0, v: 0, w: 10, h: 16, d: 1, cx: 0, cy: 16, cz: -2.9, texW: 64, texH: 32 });
  }

  // ------------------------------------------------------------ 着色器

  const VERT = `
    attribute vec3 aPos;
    attribute vec2 aUV;
    attribute vec3 aNormal;
    uniform mat4 uMVP;
    uniform mat4 uModel;
    varying vec2 vUV;
    varying vec3 vNormal;
    void main() {
      gl_Position = uMVP * vec4(aPos, 1.0);
      vUV = aUV;
      vNormal = mat3(uModel) * aNormal;
    }`;

  const FRAG = `
    precision mediump float;
    varying vec2 vUV;
    varying vec3 vNormal;
    uniform sampler2D uTex;
    uniform float uAlpha;
    void main() {
      vec4 tex = texture2D(uTex, vUV);
      if (tex.a < 0.08) discard;
      vec3 light = normalize(vec3(0.35, 0.8, 0.55));
      float shade = 0.64 + 0.36 * max(0.0, dot(normalize(vNormal), light));
      gl_FragColor = vec4(tex.rgb * shade, tex.a * uAlpha);
    }`;

  function compile(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('[皮肤预览] 着色器编译失败：', gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  // ------------------------------------------------------------ 查看器

  class SkinViewer {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.model = options.model === 'slim' ? 'slim' : 'classic';
      this.yaw = options.yaw ?? 0.35;
      this.pitch = 0;
      this.distance = options.distance || 72;
      this.autoRotate = options.autoRotate !== false;
      this.dragging = false;
      this.lastX = 0;
      this.lastY = 0;
      this.skinImage = null;
      this.capeImage = null;
      this.textures = { skin: null, cape: null };
      this.baseMesh = null;
      this.overlayMesh = null;
      this.capeMesh = null;

      const gl = canvas.getContext('webgl', {
        alpha: true,
        antialias: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer: true,
      });
      this.gl = gl;
      if (!gl) {
        canvas.classList.add('viewer-fallback');
        return;
      }

      this.program = gl.createProgram();
      gl.attachShader(this.program, compile(gl, gl.VERTEX_SHADER, VERT));
      gl.attachShader(this.program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(this.program);
      this.loc = {
        aPos: gl.getAttribLocation(this.program, 'aPos'),
        aUV: gl.getAttribLocation(this.program, 'aUV'),
        aNormal: gl.getAttribLocation(this.program, 'aNormal'),
        uMVP: gl.getUniformLocation(this.program, 'uMVP'),
        uModel: gl.getUniformLocation(this.program, 'uModel'),
        uTex: gl.getUniformLocation(this.program, 'uTex'),
        uAlpha: gl.getUniformLocation(this.program, 'uAlpha'),
      };

      this.buffer = gl.createBuffer();
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.clearColor(0, 0, 0, 0);

      this.rebuild();

      const onPointerDown = (event) => {
        this.dragging = true;
        this.lastX = event.clientX;
        this.lastY = event.clientY;
        canvas.setPointerCapture?.(event.pointerId);
        canvas.classList.add('grabbing');
      };
      const onPointerMove = (event) => {
        if (!this.dragging) return;
        this.yaw += (event.clientX - this.lastX) * 0.012;
        this.pitch = Math.max(-0.4, Math.min(0.4, this.pitch + (event.clientY - this.lastY) * 0.006));
        this.lastX = event.clientX;
        this.lastY = event.clientY;
      };
      const onPointerUp = () => {
        this.dragging = false;
        canvas.classList.remove('grabbing');
      };
      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerUp);
      canvas.addEventListener(
        'wheel',
        (event) => {
          event.preventDefault();
          this.distance = Math.max(44, Math.min(120, this.distance + Math.sign(event.deltaY) * 6));
        },
        { passive: false },
      );

      this.resize();
      this.loop = this.loop.bind(this);
      this.lastFrame = performance.now();
      requestAnimationFrame(this.loop);
    }

    rebuild(legacy = this.legacy) {
      const gl = this.gl;
      if (!gl) return;
      this.legacy = !!legacy;
      this.baseMesh = buildSkinMesh(this.model, false, this.legacy);
      this.overlayMesh = buildSkinMesh(this.model, true, this.legacy);
      this.capeMesh = buildCapeMesh();
    }

    setModel(model) {
      const next = model === 'slim' ? 'slim' : 'classic';
      if (next === this.model) return;
      this.model = next;
      this.rebuild();
    }

    loadTexture(url, kind = 'skin') {
      if (!url) {
        this.textures[kind] = null;
        if (kind === 'skin') this.model = this.model;
        return;
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.textures[kind] = this.upload(img, kind);
        if (kind === 'skin') {
          this.skinImage = img;
          this.legacy = img.naturalHeight < 64;
          this.rebuild(this.legacy);
        }
        if (kind === 'cape') this.capeImage = img;
      };
      img.onerror = () => {
        this.textures[kind] = null;
      };
      img.src = url;
    }

    upload(image, kind) {
      const gl = this.gl;
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return texture;
    }

    setAutoRotate(value) {
      this.autoRotate = !!value;
    }

    /** 切到固定视角（正面 / 侧面 / 背面），并暂停自动旋转 */
    setView(yaw, pitch = 0) {
      this.yaw = yaw;
      this.pitch = pitch;
      this.autoRotate = false;
    }

    /** 把当前画面导出成 PNG dataURL（preserveDrawingBuffer 开了之后随时可用） */
    snapshot() {
      try {
        return this.canvas.toDataURL('image/png');
      } catch {
        return '';
      }
    }

    dispose() {
      this.disposed = true;
    }

    resize() {
      const gl = this.gl;
      if (!gl) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(160, this.canvas.clientWidth || 300);
      const height = Math.max(160, this.canvas.clientHeight || 360);
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(height * dpr);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.aspect = width / height;
    }

    draw(mesh, texture, { alpha = 1, depthMask = true } = {}) {
      const gl = this.gl;
      if (!texture || !mesh) return;
      gl.depthMask(depthMask);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.program);
      gl.uniformMatrix4fv(this.loc.uMVP, false, this.mvp);
      gl.uniformMatrix4fv(this.loc.uModel, false, this.modelMatrix);
      gl.uniform1f(this.loc.uAlpha, alpha);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(this.loc.uTex, 0);

      const data = mesh;
      if (!data.buffers) {
        data.buffers = {
          pos: this.makeBuffer(gl.ARRAY_BUFFER, new Float32Array(data.positions)),
          uv: this.makeBuffer(gl.ARRAY_BUFFER, new Float32Array(data.uvs)),
          normal: this.makeBuffer(gl.ARRAY_BUFFER, new Float32Array(data.normals)),
          index: this.makeBuffer(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(data.indices)),
        };
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, data.buffers.pos);
      gl.enableVertexAttribArray(this.loc.aPos);
      gl.vertexAttribPointer(this.loc.aPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, data.buffers.uv);
      gl.enableVertexAttribArray(this.loc.aUV);
      gl.vertexAttribPointer(this.loc.aUV, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, data.buffers.normal);
      gl.enableVertexAttribArray(this.loc.aNormal);
      gl.vertexAttribPointer(this.loc.aNormal, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, data.buffers.index);
      gl.drawElements(gl.TRIANGLES, data.indices.length, gl.UNSIGNED_SHORT, 0);

      gl.depthMask(true);
    }

    makeBuffer(target, data) {
      const gl = this.gl;
      const buffer = gl.createBuffer();
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return buffer;
    }

    loop(time) {
      if (!this.gl || this.disposed) return;
      const gl = this.gl;
      const delta = Math.min(0.05, (time - this.lastFrame) / 1000 || 0);
      this.lastFrame = time;
      if (this.autoRotate && !this.dragging) this.yaw += delta * 0.45;

      this.resize();
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const model = mat4.player(this.yaw, this.pitch);
      const view = mat4.lookAt([0, 17, this.distance], [0, 16, 0], [0, 1, 0]);
      const proj = mat4.perspective((35 * Math.PI) / 180, this.aspect || 1, 1, 300);
      this.modelMatrix = model;
      this.mvp = mat4.multiply(proj, mat4.multiply(view, model));

      if (this.textures.skin) {
        this.draw(this.baseMesh, this.textures.skin);
        if (this.skinImage && this.skinImage.naturalHeight >= 64) {
          this.draw(this.overlayMesh, this.textures.skin, { alpha: 1, depthMask: false });
        }
      }
      if (this.textures.cape) {
        this.draw(this.capeMesh, this.textures.cape, { alpha: 1, depthMask: false });
      }
      requestAnimationFrame(this.loop);
    }
  }

  window.SkinViewer = SkinViewer;
})();
