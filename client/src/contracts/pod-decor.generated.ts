// GENERATED FILE — do not edit by hand.
// Source: server/contract/pod_decor_catalog.json; regenerate with `bun run contract:gen`.

export interface PodDecorCatalogEntry {
surface: "ground" | "tabletop" | "wall";
category: "wall" | "desk" | "furniture";
phase: 1 | 2;
label: string;
variants?: readonly string[];
defaultVariant?: string;
accents?: readonly string[];
defaultAccent?: string;
supportsTabletop?: boolean;
allowsFacing?: boolean;
}

export interface PodDecorCatalog {
schema: string;
floorThemes: readonly string[];
rugPatterns: readonly string[];
rugMinSize: { w: number; h: number };
accentKeys: readonly string[];
plantVariants: readonly string[];
objects: Readonly<Record<string, PodDecorCatalogEntry>>;
}

export const POD_DECOR_CATALOG: PodDecorCatalog = {
  "accentKeys": [
    "coral",
    "blue",
    "mint",
    "sage",
    "amber"
  ],
  "floorThemes": [
    "mint",
    "coral",
    "blue",
    "sage",
    "amber",
    "sand"
  ],
  "objects": {
    "all_in_one": {
      "category": "desk",
      "label": "All-in-one",
      "phase": 1,
      "surface": "tabletop"
    },
    "armchair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "coral",
      "label": "Armchair",
      "phase": 2,
      "surface": "ground"
    },
    "bin": {
      "category": "furniture",
      "defaultVariant": "waste",
      "label": "Bin",
      "phase": 2,
      "surface": "ground",
      "variants": [
        "waste",
        "recycle",
        "compost"
      ]
    },
    "book_stack": {
      "category": "desk",
      "label": "Book stack",
      "phase": 1,
      "surface": "tabletop"
    },
    "bookshelf": {
      "allowsFacing": true,
      "category": "furniture",
      "defaultVariant": "studio",
      "label": "Bookshelf",
      "phase": 2,
      "surface": "ground",
      "variants": [
        "library",
        "studio",
        "pantry",
        "games"
      ]
    },
    "cabinet": {
      "category": "furniture",
      "defaultVariant": "study",
      "label": "Cabinet",
      "phase": 2,
      "supportsTabletop": true,
      "surface": "ground",
      "variants": [
        "reception",
        "study",
        "tea",
        "service"
      ]
    },
    "chair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "sage",
      "label": "Chair",
      "phase": 2,
      "surface": "ground"
    },
    "desk_bell": {
      "category": "desk",
      "label": "Desk bell",
      "phase": 1,
      "surface": "tabletop"
    },
    "floor_lamp": {
      "category": "furniture",
      "defaultVariant": "linen",
      "label": "Floor lamp",
      "phase": 2,
      "surface": "ground",
      "variants": [
        "linen",
        "sage",
        "slate"
      ]
    },
    "flower_vase": {
      "category": "desk",
      "defaultVariant": "tulip",
      "label": "Flower vase",
      "phase": 1,
      "surface": "tabletop",
      "variants": [
        "tulip",
        "daisy",
        "branch"
      ]
    },
    "framed_print": {
      "category": "wall",
      "defaultVariant": "botanical",
      "label": "Framed print",
      "phase": 1,
      "surface": "wall",
      "variants": [
        "blueprint",
        "botanical",
        "arches",
        "still"
      ]
    },
    "fruit_bowl": {
      "category": "desk",
      "label": "Fruit bowl",
      "phase": 1,
      "surface": "tabletop"
    },
    "jar_set": {
      "category": "desk",
      "label": "Jar set",
      "phase": 1,
      "surface": "tabletop"
    },
    "keyboard": {
      "category": "desk",
      "label": "Keyboard",
      "phase": 1,
      "surface": "tabletop"
    },
    "keyboard_compact": {
      "category": "desk",
      "label": "Compact keyboard",
      "phase": 1,
      "surface": "tabletop"
    },
    "laptop": {
      "category": "desk",
      "label": "Laptop",
      "phase": 1,
      "surface": "tabletop"
    },
    "laptop_air": {
      "category": "desk",
      "label": "Slim laptop",
      "phase": 1,
      "surface": "tabletop"
    },
    "monitor": {
      "category": "desk",
      "label": "Monitor",
      "phase": 1,
      "surface": "tabletop"
    },
    "monitor_dual": {
      "category": "desk",
      "label": "Dual monitors",
      "phase": 1,
      "surface": "tabletop"
    },
    "monitor_wide": {
      "category": "desk",
      "label": "Ultrawide monitor",
      "phase": 1,
      "surface": "tabletop"
    },
    "mouse": {
      "category": "desk",
      "label": "Mouse",
      "phase": 1,
      "surface": "tabletop"
    },
    "mouse_slim": {
      "category": "desk",
      "label": "Slim mouse",
      "phase": 1,
      "surface": "tabletop"
    },
    "mug": {
      "category": "desk",
      "defaultVariant": "sage",
      "label": "Mug",
      "phase": 1,
      "surface": "tabletop",
      "variants": [
        "diner",
        "sage",
        "amber",
        "coral",
        "speckle"
      ]
    },
    "notebook": {
      "category": "desk",
      "label": "Notebook",
      "phase": 1,
      "surface": "tabletop"
    },
    "paper": {
      "category": "desk",
      "defaultVariant": "sticky",
      "label": "Notes",
      "phase": 1,
      "surface": "tabletop",
      "variants": [
        "report",
        "ruled",
        "sketch",
        "sticky"
      ]
    },
    "parcel_stack": {
      "category": "furniture",
      "label": "Parcel stack",
      "phase": 2,
      "surface": "ground"
    },
    "pen_cup": {
      "category": "desk",
      "label": "Pen cup",
      "phase": 1,
      "surface": "tabletop"
    },
    "pinboard": {
      "category": "wall",
      "defaultVariant": "notes",
      "label": "Pinboard",
      "phase": 1,
      "surface": "wall",
      "variants": [
        "notes",
        "mood"
      ]
    },
    "plant_large": {
      "category": "furniture",
      "defaultVariant": "snake:celadon",
      "label": "Large plant",
      "phase": 2,
      "surface": "ground",
      "variants": [
        "fig:clay",
        "fig:blush",
        "fig:denim",
        "fig:celadon",
        "snake:clay",
        "snake:blush",
        "snake:denim",
        "snake:celadon",
        "fern:clay",
        "fern:blush",
        "fern:denim",
        "fern:celadon",
        "vine:clay",
        "vine:blush",
        "vine:denim",
        "vine:celadon",
        "rosette:clay",
        "rosette:blush",
        "rosette:denim",
        "rosette:celadon",
        "column:clay",
        "column:blush",
        "column:denim",
        "column:celadon",
        "bloom:clay",
        "bloom:blush",
        "bloom:denim",
        "bloom:celadon",
        "herb:clay",
        "herb:blush",
        "herb:denim",
        "herb:celadon"
      ]
    },
    "plant_small": {
      "category": "furniture",
      "defaultVariant": "fig:clay",
      "label": "Small plant",
      "phase": 2,
      "surface": "ground",
      "variants": [
        "fig:clay",
        "fig:blush",
        "fig:denim",
        "fig:celadon",
        "snake:clay",
        "snake:blush",
        "snake:denim",
        "snake:celadon",
        "fern:clay",
        "fern:blush",
        "fern:denim",
        "fern:celadon",
        "vine:clay",
        "vine:blush",
        "vine:denim",
        "vine:celadon",
        "rosette:clay",
        "rosette:blush",
        "rosette:denim",
        "rosette:celadon",
        "column:clay",
        "column:blush",
        "column:denim",
        "column:celadon",
        "bloom:clay",
        "bloom:blush",
        "bloom:denim",
        "bloom:celadon",
        "herb:clay",
        "herb:blush",
        "herb:denim",
        "herb:celadon"
      ]
    },
    "serving_tray": {
      "category": "desk",
      "label": "Serving tray",
      "phase": 1,
      "surface": "tabletop"
    },
    "side_table": {
      "category": "furniture",
      "label": "Side table",
      "phase": 2,
      "supportsTabletop": true,
      "surface": "ground"
    },
    "sofa": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber"
      ],
      "category": "furniture",
      "defaultAccent": "blue",
      "label": "Sofa",
      "phase": 2,
      "surface": "ground"
    },
    "stool": {
      "allowsFacing": true,
      "category": "furniture",
      "label": "Stool",
      "phase": 2,
      "surface": "ground"
    },
    "tablet": {
      "category": "desk",
      "label": "Tablet",
      "phase": 1,
      "surface": "tabletop"
    },
    "wall_clock": {
      "category": "wall",
      "defaultVariant": "morning",
      "label": "Wall clock",
      "phase": 1,
      "surface": "wall",
      "variants": [
        "morning",
        "afternoon"
      ]
    },
    "wall_plaque": {
      "category": "wall",
      "defaultVariant": "focus",
      "label": "Wall plaque",
      "phase": 1,
      "surface": "wall",
      "variants": [
        "espresso",
        "all_hands",
        "focus"
      ]
    },
    "wall_shelf": {
      "category": "wall",
      "defaultVariant": "vine",
      "label": "Wall shelf",
      "phase": 1,
      "surface": "wall",
      "variants": [
        "jars",
        "vine"
      ]
    },
    "whiteboard": {
      "category": "wall",
      "defaultVariant": "classic",
      "label": "Whiteboard",
      "phase": 1,
      "surface": "wall",
      "variants": [
        "classic",
        "plan",
        "flow",
        "notes"
      ]
    }
  },
  "plantVariants": [
    "fig:clay",
    "fig:blush",
    "fig:denim",
    "fig:celadon",
    "snake:clay",
    "snake:blush",
    "snake:denim",
    "snake:celadon",
    "fern:clay",
    "fern:blush",
    "fern:denim",
    "fern:celadon",
    "vine:clay",
    "vine:blush",
    "vine:denim",
    "vine:celadon",
    "rosette:clay",
    "rosette:blush",
    "rosette:denim",
    "rosette:celadon",
    "column:clay",
    "column:blush",
    "column:denim",
    "column:celadon",
    "bloom:clay",
    "bloom:blush",
    "bloom:denim",
    "bloom:celadon",
    "herb:clay",
    "herb:blush",
    "herb:denim",
    "herb:celadon"
  ],
  "rugMinSize": {
    "h": 24,
    "w": 32
  },
  "rugPatterns": [
    "border",
    "weave",
    "herringbone"
  ],
  "schema": "voffice-pod-decor-catalog/1"
} as const;
