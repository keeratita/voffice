// Centralized user-facing labels and option titles for the Character
// customizer dialog. Pure and framework-free; zero Angular imports.

export const CUSTOMIZER_LABELS = {
  tabs: {
    preset: "Preset",
    gender: "Gender",
    skin: "Skin",
    hair: "Hair",
    eyes: "Eyes",
    top: "Top",
    bottom: "Bottom",
    shoes: "Shoes",
    glasses: "Glasses",
    hat: "Hat",
  },
  directions: {
    front: "Front",
    back: "Back",
    right: "Right",
    left: "Left",
  },
  sections: {
    style: "Style",
    tone: "Tone",
    colour: "Colour",
  },
  optionTitle: (category: string, name: string): string => `${category}: ${name}`,
} as const;
