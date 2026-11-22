/** Minecraft 皮肤 / 披风的 PNG 校验：只认静态 PNG，并检查尺寸 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * 解析 PNG 头，返回宽高与颜色类型。
 * 不信任客户端上报的文件名 / Content-Type，一切以文件头为准。
 */
export function readPngInfo(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33) return null;
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buffer.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const bitDepth = buffer[24];
  const colorType = buffer[25];
  const interlace = buffer[28];
  if (!width || !height || width > 1024 || height > 1024) return null;
  return { width, height, bitDepth, colorType, interlace };
}

/** 只接受 RGBA / 灰度+透明 / 调色板 的 8 位 PNG；16 位和隔行扫描在客户端兼容性差 */
function acceptablePixels(info) {
  if (!info) return false;
  if (info.bitDepth !== 8) return false;
  if (info.interlace !== 0) return false;
  return [2, 3, 4, 6].includes(info.colorType);
}

/**
 * 校验皮肤或披风。
 * 皮肤：64×64（1.8+）或 64×32（1.7 及更早）；
 * 披风：64×32、64×64 或 22×17（旧版披风格式）。
 */
export function validateTexture(buffer, kind) {
  const info = readPngInfo(buffer);
  if (!info) return { ok: false, message: '请上传有效的 PNG 图片' };
  if (!acceptablePixels(info)) {
    return { ok: false, message: '图片格式不受支持：请使用 8 位、非隔行扫描的 PNG' };
  }
  const { width, height } = info;
  if (kind === 'cape') {
    const allowed = (width === 64 && height === 32) || (width === 64 && height === 64) || (width === 22 && height === 17);
    if (!allowed) return { ok: false, message: '披风图片需要是 64×32、64×64 或 22×17 像素' };
  } else {
    const allowed = (width === 64 && height === 64) || (width === 64 && height === 32);
    if (!allowed) return { ok: false, message: '皮肤图片需要是 64×64 或 64×32 像素' };
  }
  return { ok: true, info };
}
