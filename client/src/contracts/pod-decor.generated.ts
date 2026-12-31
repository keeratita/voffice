// GENERATED FILE — do not edit by hand.
// Source: server/contract/pod_decor_catalog.json; regenerate with `bun run contract:gen`.

export interface PodDecorCatalogEntry {
surface: "ground" | "tabletop" | "wall";
category: "wall" | "desk" | "furniture";
phase: 1 | 2;
label: string;
theme?: "everyday" | "christmas" | "halloween" | "cny" | "cozy";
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
    "bat_garland": {
      "category": "wall",
      "label": "Bat banner",
      "phase": 2,
      "surface": "wall",
      "theme": "halloween"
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
    "blossom_tree": {
      "category": "furniture",
      "label": "Blossom tree",
      "phase": 2,
      "surface": "ground",
      "theme": "cny"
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
    "candle_trio": {
      "category": "desk",
      "label": "Candle trio",
      "phase": 2,
      "surface": "tabletop",
      "theme": "cozy"
    },
    "candy_bowl": {
      "category": "desk",
      "label": "Candy bowl",
      "phase": 2,
      "surface": "tabletop",
      "theme": "halloween"
    },
    "cat_tree": {
      "category": "furniture",
      "label": "Cat tree",
      "phase": 2,
      "surface": "ground"
    },
    "cauldron": {
      "category": "furniture",
      "defaultVariant": "sage",
      "label": "Witch cauldron",
      "phase": 2,
      "surface": "ground",
      "theme": "halloween",
      "variants": [
        "sage",
        "amber"
      ]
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
    "christmas_tree": {
      "category": "furniture",
      "defaultVariant": "classic",
      "label": "Christmas tree",
      "phase": 2,
      "surface": "ground",
      "theme": "christmas",
      "variants": [
        "classic",
        "snowy",
        "gold"
      ]
    },
    "christmas_wreath": {
      "category": "wall",
      "defaultVariant": "classic",
      "label": "Pine wreath",
      "phase": 2,
      "surface": "wall",
      "theme": "christmas",
      "variants": [
        "classic",
        "gold"
      ]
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
    "cny_floor_lantern": {
      "category": "furniture",
      "label": "Lantern stand",
      "phase": 2,
      "surface": "ground",
      "theme": "cny"
    },
    "cny_lantern_row": {
      "category": "wall",
      "label": "Lantern pair",
      "phase": 2,
      "surface": "wall",
      "theme": "cny"
    },
    "coat_rack": {
      "category": "furniture",
      "label": "Coat rack",
      "phase": 2,
      "surface": "ground"
    },
    "cobweb_corner": {
      "category": "wall",
      "label": "Corner cobweb",
      "phase": 2,
      "surface": "wall",
      "theme": "halloween"
    },
    "cozy_neon_sign": {
      "category": "wall",
      "label": "Cozy neon sign",
      "phase": 2,
      "surface": "wall",
      "theme": "cozy"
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
    "fai_chun_couplet": {
      "category": "wall",
      "defaultVariant": "fu",
      "label": "Fai chun couplet",
      "phase": 2,
      "surface": "wall",
      "theme": "cny",
      "variants": [
        "fu",
        "prosperity"
      ]
    },
    "fairy_garland_xmas": {
      "category": "wall",
      "label": "Holiday garland",
      "phase": 2,
      "surface": "wall",
      "theme": "christmas"
    },
    "fan_wall_art": {
      "category": "wall",
      "label": "Folding fan",
      "phase": 2,
      "surface": "wall",
      "theme": "cny"
    },
    "fireplace_faux": {
      "category": "furniture",
      "label": "Faux fireplace",
      "phase": 2,
      "supportsTabletop": true,
      "surface": "ground",
      "theme": "christmas"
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
    "fortune_scroll_stand": {
      "category": "furniture",
      "label": "Lucky folding screen",
      "phase": 2,
      "surface": "ground",
      "theme": "cny"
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
    "ghost_lamp": {
      "category": "furniture",
      "label": "Ghost floor lamp",
      "phase": 2,
      "surface": "ground",
      "theme": "halloween"
    },
    "gift_stack": {
      "category": "furniture",
      "defaultVariant": "red_gold",
      "label": "Gift stack",
      "phase": 2,
      "surface": "ground",
      "theme": "christmas",
      "variants": [
        "red_gold",
        "mint_cream",
        "mixed"
      ]
    },
    "gingerbread_house": {
      "category": "desk",
      "label": "Gingerbread house",
      "phase": 2,
      "surface": "tabletop",
      "theme": "christmas"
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
    "hanging_vine_planter": {
      "category": "wall",
      "label": "Hanging vine planter",
      "phase": 2,
      "surface": "wall",
      "theme": "cozy"
    },
    "headphones": {
      "category": "desk",
      "label": "Headphones",
      "phase": 1,
      "surface": "tabletop"
    },
    "hot_cocoa_mug": {
      "category": "desk",
      "label": "Hot cocoa mug",
      "phase": 2,
      "surface": "tabletop",
      "theme": "christmas"
    },
    "incense_burner": {
      "category": "desk",
      "label": "Incense burner",
      "phase": 2,
      "surface": "tabletop",
      "theme": "cny"
    },
    "jack_o_lantern_floor": {
      "category": "furniture",
      "defaultVariant": "classic",
      "label": "Pumpkin stack",
      "phase": 2,
      "surface": "ground",
      "theme": "halloween",
      "variants": [
        "classic",
        "spooky",
        "stack"
      ]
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
    "lion_head_stand": {
      "category": "furniture",
      "label": "Lion dance head",
      "phase": 2,
      "surface": "ground",
      "theme": "cny"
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
    "lucky_cat": {
      "category": "desk",
      "label": "Fortune cat",
      "phase": 2,
      "surface": "tabletop",
      "theme": "cny"
    },
    "mandarin_tree": {
      "category": "furniture",
      "label": "Mandarin tree",
      "phase": 2,
      "surface": "ground",
      "theme": "cny"
    },
    "mic_arm": {
      "category": "desk",
      "label": "Studio mic",
      "phase": 1,
      "surface": "tabletop"
    },
    "mini_christmas_tree": {
      "category": "desk",
      "label": "Mini pine tree",
      "phase": 2,
      "surface": "tabletop",
      "theme": "christmas"
    },
    "mini_fridge": {
      "category": "furniture",
      "label": "Mini fridge",
      "phase": 2,
      "surface": "ground"
    },
    "mini_pumpkin": {
      "category": "desk",
      "label": "Mini pumpkin",
      "phase": 2,
      "surface": "tabletop",
      "theme": "halloween"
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
    "nutcracker": {
      "category": "furniture",
      "label": "Nutcracker stand",
      "phase": 2,
      "surface": "ground",
      "theme": "christmas"
    },
    "orange_bowl": {
      "category": "desk",
      "label": "Tangerine bowl",
      "phase": 2,
      "surface": "tabletop",
      "theme": "cny"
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
    "paper_lantern_lamp": {
      "category": "furniture",
      "label": "Paper lantern lamp",
      "phase": 2,
      "surface": "ground",
      "theme": "cozy"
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
    "pennant_banner": {
      "category": "wall",
      "label": "Pennant banner",
      "phase": 2,
      "surface": "wall",
      "theme": "cozy"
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
    "plushie_mascot": {
      "category": "furniture",
      "defaultVariant": "bear",
      "label": "Plushie",
      "phase": 2,
      "surface": "ground",
      "theme": "cozy",
      "variants": [
        "bear",
        "cat"
      ]
    },
    "potion_bottle": {
      "category": "desk",
      "defaultVariant": "mint",
      "label": "Potion bottle",
      "phase": 2,
      "surface": "tabletop",
      "theme": "halloween",
      "variants": [
        "mint",
        "crimson",
        "amber"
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
    "red_envelope_stack": {
      "category": "desk",
      "label": "Red envelope stack",
      "phase": 2,
      "surface": "tabletop",
      "theme": "cny"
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
    "scarecrow_stand": {
      "category": "furniture",
      "label": "Scarecrow stand",
      "phase": 2,
      "surface": "ground",
      "theme": "halloween"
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
    "skull_candle": {
      "category": "desk",
      "label": "Candle cluster",
      "phase": 2,
      "surface": "tabletop",
      "theme": "halloween"
    },
    "snow_globe": {
      "category": "desk",
      "label": "Snow globe",
      "phase": 2,
      "surface": "tabletop",
      "theme": "christmas"
    },
    "snowman_plush": {
      "category": "furniture",
      "label": "Snowman figure",
      "phase": 2,
      "surface": "ground",
      "theme": "christmas"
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
    "spooky_frame": {
      "category": "wall",
      "label": "Spooky frame",
      "phase": 2,
      "surface": "wall",
      "theme": "halloween"
    },
    "stocking_row": {
      "category": "wall",
      "label": "Stocking row",
      "phase": 2,
      "surface": "wall",
      "theme": "christmas"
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
    "string_lights": {
      "category": "wall",
      "label": "String lights",
      "phase": 2,
      "surface": "wall",
      "theme": "cozy"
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
    "tea_floor_table": {
      "category": "furniture",
      "label": "Tea floor table",
      "phase": 2,
      "supportsTabletop": true,
      "surface": "ground",
      "theme": "cozy"
    },
    "tea_pot": {
      "category": "desk",
      "label": "Teapot",
      "phase": 1,
      "surface": "tabletop"
    },
    "terrarium_jar": {
      "category": "desk",
      "label": "Terrarium jar",
      "phase": 2,
      "surface": "tabletop",
      "theme": "cozy"
    },
    "tombstone_prop": {
      "category": "furniture",
      "label": "Mossy tombstone",
      "phase": 2,
      "surface": "ground",
      "theme": "halloween"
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
