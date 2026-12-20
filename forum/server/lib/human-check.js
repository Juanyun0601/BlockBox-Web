/**
 * 人机验证：滑块拼图。
 *
 * 服务端现场画一张风景图：分层天空 → 日月 + 光柱 → 云团 → 远近山脊（带空气透视）
 * → 水面倒影 / 草地 / 沙丘 / 雨夜楼群 → 前景剪影，再按场景叠上飘雪、落花、秋叶、
 * 雨丝、萤火、流星或微尘，最后压一层暗角和胶片颗粒；再从画面里抠出一块
 * 边缘抗锯齿的拼图，拼图形状每道题都不一样（经典拼图块、圆形、六边形、菱形、
 * 三角、五角星、心形、叶片轮着来）。用户把拼图拖到缺口上，前端回报
 * 「拼图左边的位置」，服务端跟正确答案比一下，差得不多就算过，并签发一个
 * 短期令牌（网页端放 Cookie，启动器放请求头）。
 *
 * 图片全部由代码画出来，不依赖任何素材文件，也不调用第三方服务。
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { encodePng } from './png.js';

// ---------------------------------------------------------------- 参数

const CANVAS_W = 320;
const CANVAS_H = 180;
// 允许的横向误差（像素）：手机上手指出手没那么准，留 10px 的余量，
// 大约是拼图宽度的六分之一，够宽但不至于让人蒙对
const TOLERANCE = 10;
const CHALLENGE_TTL_MS = 3 * 60 * 1000;
const MAX_PENDING = 2000;

/** 拼图边长范围：每道题在区间里随机，避免所有题都长一个样 */
const PIECE_MIN = 52;
const PIECE_MAX = 61;
/** 凸起半径 / 拼图边长 的范围 */
const TAB_MIN = 0.19;
const TAB_MAX = 0.25;
/** 形状遮罩的超采样倍数：3×3 让拼图边缘自带抗锯齿 */
const SUPER_SAMPLE = 3;
/** 人机验证令牌的 Cookie 名（启动器用 X-Human-Token 请求头传同一个值） */
export const HUMAN_COOKIE = 'bbf_hv';

// ---------------------------------------------------------------- 令牌

let fallbackSecret = null;

function tokenSecret() {
  if (config.humanCheck.secret) return config.humanCheck.secret;
  if (!fallbackSecret) {
    fallbackSecret = crypto.randomBytes(32).toString('hex');
    console.log('[论坛] 没配置 HUMAN_CHECK_SECRET：人机验证令牌只在本次运行内有效，重启后要重新验证。');
  }
  return fallbackSecret;
}

function sign(payload) {
  return crypto.createHmac('sha256', tokenSecret()).update(payload).digest('base64url').slice(0, 32);
}

/** 签发令牌，格式为「过期时间.签名」，过期时间是秒级时间戳 */
function issueToken() {
  const ttlMs = config.humanCheck.ttlHours * 3600 * 1000;
  const expires = Math.floor((Date.now() + ttlMs) / 1000);
  return { token: `${expires}.${sign(`v1.${expires}`)}`, expires };
}

/** 校验令牌：签名对得上、且还没过期 */
export function tokenValid(raw) {
  const value = String(raw || '');
  const dot = value.indexOf('.');
  if (dot <= 0) return false;
  const expires = Number(value.slice(0, dot));
  if (!Number.isFinite(expires) || expires * 1000 <= Date.now()) return false;
  const expected = sign(`v1.${expires}`);
  const given = value.slice(dot + 1);
  if (given.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  } catch {
    return false;
  }
}

/** 请求方是否已经通过人机验证（Cookie 或请求头任一带了有效令牌） */
export function isVerified(cookies = {}, headers = {}) {
  if (!config.humanCheck.enabled) return true;
  const header = String(headers['x-human-token'] || '');
  return tokenValid(cookies[HUMAN_COOKIE]) || tokenValid(header);
}

// ---------------------------------------------------------------- 画布与画笔

function createCanvas(width, height) {
  return { width, height, data: new Float32Array(width * height * 4) };
}

function makeRandom(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);
const clamp01 = (value) => (value <= 0 ? 0 : value >= 1 ? 1 : value);
const lerp = (from, to, t) => from + (to - from) * t;
const smoothstep = (edge0, edge1, value) => {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
const randRange = (rand, min, max) => min + rand() * (max - min);
const randInt = (rand, min, max) => min + Math.floor(rand() * (max - min + 1));

function mixColor(from, to, t) {
  const k = clamp01(t);
  return [lerp(from[0], to[0], k), lerp(from[1], to[1], k), lerp(from[2], to[2], k)];
}

function blendPixel(canvas, x, y, color, alpha) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height || alpha <= 0) return;
  const i = (y * canvas.width + x) * 4;
  const d = canvas.data;
  const a = Math.min(1, alpha);
  d[i] = d[i] * (1 - a) + color[0] * a;
  d[i + 1] = d[i + 1] * (1 - a) + color[1] * a;
  d[i + 2] = d[i + 2] * (1 - a) + color[2] * a;
  d[i + 3] = d[i + 3] * (1 - a) + 255 * a;
}

/** 加色混合：光柱、水面碎光这种会「发光」的元素用它 */
function addLight(canvas, x, y, color, strength) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height || strength <= 0) return;
  const i = (y * canvas.width + x) * 4;
  const d = canvas.data;
  const a = Math.min(1, strength);
  d[i] += color[0] * a;
  d[i + 1] += color[1] * a;
  d[i + 2] += color[2] * a;
  d[i + 3] = Math.min(255, d[i + 3] + 255 * a);
}

/** 椭圆柔光：太阳光晕、云团、散景都用它 */
function glow(canvas, cx, cy, rx, ry, color, strength) {
  const minX = Math.max(0, Math.floor(cx - rx));
  const maxX = Math.min(canvas.width - 1, Math.ceil(cx + rx));
  const minY = Math.max(0, Math.floor(cy - ry));
  const maxY = Math.min(canvas.height - 1, Math.ceil(cy + ry));
  for (let y = minY; y <= maxY; y += 1) {
    const dy = (y - cy) / ry;
    for (let x = minX; x <= maxX; x += 1) {
      const dx = (x - cx) / rx;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist >= 1) continue;
      const falloff = (1 - dist) * (1 - dist);
      blendPixel(canvas, x, y, color, falloff * strength);
    }
  }
}

/** 多边形填充（扫描线），山脊、树、船都用它 */
function fillPolygon(canvas, points, color, alpha = 1) {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minY = Math.min(minY, point[1]);
    maxY = Math.max(maxY, point[1]);
  }
  const from = Math.max(0, Math.floor(minY));
  const to = Math.min(canvas.height - 1, Math.ceil(maxY));
  for (let y = from; y <= to; y += 1) {
    const crossings = [];
    for (let i = 0; i < points.length; i += 1) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[(i + 1) % points.length];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
        crossings.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const startX = Math.max(0, Math.ceil(crossings[i]));
      const endX = Math.min(canvas.width - 1, Math.floor(crossings[i + 1]));
      for (let x = startX; x <= endX; x += 1) blendPixel(canvas, x, y, color, alpha);
    }
  }
}

/** 实心圆：树冠、鸟、芦苇穗 */
function fillDisc(canvas, cx, cy, radius, color, alpha = 1) {
  const minX = Math.max(0, Math.floor(cx - radius));
  const maxX = Math.min(canvas.width - 1, Math.ceil(cx + radius));
  const minY = Math.max(0, Math.floor(cy - radius));
  const maxY = Math.min(canvas.height - 1, Math.ceil(cy + radius));
  const r2 = radius * radius;
  for (let y = minY; y <= maxY; y += 1) {
    const dy = y - cy;
    for (let x = minX; x <= maxX; x += 1) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) blendPixel(canvas, x, y, color, alpha);
    }
  }
}

/** 双线性取样（只取 RGB），水面倒影用 */
function bilinearRgb(src, width, height, x, y, out) {
  const fx = clamp(x, 0, width - 1.001);
  const fy = clamp(y, 0, height - 1.001);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  out[0] = lerp(lerp(src[i00], src[i10], tx), lerp(src[i01], src[i11], tx), ty);
  out[1] = lerp(lerp(src[i00 + 1], src[i10 + 1], tx), lerp(src[i01 + 1], src[i11 + 1], tx), ty);
  out[2] = lerp(lerp(src[i00 + 2], src[i10 + 2], tx), lerp(src[i01 + 2], src[i11 + 2], tx), ty);
}

function toRgba(canvas) {
  const out = new Uint8Array(canvas.width * canvas.height * 4);
  for (let i = 0; i < out.length; i += 1) {
    const value = canvas.data[i];
    out[i] = value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
  }
  return out;
}

// ---------------------------------------------------------------- 配色

/**
 * 七套配色，每张验证码随机挑一套：
 * sky 是三条色标（天顶 → 地平线），ground / hills 从远到近，water 为空表示旱地。
 * haze 用来做空气透视，silhouette 是前景剪影的颜色。
 */
const PALETTES = [
  {
    // 晨雾湖泊
    sky: [[36, 48, 96], [200, 146, 158], [252, 194, 142]],
    glow: [255, 190, 140],
    sun: [255, 240, 206],
    haze: [204, 170, 176],
    mist: 0.12,
    hills: [[126, 106, 140], [94, 78, 116], [62, 52, 92], [38, 32, 62]],
    ground: [[64, 54, 78], [30, 26, 44]],
    water: { tint: [96, 92, 132], deep: [30, 30, 54] },
    silhouette: [24, 20, 36],
    stars: false,
  },
  {
    // 晴日原野
    sky: [[58, 122, 196], [146, 194, 232], [224, 240, 246]],
    glow: [255, 244, 208],
    sun: [255, 252, 232],
    haze: [214, 232, 240],
    mist: 0.08,
    hills: [[120, 158, 132], [92, 132, 106], [66, 106, 84], [46, 82, 64]],
    ground: [[104, 140, 92], [58, 92, 62]],
    water: null,
    silhouette: [28, 44, 38],
    stars: false,
  },
  {
    // 黄昏海湾
    sky: [[44, 36, 84], [178, 82, 106], [244, 146, 92]],
    glow: [255, 168, 108],
    sun: [255, 214, 156],
    haze: [226, 150, 128],
    mist: 0.1,
    hills: [[92, 64, 96], [68, 46, 76], [46, 32, 58], [28, 20, 38]],
    ground: [[52, 38, 52], [24, 18, 30]],
    water: { tint: [110, 78, 110], deep: [34, 26, 52] },
    silhouette: [22, 16, 28],
    stars: false,
  },
  {
    // 林间晨雾
    sky: [[92, 138, 122], [176, 208, 170], [226, 238, 202]],
    glow: [244, 246, 206],
    sun: [252, 250, 224],
    haze: [198, 218, 192],
    mist: 0.22,
    hills: [[96, 140, 108], [72, 114, 88], [50, 90, 68], [34, 68, 52]],
    ground: [[70, 104, 72], [40, 64, 48]],
    water: null,
    silhouette: [24, 38, 30],
    stars: false,
  },
  {
    // 星夜湖面
    sky: [[6, 10, 22], [16, 26, 54], [34, 46, 80]],
    glow: [140, 170, 220],
    sun: [226, 236, 255],
    haze: [58, 72, 108],
    mist: 0.1,
    hills: [[40, 52, 84], [28, 38, 66], [18, 26, 48], [10, 16, 32]],
    ground: [[18, 24, 42], [8, 12, 24]],
    water: { tint: [40, 54, 88], deep: [10, 16, 34] },
    silhouette: [6, 8, 16],
    stars: true,
  },
  {
    // 雪山晴空
    sky: [[96, 138, 186], [160, 196, 228], [220, 236, 244]],
    glow: [240, 248, 255],
    sun: [255, 255, 250],
    sunGlow: 0.55,
    haze: [212, 228, 240],
    mist: 0.12,
    hills: [[164, 188, 218], [126, 156, 194], [86, 120, 166], [50, 82, 126]],
    ground: [[178, 192, 212], [96, 122, 156]],
    water: null,
    silhouette: [58, 72, 92],
    stars: false,
  },
  {
    // 晚霞花野
    sky: [[62, 52, 108], [206, 118, 128], [250, 178, 120]],
    glow: [255, 186, 128],
    sun: [255, 232, 176],
    haze: [232, 176, 156],
    mist: 0.1,
    hills: [[122, 92, 118], [96, 68, 96], [70, 48, 72], [44, 30, 48]],
    ground: [[92, 62, 78], [46, 32, 44]],
    water: null,
    silhouette: [30, 20, 30],
    stars: false,
  },
  {
    // 极光雪原：夜里飘雪，极光常驻
    sky: [[6, 12, 34], [18, 40, 74], [46, 86, 112]],
    glow: [120, 220, 190],
    sun: [226, 240, 255],
    sunGlow: 0.5,
    haze: [120, 150, 176],
    mist: 0.16,
    hills: [[70, 96, 120], [48, 72, 96], [30, 48, 70], [18, 30, 48]],
    ground: [[190, 204, 220], [120, 144, 170]],
    water: null,
    silhouette: [12, 20, 32],
    stars: true,
    aurora: true,
    weather: 'snow',
  },
  {
    // 樱花春岸：粉色天空 + 水面落花
    sky: [[104, 146, 206], [190, 196, 228], [250, 220, 224]],
    glow: [255, 214, 220],
    sun: [255, 250, 240],
    sunGlow: 0.85,
    haze: [242, 214, 222],
    mist: 0.14,
    hills: [[196, 170, 196], [168, 156, 188], [132, 152, 162], [96, 132, 126]],
    ground: [[128, 162, 118], [70, 104, 82]],
    water: { tint: [168, 176, 206], deep: [64, 76, 104] },
    silhouette: [52, 40, 52],
    stars: false,
    weather: 'petals',
  },
  {
    // 秋日枫原：暖黄天空 + 落叶
    sky: [[74, 112, 164], [196, 170, 150], [250, 216, 170]],
    glow: [255, 206, 140],
    sun: [255, 244, 210],
    sunGlow: 0.9,
    haze: [236, 204, 176],
    mist: 0.1,
    hills: [[176, 122, 98], [146, 94, 78], [112, 72, 62], [78, 50, 46]],
    ground: [[150, 102, 64], [84, 54, 40]],
    water: null,
    silhouette: [44, 28, 24],
    stars: false,
    weather: 'leaves',
  },
  {
    // 沙漠落日：平滑沙丘 + 浮尘
    sky: [[52, 58, 112], [222, 132, 108], [252, 200, 136]],
    glow: [255, 186, 112],
    sun: [255, 230, 178],
    sunGlow: 1.15,
    haze: [240, 190, 146],
    mist: 0.06,
    hills: [[214, 148, 108], [188, 118, 88], [152, 92, 70], [112, 68, 54]],
    ground: [[190, 130, 86], [120, 78, 54]],
    water: null,
    silhouette: [58, 34, 28],
    stars: false,
    dunes: true,
    bare: true,
    weather: 'dust',
  },
  {
    // 雨夜港城：楼群灯火倒映在水面
    sky: [[4, 8, 20], [10, 18, 38], [26, 36, 62]],
    glow: [110, 140, 200],
    sun: [222, 232, 255],
    sunGlow: 0.5,
    haze: [60, 74, 104],
    mist: 0.2,
    hills: [[30, 42, 66], [22, 32, 52], [14, 22, 38], [8, 12, 24]],
    ground: [[26, 30, 44], [10, 12, 20]],
    water: { tint: [46, 58, 88], deep: [8, 12, 24] },
    silhouette: [6, 8, 16],
    stars: false,
    city: true,
    weather: 'rain',
  },
  {
    // 薰衣草暮色：花田上的萤火
    sky: [[58, 50, 116], [132, 112, 186], [236, 190, 206]],
    glow: [250, 190, 210],
    sun: [255, 232, 214],
    sunGlow: 0.9,
    haze: [214, 184, 220],
    mist: 0.14,
    hills: [[148, 124, 190], [116, 98, 158], [86, 78, 126], [60, 54, 92]],
    ground: [[128, 104, 176], [66, 52, 104]],
    water: null,
    silhouette: [32, 24, 52],
    stars: false,
    weather: 'fireflies',
  },
  {
    // 星空大漠：银河 + 沙丘 + 流星
    sky: [[4, 8, 24], [14, 24, 56], [44, 54, 92]],
    glow: [140, 160, 230],
    sun: [232, 238, 255],
    sunGlow: 0.45,
    haze: [58, 66, 100],
    mist: 0.06,
    hills: [[92, 82, 112], [72, 62, 90], [52, 44, 68], [34, 28, 46]],
    ground: [[78, 64, 78], [36, 28, 38]],
    water: null,
    silhouette: [14, 12, 22],
    stars: true,
    aurora: false,
    dunes: true,
    bare: true,
    weather: 'meteor',
  },
  {
    // 冰川晨曦：冷色雪原 + 飘雪
    sky: [[70, 112, 162], [156, 196, 222], [236, 232, 226]],
    glow: [255, 232, 214],
    sun: [255, 250, 240],
    sunGlow: 0.8,
    haze: [224, 234, 240],
    mist: 0.18,
    hills: [[204, 220, 232], [164, 190, 212], [122, 152, 184], [84, 112, 148]],
    ground: [[226, 236, 244], [140, 164, 190]],
    water: null,
    silhouette: [40, 58, 84],
    stars: false,
    weather: 'snow',
  },
  {
    // 水墨山居：淡墨山水与一叶小舟
    sky: [[214, 216, 212], [236, 234, 228], [246, 243, 234]],
    glow: [250, 246, 236],
    sun: [255, 250, 240],
    sunGlow: 0.35,
    haze: [226, 226, 220],
    mist: 0.32,
    hills: [[168, 172, 170], [128, 134, 134], [86, 94, 98], [48, 54, 60]],
    ground: [[98, 102, 98], [44, 48, 52]],
    water: { tint: [176, 184, 186], deep: [92, 100, 108] },
    silhouette: [24, 28, 32],
    stars: false,
  },
];

// ---------------------------------------------------------------- 画风景

function paintSky(canvas, palette, horizon) {
  const { width } = canvas;
  const stops = palette.sky;
  const last = stops.length - 1;
  for (let y = 0; y <= horizon; y += 1) {
    const t = clamp01(y / Math.max(1, horizon)) * last;
    const index = Math.min(last - 1, Math.floor(t));
    const color = mixColor(stops[index], stops[index + 1], smoothstep(0, 1, t - index));
    for (let x = 0; x < width; x += 1) {
      // 横向一点点偏色，天空不至于像纯色渐变
      const drift = Math.sin((x / width) * Math.PI) * 4.5;
      blendPixel(
        canvas,
        x,
        y,
        [color[0] + drift * 0.8, color[1] + drift * 0.35, color[2] - drift * 0.35],
        1,
      );
    }
  }
}

function paintStars(canvas, horizon, rand) {
  for (let i = 0; i < 120; i += 1) {
    const x = Math.round(rand() * canvas.width);
    const y = Math.round(rand() * horizon * 0.92);
    const bright = 0.25 + Math.pow(rand(), 2) * 0.75;
    blendPixel(canvas, x, y, [214, 226, 255], bright);
    if (bright > 0.82) glow(canvas, x, y, 2.4, 2.4, [200, 216, 255], 0.3);
  }
  // 几颗特别亮的，带一点点十字光
  for (let i = 0; i < 5; i += 1) {
    const x = Math.round(rand() * canvas.width);
    const y = Math.round(rand() * horizon * 0.8);
    glow(canvas, x, y, 3.6, 3.6, [232, 240, 255], 0.5);
  }
}

/** 极光：几道横着飘的光帘，只有夜景才画 */
function paintAurora(canvas, horizon, rand) {
  const bands = randInt(rand, 2, 3);
  for (let b = 0; b < bands; b += 1) {
    const color = b % 2 === 0 ? [86, 226, 168] : [128, 152, 240];
    const baseY = horizon * (0.16 + rand() * 0.26);
    const amp = horizon * (0.07 + rand() * 0.1);
    const freq = randRange(rand, 0.006, 0.014);
    const phase = rand() * Math.PI * 2;
    const thick = randRange(rand, 12, 30);
    const strength = randRange(rand, 0.09, 0.16);
    for (let x = 0; x < canvas.width; x += 1) {
      const cy =
        baseY +
        Math.sin(x * freq + phase) * amp +
        Math.sin(x * freq * 2.7 + phase * 1.6) * amp * 0.35;
      // 两头淡下去，光帘不会顶到画面边
      const edge = smoothstep(0, 0.14, x / canvas.width) * smoothstep(1, 0.86, x / canvas.width);
      if (edge <= 0.01) continue;
      for (let y = Math.floor(cy - thick); y <= cy + thick; y += 1) {
        const t = Math.abs(y - cy) / thick;
        const alpha = (1 - t) * (1 - t) * strength * edge;
        if (alpha > 0.004) addLight(canvas, x, y, color, alpha);
      }
    }
  }
}

function paintSun(canvas, palette, sun) {
  const glowScale = palette.sunGlow || 1;
  glow(canvas, sun.x, sun.y, sun.r * 10, sun.r * 7.5, palette.glow, 0.13 * glowScale);
  glow(canvas, sun.x, sun.y, sun.r * 3.4, sun.r * 3.4, palette.glow, 0.3 * glowScale);
  for (let y = Math.floor(sun.y - sun.r - 2); y <= sun.y + sun.r + 2; y += 1) {
    for (let x = Math.floor(sun.x - sun.r - 2); x <= sun.x + sun.r + 2; x += 1) {
      const dist = Math.hypot(x - sun.x, y - sun.y);
      const alpha = smoothstep(sun.r + 1.6, sun.r - 1.2, dist) * 0.95;
      if (alpha > 0) blendPixel(canvas, x, y, palette.sun, alpha);
    }
  }
}

/** 从太阳射出去的光柱：角度方向的几条窄高斯叶瓣 */
function paintRays(canvas, palette, sun, horizon, rand) {
  const lobes = 3 + Math.floor(rand() * 3);
  const phase = rand() * Math.PI * 2;
  const sharp = 8 + rand() * 10;
  const lut = new Float32Array(360);
  for (let a = 0; a < 360; a += 1) {
    const rad = (a * Math.PI) / 180;
    let value = 0;
    for (let k = 1; k <= lobes; k += 1) {
      value += Math.pow(Math.max(0, Math.cos(rad * k + phase * k * 0.7)), sharp);
    }
    lut[a] = value / lobes;
  }

  const maxDist = Math.hypot(canvas.width, horizon) * 0.9;
  const strength = (0.085 + rand() * 0.05) * (palette.sunGlow || 1);
  for (let y = 0; y < horizon; y += 1) {
    const dy = y - sun.y;
    for (let x = 0; x < canvas.width; x += 1) {
      const dx = x - sun.x;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < sun.r * 1.05) continue;
      const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      const ray = lut[angle | 0];
      if (ray < 0.03) continue;
      const falloff = 1 - Math.min(1, dist / maxDist) * 0.7;
      addLight(canvas, x, y, palette.sun, ray * falloff * strength);
    }
  }
}

/** 一朵云：一排椭圆柔光叠出来，底部压暗、顶部提亮 */
function paintCloud(canvas, palette, sun, cx, cy, cw, ch, rand) {
  const lit = sun
    ? mixColor(palette.haze, palette.sun, 0.55)
    : mixColor(palette.haze, [255, 255, 255], 0.55);
  const shade = mixColor(palette.haze, [34, 40, 58], 0.42);
  const puffs = Math.max(4, Math.round(cw / 13));
  for (let p = 0; p < puffs; p += 1) {
    const t = puffs === 1 ? 0.5 : p / (puffs - 1);
    const hump = Math.sin(t * Math.PI);
    const px = cx - cw / 2 + cw * t + randRange(rand, -5, 5);
    const py = cy - hump * ch * 0.55 + randRange(rand, -2.5, 2.5);
    const pr = ch * (0.55 + hump * 0.55) * randRange(rand, 0.85, 1.15);
    // 云底阴影 + 云顶受光，两笔拉开对比，云才不是一团糊雾
    glow(canvas, px, py + pr * 0.55, pr * 1.25, pr * 0.7, shade, 0.12);
    glow(canvas, px, py - pr * 0.2, pr * 0.95, pr * 0.72, lit, 0.16);
    if (hump > 0.55 && rand() < 0.6) {
      // 阳光打在云顶的那一小块亮边
      glow(canvas, px, py - pr * 0.55, pr * 0.6, pr * 0.32, lit, 0.12);
    }
  }
}

function paintClouds(canvas, palette, horizon, rand, sun) {
  const count = randInt(rand, 3, 6);
  for (let i = 0; i < count; i += 1) {
    const cw = randRange(rand, 44, 126);
    const cx = randRange(rand, -cw * 0.3, canvas.width + cw * 0.3);
    const cy = randRange(rand, horizon * 0.1, horizon * 0.74);
    const ch = randRange(rand, 9, 20);
    paintCloud(canvas, palette, sun, cx, cy, cw, ch, rand);
  }
}

/** 地平线附近的一层暖光，把天和地接起来 */
function paintHorizonGlow(canvas, palette, horizon, sun, rand) {
  const cx = sun ? sun.x : canvas.width * randRange(rand, 0.3, 0.7);
  const glowScale = palette.sunGlow || 1;
  glow(canvas, cx, horizon, canvas.width * 0.62, 24, palette.glow, 0.15 * glowScale);
  glow(canvas, cx, horizon - 2, canvas.width * 0.28, 12, palette.glow, 0.13 * glowScale);
}

/** 地平线上的薄雾：把天地交界那条硬线糊一下，远景立刻有了空间感 */
function paintFogBand(canvas, palette, horizon) {
  const strength = palette.mist || 0.07;
  glow(canvas, canvas.width * 0.5, horizon + 1, canvas.width * 0.85, 9, palette.haze, strength);
  glow(
    canvas,
    canvas.width * 0.5,
    horizon + 4,
    canvas.width * 0.7,
    5,
    palette.haze,
    strength * 0.6,
  );
}

/** 远近四层山脊：越远越淡（空气透视），山脊上打一条受光的边 */
function paintRidges(canvas, palette, horizon, rand, sun) {
  const { width } = canvas;
  const layers = palette.hills.length;
  for (let layer = 0; layer < layers; layer += 1) {
    const depth = layers === 1 ? 1 : layer / (layers - 1); // 0 远 → 1 近
    const baseY = horizon - 16 + depth * 12 + randRange(rand, -5, 5);
    const amp = lerp(24, 7, depth) * randRange(rand, 0.75, 1.2);
    const f1 = randRange(rand, 0.004, 0.009);
    const f2 = f1 * randRange(rand, 2.1, 3.4);
    const f3 = f2 * randRange(rand, 1.7, 2.6);
    const p1 = rand() * Math.PI * 2;
    const p2 = rand() * Math.PI * 2;
    const p3 = rand() * Math.PI * 2;

    const ridge = [];
    for (let x = -6; x <= width + 6; x += 1) {
      const wave =
        0.58 * Math.sin(x * f1 + p1) +
        0.28 * Math.sin(x * f2 + p2) +
        0.14 * Math.sin(x * f3 + p3);
      ridge.push([x, clamp(baseY - amp * wave, horizon - 58, horizon - 1)]);
    }

    const color = mixColor(palette.hills[layer], palette.haze, 0.42 * (1 - depth));
    fillPolygon(canvas, [...ridge, [width + 10, horizon + 3], [-10, horizon + 3]], color, 1);

    if (sun) {
      const rim = mixColor(color, palette.sun, 0.32);
      for (const [x, y] of ridge) {
        const py = Math.round(y);
        blendPixel(canvas, x, py, rim, 0.4);
        blendPixel(canvas, x, py - 1, rim, 0.16);
      }
    }
  }
}

/** 沙丘：比山脊平滑得多的一道道大弧线，迎光那侧再扫一点暖色 */
function paintDunes(canvas, palette, horizon, rand, sun) {
  const { width } = canvas;
  const layers = palette.hills.length;
  for (let layer = 0; layer < layers; layer += 1) {
    const depth = layers === 1 ? 1 : layer / (layers - 1);
    const baseY = horizon - 10 + depth * 17 + randRange(rand, -3, 3);
    const amp = lerp(27, 11, depth) * randRange(rand, 0.75, 1.15);
    const f1 = randRange(rand, 0.004, 0.0075);
    const f2 = f1 * randRange(rand, 1.9, 2.7);
    const p1 = rand() * Math.PI * 2;
    const p2 = rand() * Math.PI * 2;

    const dune = [];
    for (let x = -6; x <= width + 6; x += 1) {
      const wave = 0.72 * Math.sin(x * f1 + p1) + 0.28 * Math.sin(x * f2 + p2);
      dune.push([x, clamp(baseY - amp * wave, horizon - 46, horizon - 1)]);
    }

    const color = mixColor(palette.hills[layer], palette.haze, 0.42 * (1 - depth));
    fillPolygon(canvas, [...dune, [width + 10, horizon + 3], [-10, horizon + 3]], color, 1);

    if (sun) {
      const rim = mixColor(color, palette.sun, 0.4);
      for (const [x, y] of dune) {
        const py = Math.round(y);
        blendPixel(canvas, x, py, rim, 0.42);
        blendPixel(canvas, x, py - 1, rim, 0.14);
      }
    }
  }
}

/** 一簇草：从地面往上画几根细草叶，比满屏随机短线自然 */
function drawTuft(canvas, palette, x, y, rand) {
  const blades = randInt(rand, 6, 12);
  const dark = mixColor(palette.ground[1], palette.silhouette, 0.5);
  const light = mixColor(palette.ground[0], [255, 255, 255], 0.2);
  for (let i = 0; i < blades; i += 1) {
    const bx = x + randRange(rand, -9, 9);
    const bladeHeight = randRange(rand, 2.5, 8);
    const lean = randRange(rand, -1.6, 1.6);
    const color = rand() < 0.62 ? dark : light;
    for (let s = 0; s < bladeHeight; s += 1) {
      blendPixel(
        canvas,
        Math.round(bx + (lean * s) / Math.max(1, bladeHeight)),
        Math.round(y - s),
        color,
        0.36,
      );
    }
  }
}

/** 一簇野花：细茎 + 一点花头，远处看着是草地里的一小片颜色 */
function drawFlowers(canvas, palette, x, y, rand) {
  const heads = randInt(rand, 3, 6);
  const tones = [
    [255, 246, 219],
    [247, 195, 214],
    [232, 220, 255],
    [252, 219, 143],
  ];
  const head = tones[randInt(rand, 0, tones.length - 1)];
  const stem = mixColor(palette.ground[1], palette.silhouette, 0.45);
  for (let i = 0; i < heads; i += 1) {
    const bx = x + randRange(rand, -7, 7);
    const height = randRange(rand, 3, 8);
    const lean = randRange(rand, -1.2, 1.2);
    const topX = Math.round(bx + lean);
    const topY = Math.round(y - height);
    for (let s = 0; s < height; s += 1) {
      blendPixel(canvas, Math.round(bx + (lean * s) / Math.max(1, height)), Math.round(y - s), stem, 0.4);
    }
    // 花头：2×2 的小块，太小会看不清，太大又抢戏
    blendPixel(canvas, topX, topY, head, 0.9);
    blendPixel(canvas, topX + 1, topY, head, 0.55);
    blendPixel(canvas, topX, topY + 1, head, 0.55);
  }
}

/** 旱地：渐变 + 近处草坡 + 明暗起伏 + 几簇草 */
function paintGround(canvas, palette, horizon, rand) {
  const { width, height } = canvas;
  for (let y = horizon; y < height; y += 1) {
    const t = smoothstep(0, 1, (y - horizon) / Math.max(1, height - horizon));
    const color = mixColor(palette.ground[0], palette.ground[1], t);
    for (let x = 0; x < width; x += 1) {
      const patch =
        Math.sin(x * 0.045 + y * 0.03) * 3 + Math.sin(x * 0.012 - y * 0.05) * 4;
      blendPixel(
        canvas,
        x,
        y,
        [color[0] + patch, color[1] + patch * 0.8, color[2] + patch * 0.6],
        1,
      );
    }
  }

  // 近处的一道草坡：把画面从「一张纸」分成前后两层
  const banks = randInt(rand, 1, 2);
  for (let b = 0; b < banks; b += 1) {
    const bankY = horizon + (height - horizon) * (0.32 + b * 0.24);
    const amp = 3 + rand() * 5;
    const frequency = 0.012 + rand() * 0.012;
    const phase = rand() * Math.PI * 2;
    const points = [];
    for (let x = -6; x <= width + 6; x += 2) {
      const wave = Math.sin(x * frequency + phase) + Math.sin(x * frequency * 3 + phase * 2) * 0.3;
      points.push([x, bankY + wave * amp]);
    }
    points.push([width + 8, height + 2], [-8, height + 2]);
    const tone = mixColor(palette.ground[1], palette.silhouette, 0.22 + b * 0.18);
    fillPolygon(canvas, points, tone, 0.8);
  }

  // 地面起伏：几团大范围柔光，亮一块暗一块，免得地面前景平得像张纸
  const patches = randInt(rand, 4, 7);
  for (let i = 0; i < patches; i += 1) {
    const light = rand() < 0.5;
    const tone = light
      ? mixColor(palette.ground[0], [255, 255, 255], 0.16)
      : mixColor(palette.ground[1], palette.silhouette, 0.2);
    glow(
      canvas,
      randRange(rand, -20, width + 20),
      randRange(rand, horizon + 4, height),
      randRange(rand, 40, 110),
      randRange(rand, 8, 30),
      tone,
      randRange(rand, 0.1, 0.2),
    );
  }

  // 草丛：几簇就够了，铺满会变成噪点（沙漠这类光地不画）
  if (!palette.bare) {
    const clumps = randInt(rand, 7, 11);
    for (let i = 0; i < clumps; i += 1) {
      const y = horizon + (height - horizon) * (0.28 + rand() * 0.72);
      drawTuft(canvas, palette, randRange(rand, 0, width), y, rand);
    }
  }

  // 野花：散在近处的几小撮，给草地一点颜色和大小参照物
  if (!palette.bare && rand() < 0.72) {
    const flowers = randInt(rand, 3, 6);
    for (let i = 0; i < flowers; i += 1) {
      drawFlowers(
        canvas,
        palette,
        randRange(rand, 4, width - 4),
        horizon + (height - horizon) * (0.38 + rand() * 0.62),
        rand,
      );
    }
  }
}

/** 水面：把地平线以上的画面镜像下来，加波纹扭曲和水色，再撒一把太阳碎光 */
function paintWater(canvas, palette, horizon, sun, rand) {
  const { width, height } = canvas;
  const snapshotHeight = horizon + 1;
  const snapshot = new Float32Array(width * snapshotHeight * 4);
  snapshot.set(canvas.data.subarray(0, snapshot.length));

  const phase = rand() * Math.PI * 2;
  const tint = palette.water.tint;
  const deep = palette.water.deep;
  const sampled = new Float32Array(3);

  for (let y = horizon + 1; y < height; y += 1) {
    const k = (y - horizon) / Math.max(1, height - horizon);
    const mirrorY = Math.max(0, horizon - (y - horizon) * 0.92);
    for (let x = 0; x < width; x += 1) {
      const ripple =
        Math.sin(y * 0.55 + phase + x * 0.013) * (0.8 + k * 3.6) +
        Math.sin(y * 1.7 + phase * 2.2 + x * 0.004) * (0.3 + k * 1.2);
      bilinearRgb(snapshot, width, snapshotHeight, x + ripple, mirrorY, sampled);

      const mixTint = 0.16 + k * 0.46;
      let r = lerp(sampled[0], tint[0], mixTint);
      let g = lerp(sampled[1], tint[1], mixTint);
      let b = lerp(sampled[2], tint[2], mixTint);
      const dark = k * k * 0.42;
      r = lerp(r, deep[0], dark);
      g = lerp(g, deep[1], dark);
      b = lerp(b, deep[2], dark);

      // 横向的明暗水纹
      const streak = (Math.sin(y * 2.3 + phase * 3 + x * 0.02) * 0.5 + 0.5) * (1 - k) * 5;
      blendPixel(canvas, x, y, [r + streak, g + streak, b + streak], 1);
    }
  }

  // 太阳在水面拉出的那一列碎光
  if (sun) {
    for (let i = 0; i < 52; i += 1) {
      const t = rand();
      const sy = Math.round(horizon + 2 + t * Math.max(1, height - horizon - 3));
      const k = (sy - horizon) / Math.max(1, height - horizon);
      const spread = 6 + k * 46;
      const sx = Math.round(sun.x + randRange(rand, -spread, spread));
      const length = 1 + rand() * (4 + k * 6);
      const alpha = (1 - k * 0.55) * randRange(rand, 0.25, 0.6);
      for (let d = 0; d < length; d += 1) {
        blendPixel(canvas, sx + d, sy, palette.sun, alpha);
      }
    }
  }
}

/** 城市天际线：远两层楼群 + 零星亮窗，雨夜和港口都用它 */
function paintSkyline(canvas, palette, horizon, rand) {
  const { width } = canvas;
  const layers = [
    {
      color: mixColor(palette.hills[1], palette.haze, 0.38),
      minH: 16,
      maxH: 46,
      gap: 2,
      windowChance: 0.14,
      windowStep: 5,
      dim: 0.55,
    },
    {
      color: mixColor(palette.hills[3], palette.silhouette, 0.25),
      minH: 30,
      maxH: 86,
      gap: 5,
      windowChance: 0.32,
      windowStep: 4,
      dim: 1,
    },
  ];

  for (const layer of layers) {
    let x = -8 + randRange(rand, 0, 8);
    while (x < width + 4) {
      const bw = Math.round(randRange(rand, 15, 34));
      const bh = Math.round(randRange(rand, layer.minH, layer.maxH));
      const top = Math.max(3, horizon - bh + 2);
      fillPolygon(
        canvas,
        [
          [x, horizon + 3],
          [x, top],
          [x + bw, top],
          [x + bw, horizon + 3],
        ],
        layer.color,
        1,
      );

      // 屋顶的水箱 / 天线
      if (rand() < 0.45) {
        const ax = Math.round(x + randRange(rand, 3, Math.max(4, bw - 4)));
        const ah = randRange(rand, 3, 9);
        fillPolygon(
          canvas,
          [
            [ax, top + 1],
            [ax + 2, top + 1],
            [ax + 2, top - ah],
            [ax, top - ah],
          ],
          layer.color,
          1,
        );
      }

      // 亮着的窗：暖黄为主，偶尔一点冷白
      for (let wy = top + 4; wy < horizon - 5; wy += layer.windowStep) {
        for (let wx = x + 3; wx < x + bw - 3; wx += layer.windowStep) {
          if (rand() > layer.windowChance) continue;
          const warm = rand() < 0.8;
          const tone = warm ? [255, 208, 128] : [168, 208, 255];
          const alpha = randRange(rand, 0.35, 0.9) * layer.dim;
          const px = Math.round(wx);
          const py = Math.round(wy);
          blendPixel(canvas, px, py, tone, alpha);
          blendPixel(canvas, px + 1, py, tone, alpha * 0.75);
          blendPixel(canvas, px, py + 1, tone, alpha * 0.6);
        }
      }

      x += bw + Math.round(randRange(rand, layer.gap, layer.gap + 5));
    }
  }
}

function drawBird(canvas, x, y, scale, color, alpha) {
  const half = Math.max(2, Math.round(scale));
  for (let i = -half; i <= half; i += 1) {
    const t = Math.abs(i) / half;
    const py = Math.round(y - (1 - t) * scale * 1.2);
    blendPixel(canvas, Math.round(x + i), py, color, alpha);
  }
}

function drawBoat(canvas, x, waterY, color, scale) {
  const halfW = 7 * scale;
  fillPolygon(
    canvas,
    [
      [x - halfW, waterY],
      [x + halfW, waterY],
      [x + halfW * 0.65, waterY + 1.8 * scale],
      [x - halfW * 0.65, waterY + 1.8 * scale],
    ],
    color,
    0.95,
  );
  // 桅杆
  for (let y = Math.round(waterY - 9 * scale); y < waterY; y += 1) {
    blendPixel(canvas, Math.round(x + 1), y, color, 0.9);
  }
  // 帆
  fillPolygon(
    canvas,
    [
      [x + 1, waterY - 9 * scale],
      [x + 1 + 4.6 * scale, waterY - 1],
      [x + 1, waterY - 1],
    ],
    color,
    0.9,
  );
  // 水面倒影：几道断开的横线
  for (let i = 0; i < 5; i += 1) {
    const ry = Math.round(waterY + 1.5 * scale + i * 1.4);
    const half = halfW * (1 - i * 0.12);
    for (let dx = -half; dx <= half; dx += 2) {
      blendPixel(canvas, Math.round(x + dx), ry, color, 0.18 - i * 0.025);
    }
  }
}

function drawTree(canvas, x, baseY, height, color, conifer, rand) {
  const trunkW = Math.max(1, height * 0.045);
  fillPolygon(
    canvas,
    [
      [x - trunkW, baseY + 2],
      [x + trunkW, baseY + 2],
      [x + trunkW * 0.7, baseY - height * 0.5],
      [x - trunkW * 0.7, baseY - height * 0.5],
    ],
    color,
    0.95,
  );

  if (conifer) {
    const tiers = 3 + Math.floor(rand() * 2);
    for (let t = 0; t < tiers; t += 1) {
      const spread = height * (0.34 - t * 0.085) * randRange(rand, 0.9, 1.1);
      const tierY = baseY - height * (0.32 + t * 0.2);
      fillPolygon(
        canvas,
        [
          [x - spread, tierY + height * 0.22],
          [x + spread, tierY + height * 0.22],
          [x, tierY - height * 0.14],
        ],
        color,
        0.95,
      );
    }
    return;
  }

  const blobs = 4 + Math.floor(rand() * 3);
  for (let b = 0; b < blobs; b += 1) {
    fillDisc(
      canvas,
      x + randRange(rand, -height * 0.22, height * 0.22),
      baseY - height * randRange(rand, 0.55, 0.85),
      height * randRange(rand, 0.16, 0.26),
      color,
      0.9,
    );
  }
}

function drawReeds(canvas, baseX, baseY, color, rand) {
  const stems = randInt(rand, 5, 9);
  for (let i = 0; i < stems; i += 1) {
    const x0 = baseX + randRange(rand, -10, 10);
    const height = randRange(rand, 24, 54);
    const bend = randRange(rand, -7, 7);
    const tipX = x0 + bend;
    const tipY = baseY - height;
    const controlX = x0 + bend * 0.25;
    const controlY = baseY - height * 0.55;
    for (let s = 0; s <= 1.0001; s += 0.02) {
      const inv = 1 - s;
      const x = inv * inv * x0 + 2 * inv * s * controlX + s * s * tipX;
      const y = inv * inv * baseY + 2 * inv * s * controlY + s * s * tipY;
      blendPixel(canvas, Math.round(x), Math.round(y), color, 0.9);
    }
    if (rand() < 0.55) fillDisc(canvas, tipX, tipY, 1.6 + rand() * 1.2, color, 0.85);
  }
}

function drawGrassBand(canvas, color, rand) {
  const { width, height } = canvas;
  for (let i = 0; i < 90; i += 1) {
    const x = rand() * width;
    const bladeHeight = randRange(rand, 4, 13);
    const lean = randRange(rand, -2.5, 2.5);
    for (let s = 0; s < bladeHeight; s += 1) {
      blendPixel(
        canvas,
        Math.round(x + (lean * s) / Math.max(1, bladeHeight)),
        Math.round(height - s),
        color,
        0.55,
      );
    }
  }
}

/** 前景剪影：飞鸟是氛围，树 / 船 / 芦苇是近处的参照物，让拼图边上有点东西可看 */
function paintSilhouette(canvas, palette, horizon, rand) {
  const { width, height } = canvas;
  const color = palette.silhouette;

  const birds = randInt(rand, 2, 5);
  for (let i = 0; i < birds; i += 1) {
    drawBird(
      canvas,
      randRange(rand, 20, width - 20),
      randRange(rand, horizon * 0.12, horizon * 0.6),
      randRange(rand, 2.2, 4.2),
      color,
      0.5,
    );
  }

  if (palette.bare) return;

  if (palette.water) {
    if (rand() < 0.65) {
      drawBoat(
        canvas,
        randRange(rand, width * 0.12, width * 0.88),
        horizon + randRange(rand, 4, 14),
        color,
        randRange(rand, 0.85, 1.4),
      );
    }
    const clumps = randInt(rand, 2, 4);
    for (let c = 0; c < clumps; c += 1) {
      const left = rand() < 0.5;
      drawReeds(
        canvas,
        left ? randRange(rand, -4, width * 0.2) : randRange(rand, width * 0.8, width + 4),
        height + 2,
        color,
        rand,
      );
    }
    return;
  }

  const trees = randInt(rand, 3, 6);
  for (let i = 0; i < trees; i += 1) {
    const left = rand() < 0.5;
    drawTree(
      canvas,
      left ? randRange(rand, -6, width * 0.4) : randRange(rand, width * 0.6, width + 6),
      height + randRange(rand, 0, 6),
      randRange(rand, 20, 44),
      color,
      rand() < 0.55,
      rand,
    );
  }
  drawGrassBand(canvas, color, rand);
}

/** 一片小花瓣 / 落叶：沿给定角度画一个两头尖的小椭圆 */
function drawFallingShape(canvas, x, y, length, width, angle, color, alpha) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const reach = Math.ceil(length);
  for (let step = -reach; step <= reach; step += 1) {
    const t = step / reach;
    const half = width * Math.sqrt(Math.max(0, 1 - t * t));
    for (let d = -half; d <= half; d += 0.6) {
      const px = x + cos * (t * length) - sin * d;
      const py = y + sin * (t * length) + cos * d;
      blendPixel(canvas, Math.round(px), Math.round(py), color, alpha);
    }
  }
}

/**
 * 天气 / 氛围层：画在风景和剪影之上、暗角颗粒之下。
 * 每种题最多挑一种，给同一套风景换出不一样的季节和味道。
 */
function paintWeather(canvas, palette, horizon, rand) {
  const { width, height } = canvas;
  const weather = palette.weather;
  if (!weather) return;

  if (weather === 'snow') {
    const count = randInt(rand, 90, 140);
    for (let i = 0; i < count; i += 1) {
      const x = rand() * width;
      const y = rand() * height;
      const size = Math.pow(rand(), 2) * 1.9 + 0.4;
      const alpha = randRange(rand, 0.35, 0.85);
      if (size < 0.9) {
        blendPixel(canvas, Math.round(x), Math.round(y), [238, 245, 255], alpha);
      } else {
        fillDisc(canvas, x, y, size, [238, 245, 255], alpha);
        if (size > 1.5) glow(canvas, x, y, size * 2.2, size * 2.2, [214, 230, 255], alpha * 0.22);
      }
    }
    return;
  }

  if (weather === 'petals' || weather === 'leaves') {
    const leaves = weather === 'leaves';
    const count = leaves ? randInt(rand, 18, 30) : randInt(rand, 26, 40);
    const tones = leaves
      ? [
          [224, 132, 60],
          [206, 88, 54],
          [236, 176, 82],
          [168, 72, 48],
        ]
      : [
          [255, 216, 226],
          [250, 190, 208],
          [255, 240, 244],
          [244, 176, 200],
        ];
    for (let i = 0; i < count; i += 1) {
      const color = tones[randInt(rand, 0, tones.length - 1)];
      drawFallingShape(
        canvas,
        randRange(rand, 4, width - 4),
        randRange(rand, height * 0.08, height - 4),
        randRange(rand, leaves ? 2.4 : 1.8, leaves ? 4.2 : 3.2),
        randRange(rand, 0.9, leaves ? 2.0 : 1.6),
        rand() * Math.PI * 2,
        color,
        randRange(rand, 0.55, 0.9),
      );
    }
    return;
  }

  if (weather === 'rain') {
    const drops = randInt(rand, 150, 210);
    for (let i = 0; i < drops; i += 1) {
      const x = randRange(rand, -16, width + 16);
      const y = randRange(rand, -12, height);
      const length = randRange(rand, 7, 15);
      const slant = randRange(rand, -3.2, -1.8);
      const alpha = randRange(rand, 0.12, 0.3);
      for (let s = 0; s < length; s += 1) {
        blendPixel(
          canvas,
          Math.round(x + (slant * s) / length),
          Math.round(y + s),
          [198, 218, 246],
          alpha,
        );
      }
    }
    // 落在水面 / 地面上的碎水花
    const splashes = randInt(rand, 22, 34);
    for (let i = 0; i < splashes; i += 1) {
      const x = rand() * width;
      const y = randRange(rand, height * 0.58, height - 2);
      const wide = randRange(rand, 1.4, 3.2);
      blendPixel(canvas, Math.round(x), Math.round(y), [206, 224, 250], 0.22);
      for (let d = -wide; d <= wide; d += 1) {
        if (Math.abs(d) < 0.8) continue;
        blendPixel(canvas, Math.round(x + d), Math.round(y), [206, 224, 250], 0.12);
      }
    }
    return;
  }

  if (weather === 'dust') {
    const specks = randInt(rand, 44, 70);
    for (let i = 0; i < specks; i += 1) {
      const x = rand() * width;
      const y = randRange(rand, horizon * 0.45, height);
      const alpha = randRange(rand, 0.08, 0.24);
      blendPixel(canvas, Math.round(x), Math.round(y), [255, 220, 168], alpha);
      if (rand() < 0.3)
        blendPixel(canvas, Math.round(x) + 1, Math.round(y), [255, 220, 168], alpha * 0.6);
    }
    return;
  }

  if (weather === 'fireflies') {
    const flies = randInt(rand, 20, 32);
    for (let i = 0; i < flies; i += 1) {
      const x = rand() * width;
      const y = randRange(rand, horizon * 0.72, height - 3);
      const size = randRange(rand, 0.8, 1.5);
      const pulse = randRange(rand, 0.45, 0.95);
      glow(canvas, x, y, size * 6.5, size * 6.5, [255, 226, 130], 0.16 * pulse);
      addLight(canvas, Math.round(x), Math.round(y), [255, 214, 110], 0.35 * pulse);
      blendPixel(canvas, Math.round(x), Math.round(y), [255, 248, 200], 0.9 * pulse);
    }
    return;
  }

  if (weather === 'meteor') {
    const meteors = randInt(rand, 2, 4);
    for (let i = 0; i < meteors; i += 1) {
      const x = randRange(rand, width * 0.15, width * 0.9);
      const y = randRange(rand, height * 0.05, horizon * 0.52);
      const angle = randRange(rand, -0.62, -0.32) + (rand() < 0.5 ? 0 : Math.PI);
      const length = randRange(rand, 14, 30);
      const dirX = Math.cos(angle);
      const dirY = Math.sin(angle);
      for (let s = 0; s < length; s += 0.7) {
        const k = 1 - s / length;
        const px = x - dirX * s;
        const py = y - dirY * s;
        addLight(canvas, Math.round(px), Math.round(py), [190, 214, 255], 0.22 * k * k);
        if (k > 0.55)
          blendPixel(canvas, Math.round(px), Math.round(py), [236, 242, 255], 0.75 * k);
      }
      glow(canvas, x, y, 3.4, 3.4, [214, 230, 255], 0.5);
    }
  }
}

/** 收尾：暗角 + 胶片颗粒，顺便把渐变的色带磨掉 */
function paintPost(canvas, rand) {
  const { width, height, data } = canvas;
  const cx = width * 0.5;
  const cy = height * 0.52;
  for (let y = 0; y < height; y += 1) {
    const ny = (y - cy) / (height * 0.66);
    for (let x = 0; x < width; x += 1) {
      const nx = (x - cx) / (width * 0.64);
      const radius = Math.sqrt(nx * nx + ny * ny);
      const vignette = 1 - 0.3 * smoothstep(0.55, 1.4, radius);
      const i = (y * width + x) * 4;
      const luma = clamp01((data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255);
      const amp = 0.8 + 1.1 * (1 - Math.abs(luma - 0.5) * 2);
      // 三个通道共用一颗噪点：更像胶片颗粒，png 也压得动
      const noise = (rand() - 0.5) * 2 * amp;
      data[i] = data[i] * vignette + noise;
      data[i + 1] = data[i + 1] * vignette + noise;
      data[i + 2] = data[i + 2] * vignette + noise;
    }
  }
}

function paintScene(canvas, rand) {
  const palette = PALETTES[Math.floor(rand() * PALETTES.length) % PALETTES.length];
  const { width, height } = canvas;
  const horizon = Math.round(height * (0.5 + rand() * 0.1));

  paintSky(canvas, palette, horizon);

  const sun = palette.sun
    ? {
        x: width * (0.14 + rand() * 0.72),
        y: horizon * (0.18 + rand() * 0.42),
        r: 8 + rand() * 5,
      }
    : null;

  if (palette.stars) {
    paintStars(canvas, horizon, rand);
    // 极光：夜景里默认七成会画，不想让它出现的场景（比如沙漠星空）显式关掉
    if (palette.aurora === true || (palette.aurora !== false && rand() < 0.7))
      paintAurora(canvas, horizon, rand);
  }
  if (sun) {
    paintSun(canvas, palette, sun);
    paintRays(canvas, palette, sun, horizon, rand);
  }
  paintClouds(canvas, palette, horizon, rand, sun);
  paintHorizonGlow(canvas, palette, horizon, sun, rand);
  if (palette.city) {
    // 城市夜景：楼群代替山脊，灯光再倒映进水面
    paintSkyline(canvas, palette, horizon, rand);
  } else if (palette.dunes) {
    paintDunes(canvas, palette, horizon, rand, sun);
  } else {
    paintRidges(canvas, palette, horizon, rand, sun);
  }
  if (palette.water) paintWater(canvas, palette, horizon, sun, rand);
  else paintGround(canvas, palette, horizon, rand);
  paintFogBand(canvas, palette, horizon);
  if (!palette.city) paintSilhouette(canvas, palette, horizon, rand);
  paintWeather(canvas, palette, horizon, rand);
  paintPost(canvas, rand);

  // 缺口别盖住太阳：一块暗色补丁正好落在太阳上，看着像出图出错了
  return { sun };
}

// ---------------------------------------------------------------- 拼图

/**
 * 拼图形状每道题随机换花样：经典拼图块（圆角方块 + 1~2 个凸起 + 最多 2 个凹槽），
 * 或者圆形 / 六边形 / 菱形 / 三角形 / 五角星 / 心形 / 叶片。
 * 除了拼图块的凸起会探出方块边界，其余形状都落在 [0, size] × [0, size] 里。
 * 遮罩按 3×3 超采样记录「覆盖率」，边缘落在像素中间时是半透明的，
 * 拼图和缺口都不再有锯齿毛边。
 */
function pointInPolygon(vertices, u, v) {
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i, i += 1) {
    const [xi, yi] = vertices[i];
    const [xj, yj] = vertices[j];
    if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 拼图块四条边上的圆形凸起 / 凹槽圆心：0 左 / 1 右 / 2 上 / 3 下 */
function sideCircle(size, side, radius) {
  if (side === 0) return { x: 0, y: size / 2, r: radius, side };
  if (side === 1) return { x: size, y: size / 2, r: radius, side };
  if (side === 2) return { x: size / 2, y: 0, r: radius, side };
  return { x: size / 2, y: size, r: radius, side };
}

function maxSideRadius(circles, side) {
  let max = 0;
  for (const circle of circles) {
    if (circle.side === side) max = Math.max(max, circle.r);
  }
  return max;
}

function shapeContains(shape, u, v) {
  const { size, kind } = shape;

  if (kind === 'rounded') {
    // 圆角方块本体
    let inside = false;
    if (u >= 0 && u < size && v >= 0 && v < size) {
      const cu = clamp(u, shape.corner, size - shape.corner);
      const cv = clamp(v, shape.corner, size - shape.corner);
      const dx = u - cu;
      const dy = v - cv;
      inside = dx * dx + dy * dy <= shape.corner * shape.corner + 0.001;
    }
    // 凸起：压在边上往外鼓出来的小圆
    if (!inside) {
      for (const tab of shape.tabs) {
        const dx = u - tab.x;
        const dy = v - tab.y;
        if (dx * dx + dy * dy <= tab.r * tab.r) {
          inside = true;
          break;
        }
      }
    }
    // 凹槽：从边上往内咬掉的小圆，半径比凸起略小，方块本体才不会缺太多
    if (inside) {
      for (const notch of shape.notches) {
        const dx = u - notch.x;
        const dy = v - notch.y;
        if (dx * dx + dy * dy <= notch.r * notch.r) {
          inside = false;
          break;
        }
      }
    }
    return inside;
  }

  if (kind === 'circle') {
    const dx = (u - size / 2) / shape.rx;
    const dy = (v - size / 2) / shape.ry;
    return dx * dx + dy * dy <= 1;
  }

  if (kind === 'polygon') return pointInPolygon(shape.vertices, u, v);

  if (kind === 'heart') {
    // 心形线 (x²+y²-1)³ ≤ x²y³，缩放到方块里（上下左右都留一点边，两个圆瓣才不会被切平）
    const x = (u / size - 0.5) * 2.42;
    const y = 1.27 - (v / size) * 2.36;
    const a = x * x + y * y - 1;
    return a * a * a - x * x * y * y * y <= 0;
  }

  if (kind === 'leaf') {
    // 两段同半径圆弧交出来的柳叶形
    const dx1 = u - (size / 2 - shape.leafOffset);
    const dx2 = u - (size / 2 + shape.leafOffset);
    const dy = v - size / 2;
    return (
      dx1 * dx1 + dy * dy <= shape.leafRadius * shape.leafRadius &&
      dx2 * dx2 + dy * dy <= shape.leafRadius * shape.leafRadius
    );
  }

  return false;
}

function buildShape(rand) {
  const size = randInt(rand, PIECE_MIN, PIECE_MAX);
  const roll = rand();
  let shape;

  if (roll < 0.36) {
    // 经典拼图块：1~2 个凸起（任意边），剩下的边里最多挑两条挖凹槽
    const baseRadius = size * randRange(rand, TAB_MIN, TAB_MAX);
    const order = [0, 1, 2, 3];
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const tabSides = order.slice(0, rand() < 0.68 ? 1 : 2);
    const tabs = tabSides.map((side) =>
      sideCircle(size, side, baseRadius * randRange(rand, 0.86, 1.12)),
    );
    const notches = [];
    for (const side of order.slice(tabSides.length)) {
      if (rand() < 0.42 && notches.length < 2) {
        const source = tabs[Math.floor(rand() * tabs.length)];
        notches.push(sideCircle(size, side, source.r * 0.82));
      }
    }
    const maxTab = tabs.reduce((max, tab) => Math.max(max, tab.r), 0);
    shape = {
      kind: 'rounded',
      name: 'jigsaw',
      size,
      corner: size * randRange(rand, 0.1, 0.2),
      tabs,
      notches,
      pad: Math.ceil(maxTab) + 3,
      ext: {
        left: -maxSideRadius(tabs, 0),
        right: size + maxSideRadius(tabs, 1),
        top: -maxSideRadius(tabs, 2),
        bottom: size + maxSideRadius(tabs, 3),
      },
    };
  } else if (roll < 0.48) {
    // 圆形 / 椭圆
    shape = {
      kind: 'circle',
      name: 'circle',
      size,
      rx: size * randRange(rand, 0.46, 0.5),
      ry: size * randRange(rand, 0.42, 0.5),
      pad: 4,
      ext: { left: 0, right: size, top: 0, bottom: size },
    };
  } else if (roll < 0.6) {
    // 六边形：随机平顶或尖顶
    const radius = size / 2;
    const start = rand() < 0.5 ? 0 : Math.PI / 6;
    const vertices = [];
    for (let i = 0; i < 6; i += 1) {
      const angle = start + (i * Math.PI) / 3;
      vertices.push([size / 2 + Math.cos(angle) * radius, size / 2 + Math.sin(angle) * radius]);
    }
    shape = {
      kind: 'polygon',
      name: 'hexagon',
      size,
      vertices,
      pad: 4,
      ext: { left: 0, right: size, top: 0, bottom: size },
    };
  } else if (roll < 0.69) {
    shape = {
      kind: 'polygon',
      name: 'diamond',
      size,
      vertices: [
        [size / 2, 0],
        [size, size / 2],
        [size / 2, size],
        [0, size / 2],
      ],
      pad: 4,
      ext: { left: 0, right: size, top: 0, bottom: size },
    };
  } else if (roll < 0.78) {
    // 三角形：尖朝上，顶点略微左右随机，不是每个都长得一样
    const apex = size * randRange(rand, 0.38, 0.62);
    shape = {
      kind: 'polygon',
      name: 'triangle',
      size,
      vertices: [
        [apex, size * 0.04],
        [size * 0.96, size * 0.95],
        [size * 0.04, size * 0.95],
      ],
      pad: 4,
      ext: { left: 0, right: size, top: 0, bottom: size },
    };
  } else if (roll < 0.87) {
    // 五角星：内外半径随机，角度带一点歪斜
    const outer = size / 2;
    const inner = outer * randRange(rand, 0.42, 0.5);
    const start = -Math.PI / 2 + randRange(rand, -0.14, 0.14);
    const vertices = [];
    for (let i = 0; i < 10; i += 1) {
      const radius = i % 2 === 0 ? outer : inner;
      const angle = start + (i * Math.PI) / 5;
      vertices.push([size / 2 + Math.cos(angle) * radius, size / 2 + Math.sin(angle) * radius]);
    }
    shape = {
      kind: 'polygon',
      name: 'star',
      size,
      vertices,
      pad: 4,
      ext: { left: 0, right: size, top: 0, bottom: size },
    };
  } else if (roll < 0.94) {
    shape = {
      kind: 'heart',
      name: 'heart',
      size,
      pad: 4,
      ext: { left: 0, right: size, top: 0, bottom: size },
    };
  } else {
    shape = {
      kind: 'leaf',
      name: 'leaf',
      size,
      leafOffset: size * 0.1976,
      leafRadius: size * 0.5376,
      pad: 4,
      ext: { left: 0, right: size, top: 0, bottom: size },
    };
  }

  const pad = shape.pad;
  const span = size + pad * 2;
  const coverage = new Float32Array(span * span);
  const step = 1 / SUPER_SAMPLE;
  const samples = SUPER_SAMPLE * SUPER_SAMPLE;
  for (let y = 0; y < span; y += 1) {
    for (let x = 0; x < span; x += 1) {
      let hits = 0;
      for (let sy = 0; sy < SUPER_SAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPER_SAMPLE; sx += 1) {
          const u = x - pad + (sx + 0.5) * step;
          const v = y - pad + (sy + 0.5) * step;
          if (shapeContains(shape, u, v)) hits += 1;
        }
      }
      coverage[y * span + x] = hits / samples;
    }
  }
  shape.span = span;
  shape.coverage = coverage;
  return shape;
}

const coverageAt = (coverage, span) => (x, y) =>
  x < 0 || y < 0 || x >= span || y >= span ? 0 : coverage[y * span + x];

/** 两次可分离的 3×3 模糊，拿来算柔和的投影 */
function blurCoverage(coverage, span) {
  const current = Float32Array.from(coverage);
  const temp = new Float32Array(current.length);
  for (let pass = 0; pass < 2; pass += 1) {
    for (let y = 0; y < span; y += 1) {
      for (let x = 0; x < span; x += 1) {
        temp[y * span + x] =
          (current[y * span + Math.max(0, x - 1)] +
            current[y * span + x] +
            current[y * span + Math.min(span - 1, x + 1)]) /
          3;
      }
    }
    for (let y = 0; y < span; y += 1) {
      const top = Math.max(0, y - 1);
      const bottom = Math.min(span - 1, y + 1);
      for (let x = 0; x < span; x += 1) {
        current[y * span + x] =
          (temp[top * span + x] + temp[y * span + x] + temp[bottom * span + x]) / 3;
      }
    }
  }
  return current;
}

/** 画面整体亮度：夜景要把缺口边缘画亮一点，不然黑洞洞一片找不到 */
function averageLuma(canvas) {
  const data = canvas.data;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < data.length; i += 28) {
    sum += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    count += 1;
  }
  return count ? sum / count : 0;
}

/** 在画布上抠掉一块：压暗 + 偏冷，看着像被挖走 */
function punchHole(canvas, shape, holeX, holeY, dark = false) {
  const { span, pad, coverage } = shape;
  const covAt = coverageAt(coverage, span);
  const d = canvas.data;

  for (let y = 0; y < span; y += 1) {
    for (let x = 0; x < span; x += 1) {
      const cov = coverage[y * span + x];
      if (cov <= 0.004) continue;
      const px = holeX + x - pad;
      const py = holeY + y - pad;
      if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) continue;
      const i = (py * canvas.width + px) * 4;
      // 缺口压暗：压得太狠会变成一块「深色贴纸」，和边上拖着的真彩拼图完全对不上；
      // 压到一半左右、偏冷一点，画面结构还看得见，缺口又足够显眼。
      // 系数和 scripts/smoke.js、tests/human_check_probe.cpp 里的解题公式一致
      d[i] = lerp(d[i], d[i] * 0.45 + 4, cov);
      d[i + 1] = lerp(d[i + 1], d[i + 1] * 0.46 + 7, cov);
      d[i + 2] = lerp(d[i + 2], d[i + 2] * 0.50 + 16, cov);
    }
  }

  // 边缘按受光方向分着画：上沿和左沿压暗（凹进去的阴影面），
  // 下沿和右沿给一点浅色（洞口边缘接住的光）。整圈统一描白会像贴上去的贴纸，
  // 而且夜景里那圈白线比缺口本身还显眼。
  const topOutside = (x, y) => covAt(x, y - 1) < 0.2;
  const bottomOutside = (x, y) => covAt(x, y + 1) < 0.2;
  const leftOutside = (x, y) => covAt(x - 1, y) < 0.2;
  const rightOutside = (x, y) => covAt(x + 1, y) < 0.2;

  for (let y = 0; y < span; y += 1) {
    for (let x = 0; x < span; x += 1) {
      const cov = coverage[y * span + x];
      if (cov <= 0.2) continue;
      const px = holeX + x - pad;
      const py = holeY + y - pad;

      if (dark) {
        // 很暗的夜色里，光靠上暗下亮的边缘根本找不到缺口，先给整圈垫一层很淡的亮边
        blendPixel(canvas, px, py, [206, 218, 238], 0.15 * cov);
      }

      if (topOutside(x, y)) {
        blendPixel(canvas, px, py, [10, 13, 22], 0.3 * cov);
      } else if (bottomOutside(x, y)) {
        blendPixel(canvas, px, py, [236, 242, 250], 0.22 * cov);
      }

      if (leftOutside(x, y)) {
        blendPixel(canvas, px, py, [12, 15, 26], 0.16 * cov);
      } else if (rightOutside(x, y)) {
        blendPixel(canvas, px, py, [230, 236, 248], 0.12 * cov);
      }
    }
  }
}

/** 从缺口处把拼图切下来，边缘带抗锯齿和一圈浅色描边，外面再垫一层柔和投影 */
function extractPiece(canvas, shape, holeX, holeY) {
  const { span, pad, coverage } = shape;
  const covAt = coverageAt(coverage, span);
  const shadow = blurCoverage(coverage, span);
  const d = canvas.data;
  const out = new Uint8Array(span * span * 4);

  for (let y = 0; y < span; y += 1) {
    for (let x = 0; x < span; x += 1) {
      const cov = coverage[y * span + x];
      const shadowAlpha =
        x >= 2 && y >= 3 ? clamp01(shadow[(y - 3) * span + (x - 2)] * 0.55) : 0;
      const alpha = cov + shadowAlpha * (1 - cov);
      if (alpha <= 0.004) continue;

      const i = (y * span + x) * 4;
      let r = 10;
      let g = 12;
      let b = 16;

      if (cov > 0) {
        const px = clamp(holeX + x - pad, 0, canvas.width - 1);
        const py = clamp(holeY + y - pad, 0, canvas.height - 1);
        const src = (py * canvas.width + px) * 4;

        // 边缘一圈提亮，让拼图从背景里跳出来；淡一点、偏暖一点，
        // 免得整块拼图像贴了张白边的图标
        const rim =
          cov > 0.45 &&
          (covAt(x - 1, y) < 0.45 ||
            covAt(x + 1, y) < 0.45 ||
            covAt(x, y - 1) < 0.45 ||
            covAt(x, y + 1) < 0.45);
        const mix = rim ? 0.32 : 0;

        // 拼图色压在投影色上面（直通 alpha 的正确合成）
        const sr = d[src] * (1 - mix) + 250 * mix;
        const sg = d[src + 1] * (1 - mix) + 248 * mix;
        const sb = d[src + 2] * (1 - mix) + 240 * mix;
        const base = shadowAlpha * (1 - cov);
        r = cov * sr + base * r;
        g = cov * sg + base * g;
        b = cov * sb + base * b;
      }

      out[i] = clamp(Math.round(r / alpha), 0, 255);
      out[i + 1] = clamp(Math.round(g / alpha), 0, 255);
      out[i + 2] = clamp(Math.round(b / alpha), 0, 255);
      out[i + 3] = Math.round(clamp01(alpha) * 255);
    }
  }
  return out;
}

// ---------------------------------------------------------------- 挑战

/** id -> { x, expires, createdAt } */
const pending = new Map();

function purge() {
  const now = Date.now();
  for (const [id, item] of pending) {
    if (item.expires <= now) pending.delete(id);
  }
  // 兜底：内存里最多留这么多个，超了就从最老的开始丢
  while (pending.size > MAX_PENDING) {
    const oldest = pending.keys().next().value;
    pending.delete(oldest);
  }
}

const dataUrl = (buffer) => `data:image/png;base64,${buffer.toString('base64')}`;

/**
 * 生成一道验证题：返回背景图、拼图、拼图的起始位置。
 * 正确答案只留在服务端，前端拿不到。
 */
export function issueChallenge() {
  purge();
  const rand = makeRandom(crypto.randomInt(0, 0xffffffff));
  const canvas = createCanvas(CANVAS_W, CANVAS_H);
  const scene = paintScene(canvas, rand);

  const shape = buildShape(rand);

  // 缺口位置：横向要离左边够远，拼图停在起点时才不会挡住缺口；
  // 同时保证凸起 / 凹槽都还在画面里
  const minX = Math.ceil(Math.max(shape.size * 0.9, shape.span + 6, 2 - shape.ext.left));
  // 右边也要给启动器的滑块留出余量：滑块最多把拼图位图推到 width - span 处，
  // 交上去的是「位图左边 + pad」，也就是最远只能落到 width - size - pad
  const maxX = Math.floor(
    Math.min(CANVAS_W - 2 - shape.ext.right, CANVAS_W - shape.size - shape.pad),
  );

  // 纵向留出整块拼图，上下都不越界（top = holeY - pad 不为负）
  const minY = shape.pad;
  const maxY = Math.floor(CANVAS_H - 2 - shape.ext.bottom);

  const overlapsSun = (x, y) => {
    const sun = scene.sun;
    if (!sun) return false;
    const cx = x + shape.size / 2;
    const cy = y + shape.size / 2;
    return Math.hypot(cx - sun.x, cy - sun.y) < sun.r + shape.size * 0.75;
  };

  let holeX = 0;
  let holeY = 0;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    holeX = Math.round(minX + rand() * Math.max(1, maxX - minX));
    holeY = Math.round(minY + rand() * Math.max(1, maxY - minY));
    if (!overlapsSun(holeX, holeY)) break;
  }

  // 先把拼图从原图上切下来（切的是没抠洞的画面），再在背景上挖洞
  const pieceData = extractPiece(canvas, shape, holeX, holeY);
  punchHole(canvas, shape, holeX, holeY, averageLuma(canvas) < 58);

  // 验证码图片只显示一次，压缩级别用 6 换一点出图速度（默认的 9 太慢）
  const bgPng = encodePng({ width: CANVAS_W, height: CANVAS_H, data: toRgba(canvas), level: 6 });
  const piecePng = encodePng({
    width: shape.span,
    height: shape.span,
    data: pieceData,
    level: 6,
  });

  const id = crypto.randomBytes(12).toString('base64url');
  pending.set(id, { x: holeX, expires: Date.now() + CHALLENGE_TTL_MS, createdAt: Date.now() });

  return {
    id,
    width: CANVAS_W,
    height: CANVAS_H,
    tolerance: TOLERANCE,
    ttl: Math.round(CHALLENGE_TTL_MS / 1000),
    ttl_hours: config.humanCheck.ttlHours,
    piece: {
      w: shape.span,
      h: shape.span,
      pad: shape.pad,
      size: shape.size,
      top: holeY - shape.pad,
      shape: shape.name,
    },
    bg: dataUrl(bgPng),
    piece_img: dataUrl(piecePng),
  };
}

/**
 * 核对答案：answer 是拼图左边的位置（相对画布左边，像素）。
 * 一次性：不管对错这道题都作废，错了就重新拿一道。
 */
export function verifyAnswer({ id, answer, duration }) {
  const key = String(id || '');
  const record = pending.get(key);
  if (!record) {
    logOutcome(false, '没有这道题 / 已被用过', answer, null);
    return { ok: false, reason: 'expired', message: '验证已过期，请重新拖动滑块' };
  }
  pending.delete(key);

  if (record.expires <= Date.now()) {
    logOutcome(false, '超时', answer, record);
    return { ok: false, reason: 'expired', message: '验证已过期，请重新拖动滑块' };
  }

  const value = Number(answer);
  if (!Number.isFinite(value)) {
    logOutcome(false, '没带位置', answer, record);
    return { ok: false, reason: 'invalid', message: '没收到滑块位置，请重新拖动' };
  }
  if (Math.abs(value - record.x) > TOLERANCE) {
    logOutcome(false, '没对准', value, record);
    return { ok: false, reason: 'wrong', message: '拼图没对准缺口，再试一次' };
  }

  // 拖得比眨眼还快，基本是脚本
  const ms = Number(duration);
  if (Number.isFinite(ms) && ms > 0 && ms < 120) {
    logOutcome(false, `手速 ${Math.round(ms)}ms`, value, record);
    return { ok: false, reason: 'pace', message: '手速快得不像真人，请再拖一次' };
  }

  logOutcome(true, '', value, record);
  const { token, expires } = issueToken();
  return { ok: true, token, expires };
}

/** 在服务端日志里留一行：线上真被脚本刷的时候，失败率一眼看得出来 */
function logOutcome(ok, reason, answer, record) {
  const diff = record && Number.isFinite(Number(answer)) ? ` 偏差=${Math.abs(Number(answer) - record.x)}px` : '';
  console.log(`[人机验证] ${ok ? '通过' : '未通过'}${reason ? `（${reason}）` : ''}${diff}`);
}

/** 免验还有多少秒（0 表示需要验证） */
export function remainingSeconds(raw) {
  const value = String(raw || '');
  const dot = value.indexOf('.');
  if (!tokenValid(value)) return 0;
  return Math.max(0, Math.round(Number(value.slice(0, dot)) - Date.now() / 1000));
}

// -------------------------------------------------------------- 下载直链令牌
//
// 版本安装包的下载默认要走人机验证（防脚本刷量/盗链），但启动器的应用内更新
// 没法弹滑块。给它发「绑定到具体文件的短时效签名」：检查更新时从
// /api/app/releases 拿到带令牌的直链，下载时凭令牌放行，不需要任何人工操作。
// 令牌格式与人机令牌同形：<过期秒级时间戳>.<签名前32位>，签名内容绑定版本+文件名。

/** 签发一个绑定 <version>/<filename> 的下载令牌，默认 24 小时有效 */
export function signDownloadToken(version, filename, ttlSeconds = 24 * 3600) {
  const expires = Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSeconds));
  return { token: `${expires}.${sign(`dl1.${version}/${filename}.${expires}`)}`, expires };
}

/** 校验下载令牌：签名必须对得上版本+文件名，且未过期 */
export function verifyDownloadToken(version, filename, raw) {
  const value = String(raw || '');
  const dot = value.indexOf('.');
  if (dot <= 0) return false;
  const expires = Number(value.slice(0, dot));
  if (!Number.isFinite(expires) || expires * 1000 <= Date.now()) return false;
  const expected = sign(`dl1.${version}/${filename}.${expires}`);
  const given = value.slice(dot + 1);
  if (given.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  } catch {
    return false;
  }
}
