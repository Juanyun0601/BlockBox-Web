// 网页端投影解析自测：拿仓库里的样例投影跑一遍，确认尺寸 / 方块数 / 面数都合理
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

// 这个脚本是给浏览器写的普通脚本（挂在 globalThis 上），Node 里按 ESM 导入一次即可
await import(pathToFileURL(path.resolve(import.meta.dirname, '../web/assets/projection-format.js')).href);
const format = globalThis.BBProjectionFormat;

const ROOT = path.resolve(import.meta.dirname, '../../..');
const FILES = [
  'C-BlockBox/.syntax_check/test_proj.litematic',
  'C-BlockBox/.syntax_check/perf_proj.litematic',
  'C-BlockBox/tests/build_preview_probe/probe_out/projection_preview_sample.litematic',
  'C-BlockBox/tests/probe_build_guide/probe_out/build_guide_sample.litematic',
  '_tmp/test_hut.litematic',
  '_tmp/test_tower.litematic',
  'C-BlockBox/build-win-release/probe_out/redstone_probe_sample.litematic',
  'C-BlockBox/build-win-release/probe_out/projection_preview_sample.litematic',
];

let failed = 0;

for (const rel of FILES) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) {
    console.log(`跳过（不存在） ${rel}`);
    continue;
  }
  const bytes = fs.readFileSync(file);
  const started = Date.now();
  try {
    const model = await format.parse(new Uint8Array(bytes), { name: path.basename(file) });
    const parseMs = Date.now() - started;
    const meshStart = Date.now();
    const mesh = format.buildMesh(model);
    const meshMs = Date.now() - meshStart;
    const kinds = model.palette.filter((p) => p.count > 0);
    const groups = [mesh.opaque, mesh.translucent];
    const vertices = groups.reduce((sum, g) => sum + g.positions.length / 3, 0);
    console.log(
      [
        `OK  ${rel}`,
        `    ${model.format} ${model.sizeX}x${model.sizeY}x${model.sizeZ} 方块=${model.blocks} 种类=${kinds.length} 实体=${model.entities}`,
        `    面=${mesh.faces}（不透明 ${mesh.opaque.faces} / 半透明 ${mesh.translucent.faces}）顶点=${vertices} 解析=${parseMs}ms 网格=${meshMs}ms`,
        `    前几种: ${kinds.slice(0, 6).map((p) => `${p.name}×${p.count}`).join(', ')}`,
        model.warnings.length ? `    警告: ${model.warnings.join(' / ')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    if (model.blocks <= 0) {
      console.log('    ✗ 方块数为 0');
      failed += 1;
    }
    if (mesh.faces <= 0) {
      console.log('    ✗ 面数为 0');
      failed += 1;
    }
    for (const group of groups) {
      if (group.positions.length !== group.faces * 12) {
        console.log('    ✗ 顶点数据长度不对');
        failed += 1;
      }
      if (group.indices.length !== group.faces * 6) {
        console.log('    ✗ 索引数量不对');
        failed += 1;
      }
    }
    // 顶点必须落在包围盒内
    let bad = 0;
    for (const group of groups) {
      for (let i = 0; i < group.positions.length; i += 3) {
        const x = group.positions[i];
        const y = group.positions[i + 1];
        const z = group.positions[i + 2];
        if (x < -0.001 || y < -0.001 || z < -0.001 || x > model.sizeX + 0.001 || y > model.sizeY + 0.001 || z > model.sizeZ + 0.001) bad += 1;
      }
    }
    if (bad) {
      console.log(`    ✗ 有 ${bad} 个顶点超出包围盒`);
      failed += 1;
    }
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${rel}\n    ${error.code || ''} ${error.message}`);
  }
}

console.log(failed ? `\n✗ ${failed} 项失败` : '\n✓ 样例投影全部通过');

// ---------------------------------------------------------------- 位打包往返

// .litematic 的 BlockStates 是「按位打包的长整型数组」，一个方块可能跨两个 long，
// 这里用一份独立的 BigInt 实现写文件，再让解析器读回来逐格比对，防止位偏移算错。
const TAG = { short: 2, int: 3, byteArray: 7, string: 8, list: 9, compound: 10, longArray: 12 };

function tagHead(type, name) {
  const nameBuf = Buffer.from(name, 'utf8');
  const head = Buffer.alloc(3 + nameBuf.length);
  head.writeUInt8(type, 0);
  head.writeUInt16BE(nameBuf.length, 1);
  nameBuf.copy(head, 3);
  return head;
}
const intPayload = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(value, 0);
  return buffer;
};
const stringPayload = (value) => {
  const buffer = Buffer.from(value, 'utf8');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(buffer.length, 0);
  return Buffer.concat([length, buffer]);
};
const compoundBody = (entries) =>
  Buffer.concat([...entries.flatMap(([type, name, payload]) => [tagHead(type, name), payload]), Buffer.from([0])]);
const compoundPayload = (entries) => compoundBody(entries);
const listPayload = (elementType, payloads) => {
  const length = Buffer.alloc(4);
  length.writeInt32BE(payloads.length, 0);
  return Buffer.concat([Buffer.from([elementType]), length, ...payloads]);
};

function buildLitematic(sizeX, sizeY, sizeZ, palette, valueAt) {
  const cells = sizeX * sizeY * sizeZ;
  const bits = Math.max(2, Math.ceil(Math.log(Math.max(2, palette.length)) / Math.LN2));
  const longCount = Math.ceil((cells * bits) / 64);
  const longs = new Array(longCount).fill(0n);
  const MASK = (1n << 64n) - 1n;
  const expected = new Int32Array(cells);

  for (let index = 0; index < cells; index += 1) {
    const value = valueAt(index) % palette.length;
    expected[index] = value;
    const start = index * bits;
    const longIndex = Math.floor(start / 64);
    const offset = start % 64;
    longs[longIndex] = (longs[longIndex] | (BigInt(value) << BigInt(offset))) & MASK;
    if (offset + bits > 64) {
      longs[longIndex + 1] = (longs[longIndex + 1] | (BigInt(value) >> BigInt(64 - offset))) & MASK;
    }
  }

  const longBuffer = Buffer.alloc(longCount * 8);
  longs.forEach((value, index) => longBuffer.writeBigUInt64BE(value, index * 8));
  const longLength = Buffer.alloc(4);
  longLength.writeInt32BE(longCount, 0);

  const region = compoundPayload([
    [TAG.compound, 'Position', compoundPayload([[TAG.int, 'x', intPayload(0)], [TAG.int, 'y', intPayload(0)], [TAG.int, 'z', intPayload(0)]])],
    [TAG.compound, 'Size', compoundPayload([[TAG.int, 'x', intPayload(sizeX)], [TAG.int, 'y', intPayload(sizeY)], [TAG.int, 'z', intPayload(sizeZ)]])],
    [
      TAG.list,
      'BlockStatePalette',
      listPayload(
        TAG.compound,
        palette.map((name) => compoundPayload([[TAG.string, 'Name', stringPayload(name)]])),
      ),
    ],
    [TAG.longArray, 'BlockStates', Buffer.concat([longLength, longBuffer])],
    [TAG.list, 'TileEntities', listPayload(TAG.compound, [])],
  ]);

  const nbt = Buffer.concat([
    tagHead(TAG.compound, ''),
    compoundBody([
      [TAG.int, 'MinecraftDataVersion', intPayload(3955)],
      [TAG.int, 'Version', intPayload(6)],
      [TAG.compound, 'Regions', compoundPayload([[TAG.compound, 'main', region]])],
    ]),
  ]);
  return { bytes: new Uint8Array(zlib.gzipSync(nbt)), expected, bits };
}

async function checkRoundTrip(label, sizeX, sizeY, sizeZ, palette, valueAt) {
  const { bytes, expected, bits } = buildLitematic(sizeX, sizeY, sizeZ, palette, valueAt);
  const model = await format.parse(bytes, { name: label });
  const data = model.regions[0].data;
  let wrong = 0;
  let first = null;
  for (let index = 0; index < expected.length; index += 1) {
    const entry = model.palette[data[index]];
    const got = entry ? entry.name : '?';
    const want = palette[expected[index]].replace('minecraft:', '');
    if (got !== want) {
      wrong += 1;
      if (!first) first = { index, got, want };
    }
  }
  if (wrong) {
    failed += 1;
    console.log(
      `✗ ${label}（${sizeX}×${sizeY}×${sizeZ}，${bits} 位）${wrong} 格不一致，首个 #${first.index} 得到 ${first.got} 应为 ${first.want}`,
    );
  } else {
    console.log(`✓ ${label}（${sizeX}×${sizeY}×${sizeZ}，${bits} 位，${expected.length} 格）`);
  }
}

const paletteSmall = ['minecraft:air', 'minecraft:stone', 'minecraft:dirt', 'minecraft:grass_block', 'minecraft:oak_planks', 'minecraft:glass'];
const paletteWide = ['minecraft:air', ...Array.from({ length: 16 }, (_, i) => `minecraft:test_${i}`)];

await checkRoundTrip('位打包 · 小尺寸', 3, 2, 3, paletteSmall, (i) => i);
await checkRoundTrip('位打包 · 17 色（5 位）', 7, 5, 7, paletteWide, (i) => (i * 7 + Math.floor(i / 7) * 3) % 17);
await checkRoundTrip('位打包 · 40×12×40', 40, 12, 40, paletteSmall, (i) => (i * 5 + Math.floor(i / 13)) % 6);
await checkRoundTrip('位打包 · 跨 long 边界', 31, 1, 31, paletteWide, (i) => (i * 3 + Math.floor(i / 31) * 5) % 17);

// ---------------------------------------------------------------- 旧版 .schematic

const shortPayload = (value) => {
  const buffer = Buffer.alloc(2);
  buffer.writeInt16BE(value, 0);
  return buffer;
};
const byteArrayPayload = (bytes) => {
  const length = Buffer.alloc(4);
  length.writeInt32BE(bytes.length, 0);
  return Buffer.concat([length, Buffer.from(bytes)]);
};

/** 造一份 1.12 数字 ID 的 .schematic：石头地基 + 木板屋顶 + 一圈彩色羊毛墙 */
function buildLegacySchematic(sizeX, sizeY, sizeZ) {
  const cells = sizeX * sizeY * sizeZ;
  const blocks = new Uint8Array(cells);
  const metas = new Uint8Array(cells);
  const at = (x, y, z) => (y * sizeZ + z) * sizeX + x;
  for (let y = 0; y < sizeY; y += 1) {
    for (let z = 0; z < sizeZ; z += 1) {
      for (let x = 0; x < sizeX; x += 1) {
        const wall = x === 0 || x === sizeX - 1 || z === 0 || z === sizeZ - 1;
        let id = 0;
        let meta = 0;
        if (y === 0) id = 1; // stone
        else if (y === sizeY - 1) id = 5; // oak_planks
        else if (wall) {
          id = 35; // wool，meta 决定颜色
          meta = (x + z) % 16;
        }
        blocks[at(x, y, z)] = id;
        metas[at(x, y, z)] = meta;
      }
    }
  }
  const nbt = Buffer.concat([
    tagHead(TAG.compound, ''),
    compoundBody([
      [TAG.short, 'Width', shortPayload(sizeX)],
      [TAG.short, 'Height', shortPayload(sizeY)],
      [TAG.short, 'Length', shortPayload(sizeZ)],
      [TAG.byteArray, 'Blocks', byteArrayPayload(blocks)],
      [TAG.byteArray, 'Data', byteArrayPayload(metas)],
      [TAG.string, 'Materials', stringPayload('Alpha')],
    ]),
  ]);
  return new Uint8Array(zlib.gzipSync(nbt));
}

{
  const model = await format.parse(buildLegacySchematic(6, 4, 6), { name: 'legacy.schematic' });
  const mesh = format.buildMesh(model);
  const kinds = model.palette.filter((item) => item.count > 0);
  const woolKinds = kinds.filter((item) => item.name.endsWith('_wool')).length;
  const ok =
    model.format === 'schematic' &&
    model.blocks > 0 &&
    mesh.faces > 0 &&
    woolKinds >= 4 &&
    kinds.some((item) => item.name === 'stone') &&
    kinds.some((item) => item.name === 'oak_planks');
  if (ok) {
    console.log(`✓ 旧版 .schematic（6×4×6，${model.blocks} 方块，${woolKinds} 种羊毛，${mesh.faces} 面）`);
  } else {
    failed += 1;
    console.log(`✗ 旧版 .schematic 解析异常：${model.format} ${model.blocks} 方块 ${woolKinds} 种羊毛`);
  }
}

console.log(failed ? `\n✗ ${failed} 项失败` : '\n✓ 全部通过');
process.exit(failed ? 1 : 0);
