// Copié de nicolabz-design-system, commit df1728d. Ne pas modifier : npm run sync:design-system.
(() => {
  const storageKey = "nicolabz-theme";
  const root = document.documentElement;
  const systemTheme = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const paletteKey = "nicolabz-palette";
  // The palette set in the markup stays the application's default.
  const defaultPalette = root.dataset.palette || null;
  let savedTheme = null;
  let hasUserChoice = false;

  try {
    savedTheme = localStorage.getItem(storageKey);
    if (savedTheme !== null && savedTheme !== "light" && savedTheme !== "dark") {
      console.warn("Thème enregistré invalide :", savedTheme);
      savedTheme = null;
    }
  } catch (error) {
    console.warn("Impossible de lire le thème enregistré :", error);
  }
  hasUserChoice = savedTheme !== null;

  function notifyChange() {
    window.dispatchEvent(new CustomEvent("nicolabz-theme-change", { detail: { theme: root.dataset.theme, palette: getPalette() } }));
  }

  function applyTheme(theme) {
    root.dataset.theme = theme;
    notifyChange();
  }

  function isPaletteName(name) {
    return typeof name === "string" && /^[a-z][a-z0-9-]*$/.test(name);
  }

  function getPalette() {
    return root.dataset.palette || null;
  }

  function applyPalette(name) {
    if (name) root.dataset.palette = name;
    else delete root.dataset.palette;
  }

  /** Applies and stores a color theme; null restores the application's default. */
  function setPalette(name) {
    if (name !== null && !isPaletteName(name)) throw new TypeError("Nom de palette invalide.");
    applyPalette(name || defaultPalette);
    try {
      if (name) localStorage.setItem(paletteKey, name);
      else localStorage.removeItem(paletteKey);
    } catch (error) {
      console.warn("Impossible d'enregistrer la palette :", error);
    }
    notifyChange();
  }

  function restorePalette() {
    try {
      const saved = localStorage.getItem(paletteKey);
      if (isPaletteName(saved)) applyPalette(saved);
    } catch (error) {
      console.warn("Impossible de lire la palette enregistrée :", error);
    }
  }

  const initializedPickers = new WeakMap();

  /** Connects radio inputs whose values are palette names. */
  function initializePalettePicker(container) {
    if (initializedPickers.has(container)) return initializedPickers.get(container);
    const inputs = Array.from(container.querySelectorAll('input[type="radio"]'));

    function sync() {
      const current = getPalette() || container.dataset.defaultPalette;
      for (const input of inputs) input.checked = input.value === current;
    }

    function select(event) {
      if (inputs.includes(event.target) && event.target.checked) setPalette(event.target.value);
    }

    container.addEventListener("change", select);
    window.addEventListener("nicolabz-theme-change", sync);
    sync();

    function dispose() {
      container.removeEventListener("change", select);
      window.removeEventListener("nicolabz-theme-change", sync);
      initializedPickers.delete(container);
    }

    initializedPickers.set(container, dispose);
    return dispose;
  }

  function setTheme(theme) {
    if (theme !== "light" && theme !== "dark") {
      throw new TypeError("Le thème doit être « light » ou « dark ».");
    }
    hasUserChoice = true;
    applyTheme(theme);
    try {
      localStorage.setItem(storageKey, theme);
    } catch (error) {
      console.warn("Impossible d'enregistrer le thème :", error);
    }
  }

  const initializedToggles = new WeakMap();

  function initializeToggle(button) {
    if (initializedToggles.has(button)) return initializedToggles.get(button);
    const label = button.querySelector("[data-theme-label]");
    const moon = button.querySelector("[data-theme-moon]");
    const sun = button.querySelector("[data-theme-sun]");
    const lightLabel = button.dataset.themeLightLabel || "Switch to light theme";
    const darkLabel = button.dataset.themeDarkLabel || "Switch to dark theme";

    function sync() {
      const isDark = root.dataset.theme === "dark";
      const actionLabel = isDark ? lightLabel : darkLabel;
      button.setAttribute("aria-label", actionLabel);
      if (label) label.textContent = actionLabel;
      if (moon) moon.toggleAttribute("hidden", isDark);
      if (sun) sun.toggleAttribute("hidden", !isDark);
    }

    function toggle() {
      setTheme(root.dataset.theme === "dark" ? "light" : "dark");
    }

    button.addEventListener("click", toggle);
    window.addEventListener("nicolabz-theme-change", sync);
    sync();

    function dispose() {
      button.removeEventListener("click", toggle);
      window.removeEventListener("nicolabz-theme-change", sync);
      initializedToggles.delete(button);
    }

    initializedToggles.set(button, dispose);
    return dispose;
  }

  window.nicolabzTheme = {
    getTheme: () => root.dataset.theme,
    setTheme,
    getPalette,
    setPalette,
    initializePalettePicker,
    initializeToggle,
    toggle: () => setTheme(root.dataset.theme === "dark" ? "light" : "dark")
  };

  restorePalette();
  applyTheme(savedTheme || (systemTheme && systemTheme.matches ? "dark" : "light"));
  if (systemTheme && systemTheme.addEventListener) {
    systemTheme.addEventListener("change", (event) => {
      if (!hasUserChoice) applyTheme(event.matches ? "dark" : "light");
    });
  }
})();
