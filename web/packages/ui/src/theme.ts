// Before the first paint: the look and the scheme of the settings on <html> (lib/theme.ts applies the same rules
// once the app loads), so a dark page never flashes light. A file, not inline: the CSP allows only
// scripts from self.
(function () {
  let theme: string | null = null;
  let look: string | null = null;
  try {
    theme = localStorage.getItem('uam.theme');
    look = localStorage.getItem('uam.look');
  } catch {
    // Storage refused: Paper, Match system.
  }
  const dark = theme === 'dark' || (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const page = document.documentElement.dataset;
  page.theme = page.ndScheme = dark ? 'dark' : 'light';
  page.ndLook = look === 'transit' ? 'transit' : 'paper';
})();
