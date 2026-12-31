// GENERATED FILE — do not edit by hand.
// Source: server/contract/prop_catalog.json; regenerate with `bun run contract:gen`.

export interface PropSeatCatalog {
suffix?: string;
label?: string;
category?: string;
dx?: number;
dy?: number;
sitDX?: number;
sitDY?: number;
sitZ?: number;
standDistance?: number;
standMode?: "front" | "behind";
hitR?: number;
sitR?: number;
seatSurface?: { dy?: number; z: number; backrest?: boolean };
}

export interface PropCatalogEntry {
surface: "ground" | "tabletop" | "wall" | "actor";
solid?: boolean;
footprint?: { w: number; h: number };
footprintRotates?: boolean;
seats?: PropSeatCatalog[];
label?: string;
actorKind?: string;
gender?: string;
}

export const PROP_CATALOG: Readonly<Record<string, PropCatalogEntry>> = {
  "air_purifier": {
    "footprint": {
      "h": 16,
      "w": 16
    },
    "solid": true,
    "surface": "ground"
  },
  "alarm_clock": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "all_in_one": {
    "footprint": {
      "h": 9,
      "w": 28
    },
    "solid": false,
    "surface": "tabletop"
  },
  "armchair": {
    "footprint": {
      "h": 30,
      "w": 40
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "armchair",
        "dx": 0,
        "dy": 0,
        "hitR": 23,
        "label": "the armchair",
        "seatSurface": {
          "backrest": true,
          "dy": 3.5,
          "z": 13
        },
        "sitDX": 0,
        "sitR": 18,
        "standDistance": 32,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "art_easel": {
    "footprint": {
      "h": 20,
      "w": 26
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "bar_return": {
    "footprint": {
      "h": 136,
      "w": 40
    },
    "solid": true,
    "surface": "ground"
  },
  "bar_stool": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "seats": [
      {
        "category": "stool",
        "dx": 0,
        "dy": 0,
        "hitR": 15,
        "label": "a café stool",
        "seatSurface": {
          "backrest": false,
          "dy": 0,
          "z": 25
        },
        "sitDX": 0,
        "sitR": 14,
        "standDistance": 20,
        "standMode": "behind",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "barista_boy": {
    "actorKind": "barista",
    "gender": "masc",
    "label": "a barista",
    "solid": false,
    "surface": "actor"
  },
  "barista_girl": {
    "actorKind": "barista",
    "gender": "fem",
    "label": "a barista",
    "solid": false,
    "surface": "actor"
  },
  "bat_garland": {
    "footprint": {
      "h": 18,
      "w": 44
    },
    "solid": false,
    "surface": "wall"
  },
  "beanbag": {
    "footprint": {
      "h": 26,
      "w": 28
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 16,
        "label": "the beanbag",
        "seatSurface": {
          "backrest": false,
          "dy": 2,
          "z": 9
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 28,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "bench_husky": {
    "actorKind": "husky",
    "label": "Siberian Husky",
    "solid": false,
    "surface": "actor"
  },
  "bench_planter": {
    "footprint": {
      "h": 28,
      "w": 184
    },
    "seats": [
      {
        "category": "bench",
        "dx": -60,
        "dy": 0,
        "hitR": 24,
        "label": "the garden bench",
        "seatSurface": {
          "backrest": true,
          "dy": 1.5,
          "z": 12
        },
        "sitDX": -60,
        "sitR": 18,
        "standDistance": 32,
        "standMode": "front",
        "suffix": "left"
      },
      {
        "category": "bench",
        "dx": -16,
        "dy": 0,
        "hitR": 24,
        "label": "the garden bench",
        "seatSurface": {
          "backrest": true,
          "dy": 1.5,
          "z": 12
        },
        "sitDX": -16,
        "sitR": 18,
        "standDistance": 32,
        "standMode": "front",
        "suffix": "right"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "bench_wood": {
    "footprint": {
      "h": 20,
      "w": 48
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "bench",
        "dx": -11,
        "dy": 0,
        "hitR": 18,
        "label": "the wood bench",
        "seatSurface": {
          "backrest": false,
          "dy": 2,
          "z": 13
        },
        "sitDX": -11,
        "sitR": 16,
        "standDistance": 24,
        "standMode": "front",
        "suffix": "left"
      },
      {
        "category": "bench",
        "dx": 11,
        "dy": 0,
        "hitR": 18,
        "label": "the wood bench",
        "seatSurface": {
          "backrest": false,
          "dy": 2,
          "z": 13
        },
        "sitDX": 11,
        "sitR": 16,
        "standDistance": 24,
        "standMode": "front",
        "suffix": "right"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "bin": {
    "footprint": {
      "h": 14,
      "w": 14
    },
    "solid": true,
    "surface": "ground"
  },
  "bistro_table": {
    "footprint": {
      "h": 30,
      "w": 64
    },
    "solid": true,
    "surface": "ground"
  },
  "blossom_tree": {
    "footprint": {
      "h": 22,
      "w": 26
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "book_stack": {
    "footprint": {
      "h": 12,
      "w": 14
    },
    "solid": false,
    "surface": "tabletop"
  },
  "bookshelf": {
    "footprint": {
      "h": 14,
      "w": 48
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "bottle_set": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "bread_basket": {
    "footprint": {
      "h": 12,
      "w": 14
    },
    "solid": false,
    "surface": "tabletop"
  },
  "cabinet": {
    "footprint": {
      "h": 16,
      "w": 26
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "cafe_table": {
    "footprint": {
      "h": 52,
      "w": 104
    },
    "solid": true,
    "surface": "ground"
  },
  "calculator": {
    "footprint": {
      "h": 12,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "calendar": {
    "footprint": {
      "h": 8,
      "w": 12
    },
    "solid": false,
    "surface": "tabletop"
  },
  "candle": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "candle_trio": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "candy_bowl": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "card_deck": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "card_holder": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "cash_register": {
    "footprint": {
      "h": 10,
      "w": 14
    },
    "solid": false,
    "surface": "tabletop"
  },
  "cat_scratch_post": {
    "footprint": {
      "h": 14,
      "w": 14
    },
    "solid": true,
    "surface": "ground"
  },
  "cat_tree": {
    "footprint": {
      "h": 22,
      "w": 26
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "cauldron": {
    "footprint": {
      "h": 20,
      "w": 22
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "chair": {
    "footprint": {
      "h": 26,
      "w": 28
    },
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 18,
        "label": "a chair",
        "seatSurface": {
          "backrest": true,
          "dy": 2,
          "z": 11
        },
        "sitDX": 0,
        "sitR": 15,
        "standDistance": 25,
        "standMode": "behind",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "charging_pad": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "chess_set": {
    "footprint": {
      "h": 14,
      "w": 22
    },
    "solid": false,
    "surface": "tabletop"
  },
  "christmas_tree": {
    "footprint": {
      "h": 26,
      "w": 30
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "christmas_wreath": {
    "footprint": {
      "h": 24,
      "w": 24
    },
    "solid": false,
    "surface": "wall"
  },
  "club_chair": {
    "footprint": {
      "h": 30,
      "w": 36
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 20,
        "label": "the club chair",
        "seatSurface": {
          "backrest": true,
          "dy": 2,
          "z": 12
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 30,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "cny_floor_lantern": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "cny_lantern_row": {
    "footprint": {
      "h": 24,
      "w": 38
    },
    "solid": false,
    "surface": "wall"
  },
  "coat_rack": {
    "footprint": {
      "h": 16,
      "w": 16
    },
    "solid": true,
    "surface": "ground"
  },
  "cobweb_corner": {
    "footprint": {
      "h": 24,
      "w": 24
    },
    "solid": false,
    "surface": "wall"
  },
  "coffee_cart": {
    "footprint": {
      "h": 30,
      "w": 60
    },
    "solid": true,
    "surface": "ground"
  },
  "coffee_grinder": {
    "footprint": {
      "h": 10,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "coffee_machine": {
    "footprint": {
      "h": 20,
      "w": 26
    },
    "solid": false,
    "surface": "tabletop"
  },
  "coffee_table": {
    "footprint": {
      "h": 30,
      "w": 64
    },
    "solid": true,
    "surface": "ground"
  },
  "communal_bench": {
    "footprint": {
      "h": 16,
      "w": 228
    },
    "seats": [
      {
        "category": "bench",
        "dx": -84,
        "dy": 0,
        "hitR": 24,
        "label": "the communal bench",
        "seatSurface": {
          "backrest": false,
          "dy": 0,
          "z": 11
        },
        "sitDX": -84,
        "sitR": 18,
        "standDistance": 24,
        "standMode": "behind",
        "suffix": "seat1"
      },
      {
        "category": "bench",
        "dx": -28,
        "dy": 0,
        "hitR": 24,
        "label": "the communal bench",
        "seatSurface": {
          "backrest": false,
          "dy": 0,
          "z": 11
        },
        "sitDX": -28,
        "sitR": 18,
        "standDistance": 24,
        "standMode": "behind",
        "suffix": "seat2"
      },
      {
        "category": "bench",
        "dx": 28,
        "dy": 0,
        "hitR": 24,
        "label": "the communal bench",
        "seatSurface": {
          "backrest": false,
          "dy": 0,
          "z": 11
        },
        "sitDX": 28,
        "sitR": 18,
        "standDistance": 24,
        "standMode": "behind",
        "suffix": "seat3"
      },
      {
        "category": "bench",
        "dx": 84,
        "dy": 0,
        "hitR": 24,
        "label": "the communal bench",
        "seatSurface": {
          "backrest": false,
          "dy": 0,
          "z": 11
        },
        "sitDX": 84,
        "sitR": 18,
        "standDistance": 24,
        "standMode": "behind",
        "suffix": "seat4"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "communal_table": {
    "footprint": {
      "h": 48,
      "w": 240
    },
    "solid": true,
    "surface": "ground"
  },
  "counter_bar": {
    "footprint": {
      "h": 56,
      "w": 320
    },
    "solid": true,
    "surface": "ground"
  },
  "cozy_neon_sign": {
    "footprint": {
      "h": 18,
      "w": 32
    },
    "solid": false,
    "surface": "wall"
  },
  "crystal_prism": {
    "footprint": {
      "h": 10,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "cup_stack": {
    "footprint": {
      "h": 10,
      "w": 12
    },
    "solid": false,
    "surface": "tabletop"
  },
  "desk": {
    "footprint": {
      "h": 28,
      "w": 72
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "desk_bank": {
    "footprint": {
      "h": 48,
      "w": 196
    },
    "solid": true,
    "surface": "ground"
  },
  "desk_bell": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "desk_humidifier": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "desk_lamp": {
    "footprint": {
      "h": 12,
      "w": 14
    },
    "solid": false,
    "surface": "tabletop"
  },
  "desk_organizer": {
    "footprint": {
      "h": 10,
      "w": 16
    },
    "solid": false,
    "surface": "tabletop"
  },
  "digital_wall_clock": {
    "footprint": {
      "h": 16,
      "w": 30
    },
    "solid": false,
    "surface": "wall"
  },
  "director_chair": {
    "footprint": {
      "h": 24,
      "w": 28
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 16,
        "label": "the director chair",
        "seatSurface": {
          "backrest": true,
          "dy": 2,
          "z": 13
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 26,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "drafting_desk": {
    "footprint": {
      "h": 24,
      "w": 44
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "drying_rack": {
    "footprint": {
      "h": 14,
      "w": 28
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "fai_chun_couplet": {
    "footprint": {
      "h": 28,
      "w": 20
    },
    "solid": false,
    "surface": "wall"
  },
  "fairy_garland_xmas": {
    "footprint": {
      "h": 18,
      "w": 48
    },
    "solid": false,
    "surface": "wall"
  },
  "fan_wall_art": {
    "footprint": {
      "h": 20,
      "w": 32
    },
    "solid": false,
    "surface": "wall"
  },
  "ficus_tree": {
    "footprint": {
      "h": 26,
      "w": 34
    },
    "solid": true,
    "surface": "ground"
  },
  "filing_cabinet": {
    "footprint": {
      "h": 20,
      "w": 24
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "film_camera": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "fireplace_faux": {
    "footprint": {
      "h": 18,
      "w": 44
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "floor_cushion": {
    "footprint": {
      "h": 24,
      "w": 24
    },
    "footprintRotates": false,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 16,
        "label": "the floor cushion",
        "seatSurface": {
          "backrest": false,
          "dy": 2,
          "z": 5
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 24,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "floor_globe": {
    "footprint": {
      "h": 20,
      "w": 20
    },
    "solid": true,
    "surface": "ground"
  },
  "floor_lamp": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "floor_mirror": {
    "footprint": {
      "h": 14,
      "w": 22
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "flower_vase": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "fortune_scroll_stand": {
    "footprint": {
      "h": 12,
      "w": 38
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "fountain": {
    "footprint": {
      "h": 68,
      "w": 92
    },
    "solid": true,
    "surface": "ground"
  },
  "framed_print": {
    "footprint": {
      "h": 28,
      "w": 20
    },
    "solid": false,
    "surface": "wall"
  },
  "fruit_bowl": {
    "footprint": {
      "h": 12,
      "w": 14
    },
    "solid": false,
    "surface": "tabletop"
  },
  "gallery_ledge": {
    "footprint": {
      "h": 20,
      "w": 46
    },
    "solid": false,
    "surface": "wall"
  },
  "garden_bench": {
    "footprint": {
      "h": 26,
      "w": 108
    },
    "seats": [
      {
        "category": "bench",
        "dx": -22,
        "dy": 0,
        "hitR": 24,
        "label": "the garden bench",
        "seatSurface": {
          "backrest": true,
          "dy": 2,
          "z": 13
        },
        "sitDX": -22,
        "sitR": 18,
        "standDistance": 32,
        "standMode": "front",
        "suffix": "left"
      },
      {
        "category": "bench",
        "dx": 22,
        "dy": 0,
        "hitR": 24,
        "label": "the garden bench",
        "seatSurface": {
          "backrest": true,
          "dy": 2,
          "z": 13
        },
        "sitDX": 22,
        "sitR": 18,
        "standDistance": 32,
        "standMode": "front",
        "suffix": "right"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "ghost_lamp": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "gift_stack": {
    "footprint": {
      "h": 18,
      "w": 22
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "gingerbread_house": {
    "footprint": {
      "h": 10,
      "w": 12
    },
    "solid": false,
    "surface": "tabletop"
  },
  "globe": {
    "footprint": {
      "h": 12,
      "w": 12
    },
    "solid": false,
    "surface": "tabletop"
  },
  "guitar_stand": {
    "footprint": {
      "h": 14,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "hanging_vine_planter": {
    "footprint": {
      "h": 26,
      "w": 22
    },
    "solid": false,
    "surface": "wall"
  },
  "headphones": {
    "footprint": {
      "h": 10,
      "w": 12
    },
    "solid": false,
    "surface": "tabletop"
  },
  "herb_wall_planter": {
    "footprint": {
      "h": 24,
      "w": 32
    },
    "solid": false,
    "surface": "wall"
  },
  "high_table": {
    "footprint": {
      "h": 24,
      "w": 52
    },
    "solid": true,
    "surface": "ground"
  },
  "hot_cocoa_mug": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "hourglass": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "incense_burner": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "jack_o_lantern_floor": {
    "footprint": {
      "h": 20,
      "w": 24
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "jar_set": {
    "footprint": {
      "h": 10,
      "w": 18
    },
    "solid": false,
    "surface": "tabletop"
  },
  "keyboard": {
    "footprint": {
      "h": 7,
      "w": 26
    },
    "solid": false,
    "surface": "tabletop"
  },
  "keyboard_compact": {
    "footprint": {
      "h": 6,
      "w": 22
    },
    "solid": false,
    "surface": "tabletop"
  },
  "laptop": {
    "footprint": {
      "h": 16,
      "w": 28
    },
    "solid": false,
    "surface": "tabletop"
  },
  "laptop_air": {
    "footprint": {
      "h": 15,
      "w": 28
    },
    "solid": false,
    "surface": "tabletop"
  },
  "laundry_basket": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "lion_head_stand": {
    "footprint": {
      "h": 20,
      "w": 24
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "locker_unit": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "long_table": {
    "footprint": {
      "h": 56,
      "w": 320
    },
    "solid": true,
    "surface": "ground"
  },
  "lounge_chair": {
    "footprint": {
      "h": 28,
      "w": 34
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 19,
        "label": "the lounge chair",
        "seatSurface": {
          "backrest": true,
          "dy": 2,
          "z": 12
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 30,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "low_coffee_station": {
    "footprint": {
      "h": 18,
      "w": 44
    },
    "solid": true,
    "surface": "ground"
  },
  "lucky_cat": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "macrame_hanging": {
    "footprint": {
      "h": 34,
      "w": 24
    },
    "solid": false,
    "surface": "wall"
  },
  "mandarin_tree": {
    "footprint": {
      "h": 20,
      "w": 24
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "meditation_mat": {
    "footprint": {
      "h": 22,
      "w": 32
    },
    "footprintRotates": true,
    "solid": false,
    "surface": "ground"
  },
  "meeting_table": {
    "footprint": {
      "h": 48,
      "w": 132
    },
    "solid": true,
    "surface": "ground"
  },
  "menu_board": {
    "footprint": {
      "h": 30,
      "w": 60
    },
    "solid": false,
    "surface": "wall"
  },
  "menu_easel": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "solid": true,
    "surface": "ground"
  },
  "mic_arm": {
    "footprint": {
      "h": 10,
      "w": 12
    },
    "solid": false,
    "surface": "tabletop"
  },
  "microscope": {
    "footprint": {
      "h": 12,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "mini_aquarium": {
    "footprint": {
      "h": 10,
      "w": 16
    },
    "solid": false,
    "surface": "tabletop"
  },
  "mini_christmas_tree": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "mini_fan": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "mini_fridge": {
    "footprint": {
      "h": 20,
      "w": 24
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "mini_pumpkin": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "monitor": {
    "footprint": {
      "h": 9,
      "w": 24
    },
    "solid": false,
    "surface": "tabletop"
  },
  "monitor_dual": {
    "footprint": {
      "h": 10,
      "w": 44
    },
    "solid": false,
    "surface": "tabletop"
  },
  "monitor_wide": {
    "footprint": {
      "h": 9,
      "w": 34
    },
    "solid": false,
    "surface": "tabletop"
  },
  "mouse": {
    "footprint": {
      "h": 7,
      "w": 6
    },
    "solid": false,
    "surface": "tabletop"
  },
  "mouse_slim": {
    "footprint": {
      "h": 6,
      "w": 7
    },
    "solid": false,
    "surface": "tabletop"
  },
  "mug": {
    "footprint": {
      "h": 6,
      "w": 7
    },
    "solid": false,
    "surface": "tabletop"
  },
  "name_plate": {
    "footprint": {
      "h": 8,
      "w": 18
    },
    "solid": false,
    "surface": "tabletop"
  },
  "notebook": {
    "footprint": {
      "h": 12,
      "w": 14
    },
    "solid": false,
    "surface": "tabletop"
  },
  "nutcracker": {
    "footprint": {
      "h": 14,
      "w": 14
    },
    "solid": true,
    "surface": "ground"
  },
  "orange_bowl": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "paper": {
    "footprint": {
      "h": 10,
      "w": 16
    },
    "solid": false,
    "surface": "tabletop"
  },
  "paper_lantern_lamp": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "parcel_stack": {
    "footprint": {
      "h": 16,
      "w": 20
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "pastry_case": {
    "footprint": {
      "h": 16,
      "w": 28
    },
    "solid": false,
    "surface": "tabletop"
  },
  "pastry_dome": {
    "footprint": {
      "h": 14,
      "w": 18
    },
    "solid": false,
    "surface": "tabletop"
  },
  "pen_cup": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "pennant_banner": {
    "footprint": {
      "h": 16,
      "w": 44
    },
    "solid": false,
    "surface": "wall"
  },
  "pet_bed": {
    "footprint": {
      "h": 26,
      "w": 30
    },
    "footprintRotates": true,
    "solid": false,
    "surface": "ground"
  },
  "pet_carrier": {
    "footprint": {
      "h": 18,
      "w": 22
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "photo_frame": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "picnic_basket": {
    "footprint": {
      "h": 16,
      "w": 20
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "pillow_pile": {
    "footprint": {
      "h": 20,
      "w": 24
    },
    "footprintRotates": true,
    "solid": false,
    "surface": "ground"
  },
  "pinboard": {
    "footprint": {
      "h": 26,
      "w": 40
    },
    "solid": false,
    "surface": "wall"
  },
  "plant_large": {
    "footprint": {
      "h": 16,
      "w": 26
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "plant_small": {
    "footprint": {
      "h": 14,
      "w": 20
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "plushie_mascot": {
    "footprint": {
      "h": 16,
      "w": 16
    },
    "solid": true,
    "surface": "ground"
  },
  "pocket_speaker": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "popup_tent": {
    "footprint": {
      "h": 28,
      "w": 34
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "potion_bottle": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "pouf": {
    "footprint": {
      "h": 22,
      "w": 22
    },
    "footprintRotates": false,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 16,
        "label": "the pouf ottoman",
        "seatSurface": {
          "backrest": false,
          "dy": 2,
          "z": 10
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 24,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "presentation_screen": {
    "footprint": {
      "h": 44,
      "w": 180
    },
    "solid": false,
    "surface": "wall"
  },
  "printer_cart": {
    "footprint": {
      "h": 20,
      "w": 28
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "puzzle_cube": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "quote_print": {
    "footprint": {
      "h": 26,
      "w": 30
    },
    "solid": false,
    "surface": "wall"
  },
  "reception_desk": {
    "footprint": {
      "h": 30,
      "w": 110
    },
    "solid": true,
    "surface": "ground"
  },
  "record_player": {
    "footprint": {
      "h": 18,
      "w": 30
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "recycling_station": {
    "footprint": {
      "h": 16,
      "w": 26
    },
    "solid": true,
    "surface": "ground"
  },
  "red_envelope_stack": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "retro_fridge": {
    "footprint": {
      "h": 18,
      "w": 28
    },
    "solid": true,
    "surface": "ground"
  },
  "retro_poster": {
    "footprint": {
      "h": 36,
      "w": 28
    },
    "solid": false,
    "surface": "wall"
  },
  "retro_radio": {
    "footprint": {
      "h": 14,
      "w": 24
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "rocking_chair": {
    "footprint": {
      "h": 30,
      "w": 30
    },
    "footprintRotates": false,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 17,
        "label": "the rocking chair",
        "seatSurface": {
          "backrest": false,
          "dy": 2,
          "z": 12
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 30,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "rolled_yoga_mat": {
    "footprint": {
      "h": 26,
      "w": 10
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "rolling_cart": {
    "footprint": {
      "h": 18,
      "w": 30
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "round_mirror": {
    "footprint": {
      "h": 26,
      "w": 26
    },
    "solid": false,
    "surface": "wall"
  },
  "round_table": {
    "footprint": {
      "h": 36,
      "w": 36
    },
    "solid": true,
    "surface": "ground"
  },
  "rubber_duck": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "scarecrow_stand": {
    "footprint": {
      "h": 18,
      "w": 22
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "scent_diffuser": {
    "footprint": {
      "h": 10,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "serving_tray": {
    "footprint": {
      "h": 14,
      "w": 24
    },
    "solid": false,
    "surface": "tabletop"
  },
  "shoe_rack": {
    "footprint": {
      "h": 14,
      "w": 24
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "side_table": {
    "footprint": {
      "h": 24,
      "w": 30
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "skull_candle": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "sleeping_cat": {
    "footprint": {
      "h": 18,
      "w": 28
    },
    "solid": true,
    "surface": "ground"
  },
  "snow_globe": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "snowman_plush": {
    "footprint": {
      "h": 18,
      "w": 20
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "sofa": {
    "footprint": {
      "h": 32,
      "w": 92
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "sofa",
        "dx": -22,
        "dy": 0,
        "hitR": 27,
        "label": "the sofa",
        "seatSurface": {
          "backrest": true,
          "dy": 4,
          "z": 14
        },
        "sitDX": -22,
        "sitR": 24,
        "standDistance": 36,
        "standMode": "front",
        "suffix": "left"
      },
      {
        "category": "sofa",
        "dx": 22,
        "dy": 0,
        "hitR": 27,
        "label": "the sofa",
        "seatSurface": {
          "backrest": true,
          "dy": 4,
          "z": 14
        },
        "sitDX": 22,
        "sitR": 24,
        "standDistance": 36,
        "standMode": "front",
        "suffix": "right"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "space_heater": {
    "footprint": {
      "h": 14,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "spawn_corgi": {
    "actorKind": "corgi",
    "label": "a happy corgi",
    "solid": false,
    "surface": "actor"
  },
  "speaker": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "spooky_frame": {
    "footprint": {
      "h": 24,
      "w": 28
    },
    "solid": false,
    "surface": "wall"
  },
  "stamp_holder": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "standing_desk": {
    "footprint": {
      "h": 26,
      "w": 52
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "stapler": {
    "footprint": {
      "h": 8,
      "w": 12
    },
    "solid": false,
    "surface": "tabletop"
  },
  "stocking_row": {
    "footprint": {
      "h": 22,
      "w": 36
    },
    "solid": false,
    "surface": "wall"
  },
  "stool": {
    "footprint": {
      "h": 16,
      "w": 18
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "stool",
        "dx": 0,
        "dy": 0,
        "hitR": 15,
        "label": "a café stool",
        "seatSurface": {
          "backrest": false,
          "dy": 0,
          "z": 13
        },
        "sitDX": 0,
        "sitR": 14,
        "standDistance": 20,
        "standMode": "behind",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "storage_cube": {
    "footprint": {
      "h": 16,
      "w": 32
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "string_lights": {
    "footprint": {
      "h": 16,
      "w": 48
    },
    "solid": false,
    "surface": "wall"
  },
  "studio_speaker": {
    "footprint": {
      "h": 16,
      "w": 16
    },
    "solid": true,
    "surface": "ground"
  },
  "succulent_mini": {
    "footprint": {
      "h": 8,
      "w": 8
    },
    "solid": false,
    "surface": "tabletop"
  },
  "swivel_chair": {
    "footprint": {
      "h": 26,
      "w": 28
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 16,
        "label": "the swivel chair",
        "seatSurface": {
          "backrest": true,
          "dy": 2,
          "z": 13
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 28,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "tablet": {
    "footprint": {
      "h": 14,
      "w": 22
    },
    "solid": false,
    "surface": "tabletop"
  },
  "tape_dispenser": {
    "footprint": {
      "h": 8,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "tea_floor_table": {
    "footprint": {
      "h": 24,
      "w": 40
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "tea_pot": {
    "footprint": {
      "h": 10,
      "w": 12
    },
    "solid": false,
    "surface": "tabletop"
  },
  "terrarium_jar": {
    "footprint": {
      "h": 10,
      "w": 10
    },
    "solid": false,
    "surface": "tabletop"
  },
  "tombstone_prop": {
    "footprint": {
      "h": 12,
      "w": 18
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "tool_bench": {
    "footprint": {
      "h": 22,
      "w": 44
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "topiary_tree": {
    "footprint": {
      "h": 20,
      "w": 24
    },
    "solid": true,
    "surface": "ground"
  },
  "umbrella_stand": {
    "footprint": {
      "h": 14,
      "w": 14
    },
    "solid": true,
    "surface": "ground"
  },
  "utensil_rack": {
    "footprint": {
      "h": 14,
      "w": 40
    },
    "solid": false,
    "surface": "wall"
  },
  "vending_machine": {
    "footprint": {
      "h": 18,
      "w": 30
    },
    "solid": true,
    "surface": "ground"
  },
  "vinyl_crate": {
    "footprint": {
      "h": 16,
      "w": 22
    },
    "footprintRotates": true,
    "solid": true,
    "surface": "ground"
  },
  "wall_calendar": {
    "footprint": {
      "h": 24,
      "w": 28
    },
    "solid": false,
    "surface": "wall"
  },
  "wall_clock": {
    "footprint": {
      "h": 24,
      "w": 24
    },
    "solid": false,
    "surface": "wall"
  },
  "wall_plaque": {
    "footprint": {
      "h": 20,
      "w": 44
    },
    "solid": false,
    "surface": "wall"
  },
  "wall_shelf": {
    "footprint": {
      "h": 14,
      "w": 44
    },
    "solid": false,
    "surface": "wall"
  },
  "water_cooler": {
    "footprint": {
      "h": 16,
      "w": 22
    },
    "solid": true,
    "surface": "ground"
  },
  "whiteboard": {
    "footprint": {
      "h": 28,
      "w": 90
    },
    "solid": false,
    "surface": "wall"
  },
  "window": {
    "footprint": {
      "h": 22,
      "w": 36
    },
    "solid": false,
    "surface": "wall"
  },
  "wingback_chair": {
    "footprint": {
      "h": 28,
      "w": 34
    },
    "footprintRotates": true,
    "seats": [
      {
        "category": "chair",
        "dx": 0,
        "dy": 0,
        "hitR": 19,
        "label": "the wingback chair",
        "seatSurface": {
          "backrest": true,
          "dy": 2,
          "z": 13
        },
        "sitDX": 0,
        "sitR": 16,
        "standDistance": 30,
        "standMode": "front",
        "suffix": "seat"
      }
    ],
    "solid": false,
    "surface": "ground"
  },
  "woven_tapestry": {
    "footprint": {
      "h": 34,
      "w": 44
    },
    "solid": false,
    "surface": "wall"
  }
} as const;
