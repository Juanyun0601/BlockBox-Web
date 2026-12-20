    (function () {
      var target = 'library/plugin-dev.html' + (location.hash || '');
      try { location.replace(target); } catch (e) {}
    })();