/* Shared Tailwind CSS v3 / NativeWind 4.2.7 preset for Project Pita. */
const tokens = require("./tokens.json");

const dark = tokens.colors.dark;

const cssVarName = (name) =>
  `--color-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

const hexToRgbChannels = (hex) => {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) return "0 0 0";
  const value = match[1];
  return `${parseInt(value.slice(0, 2), 16)} ${parseInt(value.slice(2, 4), 16)} ${parseInt(value.slice(4, 6), 16)}`;
};

const cssVariablesFor = (palette) =>
  Object.fromEntries(
    Object.entries(palette).map(([name, hex]) => [cssVarName(name), hexToRgbChannels(hex)]),
  );

const tokenColor = (name) => `rgb(var(${cssVarName(name)}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
module.exports = {
  theme: {
    extend: {
      colors: {
        canvas: tokenColor("canvas"),
        surface: {
          DEFAULT: tokenColor("surface"),
          muted: tokenColor("surfaceMuted"),
        },
        ink: tokenColor("ink"),
        muted: tokenColor("muted"),
        line: tokenColor("line"),
        accent: {
          DEFAULT: tokenColor("accent"),
          soft: tokenColor("accentSoft"),
          foreground: tokenColor("onAccent"),
        },
        positive: {
          DEFAULT: tokenColor("positive"),
          soft: tokenColor("positiveSoft"),
        },
        negative: {
          DEFAULT: tokenColor("negative"),
          soft: tokenColor("negativeSoft"),
        },
        warning: {
          DEFAULT: tokenColor("warning"),
          soft: tokenColor("warningSoft"),
        },
        info: {
          DEFAULT: tokenColor("info"),
          soft: tokenColor("infoSoft"),
        },
      },
      fontFamily: {
        sans: [tokens.typography.fontFamily.sans],
        mono: [tokens.typography.fontFamily.mono],
      },
      fontSize: Object.fromEntries(
        Object.entries(tokens.typography.fontSize).map(([key, value]) => [key, [`${value[0]}px`, `${value[1]}px`]]),
      ),
      borderRadius: {
        sm: `${tokens.radius.sm}px`,
        md: `${tokens.radius.md}px`,
        lg: `${tokens.radius.lg}px`,
        xl: `${tokens.radius.xl}px`,
      },
      spacing: {
        unit: `${tokens.spacing.unit}px`,
        "screen-x": `${tokens.spacing.screenPadding}px`,
      },
    },
  },
};

module.exports.darkColors = dark;
module.exports.cssVariablesFor = cssVariablesFor;
module.exports.cssVarName = cssVarName;
module.exports.hexToRgbChannels = hexToRgbChannels;
