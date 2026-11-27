(() => {
  let theme = "dark";
  try {
    const stored =
      localStorage.getItem("council-theme") ||
      localStorage.getItem("converso-theme");
    if (stored === "dark" || stored === "light" || stored === "system")
      theme = stored;
  } catch {}
  document.documentElement.dataset.theme =
    theme === "system"
      ? matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme;
})();
