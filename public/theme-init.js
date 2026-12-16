// Sets the light or dark theme before the first paint, so a dark-mode reader never sees a white flash.
// Loaded as a plain blocking script in <head> (the server's CSP allows only same-origin scripts, no inline ones).
// The choice is stored by the sun/moon toggle under 'rizzoma-theme'; without a stored choice the system preference wins.
(function () {
  var theme = 'light';
  try {
    var saved = window.localStorage.getItem('rizzoma-theme');
    if (saved === 'dark' || saved === 'light') theme = saved;
    else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) theme = 'dark';
  } catch (e) {
    /* storage blocked: keep light */
  }
  document.documentElement.setAttribute('data-theme', theme);
})();
