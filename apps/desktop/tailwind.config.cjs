/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  presets: [require("@pita/ui-tokens/tailwind-preset.cjs")],
  darkMode: "media",
  theme: { extend: {} },
  plugins: [],
};
