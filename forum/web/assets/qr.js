/* ============================================================
   方块盒子论坛 —— 极简二维码编码器
   ------------------------------------------------------------
   把一段 ASCII / UTF-8 文本编成 byte 模式的二维码（版本 1–20，
   四种纠错等级），再用 Canvas 画出来。登录二维码和结算页的长支付
   链接（三百多字节）都能装下。
   没有外部依赖，算法按 ISO/IEC 18004 手写：
     模式 + 字符计数 → 数据补位 → Reed-Solomon 纠错 → 分块交织
     → 定位 / 定时 / 校正图形 → 8 种掩码比罚分取最优 → 格式信息
   ------------------------------------------------------------
   用法：
     BBQR.draw(canvas, 'https://example.com/qrlogin.html?t=xxx');
     BBQR.matrix('文本', { ecc: 'M', version: 0, mask: -1 }) // 测试用
   ============================================================ */
(function (root) {
  'use strict';

  /** 版本 → 各纠错等级的分块表：[块数, 每块总码字, 每块数据码字]（ISO/IEC 18004 表 9） */
  var BLOCKS = {
    1: { L: [[1, 26, 19]], M: [[1, 26, 16]], Q: [[1, 26, 13]], H: [[1, 26, 9]] },
    2: { L: [[1, 44, 34]], M: [[1, 44, 28]], Q: [[1, 44, 22]], H: [[1, 44, 16]] },
    3: { L: [[1, 70, 55]], M: [[1, 70, 44]], Q: [[2, 35, 17]], H: [[2, 35, 13]] },
    4: { L: [[1, 100, 80]], M: [[2, 50, 32]], Q: [[2, 50, 24]], H: [[4, 25, 9]] },
    5: { L: [[1, 134, 108]], M: [[2, 67, 43]], Q: [[2, 33, 15], [2, 34, 16]], H: [[2, 33, 11], [2, 34, 12]] },
    6: { L: [[2, 86, 68]], M: [[4, 43, 27]], Q: [[4, 43, 19]], H: [[4, 43, 15]] },
    7: { L: [[2, 98, 78]], M: [[4, 49, 31]], Q: [[2, 32, 14], [4, 33, 15]], H: [[4, 39, 13], [1, 40, 14]] },
    8: { L: [[2, 121, 97]], M: [[2, 60, 38], [2, 61, 39]], Q: [[4, 40, 18], [2, 41, 19]], H: [[4, 40, 14], [2, 41, 15]] },
    9: { L: [[2, 146, 116]], M: [[3, 58, 36], [2, 59, 37]], Q: [[4, 36, 16], [4, 37, 17]], H: [[4, 36, 12], [4, 37, 13]] },
    10: { L: [[2, 86, 68], [2, 87, 69]], M: [[4, 69, 43], [1, 70, 44]], Q: [[6, 43, 19], [2, 44, 20]], H: [[6, 43, 15], [2, 44, 16]] },
    11: { L: [[4, 101, 81]], M: [[1, 80, 50], [4, 81, 51]], Q: [[4, 50, 22], [4, 51, 23]], H: [[3, 36, 12], [8, 37, 13]] },
    12: { L: [[2, 116, 92], [2, 117, 93]], M: [[6, 58, 36], [2, 59, 37]], Q: [[4, 46, 20], [6, 47, 21]], H: [[7, 42, 14], [4, 43, 15]] },
    13: { L: [[4, 133, 107]], M: [[8, 59, 37], [1, 60, 38]], Q: [[8, 44, 20], [4, 45, 21]], H: [[12, 33, 11], [4, 34, 12]] },
    14: { L: [[3, 145, 115], [1, 146, 116]], M: [[4, 64, 40], [5, 65, 41]], Q: [[11, 36, 16], [5, 37, 17]], H: [[11, 36, 12], [5, 37, 13]] },
    15: { L: [[5, 109, 87], [1, 110, 88]], M: [[5, 65, 41], [5, 66, 42]], Q: [[5, 54, 24], [7, 55, 25]], H: [[11, 36, 12], [7, 37, 13]] },
    16: { L: [[5, 122, 98], [1, 123, 99]], M: [[7, 73, 45], [3, 74, 46]], Q: [[15, 43, 19], [2, 44, 20]], H: [[3, 45, 15], [13, 46, 16]] },
    17: { L: [[1, 135, 107], [5, 136, 108]], M: [[10, 74, 46], [1, 75, 47]], Q: [[1, 50, 22], [15, 51, 23]], H: [[2, 42, 14], [17, 43, 15]] },
    18: { L: [[5, 150, 120], [1, 151, 121]], M: [[9, 69, 43], [4, 70, 44]], Q: [[17, 50, 22], [1, 51, 23]], H: [[2, 42, 14], [19, 43, 15]] },
    19: { L: [[3, 141, 113], [4, 142, 114]], M: [[3, 70, 44], [11, 71, 45]], Q: [[17, 47, 21], [4, 48, 22]], H: [[9, 39, 13], [16, 40, 14]] },
    20: { L: [[3, 135, 107], [5, 136, 108]], M: [[3, 67, 41], [13, 68, 42]], Q: [[15, 54, 24], [5, 55, 25]], H: [[15, 43, 15], [10, 44, 16]] },
  };

  /** 格式信息里的纠错等级编码（L=01 / M=00 / Q=11 / H=10） */
  var ECC_BITS = { L: 1, M: 0, Q: 3, H: 2 };

  /** 校正图形中心坐标（版本 1 没有） */
  var ALIGN = {
    1: [],
    2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
    7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
    11: [6, 30, 54], 12: [6, 32, 58], 13: [6, 34, 62], 14: [6, 26, 46, 66],
    15: [6, 26, 48, 70], 16: [6, 26, 50, 74], 17: [6, 30, 54, 78],
    18: [6, 30, 56, 82], 19: [6, 30, 58, 86], 20: [6, 34, 62, 90],
  };

  var MAX_VERSION = 20;

  /* ---------------- GF(256) ---------------- */

  var EXP = new Uint8Array(512);
  var LOG = new Uint8Array(256);
  (function initGf() {
    var x = 1;
    for (var i = 0; i < 255; i += 1) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j += 1) EXP[j] = EXP[j - 255];
  })();

  function gmul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  /** 多项式相乘，系数数组按「高次在前」排列 */
  function pmul(a, b) {
    var out = new Array(a.length + b.length - 1);
    for (var i = 0; i < out.length; i += 1) out[i] = 0;
    for (var k = 0; k < a.length; k += 1) {
      if (!a[k]) continue;
      for (var m = 0; m < b.length; m += 1) out[k + m] ^= gmul(a[k], b[m]);
    }
    return out;
  }

  /** 生成多项式：(x-α⁰)(x-α¹)…(x-α^(n-1)) */
  function genPoly(n) {
    var poly = [1];
    for (var i = 0; i < n; i += 1) poly = pmul(poly, [1, EXP[i]]);
    return poly;
  }

  /** 对一段数据码字算纠错码字（多项式长除法取余） */
  function ecCodewords(data, ecLen) {
    var gen = genPoly(ecLen);
    var buf = new Array(data.length + ecLen);
    for (var i = 0; i < data.length; i += 1) buf[i] = data[i];
    for (var j = data.length; j < buf.length; j += 1) buf[j] = 0;
    for (var k = 0; k < data.length; k += 1) {
      var factor = buf[k];
      if (!factor) continue;
      for (var t = 0; t < gen.length; t += 1) buf[k + t] ^= gmul(gen[t], factor);
    }
    return buf.slice(data.length);
  }

  /* ---------------- 位流 ---------------- */

  function BitBuffer() {
    this.bits = [];
  }
  BitBuffer.prototype.put = function (value, length) {
    for (var i = length - 1; i >= 0; i -= 1) this.bits.push((value >>> i) & 1);
  };
  BitBuffer.prototype.toBytes = function () {
    if (this.bits.length % 8 !== 0) throw new Error('位流不是整字节');
    var out = [];
    for (var i = 0; i < this.bits.length; i += 8) {
      var byte = 0;
      for (var j = 0; j < 8; j += 1) byte = (byte << 1) | this.bits[i + j];
      out.push(byte);
    }
    return out;
  };

  /* ---------------- 文本 → UTF-8 ---------------- */

  function utf8Bytes(text) {
    var str = String(text == null ? '' : text);
    var out = [];
    for (var i = 0; i < str.length; i += 1) {
      var code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        var next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          i += 1;
        }
      }
      if (code < 0x80) out.push(code);
      else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    return out;
  }

  /* ---------------- 版本与容量 ---------------- */

  /** 某个版本 + 纠错等级能装多少数据码字 */
  function dataCodewords(version, ecc) {
    var groups = BLOCKS[version][ecc];
    var total = 0;
    for (var i = 0; i < groups.length; i += 1) total += groups[i][0] * groups[i][2];
    return total;
  }

  /** byte 模式的字符计数位长：版本 1–9 是 8 位，10–26 是 16 位 */
  function countBits(version) {
    return version < 10 ? 8 : 16;
  }

  /** 能装下这些字节的最小版本；桶装不下返回 0 */
  function pickVersion(byteLen, ecc) {
    for (var v = 1; v <= MAX_VERSION; v += 1) {
      var capacity = dataCodewords(v, ecc) * 8;
      if (4 + countBits(v) + byteLen * 8 <= capacity) return v;
    }
    return 0;
  }

  /* ---------------- 数据码字 ---------------- */

  function buildCodewords(bytes, version, ecc) {
    var totalData = dataCodewords(version, ecc);
    var buf = new BitBuffer();
    buf.put(0x4, 4); // byte 模式
    buf.put(bytes.length, countBits(version));
    for (var i = 0; i < bytes.length; i += 1) buf.put(bytes[i], 8);

    // 结束符最多 4 位，接着补 0 到整字节
    var limit = totalData * 8;
    for (var t = 0; t < 4 && buf.bits.length < limit; t += 1) buf.bits.push(0);
    while (buf.bits.length % 8 !== 0) buf.bits.push(0);

    var codewords = buf.toBytes();
    // 剩下的位置用 0xEC / 0x11 交替填充（规范里的两个填充码字）
    var pad = [0xec, 0x11];
    var p = 0;
    while (codewords.length < totalData) {
      codewords.push(pad[p % 2]);
      p += 1;
    }

    // 按分块表切块、每块补纠错码字
    var groups = BLOCKS[version][ecc];
    var list = [];
    var offset = 0;
    for (var g = 0; g < groups.length; g += 1) {
      var count = groups[g][0];
      var dataLen = groups[g][2];
      var ecLen = groups[g][1] - dataLen;
      for (var c = 0; c < count; c += 1) {
        var chunk = codewords.slice(offset, offset + dataLen);
        offset += dataLen;
        list.push({ data: chunk, ec: ecCodewords(chunk, ecLen) });
      }
    }
    if (offset !== codewords.length) throw new Error('分块表和容量对不上');

    // 交织：先按列取各块的数据码字，再按列取纠错码字
    var out = [];
    var maxData = 0;
    var maxEc = 0;
    for (var a = 0; a < list.length; a += 1) {
      if (list[a].data.length > maxData) maxData = list[a].data.length;
      if (list[a].ec.length > maxEc) maxEc = list[a].ec.length;
    }
    for (var col = 0; col < maxData; col += 1) {
      for (var b = 0; b < list.length; b += 1) {
        if (col < list[b].data.length) out.push(list[b].data[col]);
      }
    }
    for (var col2 = 0; col2 < maxEc; col2 += 1) {
      for (var b2 = 0; b2 < list.length; b2 += 1) {
        if (col2 < list[b2].ec.length) out.push(list[b2].ec[col2]);
      }
    }
    return out;
  }

  /* ---------------- BCH：格式信息 / 版本信息 ---------------- */

  function bchFormat(data) {
    var value = data << 10;
    while (bitLength(value) - 11 >= 0) value ^= 0x537 << (bitLength(value) - 11);
    return ((data << 10) | value) ^ 0x5412;
  }

  function bchVersion(data) {
    var value = data << 12;
    while (bitLength(value) - 13 >= 0) value ^= 0x1f25 << (bitLength(value) - 13);
    return (data << 12) | value;
  }

  function bitLength(value) {
    var n = 0;
    while (value) {
      n += 1;
      value >>>= 1;
    }
    return n;
  }

  /* ---------------- 掩码 ---------------- */

  function maskAt(mask, row, col) {
    switch (mask) {
      case 0: return (row + col) % 2 === 0;
      case 1: return row % 2 === 0;
      case 2: return col % 3 === 0;
      case 3: return (row + col) % 3 === 0;
      case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
      case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
      case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
      default: return (((row * col) % 3) + ((row + col) % 2)) % 2 === 0;
    }
  }

  /* ---------------- 组矩阵 ---------------- */

  /** 画三个定位图形（含分隔带），顺手把周围一圈标成已占用 */
  function placeFinder(mods, size, top, left) {
    for (var dr = -1; dr <= 7; dr += 1) {
      for (var dc = -1; dc <= 7; dc += 1) {
        var row = top + dr;
        var col = left + dc;
        if (row < 0 || row >= size || col < 0 || col >= size) continue;
        var inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        var dark = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        mods[row][col] = dark ? 1 : 0;
      }
    }
  }

  function placeTiming(mods, size) {
    for (var i = 8; i < size - 8; i += 1) {
      var dark = i % 2 === 0 ? 1 : 0;
      if (mods[6][i] === null) mods[6][i] = dark;
      if (mods[i][6] === null) mods[i][6] = dark;
    }
  }

  function placeAlignment(mods, size, version) {
    var pos = ALIGN[version] || [];
    for (var a = 0; a < pos.length; a += 1) {
      for (var b = 0; b < pos.length; b += 1) {
        var row = pos[a];
        var col = pos[b];
        // 三个角上的校正图形和定位图形重叠，跳过
        if ((row <= 8 && col <= 8) || (row <= 8 && col >= size - 9) || (row >= size - 9 && col <= 8)) continue;
        for (var dr = -2; dr <= 2; dr += 1) {
          for (var dc = -2; dc <= 2; dc += 1) {
            var edge = Math.abs(dr) === 2 || Math.abs(dc) === 2;
            mods[row + dr][col + dc] = edge || (dr === 0 && dc === 0) ? 1 : 0;
          }
        }
      }
    }
  }

  function placeVersionInfo(mods, size, version) {
    if (version < 7) return;
    var bits = bchVersion(version);
    for (var i = 0; i < 18; i += 1) {
      var bit = (bits >> i) & 1;
      mods[Math.floor(i / 3)][size - 8 - 3 + (i % 3)] = bit;
      mods[size - 8 - 3 + (i % 3)][Math.floor(i / 3)] = bit;
    }
  }

  /** 预留格式信息区域（先占位，等掩码选定再填真值） */
  function reserveFormat(mods, size) {
    var spots = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (var i = 0; i < spots.length; i += 1) mods[spots[i][0]][spots[i][1]] = 0;
    // 另一份格式信息：右边横排 8 位 + 左上角跳一位，再沿左侧竖排
    for (var j = 0; j < 15; j += 1) {
      if (j < 8) mods[8][size - 1 - j] = 0;
      else if (j === 8) mods[8][7] = 0;
      else mods[8][14 - j] = 0;
      if (j < 6) mods[j][8] = 0;
      else if (j < 8) mods[j + 1][8] = 0;
      else mods[size - 15 + j][8] = 0;
    }
    // 固定深色模块
    mods[size - 8][8] = 1;
  }

  function writeFormat(mods, size, ecc, mask) {
    var bits = bchFormat((ECC_BITS[ecc] << 3) | mask);
    for (var i = 0; i < 15; i += 1) {
      var dark = (bits >> i) & 1;
      // 左上角这一份：竖着走一列，再横着走一行
      if (i < 6) mods[i][8] = dark;
      else if (i < 8) mods[i + 1][8] = dark;
      else mods[size - 15 + i][8] = dark;
      // 另一份：右上角横排 + 左下角竖排
      if (i < 8) mods[8][size - 1 - i] = dark;
      else if (i === 8) mods[8][7] = dark;
      else mods[8][14 - i] = dark;
    }
  }

  /** 把交织好的码字按之字形填进矩阵，空位补 0（剩下的余数位） */
  function placeData(mods, size, codewords, mask) {
    var bitIndex = 0;
    var total = codewords.length * 8;
    var row = size - 1;
    var dir = -1;
    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col -= 1; // 竖排定时图形那一列跳过
      while (true) {
        for (var c = 0; c < 2; c += 1) {
          var cell = col - c;
          if (mods[row][cell] !== null) continue;
          var bit = 0;
          if (bitIndex < total) {
            bit = (codewords[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
            bitIndex += 1;
          }
          // 数据位和掩码异或：掩码只作用在数据 / 纠错区
          var masked = maskAt(mask, row, cell) ? bit ^ 1 : bit;
          mods[row][cell] = masked;
        }
        row += dir;
        if (row < 0 || row >= size) {
          row -= dir;
          dir = -dir;
          break;
        }
      }
    }
  }

  /* ---------------- 罚分（用来挑最不容易误读的掩码） ---------------- */

  function penalty(mods, size) {
    var score = 0;
    var i;
    var j;
    var run;
    var dark;

    // 规则 1：同色连续 5 个以上
    for (i = 0; i < size; i += 1) {
      run = 1;
      dark = mods[i][0];
      for (j = 1; j < size; j += 1) {
        if (mods[i][j] === dark) run += 1;
        else {
          if (run >= 5) score += 3 + (run - 5);
          dark = mods[i][j];
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (j = 0; j < size; j += 1) {
      run = 1;
      dark = mods[0][j];
      for (i = 1; i < size; i += 1) {
        if (mods[i][j] === dark) run += 1;
        else {
          if (run >= 5) score += 3 + (run - 5);
          dark = mods[i][j];
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }

    // 规则 2：2×2 同色块
    for (i = 0; i < size - 1; i += 1) {
      for (j = 0; j < size - 1; j += 1) {
        var v = mods[i][j];
        if (v === mods[i][j + 1] && v === mods[i + 1][j] && v === mods[i + 1][j + 1]) score += 3;
      }
    }

    // 规则 3：1:1:3:1:1 的类定位图形
    var PATTERN = [1, 0, 1, 1, 1, 0, 1];
    for (i = 0; i < size; i += 1) {
      for (j = 0; j <= size - 7; j += 1) {
        var ok = true;
        for (var k = 0; k < 7; k += 1) {
          if (mods[i][j + k] !== PATTERN[k]) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        var before = true;
        var after = true;
        for (var a = 1; a <= 4; a += 1) {
          if (j - a >= 0 && mods[i][j - a] === 1) before = false;
          if (j + 6 + a < size && mods[i][j + 6 + a] === 1) after = false;
        }
        if (before || after) score += 40;
      }
    }
    for (j = 0; j < size; j += 1) {
      for (i = 0; i <= size - 7; i += 1) {
        var okv = true;
        for (var kv = 0; kv < 7; kv += 1) {
          if (mods[i + kv][j] !== PATTERN[kv]) {
            okv = false;
            break;
          }
        }
        if (!okv) continue;
        var up = true;
        var down = true;
        for (var b = 1; b <= 4; b += 1) {
          if (i - b >= 0 && mods[i - b][j] === 1) up = false;
          if (i + 6 + b < size && mods[i + 6 + b][j] === 1) down = false;
        }
        if (up || down) score += 40;
      }
    }

    // 规则 4：深色比例偏离 50%
    var darkCount = 0;
    for (i = 0; i < size; i += 1) {
      for (j = 0; j < size; j += 1) darkCount += mods[i][j];
    }
    var percent = (darkCount * 100) / (size * size);
    score += Math.floor(Math.abs(percent - 50) / 5) * 10;
    return score;
  }

  /* ---------------- 对外：编码 ---------------- */

  /**
   * 文本 → 二维矩阵（1 = 深色）。options：
   *   ecc     纠错等级 L / M / Q / H（默认 M）
   *   version 固定版本（0 = 自动挑最小的）
   *   mask    固定掩码（-1 = 按罚分自动挑）
   */
  function matrix(text, options) {
    var opts = options || {};
    var ecc = String(opts.ecc || 'M').toUpperCase();
    if (!BLOCKS[1][ecc]) throw new Error('未知的纠错等级：' + ecc);
    var bytes = utf8Bytes(text);
    var version = Number(opts.version || 0);
    if (!version) version = pickVersion(bytes.length, ecc);
    if (!version) throw new Error('内容太长，这个版本的二维码装不下');
    if (version > MAX_VERSION) throw new Error('版本超出范围');
    if (4 + countBits(version) + bytes.length * 8 > dataCodewords(version, ecc) * 8) {
      throw new Error('内容太长，这个版本的二维码装不下');
    }

    var size = 17 + version * 4;
    var codewords = buildCodewords(bytes, version, ecc);
    var forcedMask = typeof opts.mask === 'number' ? opts.mask : -1;

    var best = null;
    var bestScore = Infinity;
    var masks = forcedMask >= 0 ? [forcedMask] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (var m = 0; m < masks.length; m += 1) {
      var mods = [];
      for (var r = 0; r < size; r += 1) {
        mods.push(new Array(size).fill(null));
      }
      placeFinder(mods, size, 0, 0);
      placeFinder(mods, size, 0, size - 7);
      placeFinder(mods, size, size - 7, 0);
      placeTiming(mods, size);
      placeAlignment(mods, size, version);
      placeVersionInfo(mods, size, version);
      reserveFormat(mods, size);
      placeData(mods, size, codewords, masks[m]);
      writeFormat(mods, size, ecc, masks[m]);
      for (var r2 = 0; r2 < size; r2 += 1) {
        for (var c2 = 0; c2 < size; c2 += 1) {
          if (mods[r2][c2] === null) mods[r2][c2] = 0;
        }
      }
      var score = penalty(mods, size);
      if (score < bestScore) {
        bestScore = score;
        best = mods;
      }
    }
    return best;
  }

  /* ---------------- 对外：画到 canvas ---------------- */

  /**
   * 把文本画到 canvas 上。options：
   *   size    视觉边长（CSS 像素，默认 176）
   *   margin  静区模块数（默认 4；规范要求 ≥ 4）
   *   dark / light  两种颜色，默认按主题取黑 / 白
   */
  function draw(canvas, text, options) {
    var opts = options || {};
    var mods = matrix(text, opts);
    var count = mods.length;
    var margin = Number(opts.margin == null ? 4 : opts.margin);
    var target = Number(opts.size || 176);
    var total = count + margin * 2;
    // 每个模块用整数个物理像素，避免缩放后二维码糊掉
    var ratio = Math.max(1, root.devicePixelRatio || 1);
    var unit = Math.max(1, Math.floor((target * ratio) / total));
    var pixels = unit * total;
    canvas.width = pixels;
    canvas.height = pixels;
    canvas.style.width = Math.round(pixels / ratio) + 'px';
    canvas.style.height = Math.round(pixels / ratio) + 'px';
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = opts.light || '#ffffff';
    ctx.fillRect(0, 0, pixels, pixels);
    ctx.fillStyle = opts.dark || '#111111';
    for (var row = 0; row < count; row += 1) {
      for (var col = 0; col < count; col += 1) {
        if (!mods[row][col]) continue;
        ctx.fillRect((col + margin) * unit, (row + margin) * unit, unit, unit);
      }
    }
    return mods;
  }

  root.BBQR = { matrix: matrix, draw: draw };
})(typeof window !== 'undefined' ? window : globalThis);
