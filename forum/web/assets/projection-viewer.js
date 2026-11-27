/* ============================================================
   方块盒子 · 网页端投影预览渲染器（原生 WebGL，零依赖）
   ------------------------------------------------------------
   只负责「把体素模型画出来 + 转/缩/平移」：解析在 projection-format.js，
   页面上的按钮、材料清单、加载提示在 page-preview.js。

   用法：
     const viewer = new BBProjectionViewer(canvas);
     viewer.setModel(model, mesh);      // mesh 来自 BBProjectionFormat.buildMesh
     viewer.setLayer(index, axis);      // 剖切：只看第 index 层及以下
     viewer.setAutoRotate(true, 12);    // 自动旋转（度 / 秒）
     viewer.screenshot();               // → dataURL
   ============================================================ */
(function (global) {
  'use strict';

  // ------------------------------------------------------------ 矩阵

  function mat4Identity() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }

  function mat4Multiply(a, b) {
    var out = new Float32Array(16);
    for (var c = 0; c < 4; c += 1) {
      for (var r = 0; r < 4; r += 1) {
        var sum = 0;
        for (var k = 0; k < 4; k += 1) sum += a[k * 4 + r] * b[c * 4 + k];
        out[c * 4 + r] = sum;
      }
    }
    return out;
  }

  function mat4Perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2);
    var nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function mat4LookAt(eye, center, up) {
    var zx = eye[0] - center[0];
    var zy = eye[1] - center[1];
    var zz = eye[2] - center[2];
    var len = Math.hypot(zx, zy, zz) || 1;
    zx /= len;
    zy /= len;
    zz /= len;
    var xx = up[1] * zz - up[2] * zy;
    var xy = up[2] * zx - up[0] * zz;
    var xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len;
    xy /= len;
    xz /= len;
    var yx = zy * xz - zz * xy;
    var yy = zz * xx - zx * xz;
    var yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }

  // ------------------------------------------------------------ 着色器

  var VERTEX_SOURCE = [
    'attribute vec3 aPos;',
    'attribute vec4 aColor;',
    'uniform mat4 uMVP;',
    'varying vec3 vPos;',
    'varying vec4 vColor;',
    'void main() {',
    '  vPos = aPos;',
    '  vColor = aColor;',
    '  gl_Position = uMVP * vec4(aPos, 1.0);',
    '}',
  ].join('\n');

  var FRAGMENT_SOURCE = [
    'precision mediump float;',
    'varying vec3 vPos;',
    'varying vec4 vColor;',
    'uniform float uAxis;',
    'uniform float uMin;',
    'uniform float uMax;',
    'void main() {',
    '  if (uMax > -0.5) {',
    '    float coord = uAxis < 0.5 ? vPos.x : (uAxis < 1.5 ? vPos.y : vPos.z);',
    '    if (coord < uMin - 0.001 || coord > uMax + 0.001) discard;',
    '  }',
    '  gl_FragColor = vColor;',
    '}',
  ].join('\n');

  function compile(gl, type, source) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error('着色器编译失败：' + log);
    }
    return shader;
  }

  // ------------------------------------------------------------ 渲染器

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{onError?:Function}} [options]
   */
  function BBProjectionViewer(canvas, options) {
    var opts = options || {};
    this.canvas = canvas;
    this.onError = opts.onError || function () {};
    this.onHover = opts.onHover || null;
    this.gl = null;
    this.program = null;
    this.locations = {};
    this.model = null;
    this.mesh = null;
    this.buffers = [];
    this.yaw = Math.PI * 0.25;
    this.pitch = Math.PI * 0.16;
    this.distance = 10;
    this.pan = [0, 0, 0];
    this.autoRotate = false;
    this.spinSpeed = 12; // 度 / 秒
    this.layerAxis = 1;
    this.layerMin = -1;
    this.layerMax = -1;
    this.pixelRatio = 1;
    this.dirty = true;
    this.disposed = false;
    this.lastFrame = 0;
    this.bg = [0.09, 0.12, 0.1];
    this.highlight = null;
    this._hoverAt = 0;

    var self = this;
    this._onPointerDown = function (event) { self.handlePointerDown(event); };
    this._onPointerMove = function (event) { self.handlePointerMove(event); };
    this._onPointerUp = function (event) { self.handlePointerUp(event); };
    this._onWheel = function (event) { self.handleWheel(event); };
    this._onContextMenu = function (event) { event.preventDefault(); };
    this._onDoubleClick = function () { self.resetView(); };
    this._onPointerLeave = function () { self.clearHover(); };
    this._pointers = new Map();

    this.initGL();
    this.bindEvents();
    this.resize();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  BBProjectionViewer.prototype.initGL = function () {
    var attributes = { alpha: false, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' };
    var gl = this.canvas.getContext('webgl2', attributes) || this.canvas.getContext('webgl', attributes);
    if (!gl) {
      throw new Error('这个浏览器不支持 WebGL，没法显示 3D 预览');
    }
    this.gl = gl;
    if (!gl.getExtension('OES_element_index_uint') && typeof WebGL2RenderingContext !== 'undefined' && !(gl instanceof WebGL2RenderingContext)) {
      throw new Error('这个浏览器不支持大模型渲染（缺 OES_element_index_uint）');
    }
    var program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('着色器链接失败：' + gl.getProgramInfoLog(program));
    }
    this.program = program;
    gl.useProgram(program);
    this.locations = {
      aPos: gl.getAttribLocation(program, 'aPos'),
      aColor: gl.getAttribLocation(program, 'aColor'),
      uMVP: gl.getUniformLocation(program, 'uMVP'),
      uAxis: gl.getUniformLocation(program, 'uAxis'),
      uMin: gl.getUniformLocation(program, 'uMin'),
      uMax: gl.getUniformLocation(program, 'uMax'),
    };
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clearColor(this.bg[0], this.bg[1], this.bg[2], 1);
  };

  BBProjectionViewer.prototype.bindEvents = function () {
    var canvas = this.canvas;
    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointermove', this._onPointerMove);
    canvas.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('pointercancel', this._onPointerUp);
    canvas.addEventListener('pointerleave', this._onPointerLeave);
    canvas.addEventListener('wheel', this._onWheel, { passive: false });
    canvas.addEventListener('contextmenu', this._onContextMenu);
    canvas.addEventListener('dblclick', this._onDoubleClick);
    canvas.style.touchAction = 'none';
  };

  BBProjectionViewer.prototype.unbindEvents = function () {
    var canvas = this.canvas;
    canvas.removeEventListener('pointerdown', this._onPointerDown);
    canvas.removeEventListener('pointermove', this._onPointerMove);
    canvas.removeEventListener('pointerup', this._onPointerUp);
    canvas.removeEventListener('pointercancel', this._onPointerUp);
    canvas.removeEventListener('pointerleave', this._onPointerLeave);
    canvas.removeEventListener('wheel', this._onWheel);
    canvas.removeEventListener('contextmenu', this._onContextMenu);
    canvas.removeEventListener('dblclick', this._onDoubleClick);
  };

  // ------------------------------------------------------------ 模型

  /** 装上一份模型（mesh 由 BBProjectionFormat.buildMesh 生成） */
  BBProjectionViewer.prototype.setModel = function (model, mesh) {
    var gl = this.gl;
    this.disposeBuffers();
    this.model = model;
    this.mesh = mesh;

    var groups = [
      { data: mesh.opaque, blend: false },
      { data: mesh.translucent, blend: true },
    ];
    for (var g = 0; g < groups.length; g += 1) {
      var group = groups[g];
      if (!group.data || !group.data.faces) continue;
      var data = group.data;
      var positionBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.positions, gl.STATIC_DRAW);
      var colorBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.colors, gl.STATIC_DRAW);
      var indexBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);
      this.buffers.push({
        positionBuffer: positionBuffer,
        colorBuffer: colorBuffer,
        indexBuffer: indexBuffer,
        count: data.indices.length,
        blend: group.blend,
      });
    }

    this.buildFitSamples();
    this.resetView();
  };

  /**
   * 设置剖切面补盖（BBProjectionFormat.buildCapMesh 生成）。
   * 切开的地方靠这张「盖子」挡住内部空壳，传 null 就撤掉。
   */
  BBProjectionViewer.prototype.setCap = function (capMesh) {
    var gl = this.gl;
    if (!gl) return;
    if (this.capBuffer) {
      gl.deleteBuffer(this.capBuffer.positionBuffer);
      gl.deleteBuffer(this.capBuffer.colorBuffer);
      gl.deleteBuffer(this.capBuffer.indexBuffer);
      this.capBuffer = null;
    }
    if (!capMesh || !capMesh.faces) {
      this.dirty = true;
      return;
    }
    var positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, capMesh.positions, gl.STATIC_DRAW);
    var colorBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, capMesh.colors, gl.STATIC_DRAW);
    var indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, capMesh.indices, gl.STATIC_DRAW);
    this.capBuffer = {
      positionBuffer: positionBuffer,
      colorBuffer: colorBuffer,
      indexBuffer: indexBuffer,
      count: capMesh.indices.length,
    };
    this.dirty = true;
  };

  /**
   * 从几何里抽一批顶点当取景样本。
   * 直接拿包围盒算距离的话，又扁又宽的地形会被塞在画面中间一小块；
   * 按真实顶点算，建筑实际占多大画面就铺多大。
   */
  BBProjectionViewer.prototype.buildFitSamples = function () {
    var mesh = this.mesh;
    this.fitSamples = null;
    if (!mesh) return;
    var groups = [mesh.opaque, mesh.translucent];
    var total = 0;
    for (var g = 0; g < groups.length; g += 1) total += groups[g].positions.length / 3;
    if (!total) return;
    var maxSamples = 6000;
    var step = Math.max(1, Math.floor(total / maxSamples));
    var samples = [];
    var minX = Infinity;
    var minY = Infinity;
    var minZ = Infinity;
    var maxX = -Infinity;
    var maxY = -Infinity;
    var maxZ = -Infinity;
    for (var i = 0; i < groups.length; i += 1) {
      var positions = groups[i].positions;
      for (var v = 0; v < positions.length; v += 3 * step) {
        var x = positions[v];
        var y = positions[v + 1];
        var z = positions[v + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
        samples.push(x, y, z);
      }
    }
    this.fitSamples = new Float32Array(samples);
    this.contentBox = { minX: minX, minY: minY, minZ: minZ, maxX: maxX, maxY: maxY, maxZ: maxZ };
  };

  /** 回到默认等距视角并把整份模型收进画面 */
  BBProjectionViewer.prototype.resetView = function () {
    var model = this.model;
    if (!model) return;
    var box = this.contentBox;
    var size = Math.max(model.sizeX, model.sizeY, model.sizeZ);
    this.center = box
      ? [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, (box.minZ + box.maxZ) / 2]
      : [model.sizeX / 2, model.sizeY / 2, model.sizeZ / 2];
    this.pan = [0, 0, 0];
    this.yaw = Math.PI * 0.25;
    this.pitch = Math.PI * 0.16;
    this.near = Math.max(0.05, size * 0.002);
    this.far = Math.max(64, size * 8);
    this.userZoomed = false;
    this.distance = this.fitDistance();
    this.dirty = true;
  };

  /**
   * 让整份模型刚好装进画面所需的距离。
   * 对每个样本点：它到相机的深度是 d - depth，半高 = (d - depth) * tan，
   * 要求 |py| <= (d - depth) * tanV 且 |px| <= (d - depth) * tanH，
   * 反解出 d 取最大值即可。
   */
  BBProjectionViewer.prototype.fitDistance = function () {
    var model = this.model;
    if (!model) return 10;
    var fov = (45 * Math.PI) / 180;
    var canvas = this.canvas;
    var aspect = canvas.width / Math.max(1, canvas.height);
    var tanV = Math.tan(fov / 2);
    var tanH = tanV * aspect;

    var yaw = this.yaw;
    var pitch = this.pitch;
    // 相机看向原点的方向（从中心指向眼睛）
    var fx = Math.cos(pitch) * Math.sin(yaw);
    var fy = Math.sin(pitch);
    var fz = Math.cos(pitch) * Math.cos(yaw);
    // 右向量 = up × forward 归一化
    var rx = fz;
    var ry = 0;
    var rz = -fx;
    var rlen = Math.hypot(rx, ry, rz) || 1;
    rx /= rlen;
    rz /= rlen;
    // 上向量 = forward × right
    var ux = fy * rz - fz * ry;
    var uy = fz * rx - fx * rz;
    var uz = fx * ry - fy * rx;

    var center = this.center || [model.sizeX / 2, model.sizeY / 2, model.sizeZ / 2];
    var samples = this.fitSamples;
    var needed = 0;

    if (samples && samples.length >= 3) {
      for (var i = 0; i < samples.length; i += 3) {
        var cx = samples[i] - center[0];
        var cy = samples[i + 1] - center[1];
        var cz = samples[i + 2] - center[2];
        var depth = cx * fx + cy * fy + cz * fz;
        var px = cx * rx + cy * ry + cz * rz;
        var py = cx * ux + cy * uy + cz * uz;
        var needV = depth + Math.abs(py) / tanV;
        var needH = depth + Math.abs(px) / tanH;
        if (needV > needed) needed = needV;
        if (needH > needed) needed = needH;
      }
    } else {
      var hx = model.sizeX / 2;
      var hy = model.sizeY / 2;
      var hz = model.sizeZ / 2;
      for (var k = 0; k < 8; k += 1) {
        var bx = (k & 1 ? hx : -hx);
        var by = (k & 2 ? hy : -hy);
        var bz = (k & 4 ? hz : -hz);
        var bdepth = bx * fx + by * fy + bz * fz;
        var bpx = bx * rx + by * ry + bz * rz;
        var bpy = bx * ux + by * uy + bz * uz;
        needed = Math.max(needed, bdepth + Math.abs(bpy) / tanV, bdepth + Math.abs(bpx) / tanH);
      }
    }
    return Math.max(2, needed * 1.04);
  };

  /** 视角预设：iso / front / back / left / right / top / bottom */
  BBProjectionViewer.prototype.setViewPreset = function (name) {
    var presets = {
      iso: [Math.PI * 0.25, Math.PI * 0.16],
      front: [Math.PI, 0],
      back: [0, 0],
      left: [-Math.PI / 2, 0],
      right: [Math.PI / 2, 0],
      top: [Math.PI * 0.25, Math.PI * 0.49],
      bottom: [Math.PI * 0.25, -Math.PI * 0.49],
    };
    var preset = presets[name];
    if (!preset) return;
    this.yaw = preset[0];
    this.pitch = preset[1];
    this.pan = [0, 0, 0];
    if (this.model && !this.userZoomed) this.distance = this.fitDistance();
    this.dirty = true;
  };

  /** 剖切：axis 0/1/2 = X/Y/Z，index 从 0 起；index < 0 表示关掉 */
  BBProjectionViewer.prototype.setLayer = function (index, axis, mode) {
    this.layerAxis = axis === undefined ? 1 : axis;
    if (index < 0) {
      this.layerMin = -1;
      this.layerMax = -1;
    } else if (mode === 'only') {
      this.layerMin = index;
      this.layerMax = index + 1;
    } else {
      this.layerMin = -1e9;
      this.layerMax = index + 1;
    }
    this.dirty = true;
  };

  BBProjectionViewer.prototype.setAutoRotate = function (on, speed) {
    this.autoRotate = !!on;
    if (typeof speed === 'number' && speed > 0) this.spinSpeed = speed;
    this.dirty = true;
  };

  BBProjectionViewer.prototype.setBackground = function (rgb) {
    this.bg = rgb;
    if (this.gl) this.gl.clearColor(rgb[0], rgb[1], rgb[2], 1);
    this.dirty = true;
  };

  // ------------------------------------------------------------ 交互

  BBProjectionViewer.prototype.handlePointerDown = function (event) {
    if (event.button === 2 || event.shiftKey) this._dragMode = 'pan';
    else this._dragMode = 'rotate';
    this.canvas.setPointerCapture(event.pointerId);
    this._pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, mode: this._dragMode });
    if (this._pointers.size === 2) {
      this._pinchStart = this.pointerDistance();
      this._pinchDistance = this.distance;
    }
  };

  BBProjectionViewer.prototype.pointerDistance = function () {
    var list = Array.from(this._pointers.values());
    if (list.length < 2) return 0;
    return Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y);
  };

  BBProjectionViewer.prototype.handlePointerMove = function (event) {
    var pointer = this._pointers.get(event.pointerId);
    if (!pointer) {
      // 没按住的时候才做悬停拾取：鼠标 / 触控笔才显示方块信息
      if (this.onHover && (event.pointerType === 'mouse' || event.pointerType === 'pen')) {
        this.hoverAt(event.clientX, event.clientY);
      }
      return;
    }
    var dx = event.clientX - pointer.x;
    var dy = event.clientY - pointer.y;
    pointer.x = event.clientX;
    pointer.y = event.clientY;

    if (this._pointers.size >= 2) {
      var distance = this.pointerDistance();
      if (this._pinchStart > 0 && distance > 0) {
        this.distance = clamp(this._pinchDistance * (this._pinchStart / distance), this.minDistance(), this.maxDistance());
        this.userZoomed = true;
      }
      this.panBy(-dx * 0.5, dy * 0.5);
      this.dirty = true;
      return;
    }

    if (pointer.mode === 'pan' || event.buttons === 4) {
      this.panBy(-dx, dy);
    } else {
      this.yaw -= dx * 0.008;
      this.pitch = clamp(this.pitch + dy * 0.008, -Math.PI * 0.495, Math.PI * 0.495);
    }
    if (this.highlight) this.setHighlight(null);
    this.dirty = true;
  };

  BBProjectionViewer.prototype.handlePointerUp = function (event) {
    this._pointers.delete(event.pointerId);
    if (this.canvas.hasPointerCapture && this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
    if (this._pointers.size < 2) this._pinchStart = 0;
  };

  /** 鼠标离开画面：收起方块提示 */
  BBProjectionViewer.prototype.clearHover = function () {
    this.setHighlight(null);
    if (this.onHover) this.onHover(null);
  };

  /** 悬停拾取（节流到 ~12 次/秒，别把主线程占满） */
  BBProjectionViewer.prototype.hoverAt = function (clientX, clientY) {
    var now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this._hoverAt < 80) return;
    this._hoverAt = now;
    var hit = this.pick(clientX, clientY);
    this.setHighlight(hit ? hit.cell : null);
    if (this.onHover) this.onHover(hit);
  };

  /**
   * 从屏幕坐标往模型里打一条射线，找出第一个实心方块
   * @returns {{cell:{x:number,y:number,z:number}, name:string}|null}
   */
  BBProjectionViewer.prototype.pick = function (clientX, clientY) {
    var model = this.model;
    if (!model) return null;
    var rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    var nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    var ny = 1 - ((clientY - rect.top) / rect.height) * 2;
    var center = [
      (this.center ? this.center[0] : 0) + this.pan[0],
      (this.center ? this.center[1] : 0) + this.pan[1],
      (this.center ? this.center[2] : 0) + this.pan[2],
    ];
    var eye = this.cameraEye();
    var f = normalize([center[0] - eye[0], center[1] - eye[1], center[2] - eye[2]]);
    var r = normalize([f[2], 0, -f[0]]);
    var u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    var tanV = Math.tan((45 * Math.PI) / 180 / 2);
    var tanH = tanV * (rect.width / Math.max(1, rect.height));
    var dir = normalize([
      f[0] + r[0] * nx * tanH + u[0] * ny * tanV,
      f[1] + r[1] * nx * tanH + u[1] * ny * tanV,
      f[2] + r[2] * nx * tanH + u[2] * ny * tanV,
    ]);

    // 先和包围盒求交，射线擦过就省得一步步走
    var min = [0, 0, 0];
    var max = [model.sizeX, model.sizeY, model.sizeZ];
    var tmin = 0;
    var tmax = Math.max(model.sizeX, model.sizeY, model.sizeZ) * 4;
    for (var axis = 0; axis < 3; axis += 1) {
      if (Math.abs(dir[axis]) < 1e-8) {
        if (eye[axis] < min[axis] || eye[axis] > max[axis]) return null;
        continue;
      }
      var inv = 1 / dir[axis];
      var t1 = (min[axis] - eye[axis]) * inv;
      var t2 = (max[axis] - eye[axis]) * inv;
      if (t1 > t2) {
        var swap = t1;
        t1 = t2;
        t2 = swap;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
    if (tmax < 0) return null;

    // 从进入点开始按网格步进（Amanatides & Woo）
    var t = Math.max(0, tmin) + 1e-4;
    var px = eye[0] + dir[0] * t;
    var py = eye[1] + dir[1] * t;
    var pz = eye[2] + dir[2] * t;
    var x = Math.floor(px);
    var y = Math.floor(py);
    var z = Math.floor(pz);
    var stepX = dir[0] > 0 ? 1 : -1;
    var stepY = dir[1] > 0 ? 1 : -1;
    var stepZ = dir[2] > 0 ? 1 : -1;
    var tDeltaX = Math.abs(dir[0]) < 1e-8 ? Infinity : Math.abs(1 / dir[0]);
    var tDeltaY = Math.abs(dir[1]) < 1e-8 ? Infinity : Math.abs(1 / dir[1]);
    var tDeltaZ = Math.abs(dir[2]) < 1e-8 ? Infinity : Math.abs(1 / dir[2]);
    var tMaxX = Math.abs(dir[0]) < 1e-8 ? Infinity : ((stepX > 0 ? x + 1 - px : px - x) / Math.abs(dir[0]));
    var tMaxY = Math.abs(dir[1]) < 1e-8 ? Infinity : ((stepY > 0 ? y + 1 - py : py - y) / Math.abs(dir[1]));
    var tMaxZ = Math.abs(dir[2]) < 1e-8 ? Infinity : ((stepZ > 0 ? z + 1 - pz : pz - z) / Math.abs(dir[2]));
    var guard = Math.ceil((model.sizeX + model.sizeY + model.sizeZ) * 2) + 16;

    for (var step = 0; step < guard; step += 1) {
      if (x < 0 || y < 0 || z < 0 || x >= model.sizeX || y >= model.sizeY || z >= model.sizeZ) break;
      if (!this.isClipped(x, y, z)) {
        var index = this.blockIndexAt(x, y, z);
        if (index >= 0) {
          var entry = model.palette[index];
          if (entry && !entry.air) {
            return { cell: { x: x, y: y, z: z }, name: entry.name, color: entry.color };
          }
        }
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX;
        tMaxX += tDeltaX;
      } else if (tMaxY < tMaxZ) {
        y += stepY;
        tMaxY += tDeltaY;
      } else {
        z += stepZ;
        tMaxZ += tDeltaZ;
      }
    }
    return null;
  };

  /** 这个格子是不是被剖切掉了 */
  BBProjectionViewer.prototype.isClipped = function (x, y, z) {
    if (this.layerMax < 0) return false;
    var coord = this.layerAxis === 0 ? x + 0.5 : this.layerAxis === 2 ? z + 0.5 : y + 0.5;
    return coord < this.layerMin - 0.001 || coord > this.layerMax + 0.001;
  };

  /** 查某格的调色板下标（跨区域），没有方块返回 -1 */
  BBProjectionViewer.prototype.blockIndexAt = function (x, y, z) {
    var regions = this.model.regions;
    for (var i = 0; i < regions.length; i += 1) {
      var region = regions[i];
      var lx = x - region.ox;
      var ly = y - region.oy;
      var lz = z - region.oz;
      if (lx < 0 || ly < 0 || lz < 0 || lx >= region.sx || ly >= region.sy || lz >= region.sz) continue;
      return region.data[(ly * region.sz + lz) * region.sx + lx];
    }
    return -1;
  };

  /** 悬停高亮：给命中的方块画一圈白框 */
  BBProjectionViewer.prototype.setHighlight = function (cell) {
    var gl = this.gl;
    if (!gl) return;
    var same =
      (this.highlight === null && cell === null) ||
      (this.highlight && cell && this.highlight.x === cell.x && this.highlight.y === cell.y && this.highlight.z === cell.z);
    if (same) return;
    this.highlight = cell ? { x: cell.x, y: cell.y, z: cell.z } : null;
    if (!cell) {
      if (this.outlineBuffer) {
        gl.deleteBuffer(this.outlineBuffer);
        this.outlineBuffer = null;
      }
      this.dirty = true;
      return;
    }

    var pad = 0.003;
    var x0 = cell.x - pad;
    var y0 = cell.y - pad;
    var z0 = cell.z - pad;
    var x1 = cell.x + 1 + pad;
    var y1 = cell.y + 1 + pad;
    var z1 = cell.z + 1 + pad;
    var lines = [
      [x0, y0, z0, x1, y0, z0], [x1, y0, z0, x1, y0, z1], [x1, y0, z1, x0, y0, z1], [x0, y0, z1, x0, y0, z0],
      [x0, y1, z0, x1, y1, z0], [x1, y1, z0, x1, y1, z1], [x1, y1, z1, x0, y1, z1], [x0, y1, z1, x0, y1, z0],
      [x0, y0, z0, x0, y1, z0], [x1, y0, z0, x1, y1, z0], [x1, y0, z1, x1, y1, z1], [x0, y0, z1, x0, y1, z1],
    ];
    var positions = new Float32Array(lines.length * 6);
    var colors = new Uint8Array(lines.length * 8);
    for (var i = 0; i < lines.length; i += 1) {
      positions.set(lines[i], i * 6);
      for (var v = 0; v < 2; v += 1) {
        var base = i * 8 + v * 4;
        colors[base] = 255;
        colors[base + 1] = 255;
        colors[base + 2] = 255;
        colors[base + 3] = 235;
      }
    }
    if (!this.outlineBuffer) this.outlineBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.outlineBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
    if (!this.outlineColorBuffer) this.outlineColorBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.outlineColorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.DYNAMIC_DRAW);
    this.dirty = true;
  };

  BBProjectionViewer.prototype.handleWheel = function (event) {
    event.preventDefault();
    var factor = Math.exp(event.deltaY * 0.0012);
    this.distance = clamp(this.distance * factor, this.minDistance(), this.maxDistance());
    this.userZoomed = true;
    this.dirty = true;
  };

  BBProjectionViewer.prototype.minDistance = function () {
    var model = this.model;
    if (!model) return 1;
    return Math.max(1.2, Math.hypot(model.sizeX, model.sizeY, model.sizeZ) * 0.06);
  };

  BBProjectionViewer.prototype.maxDistance = function () {
    var model = this.model;
    if (!model) return 100;
    return Math.hypot(model.sizeX, model.sizeY, model.sizeZ) * 8;
  };

  /** 平移（按屏幕像素，随视距缩放） */
  BBProjectionViewer.prototype.panBy = function (dx, dy) {
    if (!this.model) return;
    var scale = this.distance * 0.0016;
    var yaw = this.yaw;
    var right = [Math.cos(yaw), 0, -Math.sin(yaw)];
    var up = [0, 1, 0];
    var pitch = this.pitch;
    var forward = [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)];
    // 屏幕上的「上」= up × forward 的正交化
    var screenUp = [
      up[0] - forward[0] * (up[0] * forward[0] + up[1] * forward[1] + up[2] * forward[2]),
      up[1] - forward[1] * (up[0] * forward[0] + up[1] * forward[1] + up[2] * forward[2]),
      up[2] - forward[2] * (up[0] * forward[0] + up[1] * forward[1] + up[2] * forward[2]),
    ];
    var upLen = Math.hypot(screenUp[0], screenUp[1], screenUp[2]) || 1;
    screenUp = [screenUp[0] / upLen, screenUp[1] / upLen, screenUp[2] / upLen];
    this.pan[0] += (right[0] * dx + screenUp[0] * dy) * scale;
    this.pan[1] += (right[1] * dx + screenUp[1] * dy) * scale;
    this.pan[2] += (right[2] * dx + screenUp[2] * dy) * scale;
    this.dirty = true;
  };

  // ------------------------------------------------------------ 渲染

  BBProjectionViewer.prototype.resize = function () {
    var canvas = this.canvas;
    var rect = canvas.getBoundingClientRect();
    var ratio = Math.min(global.devicePixelRatio || 1, 2);
    var width = Math.max(1, Math.round(rect.width * ratio));
    var height = Math.max(1, Math.round(rect.height * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      this.pixelRatio = ratio;
      // 窗口大小变了：没手动缩放过就重新取景，别让模型被裁掉
      if (this.model && !this.userZoomed) this.distance = this.fitDistance();
      this.dirty = true;
    }
  };

  BBProjectionViewer.prototype.loop = function (timestamp) {
    if (this.disposed) return;
    var dt = this.lastFrame ? Math.min(0.1, (timestamp - this.lastFrame) / 1000) : 0;
    this.lastFrame = timestamp;
    if (this.autoRotate) {
      this.yaw += (this.spinSpeed * Math.PI) / 180 * dt;
      this.dirty = true;
    }
    this.resize();
    if (this.dirty) {
      this.dirty = false;
      this.draw();
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  BBProjectionViewer.prototype.cameraEye = function () {
    var center = this.center || [0, 0, 0];
    var yaw = this.yaw;
    var pitch = this.pitch;
    var distance = this.distance;
    return [
      center[0] + this.pan[0] + Math.cos(pitch) * Math.sin(yaw) * distance,
      center[1] + this.pan[1] + Math.sin(pitch) * distance,
      center[2] + this.pan[2] + Math.cos(pitch) * Math.cos(yaw) * distance,
    ];
  };

  BBProjectionViewer.prototype.draw = function () {
    var gl = this.gl;
    if (!gl) return;
    var canvas = this.canvas;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(this.bg[0], this.bg[1], this.bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.mesh || !this.buffers.length) return;

    var center = [
      (this.center ? this.center[0] : 0) + this.pan[0],
      (this.center ? this.center[1] : 0) + this.pan[1],
      (this.center ? this.center[2] : 0) + this.pan[2],
    ];
    var eye = this.cameraEye();
    var aspect = canvas.width / Math.max(1, canvas.height);
    var projection = mat4Perspective((45 * Math.PI) / 180, aspect, this.near || 0.1, this.far || 1000);
    var view = mat4LookAt(eye, center, [0, 1, 0]);
    var mvp = mat4Multiply(projection, view);

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.locations.uMVP, false, mvp);
    gl.uniform1f(this.locations.uAxis, this.layerAxis);
    gl.uniform1f(this.locations.uMin, this.layerMax < 0 ? -1 : this.layerMin);
    gl.uniform1f(this.locations.uMax, this.layerMax < 0 ? -1 : this.layerMax);

    for (var i = 0; i < this.buffers.length; i += 1) {
      var buffer = this.buffers[i];
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer.positionBuffer);
      gl.enableVertexAttribArray(this.locations.aPos);
      gl.vertexAttribPointer(this.locations.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer.colorBuffer);
      gl.enableVertexAttribArray(this.locations.aColor);
      gl.vertexAttribPointer(this.locations.aColor, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer.indexBuffer);

      if (buffer.blend) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
      } else {
        gl.disable(gl.BLEND);
        gl.depthMask(true);
      }
      gl.drawElements(gl.TRIANGLES, buffer.count, gl.UNSIGNED_INT, 0);
    }

    // 剖切面补盖：切开的位置没有顶面，补一层让内部不透出来
    if (this.capBuffer) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.capBuffer.positionBuffer);
      gl.enableVertexAttribArray(this.locations.aPos);
      gl.vertexAttribPointer(this.locations.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.capBuffer.colorBuffer);
      gl.enableVertexAttribArray(this.locations.aColor);
      gl.vertexAttribPointer(this.locations.aColor, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.capBuffer.indexBuffer);
      gl.drawElements(gl.TRIANGLES, this.capBuffer.count, gl.UNSIGNED_INT, 0);
    }

    // 悬停方块的白色描边
    if (this.outlineBuffer && this.outlineColorBuffer) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.outlineBuffer);
      gl.enableVertexAttribArray(this.locations.aPos);
      gl.vertexAttribPointer(this.locations.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.outlineColorBuffer);
      gl.enableVertexAttribArray(this.locations.aColor);
      gl.vertexAttribPointer(this.locations.aColor, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.drawArrays(gl.LINES, 0, 24);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  };

  // ------------------------------------------------------------ 截图 / 销毁

  BBProjectionViewer.prototype.screenshot = function () {
    if (!this.gl) return '';
    this.dirty = true;
    this.draw();
    try {
      return this.canvas.toDataURL('image/png');
    } catch (error) {
      return '';
    }
  };

  BBProjectionViewer.prototype.disposeBuffers = function () {
    var gl = this.gl;
    if (!gl) return;
    for (var i = 0; i < this.buffers.length; i += 1) {
      gl.deleteBuffer(this.buffers[i].positionBuffer);
      gl.deleteBuffer(this.buffers[i].colorBuffer);
      gl.deleteBuffer(this.buffers[i].indexBuffer);
    }
    this.buffers = [];
    if (this.capBuffer) {
      gl.deleteBuffer(this.capBuffer.positionBuffer);
      gl.deleteBuffer(this.capBuffer.colorBuffer);
      gl.deleteBuffer(this.capBuffer.indexBuffer);
      this.capBuffer = null;
    }
    if (this.outlineBuffer) {
      gl.deleteBuffer(this.outlineBuffer);
      this.outlineBuffer = null;
    }
    if (this.outlineColorBuffer) {
      gl.deleteBuffer(this.outlineColorBuffer);
      this.outlineColorBuffer = null;
    }
    this.highlight = null;
  };

  BBProjectionViewer.prototype.dispose = function () {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.unbindEvents();
    this.disposeBuffers();
    if (this.program && this.gl) this.gl.deleteProgram(this.program);
    this.program = null;
    this.gl = null;
    this.model = null;
    this.mesh = null;
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalize(v) {
    var length = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / length, v[1] / length, v[2] / length];
  }

  global.BBProjectionViewer = BBProjectionViewer;
})(typeof globalThis !== 'undefined' ? globalThis : this);
