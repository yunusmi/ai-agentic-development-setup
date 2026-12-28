// Classic script in <head>: sets the theme before the first paint. The choice is kept in this browser; without one the OS decides.
(() => {
  const KEY = 'harness-dashboard-theme';
  const os = matchMedia('(prefers-color-scheme: light)');
  let chosen = null;
  try { chosen = localStorage.getItem(KEY); } catch { /* storage is blocked */ }
  const apply = () => { document.documentElement.dataset.theme = chosen === 'light' || chosen === 'dark' ? chosen : os.matches ? 'light' : 'dark'; };
  apply();
  os.addEventListener('change', () => { apply(); dispatchEvent(new Event('themechange')); });
  /** Switches to the other theme; choosing what the OS already has returns to following the OS. */
  window.toggleTheme = () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    chosen = next === (os.matches ? 'light' : 'dark') ? null : next;
    try { if (chosen) localStorage.setItem(KEY, chosen); else localStorage.removeItem(KEY); } catch { /* until the page is reloaded */ }
    apply();
    dispatchEvent(new Event('themechange'));
  };
})();
