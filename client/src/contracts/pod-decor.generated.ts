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
    "amber",
    "cream",
    "rose",
    "slate",
    "espresso",
    "brass",
    "walnut",
    "glass",
    "crimson",
    "olive",
    "ochre"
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
    "air_purifier": {
      "category": "furniture",
      "label": "Air purifier",
      "phase": 2,
      "surface": "ground"
    },
    "alarm_clock": {
      "category": "desk",
      "label": "Alarm clock",
      "phase": 1,
      "surface": "tabletop"
    },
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
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "coral",
      "label": "Armchair",
      "phase": 2,
      "surface": "ground"
    },
    "beanbag": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "coral",
      "label": "Beanbag",
      "phase": 2,
      "surface": "ground"
    },
    "bench_wood": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "walnut",
      "label": "Wood bench",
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
    "calendar": {
      "category": "desk",
      "label": "Desk calendar",
      "phase": 1,
      "surface": "tabletop"
    },
    "candle": {
      "category": "desk",
      "label": "Candle",
      "phase": 1,
      "surface": "tabletop"
    },
    "cat_tree": {
      "category": "furniture",
      "label": "Cat tree",
      "phase": 2,
      "surface": "ground"
    },
    "chair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "sage",
      "label": "Chair",
      "phase": 2,
      "surface": "ground"
    },
    "club_chair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "espresso",
      "label": "Club chair",
      "phase": 2,
      "surface": "ground"
    },
    "coat_rack": {
      "category": "furniture",
      "label": "Coat rack",
      "phase": 2,
      "surface": "ground"
    },
    "desk_bell": {
      "category": "desk",
      "label": "Desk bell",
      "phase": 1,
      "surface": "tabletop"
    },
    "desk_lamp": {
      "category": "desk",
      "label": "Desk lamp",
      "phase": 1,
      "surface": "tabletop"
    },
    "director_chair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "ochre",
      "label": "Director chair",
      "phase": 2,
      "surface": "ground"
    },
    "drafting_desk": {
      "category": "furniture",
      "label": "Drafting desk",
      "phase": 2,
      "supportsTabletop": true,
      "surface": "ground"
    },
    "floor_cushion": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "rose",
      "label": "Floor cushion",
      "phase": 2,
      "surface": "ground"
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
    "floor_mirror": {
      "category": "furniture",
      "label": "Floor mirror",
      "phase": 2,
      "surface": "ground"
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
    "globe": {
      "category": "desk",
      "label": "Desk globe",
      "phase": 1,
      "surface": "tabletop"
    },
    "guitar_stand": {
      "category": "furniture",
      "label": "Guitar stand",
      "phase": 2,
      "surface": "ground"
    },
    "headphones": {
      "category": "desk",
      "label": "Headphones",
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
    "lounge_chair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "olive",
      "label": "Lounge chair",
      "phase": 2,
      "surface": "ground"
    },
    "mic_arm": {
      "category": "desk",
      "label": "Studio mic",
      "phase": 1,
      "surface": "tabletop"
    },
    "mini_fridge": {
      "category": "furniture",
      "label": "Mini fridge",
      "phase": 2,
      "surface": "ground"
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
        "herb:celadon",
        "monstera:clay",
        "monstera:blush",
        "monstera:denim",
        "monstera:celadon",
        "bonsai:clay",
        "bonsai:blush",
        "bonsai:denim",
        "bonsai:celadon",
        "palm:clay",
        "palm:blush",
        "palm:denim",
        "palm:celadon",
        "bamboo:clay",
        "bamboo:blush",
        "bamboo:denim",
        "bamboo:celadon",
        "cactus_ball:clay",
        "cactus_ball:blush",
        "cactus_ball:denim",
        "cactus_ball:celadon",
        "aloe:clay",
        "aloe:blush",
        "aloe:denim",
        "aloe:celadon",
        "orchid:clay",
        "orchid:blush",
        "orchid:denim",
        "orchid:celadon",
        "olive:clay",
        "olive:blush",
        "olive:denim",
        "olive:celadon",
        "calathea:clay",
        "calathea:blush",
        "calathea:denim",
        "calathea:celadon",
        "topiary:clay",
        "topiary:blush",
        "topiary:denim",
        "topiary:celadon"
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
        "herb:celadon",
        "monstera:clay",
        "monstera:blush",
        "monstera:denim",
        "monstera:celadon",
        "bonsai:clay",
        "bonsai:blush",
        "bonsai:denim",
        "bonsai:celadon",
        "palm:clay",
        "palm:blush",
        "palm:denim",
        "palm:celadon",
        "bamboo:clay",
        "bamboo:blush",
        "bamboo:denim",
        "bamboo:celadon",
        "cactus_ball:clay",
        "cactus_ball:blush",
        "cactus_ball:denim",
        "cactus_ball:celadon",
        "aloe:clay",
        "aloe:blush",
        "aloe:denim",
        "aloe:celadon",
        "orchid:clay",
        "orchid:blush",
        "orchid:denim",
        "orchid:celadon",
        "olive:clay",
        "olive:blush",
        "olive:denim",
        "olive:celadon",
        "calathea:clay",
        "calathea:blush",
        "calathea:denim",
        "calathea:celadon",
        "topiary:clay",
        "topiary:blush",
        "topiary:denim",
        "topiary:celadon"
      ]
    },
    "pouf": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "amber",
      "label": "Pouf ottoman",
      "phase": 2,
      "surface": "ground"
    },
    "record_player": {
      "category": "furniture",
      "label": "Record player",
      "phase": 2,
      "surface": "ground"
    },
    "rocking_chair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "cream",
      "label": "Rocking chair",
      "phase": 2,
      "surface": "ground"
    },
    "round_table": {
      "category": "furniture",
      "label": "Round table",
      "phase": 2,
      "supportsTabletop": true,
      "surface": "ground"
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
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "category": "furniture",
      "defaultAccent": "blue",
      "label": "Sofa",
      "phase": 2,
      "surface": "ground"
    },
    "speaker": {
      "category": "desk",
      "label": "Speaker",
      "phase": 1,
      "surface": "tabletop"
    },
    "stool": {
      "allowsFacing": true,
      "category": "furniture",
      "label": "Stool",
      "phase": 2,
      "surface": "ground"
    },
    "storage_cube": {
      "category": "furniture",
      "label": "Storage cube",
      "phase": 2,
      "supportsTabletop": true,
      "surface": "ground"
    },
    "succulent_mini": {
      "category": "desk",
      "label": "Mini succulent",
      "phase": 1,
      "surface": "tabletop"
    },
    "swivel_chair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "slate",
      "label": "Swivel chair",
      "phase": 2,
      "surface": "ground"
    },
    "tablet": {
      "category": "desk",
      "label": "Tablet",
      "phase": 1,
      "surface": "tabletop"
    },
    "tea_pot": {
      "category": "desk",
      "label": "Teapot",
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
    },
    "wingback_chair": {
      "accents": [
        "coral",
        "blue",
        "mint",
        "sage",
        "amber",
        "cream",
        "rose",
        "slate",
        "espresso",
        "brass",
        "walnut",
        "glass",
        "crimson",
        "olive",
        "ochre"
      ],
      "allowsFacing": true,
      "category": "furniture",
      "defaultAccent": "crimson",
      "label": "Wingback chair",
      "phase": 2,
      "surface": "ground"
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
    "herb:celadon",
    "monstera:clay",
    "monstera:blush",
    "monstera:denim",
    "monstera:celadon",
    "bonsai:clay",
    "bonsai:blush",
    "bonsai:denim",
    "bonsai:celadon",
    "palm:clay",
    "palm:blush",
    "palm:denim",
    "palm:celadon",
    "bamboo:clay",
    "bamboo:blush",
    "bamboo:denim",
    "bamboo:celadon",
    "cactus_ball:clay",
    "cactus_ball:blush",
    "cactus_ball:denim",
    "cactus_ball:celadon",
    "aloe:clay",
    "aloe:blush",
    "aloe:denim",
    "aloe:celadon",
    "orchid:clay",
    "orchid:blush",
    "orchid:denim",
    "orchid:celadon",
    "olive:clay",
    "olive:blush",
    "olive:denim",
    "olive:celadon",
    "calathea:clay",
    "calathea:blush",
    "calathea:denim",
    "calathea:celadon",
    "topiary:clay",
    "topiary:blush",
    "topiary:denim",
    "topiary:celadon"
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
