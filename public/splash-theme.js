// Runs before the splash screen first paints. A file of its own because the
// CSP allows no inline script. App.tsx keeps the "theme" entry up to date.
(function () {
  var saved = localStorage.getItem("theme");
  var dark =
    saved === "dark" ||
    (saved !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
