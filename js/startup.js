// 放在页面末尾，先让元件库可操作，再加载仿真模块和配置。
(async () => {
  const button = document.getElementById('btnLibrary');
  const library = document.getElementById('library');
  const notice = document.getElementById('libraryNotice');
  const status = document.getElementById('statusText');
  const setVisible = open => {
    library.style.display = open ? 'flex' : 'none';
    button.classList.toggle('active', open);
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', () => setVisible(library.style.display === 'none'));
  document.getElementById('libClose').addEventListener('click', () => setVisible(false));
  const tabs = library.querySelectorAll('.lib-tab');
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      for (const other of tabs) other.classList.toggle('active', other === tab);
      const components = tab.dataset.tab === 'components';
      document.getElementById('libraryContent').style.display = components ? '' : 'none';
      document.getElementById('libraryScenes').style.display = components ? 'none' : '';
    });
  }

  if (location.protocol === 'file:') {
    status.textContent = '请通过本地服务打开仿真系统';
    notice.textContent = '直接打开 HTML 文件无法加载仿真模块。请在项目目录运行 python -m http.server 8000，然后打开 ';
    const link = document.createElement('a');
    link.href = 'http://127.0.0.1:8000/';
    link.textContent = link.href;
    notice.append(link);
    setVisible(true);
    return;
  }

  try {
    const { App } = await import('./app.js');
    const app = new App();
    await app.init();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        for (const inst of app.panel.instances.values()) inst.link?.resync?.();
        app.engine.scanNow();
      }
    });
    window.addEventListener('pagehide', () => {
      for (const inst of app.panel.instances.values()) inst.link?.release?.();
    });
    const scene = new URLSearchParams(location.search).get('scene');
    if (scene === 'traffic1214c' || scene === 'dual1214c') {
      app.handleLibraryDrop('scene:' + scene, 0);
    }
    notice.hidden = true;
  } catch (error) {
    console.error('仿真系统启动失败', error);
    status.textContent = '启动失败，请查看元件库提示';
    notice.textContent = '启动失败：' + error.message + ' ';
    const retry = document.createElement('button');
    retry.className = 'btn-sm';
    retry.textContent = '重新加载';
    retry.addEventListener('click', () => location.reload());
    notice.append(retry);
    setVisible(true);
  }
})();
