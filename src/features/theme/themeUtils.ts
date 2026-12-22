import { brand } from '../enterprise/config';
// src/features/theme/themeUtils.ts

// Define the structure for a custom theme
export interface CustomTheme {
  id: string; // Unique identifier (e.g., timestamp or UUID)
  name: string;
  iconId?: string; // Make icon optional
  fontFamily?: string;
  colors: {
    primary: string;
    secondary: string;
    background: string;
    text?: string;
    border?: string;
    cardBg?: string;
    buttonText?: string;
  };
}

// Default themes (cannot be edited/deleted in this basic setup)
export const DEFAULT_THEMES = ['light', 'dark', 'solarized'];
export const THEME_STORAGE_KEY = 'appTheme';
export const themeStorageKey = () => (brand.theme ? `${THEME_STORAGE_KEY}:${brand.theme.id}` : THEME_STORAGE_KEY);
export const CUSTOM_THEMES_STORAGE_KEY = 'customThemes';
export const SYSTEM_UI_FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif";
export const DEFAULT_THEME_FONT_FAMILY = "'Courier Prime', 'Courier New', Courier, monospace";

export const FONT_OPTIONS = [
  { label: 'Courier', value: DEFAULT_THEME_FONT_FAMILY },
  { label: 'System UI', value: SYSTEM_UI_FONT_FAMILY },
  { label: 'Arial', value: "Arial, 'Helvetica Neue', Helvetica, sans-serif" },
  { label: 'Verdana', value: 'Verdana, Geneva, sans-serif' },
  { label: 'Tahoma', value: 'Tahoma, Geneva, sans-serif' },
  { label: 'Trebuchet', value: "'Trebuchet MS', 'Segoe UI', sans-serif" },
  { label: 'Georgia', value: "Georgia, 'Times New Roman', serif" },
] as const;

const FONT_OPTION_VALUES = new Set<string>(FONT_OPTIONS.map(option => option.value));

export const resolveThemeFontFamily = (fontFamily?: string): string => {
  return fontFamily && FONT_OPTION_VALUES.has(fontFamily) ? fontFamily : DEFAULT_THEME_FONT_FAMILY;
};

export const DEFAULT_THEME_ID = 'dark';
const CUSTOM_THEME_STYLE_ID = 'robo-boy-custom-theme';

const readStorage = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    console.warn(`Unable to read ${key} from localStorage. Falling back to defaults.`, error);
    return null;
  }
};

/** The persisted theme selection, tolerant of missing, blocked or corrupt storage. */
export const readStoredTheme = (): { themeId: string; customThemes: CustomTheme[] } => {
  let customThemes: CustomTheme[] = [];
  const stored = readStorage(CUSTOM_THEMES_STORAGE_KEY);
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) customThemes = parsed;
    } catch (error) {
      console.error('Failed to parse custom themes from localStorage', error);
    }
  }
  if (brand.theme) customThemes = [...customThemes.filter(theme => theme.id !== brand.theme!.id), brand.theme];
  return { themeId: readStorage(themeStorageKey()) || brand.theme?.id || DEFAULT_THEME_ID, customThemes };
};

/**
 * Puts a theme on the document: `data-theme` plus, for a custom theme, its CSS variables.
 * Called before the first render as well as on every change, so the first paint already uses
 * the chosen theme instead of the light `:root` defaults (elements with colour transitions would
 * otherwise visibly animate from light to the selected theme on every load).
 * Returns the theme actually applied: an unknown custom theme falls back to the default.
 */
export const applyThemeToDocument = (themeId: string, customThemes: readonly CustomTheme[]): string => {
  const custom = DEFAULT_THEMES.includes(themeId) ? undefined : customThemes.find(theme => theme.id === themeId);
  const applied = DEFAULT_THEMES.includes(themeId) || custom ? themeId : DEFAULT_THEME_ID;
  let style = document.getElementById(CUSTOM_THEME_STYLE_ID);
  if (custom) {
    if (!style) {
      style = document.createElement('style');
      style.id = CUSTOM_THEME_STYLE_ID;
      document.head.appendChild(style);
    }
    style.textContent = generateThemeCss(custom);
  } else {
    style?.remove();
  }
  document.documentElement.setAttribute('data-theme', applied);
  return applied;
};

// Helper to generate dynamic CSS (basic version)
export const generateThemeCss = (theme: CustomTheme): string => {
  const colors = theme.colors;
  // Map custom theme colors to CSS variables
  // Add fallbacks or more complex logic as needed
  // Define hover/darker variants based on the primary color (example using basic logic)
  // TODO: Use a proper color library (like tinycolor2) for better manipulation
  const primary = colors.primary || '#000000';
  const secondary = colors.secondary || '#888888';
  const background = colors.background || '#ffffff';
  const text = colors.text || (isColorDark(background) ? '#ffffff' : '#000000');
  const border = colors.border || (isColorDark(background) ? '#555555' : '#cccccc');
  const cardBg = colors.cardBg || (isColorDark(background) ? '#333333' : '#f8f8f8');
  const buttonText = readableButtonText(primary, colors.buttonText);
  const fontFamily = resolveThemeFontFamily(theme.fontFamily);

  // Basic hover/darker logic (placeholder - replace with library)
  const primaryHover = lightenDarkenColor(primary, -15);
  const primaryDarker = lightenDarkenColor(primary, -30);
  const errorColor = '#dc322f'; // Example error color
  const errorHover = lightenDarkenColor(errorColor, -15);
  const errorRgb = hexToRgb(errorColor)?.join(', ') || '220, 50, 47';

  return `
    :root[data-theme="${theme.id}"] {
      --primary-color: ${primary};
      --primary-hover-color: ${primaryHover};
      --primary-darker-color: ${primaryDarker};
      --secondary-color: ${secondary};
      --background-color: ${background};
      --background-secondary: ${lightenDarkenColor(background, isColorDark(background) ? 5 : -5)}; /* Slightly lighter/darker bg */
      --text-color: ${text};
      --text-secondary: ${lightenDarkenColor(text, isColorDark(text) ? 20 : -20)}; /* Adjust secondary text */
      --text-color-secondary: var(--text-secondary); /* The alias that index.css defines per theme */
      --border-color: ${border};
      --card-bg: ${cardBg};
      --card-border: ${lightenDarkenColor(border, isColorDark(border) ? 10 : -10)}; /* Slightly adjust card border */
      --button-text-color: ${buttonText};
      --navbar-bg: ${cardBg};
      --navbar-text: ${text};
      --font-family-ui: ${fontFamily};
      --font-family-readout: ${fontFamily === DEFAULT_THEME_FONT_FAMILY ? `'Doto', ${fontFamily}` : fontFamily};
      --error-color: ${errorColor};
      --error-hover-color: ${errorHover};
      --error-rgb: ${errorRgb};
    }
  `;
};

// --- Simple Color Helper Functions (Replace with a library like tinycolor2 later) ---

// Keep configured text when it meets WCAG AA; otherwise choose the stronger black/white pair.
function readableButtonText(background: string, preferred?: string): string {
  const luminance = (hex: string): number => {
    const rgb = hexToRgb(hex) ?? [0, 0, 0];
    const linear = rgb.map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const surface = luminance(background);
  if (preferred) {
    const text = luminance(preferred);
    if ((Math.max(surface, text) + 0.05) / (Math.min(surface, text) + 0.05) >= 4.5) return preferred;
  }
  return (surface + 0.05) / 0.05 >= 1.05 / (surface + 0.05) ? '#000000' : '#ffffff';
}

function lightenDarkenColor(col: string, amt: number): string {
  col = col.startsWith('#') ? col.substring(1) : col;
  let usePound = true;
  if (col.length === 3) {
    // Handle shorthand hex
    col = col[0] + col[0] + col[1] + col[1] + col[2] + col[2];
  }
  if (col.length !== 6) {
    console.warn('Invalid hex color for lighten/darken:', col);
    return '#000000'; // Return black on error
  }

  const num = parseInt(col, 16);
  let r = (num >> 16) + amt;
  if (r > 255) r = 255;
  else if (r < 0) r = 0;

  let b = ((num >> 8) & 0x00ff) + amt;
  if (b > 255) b = 255;
  else if (b < 0) b = 0;

  let g = (num & 0x0000ff) + amt;
  if (g > 255) g = 255;
  else if (g < 0) g = 0;

  return (usePound ? '#' : '') + (g | (b << 8) | (r << 16)).toString(16).padStart(6, '0');
}

function hexToRgb(hex: string): [number, number, number] | null {
  hex = hex.startsWith('#') ? hex.substring(1) : hex;
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  if (hex.length !== 6) return null;
  const bigint = parseInt(hex, 16);
  const r = (bigint >> 16) & 255;
  const g = (bigint >> 8) & 255;
  const b = bigint & 255;
  return [r, g, b];
}

// Basic check for perceived brightness (doesn't account for color nuances)
function isColorDark(hex: string): boolean {
  const rgb = hexToRgb(hex);
  if (!rgb) return false; // Assume light if invalid
  // Formula for perceived brightness (YIQ)
  const yiq = (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000;
  return yiq < 128;
}
