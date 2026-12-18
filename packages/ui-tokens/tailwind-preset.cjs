/* Shared Tailwind CSS v3 / NativeWind 4.2.7 preset for Project Pita. */
const tokens = require("./tokens.json");

const light = tokens.colors.light;
const dark = tokens.colors.dark;

/** @type {import('tailwindcss').Config} */
module.exports = {
  theme: {
    extend: {
      colors: {
        canvas: light.canvas,
        surface: {
          DEFAULT: light.surface,
          muted: light.surfaceMuted,
        },
        ink: light.ink,
        muted: light.muted,
        line: light.line,
        accent: {
          DEFAULT: light.accent,
          soft: light.accentSoft,
          foreground: light.onAccent,
        },
        positive: {
          DEFAULT: light.positive,
          soft: light.positiveSoft,
        },
        negative: {
          DEFAULT: light.negative,
          soft: light.negativeSoft,
        },
        warning: {
          DEFAULT: light.warning,
          soft: light.warningSoft,
        },
        info: {
          DEFAULT: light.info,
          soft: light.infoSoft,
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
