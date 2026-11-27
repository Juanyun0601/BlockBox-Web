/* ============================================================
   方块盒子 · 网页端投影解析（零依赖）
   ------------------------------------------------------------
   把 .litematic / .schem / .nbt 结构文件读成「体素模型」，交给
   projection-viewer.js 用 WebGL 画出来。这里只做纯计算，不碰 DOM，
   所以 Node 里也能直接跑（scripts/projection-format-test.mjs）。

   支持格式：
     · .litematic      Litematica（多区域、LongArray 位打包、实体计数）
     · .schem          Sponge 原理图 v1 / v2 / v3
     · .nbt            原版结构方块导出的结构文件
   暂不支持旧版 MCEdit .schematic（会给出明确提示）。

   输出：
     { format, name, sizeX, sizeY, sizeZ, origin, palette[], regions[],
       blocks, entities, warnings[] }
     palette[i] = { name, props, color:[r,g,b,a], air, translucent, count }
     regions[j] = { ox, oy, oz, sx, sy, sz, data: Uint16Array|Uint32Array }
   方块索引 = (y * sz + z) * sx + x，与启动器里的体积序一致。
   ============================================================ */
(function (global) {
  'use strict';

  var MAX_CELLS = 48 * 1024 * 1024; // 单份投影的格子上限（约 96 MB 索引），超过直接提示
  var MAX_FACES = 1200 * 1000;      // 可见面数上限，超过就提示「太大」

  // ------------------------------------------------------------ 错误

  function makeError(code, message) {
    var error = new Error(message);
    error.code = code;
    return error;
  }

  // ------------------------------------------------------------ NBT 读取

  var textDecoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;

  function decodeUtf8(bytes, start, length) {
    var slice = bytes.subarray(start, start + length);
    if (textDecoder) return textDecoder.decode(slice);
    var out = '';
    for (var i = 0; i < slice.length; i += 1) out += String.fromCharCode(slice[i]);
    try {
      return decodeURIComponent(escape(out));
    } catch (e) {
      return out;
    }
  }

  /** LongArray：不复制数据，需要时按 64 位取位（hi/lo 两段） */
  function LongArray(view, offset, length) {
    this.view = view;
    this.offset = offset;
    this.length = length;
  }

  function readNbt(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var pos = 0;

    function readString() {
      var length = view.getUint16(pos);
      pos += 2;
      var text = decodeUtf8(bytes, pos, length);
      pos += length;
      return text;
    }

    function readPayload(type) {
      switch (type) {
        case 1: {
          var byte = view.getInt8(pos);
          pos += 1;
          return byte;
        }
        case 2: {
          var short = view.getInt16(pos);
          pos += 2;
          return short;
        }
        case 3: {
          var int = view.getInt32(pos);
          pos += 4;
          return int;
        }
        case 4: {
          var hi = view.getInt32(pos);
          var lo = view.getInt32(pos + 4);
          pos += 8;
          return hi * 4294967296 + (lo >>> 0);
        }
        case 5: {
          var float = view.getFloat32(pos);
          pos += 4;
          return float;
        }
        case 6: {
          var double = view.getFloat64(pos);
          pos += 8;
          return double;
        }
        case 7: {
          var byteLength = view.getInt32(pos);
          pos += 4;
          if (byteLength < 0) throw makeError('bad_nbt', 'NBT 字节数组长度异常');
          var byteArray = new Uint8Array(bytes.buffer, bytes.byteOffset + pos, byteLength);
          pos += byteLength;
          return byteArray;
        }
        case 8:
          return readString();
        case 9: {
          var elementType = view.getInt8(pos);
          pos += 1;
          var listLength = view.getInt32(pos);
          pos += 4;
          if (listLength < 0) throw makeError('bad_nbt', 'NBT 列表长度异常');
          var list = new Array(listLength);
          for (var i = 0; i < listLength; i += 1) list[i] = readPayload(elementType);
          return list;
        }
        case 10: {
          var compound = Object.create(null);
          for (;;) {
            var childType = view.getInt8(pos);
            pos += 1;
            if (childType === 0) break;
            var childName = readString();
            compound[childName] = readPayload(childType);
          }
          return compound;
        }
        case 11: {
          var intLength = view.getInt32(pos);
          pos += 4;
          if (intLength < 0) throw makeError('bad_nbt', 'NBT 整型数组长度异常');
          var intArray = new Int32Array(intLength);
          for (var k = 0; k < intLength; k += 1) {
            intArray[k] = view.getInt32(pos);
            pos += 4;
          }
          return intArray;
        }
        case 12: {
          var longLength = view.getInt32(pos);
          pos += 4;
          if (longLength < 0) throw makeError('bad_nbt', 'NBT 长整型数组长度异常');
          var longArray = new LongArray(view, pos, longLength);
          pos += longLength * 8;
          return longArray;
        }
        default:
          throw makeError('bad_nbt', '无法识别的 NBT 标签类型 ' + type);
      }
    }

    var rootType = view.getInt8(pos);
    pos += 1;
    if (rootType !== 10) throw makeError('bad_nbt', '文件不是 NBT 复合标签');
    readString(); // 根标签名，用不上
    return readPayload(10);
  }

  /** 取 LongArray 第 i 个 64 位值的低 32 位 / 高 32 位 */
  function longLow(array, index) {
    return array.view.getInt32(array.offset + index * 8 + 4);
  }
  function longHigh(array, index) {
    return array.view.getInt32(array.offset + index * 8);
  }

  /**
   * 从位打包的 LongArray 里读第 index 个方块索引。
   *
   * 一个 64 位值在 NBT 里是「高 32 位在前、低 32 位在后」，所以：
   *   · 低半段（位 0..31）取这个 long 的后 4 字节；
   *   · 高半段（位 32..63）取同一个 long 的前 4 字节；
   *   · 只有值跨到下一个 long 时，才再从下一个 long 的高 32 位补。
   */
  function packedValue(array, index, bits, mask) {
    var startBit = index * bits;
    var longIndex = startBit >>> 6;
    var offset = startBit & 63;
    if (longIndex >= array.length) return 0;

    var low = longLow(array, longIndex) >>> 0;
    var high = longHigh(array, longIndex) >>> 0;
    var value;

    if (offset + bits <= 32) {
      // 整个值都在低 32 位里
      value = low >>> offset;
    } else if (offset >= 32) {
      // 整个值都在高 32 位里
      value = high >>> (offset - 32);
      if (offset + bits > 64 && longIndex + 1 < array.length) {
        // 跨到下一个 long：它的第 0 位在低 32 位里（低位在前）
        value |= (longLow(array, longIndex + 1) >>> 0) << (64 - offset);
      }
    } else {
      // 从低 32 位跨到高 32 位
      value = (low >>> offset) | (high << (32 - offset));
    }

    value = value >>> 0;
    return bits >= 32 ? value : value & mask;
  }

  // ------------------------------------------------------------ 方块配色

  // 染色系方块：按名称里的颜色词着色（羊毛 / 地毯 / 混凝土 / 陶瓦 …）
  var DYE_COLORS = [["light_gray",142,142,135],["light_blue",58,175,217],["white",233,236,236],["orange",240,118,19],["magenta",189,68,179],["yellow",248,198,40],["lime",112,185,26],["pink",238,141,172],["gray",62,68,71],["cyan",21,119,136],["purple",121,42,172],["blue",53,57,157],["brown",114,71,40],["green",84,109,27],["red",160,39,34],["black",26,26,26]];
  var TERRACOTTA_COLORS = [["light_gray",135,106,97],["light_blue",113,108,137],["white",209,178,161],["orange",161,83,37],["magenta",149,88,108],["yellow",186,133,35],["lime",103,117,52],["pink",160,77,78],["gray",57,42,35],["cyan",86,91,91],["purple",118,70,86],["blue",74,59,91],["brown",77,51,35],["green",76,83,42],["red",143,61,46],["black",37,22,16]];
  var DYE_FAMILIES = ["wool","carpet","banner","concrete","terracotta","stained_glass","bed","candle","shulker_box","glazed_terracotta","concrete_powder"];
  // 楼梯 / 台阶 / 墙 / 栅栏 / 门 等派生方块沿用主体材质的颜色
  var SHAPE_SUFFIXES = ["_hanging_sign","_pressure_plate","_fence_gate","_trapdoor","_stairs","_button","_carpet","_fence","_wall","_door","_pane","_bars","_sign","_slab"];
  // 常见方块的平均贴图色：含「砖」的排在通用石头前，含「红石」的排在石头前
  var COLOR_RULES = [
    ["nether_portal", 120, 60, 190, 200],
    ["lava", 240, 120, 38, 255],
    ["water", 63, 118, 228, 235],
    ["glass", 206, 233, 247, 225],
    ["blue_ice", 120, 165, 240, 235],
    ["packed_ice", 140, 180, 250, 235],
    ["ice", 155, 195, 245, 220],
    ["snow", 246, 248, 252, 255],
    ["amethyst", 133, 97, 191, 220],
    ["bone", 228, 224, 205, 255],
    ["calcite", 223, 224, 220, 255],
    ["dripstone", 152, 120, 96, 255],
    ["tuff", 108, 109, 102, 255],
    ["end_stone_brick", 218, 215, 158, 255],
    ["end_stone", 219, 222, 158, 255],
    ["end_rod", 240, 240, 225, 255],
    ["purpur", 169, 125, 169, 255],
    ["chorus", 110, 80, 105, 255],
    ["sculk", 12, 32, 34, 255],
    ["crying_obsidian", 40, 24, 62, 255],
    ["obsidian", 22, 20, 32, 255],
    ["bedrock", 85, 85, 85, 255],
    ["deepslate_tiles", 58, 58, 62, 255],
    ["deepslate_brick", 66, 66, 70, 255],
    ["cobbled_deepslate", 77, 77, 80, 255],
    ["deepslate", 74, 74, 79, 255],
    ["netherrack", 97, 38, 38, 255],
    ["nether_brick", 44, 21, 26, 255],
    ["nether_wart", 118, 20, 20, 255],
    ["magma", 142, 62, 31, 255],
    ["soul_sand", 82, 62, 50, 255],
    ["soul_soil", 78, 58, 46, 255],
    ["soul_torch", 90, 200, 210, 255],
    ["soul_lantern", 96, 205, 214, 255],
    ["soul_campfire", 96, 190, 200, 255],
    ["soul_fire", 80, 190, 205, 255],
    ["gilded", 246, 208, 61, 255],
    ["blackstone", 60, 50, 58, 255],
    ["basalt", 82, 80, 86, 255],
    ["prismarine", 100, 150, 140, 255],
    ["mud_brick", 137, 103, 79, 255],
    ["packed_mud", 142, 106, 79, 255],
    ["stone_brick", 122, 121, 122, 255],
    ["red_sandstone", 181, 97, 31, 255],
    ["sandstone", 216, 203, 155, 255],
    ["red_nether_brick", 88, 32, 32, 255],
    ["redstone", 175, 24, 5, 255],
    ["cobblestone", 127, 127, 127, 255],
    ["granite", 149, 103, 85, 255],
    ["diorite", 188, 188, 191, 255],
    ["andesite", 136, 136, 137, 255],
    ["smooth_stone", 158, 158, 158, 255],
    ["brick", 150, 97, 83, 255],
    ["stone", 125, 125, 125, 255],
    ["quartz", 236, 229, 222, 255],
    ["terracotta", 152, 94, 67, 255],
    ["mud", 60, 57, 60, 255],
    ["red_sand", 188, 102, 33, 255],
    ["suspicious_sand", 220, 208, 165, 255],
    ["sand", 219, 207, 163, 255],
    ["suspicious_gravel", 140, 136, 136, 255],
    ["gravel", 132, 127, 127, 255],
    ["clay", 160, 167, 178, 255],
    ["coarse_dirt", 122, 90, 62, 255],
    ["rooted_dirt", 130, 100, 78, 255],
    ["podzol", 110, 80, 45, 255],
    ["mycelium", 140, 120, 130, 255],
    ["farmland", 110, 80, 55, 255],
    ["dirt", 134, 96, 67, 255],
    ["leaves", 70, 130, 50, 255],
    ["sapling", 60, 110, 40, 255],
    ["mangrove_roots", 90, 65, 50, 255],
    ["azalea", 110, 150, 80, 255],
    ["potted_", 148, 98, 68, 255],
    ["flower_pot", 148, 98, 68, 255],
    ["flower", 170, 60, 80, 255],
    ["fern", 90, 140, 55, 255],
    ["short_grass", 95, 159, 53, 255],
    ["grass", 95, 159, 53, 255],
    ["kelp", 70, 130, 60, 255],
    ["seagrass", 60, 130, 70, 255],
    ["vine", 70, 120, 45, 255],
    ["moss_block", 60, 90, 40, 255],
    ["moss_carpet", 60, 90, 40, 255],
    ["lily_pad", 60, 120, 50, 255],
    ["cactus", 70, 120, 50, 255],
    ["dead_bush", 130, 100, 55, 255],
    ["pumpkin", 200, 130, 50, 255],
    ["melon", 110, 160, 60, 255],
    ["hay", 166, 132, 26, 255],
    ["wheat", 160, 170, 70, 255],
    ["oxidized_copper", 82, 162, 132, 255],
    ["weathered_copper", 108, 153, 110, 255],
    ["exposed_copper", 161, 125, 103, 255],
    ["copper", 192, 107, 79, 255],
    ["gold", 246, 208, 61, 255],
    ["iron", 220, 220, 220, 255],
    ["diamond", 98, 219, 214, 255],
    ["emerald", 41, 201, 100, 255],
    ["lapis", 38, 97, 156, 255],
    ["coal", 40, 40, 45, 255],
    ["pale_oak", 200, 196, 186, 255],
    ["dark_oak", 66, 43, 20, 255],
    ["spruce", 114, 84, 48, 255],
    ["birch", 193, 179, 124, 255],
    ["jungle", 160, 115, 80, 255],
    ["acacia", 168, 90, 50, 255],
    ["mangrove", 117, 54, 48, 255],
    ["cherry", 225, 181, 172, 255],
    ["crimson", 127, 58, 86, 255],
    ["warped", 43, 120, 110, 255],
    ["bamboo", 192, 173, 80, 255],
    ["oak", 162, 130, 78, 255],
    ["planks", 150, 110, 60, 255],
    ["log", 120, 92, 52, 255],
    ["hyphae", 127, 58, 86, 255],
    ["stem", 120, 92, 52, 255],
    ["wood", 150, 110, 60, 255],
    ["scaffolding", 170, 140, 80, 255],
    ["ladder", 150, 120, 70, 255],
    ["bookshelf", 150, 110, 70, 255],
    ["chest", 120, 90, 50, 255],
    ["barrel", 130, 100, 60, 255],
    ["furnace", 110, 110, 110, 255],
    ["crafting_table", 150, 110, 70, 255],
    ["loom", 150, 120, 90, 255],
    ["cartography", 150, 120, 90, 255],
    ["smithing", 90, 90, 95, 255],
    ["stonecutter", 160, 160, 160, 255],
    ["cauldron", 70, 70, 78, 255],
    ["anvil", 70, 70, 78, 255],
    ["brewing", 150, 120, 90, 255],
    ["enchanting", 60, 45, 80, 255],
    ["bed", 200, 60, 60, 255],
    ["wool", 225, 225, 225, 255],
    ["carpet", 225, 225, 225, 255],
    ["candle", 245, 225, 180, 255],
    ["sea_lantern", 200, 230, 220, 255],
    ["lantern", 255, 200, 110, 255],
    ["glowstone", 255, 220, 150, 255],
    ["shroomlight", 255, 170, 80, 255],
    ["froglight", 230, 220, 180, 255],
    ["redstone_lamp", 200, 170, 90, 255],
    ["campfire", 120, 85, 55, 255],
    ["torch", 255, 200, 90, 255],
    ["fire", 255, 168, 62, 255],
    ["chain", 110, 110, 120, 255],
    ["rail", 150, 150, 155, 255],
    ["cobweb", 235, 235, 235, 200],
    ["tnt", 200, 50, 40, 255],
    ["sponge", 200, 200, 90, 255],
    ["conduit", 140, 210, 200, 255],
    ["beacon", 120, 220, 230, 200],
    ["bell", 230, 190, 70, 255],
    ["banner", 200, 60, 60, 255],
    ["pot", 170, 110, 90, 255],
    ["jukebox", 110, 80, 55, 255],
    ["note_block", 110, 80, 55, 255],
    ["target", 230, 210, 180, 255],
    ["honey", 240, 170, 50, 255],
    ["slime", 120, 190, 110, 200],
    ["trial_spawner", 70, 60, 90, 255],
    ["vault", 90, 80, 70, 255]
  ];

  var AIR_NAMES = { air: 1, cave_air: 1, void_air: 1, structure_void: 1 };

  /** 方块 ID → 代表色（与启动器的取色规则一致，保证两端看起来是同一栋建筑） */
  function colorForName(blockName) {
    var n = String(blockName || '');
    var slash = n.indexOf(':');
    if (slash >= 0) n = n.slice(slash + 1);
    if (!n) return [120, 120, 120, 255];

    // 染色系：按颜色词取色，白旗帜 / 红羊毛不会统一成一个颜色
    for (var f = 0; f < DYE_FAMILIES.length; f += 1) {
      if (n.indexOf(DYE_FAMILIES[f]) < 0) continue;
      var plainTerracotta = n.indexOf('terracotta') >= 0 && n.indexOf('glazed') < 0;
      var table = plainTerracotta ? TERRACOTTA_COLORS : DYE_COLORS;
      for (var c = 0; c < table.length; c += 1) {
        if (n.indexOf(table[c][0]) >= 0) return [table[c][1], table[c][2], table[c][3], 255];
      }
      break;
    }

    // 楼梯 / 台阶 / 墙 等派生方块沿用主体材质
    for (var s = 0; s < SHAPE_SUFFIXES.length; s += 1) {
      var suffix = SHAPE_SUFFIXES[s];
      if (n.length > suffix.length && n.slice(-suffix.length) === suffix) {
        n = n.slice(0, -suffix.length);
        break;
      }
    }

    if (AIR_NAMES[n]) return [0, 0, 0, 0];

    for (var r = 0; r < COLOR_RULES.length; r += 1) {
      if (n.indexOf(COLOR_RULES[r][0]) >= 0) {
        return [COLOR_RULES[r][1], COLOR_RULES[r][2], COLOR_RULES[r][3], COLOR_RULES[r][4]];
      }
    }

    // 没收录的方块：按名字散列一个稳定色，避免整片结构染成同一种灰
    var hash = 2166136261;
    for (var i = 0; i < n.length; i += 1) {
      hash = ((hash ^ n.charCodeAt(i)) * 16777619) >>> 0;
    }
    var hue = hash % 360;
    var sat = 30 + ((hash >>> 8) % 55);
    var val = 135 + ((hash >>> 16) % 60);
    return hsvToRgb(hue / 360, sat / 100, val / 100);
  }

  function hsvToRgb(h, s, v) {
    var i = Math.floor(h * 6);
    var f = h * 6 - i;
    var p = v * (1 - s);
    var q = v * (1 - f * s);
    var t = v * (1 - (1 - f) * s);
    var r;
    var g;
    var b;
    switch (i % 6) {
      case 0: r = v; g = t; b = p; break;
      case 1: r = q; g = v; b = p; break;
      case 2: r = p; g = v; b = t; break;
      case 3: r = p; g = q; b = v; break;
      case 4: r = t; g = p; b = v; break;
      default: r = v; g = p; b = q; break;
    }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), 255];
  }

  // ------------------------------------------------------------ 方块状态字符串

  function stateKey(name, props) {
    if (!props) return name;
    var keys = Object.keys(props);
    if (!keys.length) return name;
    keys.sort();
    var parts = [];
    for (var i = 0; i < keys.length; i += 1) parts.push(keys[i] + '=' + props[keys[i]]);
    return name + '[' + parts.join(',') + ']';
  }

  /** 把 NBT 里 Properties 复合标签转成普通对象（值是字符串） */
  function propsOf(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var out = {};
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length; i += 1) out[keys[i]] = String(raw[keys[i]]);
    return Object.keys(out).length ? out : null;
  }

  // ------------------------------------------------------------ 模型与调色板

  function createModel() {
    return {
      format: '',
      name: '',
      sizeX: 0,
      sizeY: 0,
      sizeZ: 0,
      origin: { x: 0, y: 0, z: 0 },
      palette: [],
      paletteMap: new Map(),
      regions: [],
      blocks: 0,
      entities: 0,
      warnings: []
    };
  }

  /**
   * 取（或新建）一个方块状态在全局调色板里的下标
   * @param {object} model 模型
   * @param {string} name 方块 ID
   * @param {object|null} props 属性表
   */
  function paletteIndexOf(model, name, props) {
    var cleanName = String(name || 'minecraft:air');
    var key = stateKey(cleanName, props);
    var found = model.paletteMap.get(key);
    if (found !== undefined) return found;
    var shortName = cleanName.indexOf(':') >= 0 ? cleanName.slice(cleanName.indexOf(':') + 1) : cleanName;
    var color = colorForName(shortName);
    var entry = {
      name: shortName,
      id: cleanName,
      props: props || null,
      key: key,
      color: color,
      air: !!AIR_NAMES[shortName],
      translucent: color[3] < 250,
      count: 0
    };
    var index = model.palette.length;
    model.palette.push(entry);
    model.paletteMap.set(key, index);
    return index;
  }

  /** 区域数据按调色板大小选 Uint16 / Uint32 */
  function allocRegionData(cells, paletteSize) {
    return paletteSize <= 65535 ? new Uint16Array(cells) : new Uint32Array(cells);
  }

  // ------------------------------------------------------------ .litematic

  /** 取三元坐标：Litematica 用 {x,y,z}，个别导出工具写成 [x,y,z] */
  function vec3(tag) {
    if (!tag) return [0, 0, 0];
    if (Array.isArray(tag)) return [Number(tag[0]) || 0, Number(tag[1]) || 0, Number(tag[2]) || 0];
    return [Number(tag.x) || 0, Number(tag.y) || 0, Number(tag.z) || 0];
  }

  function readLitematic(root, model) {
    var regionsTag = root.Regions;
    if (!regionsTag || typeof regionsTag !== 'object') {
      throw makeError('bad_litematic', '这个 .litematic 里没有找到区域（Regions）');
    }
    var names = Object.keys(regionsTag);
    if (!names.length) throw makeError('bad_litematic', '这个 .litematic 里没有任何区域');

    var totalCells = 0;
    var pending = [];

    for (var r = 0; r < names.length; r += 1) {
      var region = regionsTag[names[r]];
      if (!region || typeof region !== 'object') continue;
      var pos = vec3(region.Position);
      var size = vec3(region.Size);
      var px = pos[0];
      var py = pos[1];
      var pz = pos[2];
      var sxRaw = size[0];
      var syRaw = size[1];
      var szRaw = size[2];
      var ox = Math.min(px, px + sxRaw);
      var oy = Math.min(py, py + syRaw);
      var oz = Math.min(pz, pz + szRaw);
      var sx = Math.abs(sxRaw);
      var sy = Math.abs(syRaw);
      var sz = Math.abs(szRaw);
      if (sx <= 0 || sy <= 0 || sz <= 0) continue;
      totalCells += sx * sy * sz;
      if (totalCells > model.maxCells) {
        throw makeError('too_large', '这份投影太大了（' + totalCells.toLocaleString() + ' 格），网页端暂时画不动');
      }

      var paletteTag = region.BlockStatePalette || [];
      var localToGlobal = new Int32Array(paletteTag.length);
      for (var p = 0; p < paletteTag.length; p += 1) {
        var entry = paletteTag[p] || {};
        localToGlobal[p] = paletteIndexOf(model, entry.Name || 'minecraft:air', propsOf(entry.Properties));
      }

      pending.push({
        ox: ox,
        oy: oy,
        oz: oz,
        sx: sx,
        sy: sy,
        sz: sz,
        paletteSize: Math.max(2, paletteTag.length),
        localToGlobal: localToGlobal,
        blockStates: region.BlockStates
      });
    }

    if (!pending.length) throw makeError('bad_litematic', '这个 .litematic 里没有任何方块数据');

    for (var k = 0; k < pending.length; k += 1) {
      var item = pending[k];
      var cells = item.sx * item.sy * item.sz;
      var data = allocRegionData(cells, model.palette.length);
      var states = item.blockStates;
      var localSize = item.localToGlobal.length;
      var mapping = item.localToGlobal;

      if (states instanceof LongArray) {
        // LongArray：位打包（Litematica 1.13+）
        var bits = Math.max(2, Math.ceil(Math.log(Math.max(2, localSize)) / Math.LN2));
        var mask = bits >= 32 ? 0xffffffff : (1 << bits) - 1;
        var expected = Math.ceil((cells * bits) / 64);
        if (states.length < expected - 1) {
          // 少数导出工具少写一格，按缺失处补空气，不整份失败
          model.warnings.push('有区域的方块数据不完整，缺的部分按空气处理');
        }
        for (var i = 0; i < cells; i += 1) {
          var value = packedValue(states, i, bits, mask);
          data[i] = value < mapping.length ? mapping[value] : 0;
        }
      } else if (states && typeof states.length === 'number') {
        // IntArray（早期版本的 .litematic）
        for (var j = 0; j < cells; j += 1) {
          var raw = j < states.length ? states[j] : 0;
          data[j] = raw >= 0 && raw < mapping.length ? mapping[raw] : 0;
        }
      } else {
        throw makeError('bad_litematic', '这个 .litematic 的方块数据（BlockStates）读不出来');
      }

      model.regions.push({
        ox: item.ox,
        oy: item.oy,
        oz: item.oz,
        sx: item.sx,
        sy: item.sy,
        sz: item.sz,
        data: data
      });
    }

    // 实体只计数（网页端不画生物）
    var entityTotal = 0;
    for (var n = 0; n < names.length; n += 1) {
      var list = regionsTag[names[n]] && regionsTag[names[n]].Entities;
      if (Array.isArray(list)) entityTotal += list.length;
    }
    model.entities = entityTotal;
    model.format = 'litematic';
  }

  // ------------------------------------------------------------ Sponge .schem

  function readVarint(bytes, cursor) {
    var value = 0;
    var shift = 0;
    for (;;) {
      if (cursor.pos >= bytes.length) throw makeError('bad_schem', '投影数据提前结束了');
      var byte = bytes[cursor.pos];
      cursor.pos += 1;
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
      if (shift > 35) throw makeError('bad_schem', '投影数据格式不对（varint 过长）');
    }
    return value >>> 0;
  }

  function readSchem(root, model) {
    var blocks = root.Blocks && typeof root.Blocks === 'object' ? root.Blocks : null;
    var palette = (blocks && blocks.Palette) || root.Palette;
    var data = (blocks && blocks.Data) || root.BlockData;
    var width = Number(root.Width) || 0;
    var height = Number(root.Height) || 0;
    var length = Number(root.Length) || 0;

    if (!palette || typeof palette !== 'object') throw makeError('bad_schem', '这个 .schem 里没有调色板（Palette）');
    if (!data || typeof data.length !== 'number') throw makeError('bad_schem', '这个 .schem 里没有方块数据（BlockData）');
    if (width <= 0 || height <= 0 || length <= 0) throw makeError('bad_schem', '这个 .schem 的尺寸不对');

    var cells = width * height * length;
    if (cells > model.maxCells) throw makeError('too_large', '这份投影太大了（' + cells.toLocaleString() + ' 格），网页端暂时画不动');

    // Palette：方块状态字符串 → 下标（Sponge v1/v2）；v3 的 Blocks.Palette 一样
    var names = Object.keys(palette);
    var mapping = new Int32Array(names.length + 1);
    var maxIndex = 0;
    for (var i = 0; i < names.length; i += 1) {
      var index = Number(palette[names[i]]) || 0;
      if (index + 1 > mapping.length) {
        var grown = new Int32Array(index + 1);
        grown.set(mapping);
        mapping = grown;
      }
      var parsed = parseStateString(names[i]);
      mapping[index] = paletteIndexOf(model, parsed.name, parsed.props);
      if (index > maxIndex) maxIndex = index;
    }

    var region = {
      ox: 0,
      oy: 0,
      oz: 0,
      sx: width,
      sy: height,
      sz: length,
      data: allocRegionData(cells, model.palette.length)
    };
    var cursor = { pos: 0 };
    for (var c = 0; c < cells; c += 1) {
      var value = readVarint(data, cursor);
      region.data[c] = value < mapping.length ? mapping[value] : 0;
    }
    model.regions.push(region);
    model.format = 'schem';
  }

  /** "minecraft:oak_stairs[facing=north,half=bottom]" → { name, props } */
  function parseStateString(text) {
    var raw = String(text || 'minecraft:air');
    var open = raw.indexOf('[');
    if (open < 0) return { name: raw.trim(), props: null };
    var name = raw.slice(0, open).trim();
    var close = raw.lastIndexOf(']');
    var body = raw.slice(open + 1, close > open ? close : raw.length);
    var props = null;
    var pairs = body.split(',');
    for (var i = 0; i < pairs.length; i += 1) {
      var eq = pairs[i].indexOf('=');
      if (eq <= 0) continue;
      if (!props) props = {};
      props[pairs[i].slice(0, eq).trim()] = pairs[i].slice(eq + 1).trim();
    }
    return { name: name, props: props };
  }

  // ------------------------------------------------------------ 旧版 .schematic（MCEdit）

  // 1.13 之前的方块用数字 ID 存。这里是一份 1.12 的对照表（下标就是 ID），
  // 只收常见的建筑方块；表里没有的 ID 按空气跳过，不会画成一整块。
  var LEGACY_IDS = [
    'air', 'stone', 'grass_block', 'dirt', 'cobblestone', 'oak_planks', 'oak_sapling', 'bedrock',
    'water', 'water', 'lava', 'lava', 'sand', 'gravel', 'gold_ore', 'iron_ore',
    'coal_ore', 'oak_log', 'oak_leaves', 'sponge', 'glass', 'lapis_ore', 'lapis_block', 'dispenser',
    'sandstone', 'note_block', 'red_bed', 'powered_rail', 'detector_rail', 'sticky_piston', 'cobweb', 'short_grass',
    'dead_bush', 'piston', 'piston_head', 'white_wool', 'piston_head', 'dandelion', 'poppy', 'brown_mushroom',
    'red_mushroom', 'gold_block', 'iron_block', 'stone_slab', 'stone_slab', 'bricks', 'tnt', 'bookshelf',
    'mossy_cobblestone', 'obsidian', 'torch', 'fire', 'spawner', 'oak_stairs', 'chest', 'redstone_wire',
    'diamond_ore', 'diamond_block', 'crafting_table', 'wheat', 'farmland', 'furnace', 'furnace', 'oak_sign',
    'oak_door', 'ladder', 'rail', 'cobblestone_stairs', 'oak_sign', 'lever', 'stone_pressure_plate', 'iron_door',
    'oak_pressure_plate', 'redstone_ore', 'redstone_ore', 'redstone_torch', 'redstone_torch', 'stone_button', 'snow', 'ice',
    'snow_block', 'cactus', 'clay', 'sugar_cane', 'jukebox', 'oak_fence', 'carved_pumpkin', 'netherrack',
    'soul_sand', 'glowstone', 'nether_portal', 'jack_o_lantern', 'cake', 'repeater', 'repeater', 'white_stained_glass',
    'oak_trapdoor', 'infested_stone', 'stone_bricks', 'brown_mushroom_block', 'red_mushroom_block', 'vine', 'oak_fence_gate', 'brick_stairs',
    'stone_brick_stairs', 'mycelium', 'lily_pad', 'nether_bricks', 'nether_brick_fence', 'nether_brick_stairs', 'nether_wart', 'enchanting_table',
    'brewing_stand', 'cauldron', 'end_portal', 'end_portal_frame', 'end_stone', 'dragon_egg', 'redstone_lamp', 'redstone_lamp',
    'oak_slab', 'oak_slab', 'cocoa', 'sandstone_stairs', 'emerald_ore', 'ender_chest', 'tripwire_hook', 'tripwire',
    'emerald_block', 'spruce_stairs', 'birch_stairs', 'jungle_stairs', 'command_block', 'beacon', 'cobblestone_wall', 'flower_pot',
    'carrots', 'potatoes', 'oak_button', 'skeleton_skull', 'anvil', 'trapped_chest', 'light_weighted_pressure_plate', 'heavy_weighted_pressure_plate',
    'comparator', 'comparator', 'daylight_detector', 'redstone_block', 'nether_quartz_ore', 'hopper', 'quartz_block', 'quartz_stairs',
    'activator_rail', 'dropper', 'white_terracotta', 'white_stained_glass_pane', 'acacia_leaves', 'acacia_log', 'acacia_stairs', 'dark_oak_stairs',
    'slime_block', 'barrier', 'iron_trapdoor', 'prismarine', 'sea_lantern', 'hay_block', 'white_carpet', 'terracotta',
    'coal_block', 'packed_ice', 'sunflower', 'white_banner', 'white_banner', 'daylight_detector', 'red_sandstone', 'red_sandstone_stairs',
    'red_sandstone_slab', 'red_sandstone_slab', 'spruce_fence_gate', 'birch_fence_gate', 'jungle_fence_gate', 'dark_oak_fence_gate', 'acacia_fence_gate', 'spruce_fence',
    'birch_fence', 'jungle_fence', 'dark_oak_fence', 'acacia_fence', 'spruce_door', 'birch_door', 'jungle_door', 'acacia_door',
    'dark_oak_door', 'end_rod', 'chorus_plant', 'chorus_flower', 'purpur_block', 'purpur_pillar', 'purpur_stairs', 'purpur_slab',
    'purpur_slab', 'end_stone_bricks', 'beetroots', 'dirt_path', 'end_gateway', 'repeating_command_block', 'chain_command_block', 'frosted_ice',
    'magma_block', 'nether_wart_block', 'red_nether_bricks', 'bone_block', 'structure_void', 'observer', 'white_shulker_box', 'orange_shulker_box',
    'magenta_shulker_box', 'light_blue_shulker_box', 'yellow_shulker_box', 'lime_shulker_box', 'pink_shulker_box', 'gray_shulker_box', 'light_gray_shulker_box', 'cyan_shulker_box',
    'purple_shulker_box', 'blue_shulker_box', 'brown_shulker_box', 'green_shulker_box', 'red_shulker_box', 'black_shulker_box', 'white_glazed_terracotta', 'orange_glazed_terracotta',
    'magenta_glazed_terracotta', 'light_blue_glazed_terracotta', 'yellow_glazed_terracotta', 'lime_glazed_terracotta', 'pink_glazed_terracotta', 'gray_glazed_terracotta', 'light_gray_glazed_terracotta', 'cyan_glazed_terracotta',
    'purple_glazed_terracotta', 'blue_glazed_terracotta', 'brown_glazed_terracotta', 'green_glazed_terracotta', 'red_glazed_terracotta', 'black_glazed_terracotta', 'white_concrete', 'orange_concrete',
    'magenta_concrete', 'light_blue_concrete', 'yellow_concrete', 'lime_concrete', 'pink_concrete', 'gray_concrete', 'light_gray_concrete', 'cyan_concrete',
    'purple_concrete', 'blue_concrete', 'brown_concrete', 'green_concrete', 'red_concrete', 'black_concrete', 'white_concrete_powder', 'orange_concrete_powder',
    'magenta_concrete_powder', 'light_blue_concrete_powder', 'yellow_concrete_powder', 'lime_concrete_powder', 'pink_concrete_powder', 'gray_concrete_powder', 'light_gray_concrete_powder', 'cyan_concrete_powder',
    'purple_concrete_powder', 'blue_concrete_powder', 'brown_concrete_powder', 'green_concrete_powder', 'red_concrete_powder', 'black_concrete_powder', 'structure_block'
  ];

  var LEGACY_COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];

  // 同一个 ID 靠 meta 区分的方块（只收建筑里常见的几类）
  var LEGACY_META = {
    1: ['stone', 'granite', 'polished_granite', 'diorite', 'polished_diorite', 'andesite', 'polished_andesite'],
    3: ['dirt', 'coarse_dirt', 'podzol'],
    5: ['oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks'],
    12: ['sand', 'red_sand'],
    17: ['oak_log', 'spruce_log', 'birch_log', 'jungle_log'],
    18: ['oak_leaves', 'spruce_leaves', 'birch_leaves', 'jungle_leaves'],
    24: ['sandstone', 'chiseled_sandstone', 'cut_sandstone'],
    43: ['stone_slab', 'sandstone_slab', 'oak_slab', 'cobblestone_slab', 'brick_slab', 'stone_brick_slab', 'nether_brick_slab', 'quartz_slab'],
    44: ['stone_slab', 'sandstone_slab', 'oak_slab', 'cobblestone_slab', 'brick_slab', 'stone_brick_slab', 'nether_brick_slab', 'quartz_slab'],
    97: ['stone', 'cobblestone', 'stone_bricks'],
    98: ['stone_bricks', 'mossy_stone_bricks', 'cracked_stone_bricks', 'chiseled_stone_bricks'],
    150: ['quartz_block', 'chiseled_quartz_block', 'quartz_pillar'],
    163: ['prismarine', 'prismarine_bricks', 'dark_prismarine'],
    176: ['red_sandstone_slab', 'purpur_slab'],
    177: ['red_sandstone_slab', 'purpur_slab'],
    179: ['red_sandstone', 'chiseled_red_sandstone', 'cut_red_sandstone']
  };

  // 靠 meta 选 16 种颜色的方块：ID → 名字后缀
  var LEGACY_COLORED = {
    35: 'wool',
    95: 'stained_glass',
    154: 'terracotta',
    159: 'stained_glass_pane',
    171: 'carpet',
    251: 'concrete',
    252: 'concrete_powder'
  };

  /** 旧版数字 ID + meta → 方块名（认不出来返回空串） */
  function legacyBlockName(id, meta) {
    if (LEGACY_COLORED[id]) return LEGACY_COLORS[meta & 15] + '_' + LEGACY_COLORED[id];
    var variants = LEGACY_META[id];
    if (variants) return variants[meta % variants.length] || variants[0];
    return LEGACY_IDS[id] || '';
  }

  function readSchematic(root, model) {
    var blocks = root.Blocks;
    var metaData = root.Data;
    var addBlocks = root.AddBlocks;
    var sx = Number(root.Width) || 0;
    var sy = Number(root.Height) || 0;
    var sz = Number(root.Length) || 0;
    if (sx <= 0 || sy <= 0 || sz <= 0) throw makeError('bad_schematic', '这个 .schematic 的尺寸不对');
    var cells = sx * sy * sz;
    if (cells > model.maxCells) throw makeError('too_large', '这份投影太大了（' + cells.toLocaleString() + ' 格），网页端暂时画不动');

    // 先扫一遍收集用到的方块，把调色板建好，再一次性填数据
    var keyToIndex = new Map();
    var valueOf = function (index) {
      var id = blocks[index] & 0xff;
      if (addBlocks && index >> 1 < addBlocks.length) {
        var nibble = addBlocks[index >> 1];
        id |= ((index & 1 ? nibble >> 4 : nibble & 0x0f) & 0x0f) << 8;
      }
      var meta = metaData && index < metaData.length ? metaData[index] & 0xff : 0;
      return (id << 8) | meta;
    };

    var cursor = { pos: 0 };
    void cursor;
    var airIndex = -1;
    for (var i = 0; i < cells; i += 1) {
      var key = valueOf(i);
      if (keyToIndex.has(key)) continue;
      var name = legacyBlockName(key >> 8, key & 0xff);
      if (name) {
        keyToIndex.set(key, paletteIndexOf(model, 'minecraft:' + name, null));
      } else {
        // 表里没有的 ID 当空气，别把不认识的东西画成石头
        if (airIndex < 0) airIndex = paletteIndexOf(model, 'minecraft:air', null);
        keyToIndex.set(key, airIndex);
      }
    }

    var region = {
      ox: 0,
      oy: 0,
      oz: 0,
      sx: sx,
      sy: sy,
      sz: sz,
      data: allocRegionData(cells, model.palette.length)
    };
    for (var c = 0; c < cells; c += 1) {
      var mapped = keyToIndex.get(valueOf(c));
      region.data[c] = mapped >= 0 ? mapped : 0;
    }
    model.regions.push(region);
    model.format = 'schematic';
  }

  // ------------------------------------------------------------ 原版结构 .nbt

  function readStructure(root, model) {
    var size = root.size;
    if (!Array.isArray(size) || size.length < 3) throw makeError('bad_nbt', '结构文件里没有尺寸信息');
    var sx = Number(size[0]) || 0;
    var sy = Number(size[1]) || 0;
    var sz = Number(size[2]) || 0;
    var cells = sx * sy * sz;
    if (sx <= 0 || sy <= 0 || sz <= 0) throw makeError('bad_nbt', '结构文件的尺寸不对');
    if (cells > model.maxCells) throw makeError('too_large', '这份结构太大了（' + cells.toLocaleString() + ' 格），网页端暂时画不动');

    var paletteTag = root.palette;
    if (!Array.isArray(paletteTag) || !paletteTag.length) {
      // 少数结构（沉船之类）写的是 palettes：多个备选调色板，取第一份就够看了
      if (Array.isArray(root.palettes) && Array.isArray(root.palettes[0])) paletteTag = root.palettes[0];
    }
    if (!Array.isArray(paletteTag) || !paletteTag.length) throw makeError('bad_nbt', '结构文件里没有方块列表');
    var mapping = new Int32Array(paletteTag.length);
    for (var p = 0; p < paletteTag.length; p += 1) {
      var entry = paletteTag[p] || {};
      // 原版结构方块写 Name / Properties，方块盒子自己导出的结构写 id / properties，两种都认
      var blockName = entry.Name || entry.name || entry.id || 'minecraft:air';
      var blockProps = propsOf(entry.Properties || entry.properties);
      mapping[p] = paletteIndexOf(model, blockName, blockProps);
    }

    var region = {
      ox: 0,
      oy: 0,
      oz: 0,
      sx: sx,
      sy: sy,
      sz: sz,
      data: allocRegionData(cells, model.palette.length)
    };
    var blocks = Array.isArray(root.blocks) ? root.blocks : [];
    for (var b = 0; b < blocks.length; b += 1) {
      var block = blocks[b] || {};
      var pos = block.pos;
      if (!Array.isArray(pos) || pos.length < 3) continue;
      var x = Number(pos[0]) || 0;
      var y = Number(pos[1]) || 0;
      var z = Number(pos[2]) || 0;
      if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) continue;
      var stateIndex = Number(block.state) || 0;
      region.data[(y * sz + z) * sx + x] = stateIndex < mapping.length ? mapping[stateIndex] : 0;
    }
    model.regions.push(region);
    model.format = 'nbt';
  }

  // ------------------------------------------------------------ 汇总

  /** 计算包围盒、方块数、每类方块数量 */
  function finalize(model) {
    var minX = Infinity;
    var minY = Infinity;
    var minZ = Infinity;
    var maxX = -Infinity;
    var maxY = -Infinity;
    var maxZ = -Infinity;
    for (var r = 0; r < model.regions.length; r += 1) {
      var region = model.regions[r];
      if (region.ox < minX) minX = region.ox;
      if (region.oy < minY) minY = region.oy;
      if (region.oz < minZ) minZ = region.oz;
      if (region.ox + region.sx - 1 > maxX) maxX = region.ox + region.sx - 1;
      if (region.oy + region.sy - 1 > maxY) maxY = region.oy + region.sy - 1;
      if (region.oz + region.sz - 1 > maxZ) maxZ = region.oz + region.sz - 1;
    }
    if (!model.regions.length || !isFinite(minX)) throw makeError('empty', '这份投影里没有方块');

    model.origin = { x: minX, y: minY, z: minZ };
    model.sizeX = maxX - minX + 1;
    model.sizeY = maxY - minY + 1;
    model.sizeZ = maxZ - minZ + 1;

    // 平移到 0 起（渲染坐标从 0 开始）
    for (var i = 0; i < model.regions.length; i += 1) {
      model.regions[i].ox -= minX;
      model.regions[i].oy -= minY;
      model.regions[i].oz -= minZ;
    }

    var blocks = 0;
    for (var p = 0; p < model.palette.length; p += 1) model.palette[p].count = 0;
    for (var rr = 0; rr < model.regions.length; rr += 1) {
      var data = model.regions[rr].data;
      for (var c = 0; c < data.length; c += 1) {
        var index = data[c];
        var entry = model.palette[index];
        if (!entry || entry.air) continue;
        entry.count += 1;
        blocks += 1;
      }
    }
    model.blocks = blocks;
    model.paletteKinds = model.palette.filter(function (item) { return item.count > 0; }).length;
    if (blocks === 0) throw makeError('empty', '这份投影里没有方块');
    return model;
  }

  // ------------------------------------------------------------ 网格生成

  // 六个方向：法线、四角偏移、明暗（和游戏里的朝向明暗一致）、面内两个轴（算环境光遮蔽用）
  var FACES = [
    { n: [0, 1, 0], shade: 1.0, axisU: 0, axisV: 2, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { n: [0, -1, 0], shade: 0.5, axisU: 0, axisV: 2, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { n: [0, 0, 1], shade: 0.8, axisU: 0, axisV: 1, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { n: [0, 0, -1], shade: 0.8, axisU: 0, axisV: 1, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
    { n: [1, 0, 0], shade: 0.62, axisU: 2, axisV: 1, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
    { n: [-1, 0, 0], shade: 0.62, axisU: 2, axisV: 1, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] }
  ];

  // 环境光遮蔽：四个角各自按周围三格的遮挡程度压暗，方块之间的交界才有立体感
  var AO_SHADE = [0.58, 0.74, 0.88, 1.0];

  /** 多区域时：查 (x,y,z) 处的调色板下标，没方块返回 -1 */
  function indexAt(model, x, y, z) {
    var regions = model.regions;
    for (var i = 0; i < regions.length; i += 1) {
      var region = regions[i];
      var lx = x - region.ox;
      var ly = y - region.oy;
      var lz = z - region.oz;
      if (lx < 0 || ly < 0 || lz < 0 || lx >= region.sx || ly >= region.sy || lz >= region.sz) continue;
      return region.data[(ly * region.sz + lz) * region.sx + lx];
    }
    return -1;
  }

  /** 这个面要不要画：邻居是空气、或者邻居是另一种半透明方块时才画 */
  function faceVisible(self, neighbour) {
    if (neighbour < 0) return true;
    var other = this.palette[neighbour];
    if (!other) return true;
    if (other.air) return true;
    if (other.translucent) return neighbour !== self;
    return false;
  }

  /**
   * 生成可直接上传 GPU 的几何数据（只保留看得见的面）
   *
   * 分成两组：不透明的先画、半透明的后画（水面、玻璃要透过去看到后面），
   * 半透明组不写深度，避免同一片水互相遮挡出接缝。
   * @returns {{opaque:object, translucent:object, faces:number, cells:number}}
   */
  function buildMesh(model, options) {
    var palette = model.palette;
    var visible = faceVisible.bind(model);
    var multiRegion = model.regions.length > 1;
    var faceLimit = (options && Number(options.maxFaces) > 0) ? Number(options.maxFaces) : MAX_FACES;
    var opaqueFaces = 0;
    var translucentFaces = 0;

    /** 某个格子是不是实心方块（算环境光遮蔽用） */
    function solidAt(region, lx, ly, lz) {
      if (lx >= 0 && ly >= 0 && lz >= 0 && lx < region.sx && ly < region.sy && lz < region.sz) {
        var index = region.data[(ly * region.sz + lz) * region.sx + lx];
        var entry = palette[index];
        return entry && !entry.air ? 1 : 0;
      }
      if (multiRegion) {
        var outside = indexAt(model, region.ox + lx, region.oy + ly, region.oz + lz);
        if (outside < 0) return 0;
        var other = palette[outside];
        return other && !other.air ? 1 : 0;
      }
      return 0;
    }

    function eachFace(callback) {
      for (var r = 0; r < model.regions.length; r += 1) {
        var region = model.regions[r];
        var sx = region.sx;
        var sy = region.sy;
        var sz = region.sz;
        var data = region.data;
        var ox = region.ox;
        var oy = region.oy;
        var oz = region.oz;
        for (var y = 0; y < sy; y += 1) {
          for (var z = 0; z < sz; z += 1) {
            var rowBase = (y * sz + z) * sx;
            for (var x = 0; x < sx; x += 1) {
              var self = data[rowBase + x];
              var entry = palette[self];
              if (!entry || entry.air) continue;
              for (var f = 0; f < 6; f += 1) {
                var face = FACES[f];
                var nx = x + face.n[0];
                var ny = y + face.n[1];
                var nz = z + face.n[2];
                var neighbour;
                if (nx >= 0 && ny >= 0 && nz >= 0 && nx < sx && ny < sy && nz < sz) {
                  neighbour = data[(ny * sz + nz) * sx + nx];
                } else if (multiRegion) {
                  neighbour = indexAt(model, ox + nx, oy + ny, oz + nz);
                } else {
                  neighbour = -1;
                }
                if (!visible(self, neighbour)) continue;
                callback(x + ox, y + oy, z + oz, face, entry, region);
              }
            }
          }
        }
      }
    }

    // 第一遍数面，第二遍填顶点，避免用 JS 数组反复扩容
    eachFace(function (x, y, z, face, entry) {
      if (entry.translucent) translucentFaces += 1;
      else opaqueFaces += 1;
    });
    var total = opaqueFaces + translucentFaces;
    if (total > faceLimit) {
      throw makeError('too_many_faces', '这份投影的可见面太多了（' + total.toLocaleString() + ' 个），网页端暂时画不动');
    }

    function allocGroup(count) {
      if (!count) return { positions: new Float32Array(0), colors: new Uint8Array(0), indices: new Uint32Array(0), faces: 0 };
      return {
        positions: new Float32Array(count * 12),
        colors: new Uint8Array(count * 16),
        indices: new Uint32Array(count * 6),
        faces: count,
        cursor: 0,
        colorCursor: 0,
        indexCursor: 0,
        vertexBase: 0
      };
    }

    var opaque = allocGroup(opaqueFaces);
    var translucent = allocGroup(translucentFaces);

    eachFace(function (x, y, z, face, entry, region) {
      var group = entry.translucent ? translucent : opaque;
      var color = entry.color;
      var baseShade = face.shade;
      // 半透明方块别被明暗压得太暗，否则水面会发黑
      if (entry.translucent) baseShade = 0.72 + baseShade * 0.28;

      // 面朝向的那一格：环境光遮蔽从这一格周围取
      var lx = x - region.ox;
      var ly = y - region.oy;
      var lz = z - region.oz;
      var fx = lx + face.n[0];
      var fy = ly + face.n[1];
      var fz = lz + face.n[2];

      for (var c = 0; c < 4; c += 1) {
        var corner = face.corners[c];
        var du = corner[face.axisU] ? 1 : -1;
        var dv = corner[face.axisV] ? 1 : -1;
        var ux = face.axisU === 0 ? du : 0;
        var uy = face.axisU === 1 ? du : 0;
        var uz = face.axisU === 2 ? du : 0;
        var vx = face.axisV === 0 ? dv : 0;
        var vy = face.axisV === 1 ? dv : 0;
        var vz = face.axisV === 2 ? dv : 0;
        var side1 = solidAt(region, fx + ux, fy + uy, fz + uz);
        var side2 = solidAt(region, fx + vx, fy + vy, fz + vz);
        var cornerSolid = side1 && side2 ? 1 : solidAt(region, fx + ux + vx, fy + uy + vy, fz + uz + vz);
        var ao = side1 && side2 ? 3 : side1 + side2 + cornerSolid;
        var shade = baseShade * AO_SHADE[ao];

        group.positions[group.cursor] = x + corner[0];
        group.positions[group.cursor + 1] = y + corner[1];
        group.positions[group.cursor + 2] = z + corner[2];
        group.cursor += 3;
        group.colors[group.colorCursor] = Math.min(255, Math.round(color[0] * shade));
        group.colors[group.colorCursor + 1] = Math.min(255, Math.round(color[1] * shade));
        group.colors[group.colorCursor + 2] = Math.min(255, Math.round(color[2] * shade));
        group.colors[group.colorCursor + 3] = color[3];
        group.colorCursor += 4;
      }
      group.indices[group.indexCursor] = group.vertexBase;
      group.indices[group.indexCursor + 1] = group.vertexBase + 1;
      group.indices[group.indexCursor + 2] = group.vertexBase + 2;
      group.indices[group.indexCursor + 3] = group.vertexBase;
      group.indices[group.indexCursor + 4] = group.vertexBase + 2;
      group.indices[group.indexCursor + 5] = group.vertexBase + 3;
      group.indexCursor += 6;
      group.vertexBase += 4;
    });

    return { opaque: opaque, translucent: translucent, faces: total };
  }

  // ------------------------------------------------------------ 剖切面补盖

  /**
   * 剖切时被切掉的那一层没有「顶面」（内部面在生成网格时就剔掉了），
   * 直接切开看进去是个空壳。这里只把切面上的方块补一张顶面盖住，
   * 面积只有 sizeX×sizeZ 这么大，拖层数条时重建也几乎不花时间。
   *
   * @param {object} model 模型
   * @param {number} axis 0 = X（左右）、1 = Y（水平）、2 = Z（前后）
   * @param {number} layer 第几层（0 起）
   * @returns {{positions: Float32Array, colors: Uint8Array, indices: Uint32Array, faces: number}}
   */
  function buildCapMesh(model, axis, layer) {
    var palette = model.palette;
    var corners;
    var shade;
    if (axis === 1) {
      shade = 1.0;
      corners = [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]];
    } else if (axis === 0) {
      shade = 0.62;
      corners = [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]];
    } else {
      shade = 0.8;
      corners = [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
    }

    var cells = [];
    var a;
    var b;
    var sizeA = axis === 0 ? model.sizeY : model.sizeX;
    var sizeB = axis === 0 ? model.sizeZ : axis === 1 ? model.sizeZ : model.sizeY;

    for (b = 0; b < sizeB; b += 1) {
      for (a = 0; a < sizeA; a += 1) {
        var x;
        var y;
        var z;
        if (axis === 1) {
          x = a;
          y = layer;
          z = b;
        } else if (axis === 0) {
          x = layer;
          y = a;
          z = b;
        } else {
          x = a;
          y = b;
          z = layer;
        }
        if (x < 0 || y < 0 || z < 0 || x >= model.sizeX || y >= model.sizeY || z >= model.sizeZ) continue;
        var index = indexAt(model, x, y, z);
        if (index < 0) continue;
        var entry = palette[index];
        if (!entry || entry.air || entry.translucent) continue;
        // 上面那一格是空气的话，这张顶面本来就在网格里（看得见），补盖会重影
        var above = indexAt(model, x + (axis === 0 ? 1 : 0), y + (axis === 1 ? 1 : 0), z + (axis === 2 ? 1 : 0));
        if (above < 0) continue;
        var aboveEntry = palette[above];
        if (!aboveEntry || aboveEntry.air || aboveEntry.translucent) continue;
        cells.push(x, y, z, index);
      }
    }

    var faces = cells.length / 4;
    var positions = new Float32Array(faces * 12);
    var colors = new Uint8Array(faces * 16);
    var indices = new Uint32Array(faces * 6);
    var cursor = 0;
    var colorCursor = 0;
    var indexCursor = 0;
    var vertexBase = 0;

    for (var i = 0; i < cells.length; i += 4) {
      var bx = cells[i];
      var by = cells[i + 1];
      var bz = cells[i + 2];
      var color = palette[cells[i + 3]].color;
      for (var c = 0; c < 4; c += 1) {
        var corner = corners[c];
        positions[cursor] = bx + corner[0];
        positions[cursor + 1] = by + corner[1];
        positions[cursor + 2] = bz + corner[2];
        cursor += 3;
        colors[colorCursor] = Math.min(255, Math.round(color[0] * shade));
        colors[colorCursor + 1] = Math.min(255, Math.round(color[1] * shade));
        colors[colorCursor + 2] = Math.min(255, Math.round(color[2] * shade));
        colors[colorCursor + 3] = color[3];
        colorCursor += 4;
      }
      indices[indexCursor] = vertexBase;
      indices[indexCursor + 1] = vertexBase + 1;
      indices[indexCursor + 2] = vertexBase + 2;
      indices[indexCursor + 3] = vertexBase;
      indices[indexCursor + 4] = vertexBase + 2;
      indices[indexCursor + 5] = vertexBase + 3;
      indexCursor += 6;
      vertexBase += 4;
    }

    return { positions: positions, colors: colors, indices: indices, faces: faces };
  }

  // ------------------------------------------------------------ 解压

  async function inflate(bytes) {
    if (!(bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)) return bytes;
    if (typeof DecompressionStream !== 'function' || typeof Response !== 'function') {
      throw makeError('browser_old', '这个浏览器版本太旧，解不开压缩过的投影文件');
    }
    var stream = new Response(new Blob([bytes])).body.pipeThrough(new DecompressionStream('gzip'));
    var buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  }

  // ------------------------------------------------------------ 入口

  /**
   * 解析一份投影
   * @param {ArrayBuffer|Uint8Array} input 文件内容
   * @param {{name?:string}} [options]
   * @returns {Promise<object>} 模型
   */
  async function parse(input, options) {
    var opts = options || {};
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (!bytes.length) throw makeError('empty', '这个文件是空的');

    var limit = Number(opts.maxCells) > 0 ? Number(opts.maxCells) : MAX_CELLS;
    var raw;
    try {
      raw = await inflate(bytes);
    } catch (error) {
      throw makeError('bad_file', '文件解压失败，可能下载不完整或已经损坏');
    }
    var root;
    try {
      root = readNbt(raw);
    } catch (error) {
      if (error && error.code) throw error;
      throw makeError('bad_file', '这个文件不是有效的投影（NBT 读不出来）');
    }

    var model = createModel();
    model.maxCells = limit;
    model.name = opts.name || '';
    var metadata = root.Metadata && typeof root.Metadata === 'object' ? root.Metadata : null;
    if (metadata) {
      if (typeof metadata.Name === 'string' && metadata.Name) model.name = metadata.Name;
      if (typeof metadata.Author === 'string' && metadata.Author) model.author = metadata.Author;
      if (typeof metadata.Description === 'string' && metadata.Description) model.description = metadata.Description;
    }

    if (root.Regions) {
      readLitematic(root, model);
    } else if (root.Blocks && typeof root.Blocks === 'object' && root.Blocks.Data) {
      readSchem(root, model);
    } else if (root.Palette && root.BlockData) {
      readSchem(root, model);
    } else if (Array.isArray(root.size) && (Array.isArray(root.palette) || Array.isArray(root.palettes))) {
      readStructure(root, model);
    } else if (
      root.Blocks &&
      typeof root.Blocks.length === 'number' &&
      root.Data &&
      typeof root.Data.length === 'number'
    ) {
      // 旧版 MCEdit .schematic：数字 ID + meta
      readSchematic(root, model);
    } else {
      throw makeError('unsupported_format', '认不出这个投影的格式，可能不是 .litematic / .schem / .schematic / .nbt');
    }

    return finalize(model);
  }

  var api = {
    parse: parse,
    buildMesh: buildMesh,
    buildCapMesh: buildCapMesh,
    colorForName: colorForName,
    parseStateString: parseStateString,
    stateKey: stateKey,
    MAX_CELLS: MAX_CELLS,
    MAX_FACES: MAX_FACES
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.BBProjectionFormat = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
