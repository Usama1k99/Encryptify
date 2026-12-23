// Loaded before the page is drawn, so the right theme shows from the first frame.
// Follows the system until someone picks the other theme; picking the system's own
// theme again goes back to following it.
(() => {
    const root = document.documentElement;
    const system = matchMedia("(prefers-color-scheme: dark)");
    const read = () => { try { return localStorage.getItem("theme"); } catch { return null; } };
    const current = () => read() || (system.matches ? "dark" : "light");

    function apply() {
        const theme = current();
        root.dataset.theme = theme;
        document.querySelector("meta[name=theme-color]").content = theme === "dark" ? "#1a2756" : "#ffffff";
        const button = document.getElementById("theme");
        if (button) button.textContent = theme === "dark" ? "Light theme" : "Dark theme";
    }

    apply();
    system.addEventListener("change", apply);
    addEventListener("storage", apply); // other open tabs
    addEventListener("DOMContentLoaded", () => {
        const button = document.getElementById("theme");
        button.hidden = false;
        button.addEventListener("click", () => {
            const next = current() === "dark" ? "light" : "dark";
            try {
                if (next === (system.matches ? "dark" : "light")) localStorage.removeItem("theme");
                else localStorage.setItem("theme", next);
            } catch { /* storage is blocked, so the choice can't be kept */ }
            apply();
        });
        apply();
    });
})();
