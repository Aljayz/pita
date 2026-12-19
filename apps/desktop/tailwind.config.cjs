/** @type {import('tailwindcss').Config} */
const tokens = require("@pita/ui-tokens/tokens.json");
const preset = require("@pita/ui-tokens/tailwind-preset.cjs");

module.exports = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  presets: [preset],
  darkMode: "class",
  theme: { extend: {} },
  plugins: [
    ({ addBase }) => {
      addBase({
        ":root": preset.cssVariablesFor(tokens.colors.light),
        ':root[data-theme="dark"]': preset.cssVariablesFor(tokens.colors.dark),
      });
    },
  ],
};
