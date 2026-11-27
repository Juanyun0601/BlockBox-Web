/* ============================================================
   方块盒子 · 投影解析后台线程
   ------------------------------------------------------------
   几十 MB 的投影在主线程里解压 + 生成网格会把页面卡住几百毫秒到几秒，
   放到 worker 里算，主线程的转圈、进度条照常动。

   主线程用法见 page-preview.js：postMessage({ type: 'parse', buffer, ... })
   算完把模型和网格用可转移对象（Transferable）传回去，不复制内存。
   ============================================================ */
'use strict';

self.onmessage = function (event) {
  var payload = event.data;
  if (!payload || payload.type !== 'parse') return;
  var requestId = payload.id || 0;

  var format = null;
  try {
    // 主线程把页面里那份 projection-format.js 的地址传过来（带版本号），
    // 保证 worker 和页面用的是同一版解析代码
    importScripts(payload.formatUrl || 'projection-format.js');
    format = self.BBProjectionFormat;
  } catch (error) {
    self.postMessage({ id: requestId, type: 'error', code: 'worker_load_failed', message: String(error && error.message) });
    return;
  }
  if (!format) {
    self.postMessage({ id: requestId, type: 'error', code: 'worker_load_failed', message: '解析脚本没有加载起来' });
    return;
  }

  var stage = function (name) {
    self.postMessage({ id: requestId, type: 'stage', stage: name });
  };

  var bytes = new Uint8Array(payload.buffer);

  stage('parse');
  format
    .parse(bytes, { name: payload.name || '', maxCells: payload.maxCells })
    .then(function (model) {
      stage('mesh');
      var mesh = format.buildMesh(model, { maxFaces: payload.maxFaces });
      var transfer = [];
      model.regions.forEach(function (region) {
        if (region.data && region.data.buffer) transfer.push(region.data.buffer);
      });
      [mesh.opaque, mesh.translucent].forEach(function (group) {
        if (group && group.positions && group.positions.buffer) transfer.push(group.positions.buffer);
        if (group && group.colors && group.colors.buffer) transfer.push(group.colors.buffer);
        if (group && group.indices && group.indices.buffer) transfer.push(group.indices.buffer);
      });
      self.postMessage({ id: requestId, type: 'done', model: model, mesh: mesh }, transfer);
    })
    .catch(function (error) {
      self.postMessage({
        id: requestId,
        type: 'error',
        code: (error && error.code) || 'parse_failed',
        message: (error && error.message) || '解析失败',
      });
    });
};
