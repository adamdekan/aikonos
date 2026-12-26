// Sets the theme before the app paints, so a light-mode user never sees a dark
// flash. A classic script in <head>, not inline: the CSP allows no inline script.
(function () {
  var theme = "dark";
  try {
    var stored = localStorage.getItem("aikonos.theme");
    if (stored === "dark" || stored === "light") {
      theme = stored;
    } else if (
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: light)").matches
    ) {
      theme = "light";
    }
  } catch (_) {}
  var root = document.documentElement;
  root.setAttribute("data-theme", theme);
  // Nuxt UI's dark variant keys on the class, the tokens on data-theme.
  root.classList.toggle("dark", theme === "dark");
  root.classList.toggle("light", theme === "light");
})();
