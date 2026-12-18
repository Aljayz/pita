/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  presets: [
    require("nativewind/preset"),
    require("@pita/ui-tokens/tailwind-preset.cjs"),
  ],
  darkMode: "media",
  theme: { extend: {} },
  plugins: [],
};
