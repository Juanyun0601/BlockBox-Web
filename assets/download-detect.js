/* 当前系统识别：显示访问者的系统与架构，并高亮对应平台入口 */
(function () {
  var pill = document.getElementById('dlpDetect');
  if (!pill) return;

  var nameEl = document.getElementById('dlpDetectName');
  var archEl = document.getElementById('dlpDetectArch');
  var noteEl = document.getElementById('dlpDetectNote');
  var hintEl = document.getElementById('dlpLatestHint');

  var ua = navigator.userAgent || '';
  var uad = navigator.userAgentData || null;
  var platform = (uad && uad.platform) || navigator.platform || '';

  /* 官网多语言：按当前语言查表，没配译文时原样返回中文 */
  function T(s) {
    return window.BB && BB.t ? BB.t(s) : s;
  }
  function TF(tpl) {
    if (!window.BB || !BB.tf) return tpl;
    var args = Array.prototype.slice.call(arguments, 1);
    return BB.tf.apply(BB, [tpl].concat(args));
  }

  var NAMES = {
    windows: 'Windows', linux: 'Linux', harmony: 'HarmonyOS',
    android: 'Android', macos: 'macOS'
  };
  var ARCHS = { x64: 'x64', arm64: 'ARM64', arm32: 'ARMv7', x86: 'x86' };

  /* --- 系统 --- */
  var os = '';
  if (/HarmonyOS|OpenHarmony/i.test(ua)) os = 'harmony';
  else if (/Android/i.test(ua)) os = 'android';
  else if (/Windows/i.test(ua)) os = 'windows';
  else if (/Mac OS X|Macintosh|iPhone|iPad/i.test(ua)) os = 'macos';
  else if (/Linux|X11|CrOS/i.test(ua)) os = 'linux';
  else if (/^Win/i.test(platform)) os = 'windows';
  else if (/^Mac/i.test(platform)) os = 'macos';
  else if (/^Linux|^X11/i.test(platform)) os = 'linux';

  /* --- 架构：优先 Client Hints，其次 UA 字符串 --- */
  function archFromUA() {
    if (/aarch64|arm64/i.test(ua)) return 'arm64';
    if (/win64|x86_64|x64|amd64|wow64/i.test(ua)) return 'x64';
    if (/armv7|arm/i.test(ua)) return 'arm32';
    if (/i[3-6]86/i.test(ua)) return 'x86';
    return '';
  }

  function detectArch() {
    return new Promise(function (resolve) {
      if (uad && typeof uad.getHighEntropyValues === 'function') {
        uad.getHighEntropyValues(['architecture', 'bitness']).then(function (v) {
          var a = (v.architecture || '').toLowerCase();
          if (a === 'arm') resolve(v.bitness === '32' ? 'arm32' : 'arm64');
          else if (a === 'x86') resolve(v.bitness === '32' ? 'x86' : 'x64');
          else resolve(archFromUA());
        }).catch(function () { resolve(archFromUA()); });
      } else {
        resolve(archFromUA());
      }
    });
  }

  /* --- 各「系统 + 架构」应选的安装包（* 为架构未知时的兜底） --- */
  var PKG = {
    'windows|x64': 'win64 安装包（安装版 setup.exe 或免安装 portable.zip）',
    'windows|arm64': 'winarm64 安装包（安装版 setup.exe 或免安装 portable.zip）',
    'windows|*': 'win64-*（x64 设备）或 winarm64-*（ARM64 设备）安装包',
    'linux|x64': 'linux-x64 安装包（.deb 或 .tar.gz）',
    'linux|*': 'Linux 版目前只提供 x64 安装包，ARM 设备暂无法直接安装',
    'harmony|x64': 'harmony-arm64-v8a 安装包（.hap 直装）',
    'harmony|arm64': 'harmony-arm64-v8a 安装包（.hap 直装）',
    'harmony|*': 'harmony-arm64-v8a 安装包（.hap 直装）',
    'android|arm64': 'android-arm64-v8a 安装包（.apk）',
    'android|x64': 'android-x86_64 安装包（模拟器或 x86 平板）',
    'android|x86': 'android-x86_64 安装包（模拟器或 x86 平板）',
    'android|*': 'android-arm64-v8a 安装包（多数手机）或 android-x86_64（x86 设备）'
  };

  detectArch().then(function (arch) {
    var label = NAMES[os] || T('未能识别');

    nameEl.textContent = label;
    if (archEl && arch && os) archEl.textContent = '· ' + ARCHS[arch];

    if (!os) {
      noteEl.textContent = T('· 请手动选择对应系统');
    } else if (os === 'macos') {
      noteEl.textContent = T('· macOS 版本暂未发布，可先关注更新日志');
    } else if (os === 'linux' && arch === 'arm64') {
      noteEl.textContent = T('· 目前仅提供 x64 安装包');
    }

    if (os && os !== 'macos') {
      var chip = document.querySelector('.dlp-os li[data-os="' + os + '"]');
      if (chip) {
        chip.classList.add('is-current');
        var tag = document.createElement('span');
        tag.className = 'cur-tag';
        tag.textContent = T('当前');
        chip.appendChild(tag);
      }
      var pkg = PKG[os + '|' + arch] || PKG[os + '|*'];
      if (hintEl && pkg) {
        hintEl.textContent = TF('已识别 {0}{1}，请选择 {2}。', label, arch ? ' · ' + ARCHS[arch] : '', T(pkg));
        hintEl.hidden = false;
      }
    }

    pill.hidden = false;
  });
})();
