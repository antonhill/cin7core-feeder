import type { RuleDef } from "./rule-schema";

// GROWER HOUSE AS DATA (seed for the rule set "grower-house"). Generated once from the proven constants in src/newquip/grower/rules.ts and verified against them by
// __tests__/grower-parity.test.ts (byte-identical calculation results over a grid of inputs). The calculations are unchanged; only their representation moved from code to data.
// Both template revisions (grower-2026-10 and grower-2026-11) share these quantity rules: the 2026-11 reconfiguration changed product compositions (package mappings), not quantity rules.
export const GROWER_RULE_SET_KEY = "grower-house";
export const GROWER_RULE_SET_NAME = "Grower House";

export const GROWER_RULES_DATA: RuleDef[] = [
  {
    "id": "GROWER-TANK-001",
    "itemKey": "bulk_tank",
    "label": "Bulk feed tank",
    "sourceInputs": [
      "pigsPerRoom"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "estimator_input",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "historic": {
      "quantityPerRoom": 1,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 83: \"13.39t Bulk feed tank (based on 650kg/m³)\", qty 1"
    },
    "evidence": "Tank sizing is not a supplied rule (the workbook only says 'based on 650kg/m³'). Per the final POC treatment (tank sizing unless separately confirmed) the estimator selects and enters the tank quantity.",
    "confidence": "none",
    "seanQuestion": "None for the POC — estimator input by design. (Post-POC: how is tank size chosen, and is it per room or shared?)"
  },
  {
    "id": "GROWER-AUGER-001",
    "itemKey": "flex_auger",
    "label": "M75 feed distribution system",
    "sourceInputs": [
      "lengthM",
      "rooms"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "estimator_input",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "historic": {
      "quantityPerRoom": 1,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 84: \"M75 Flex auger system (2 x lines…)\", qty 1"
    },
    "evidence": "CONFIRMED (Sean, final feedback): M75 sizing/configuration is a CLIENT PREFERENCE selected manually by experienced reps. This supersedes the earlier expectation that the hidden W/W1 formulas be ported. The estimator enters the number of systems per room and the commercial amount; no formula automation is presented as authoritative.",
    "confidence": "high",
    "seanQuestion": "None for the POC — ESTIMATOR INPUT by design. (Post-POC option: codify the W/W1 formulas as a suggestion.)"
  },
  {
    "id": "GROWER-FEEDER-001",
    "itemKey": "feeder",
    "label": "CCM feeder (incl. monoflo drinking nipples)",
    "sourceInputs": [
      "totalPens",
      "hospitalPens",
      "pigsPerRoom",
      "selectedFeederType",
      "feederVariant"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "suggested_estimator_confirm",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "hypothesis": {
      "kind": "capacity_per_unit",
      "basisLabel": "CCM capacity",
      "capacity": 45,
      "unitLabel": "feeder",
      "caveat": "Capacity basis only. Rounding and split-pen behaviour were not supplied — the estimator confirms the quantity."
    },
    "historic": {
      "quantityPerRoom": 18,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 85: E85 is the typed constant =18"
    },
    "evidence": "CONFIRMED (Sean): one CCM feeder feeds 45 pigs; the standard product is PNQ082 and PNQ082-WINDOW is the same feeder with the window option (a variant, not a conflicting identity). NOT supplied: whole-feeder rounding and split / hospital-pen behaviour — so the final quantity is confirmed by the estimator and ceil(pigs / 45) is NOT presented as the engineering rule.",
    "confidence": "high",
    "seanQuestion": "Post-POC: exact feeder quantity rounding / split-pen rule."
  },
  {
    "id": "GROWER-MAT-001",
    "itemKey": "feed_saver_mat",
    "label": "Feed saver mat (1m × 1m) under CCM feeder",
    "sourceInputs": [
      "totalPens",
      "hospitalPens"
    ],
    "classification": "provisional",
    "mode": "default",
    "treatment": "default_with_override",
    "overrideAllowed": true,
    "default": {
      "kind": "quantity_of",
      "item": "feeder",
      "from": [
        "estimator",
        "override"
      ]
    },
    "historic": {
      "quantityPerRoom": 18,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 86: E86 is the formula =E85 (feeder quantity)"
    },
    "evidence": "The workbook links mats to feeders (=E85) and Sean (Round 2 rules #3) confirmed 1 mat per feeder. The default therefore follows the estimator-confirmed feeder quantity and is empty until that is entered. Mats come in different sizes — the 1000 × 1000 mm ERT053 is the only mapped product.",
    "confidence": "high",
    "seanQuestion": "Post-POC: which mat size applies to which feeder? (1 per feeder is confirmed.)"
  },
  {
    "id": "GROWER-DRINKER-001",
    "itemKey": "cup_drinker",
    "label": "Grower cup drinker (incl. 800mm SST pipe & bracket)",
    "sourceInputs": [
      "pigsPerRoom",
      "selectedDrinkerType"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "suggested_estimator_confirm",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "suggested": {
      "kind": "ratio",
      "of": {
        "kind": "input",
        "field": "pigsPerRoom"
      },
      "divisor": 15,
      "round2": true
    },
    "hypothesis": {
      "kind": "ratio_unrounded",
      "divisor": 15,
      "unitLabel": "drinker",
      "caveat": "SUGGESTED only — rounding / per-pen minimum were not supplied. The estimator confirms the quantity."
    },
    "historic": {
      "quantityPerRoom": 54,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 87: E87 is the typed constant 54"
    },
    "evidence": "CONFIRMED (Sean): 15 pigs per drinker. NOT supplied: rounding, per-pen minimum, hospital / split-pen behaviour. The suggestion is shown beside the field; the estimator confirms the final quantity. The historic Topigs 54 does not prove a formula (600 ÷ 15 = 40).",
    "confidence": "high",
    "seanQuestion": "Post-POC: drinker rounding and per-pen minimum."
  },
  {
    "id": "GROWER-SLAT-001",
    "itemKey": "concrete_slat",
    "label": "Concrete slats 1.2m × 0.45m (incl. crane delivery)",
    "sourceInputs": [
      "slattedFloorAreaM2",
      "selectedFlooringType"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "estimator_input",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "historic": {
      "quantityPerRoom": 1320,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 88: E88 is the typed formula =110*12"
    },
    "evidence": "CONFIRMED (Sean, final feedback): the rep manually enters the required slat quantity. The slatted floor area depends on the farmer's layout (some have no walkways; sizes can be customised), so the quantity is ESTIMATOR INPUT BY DESIGN and is never derived from area. The actual slatted area is kept as context only.",
    "confidence": "high",
    "seanQuestion": "None — manual by design."
  },
  {
    "id": "GROWER-PEN-001",
    "itemKey": "penning_package",
    "label": "PP penning (priced per running metre, by pig size)",
    "sourceInputs": [
      "penningPigSize",
      "penningRunningMetresPerRoom"
    ],
    "classification": "verified",
    "mode": "manual",
    "treatment": "estimator_input",
    "overrideAllowed": true,
    "unit": "running_metre",
    "typedInput": {
      "value": {
        "kind": "input",
        "field": "penningRunningMetresPerRoom"
      },
      "requirements": [
        {
          "field": "penningPigSize",
          "validWhen": "truthy",
          "missingWhen": "falsy",
          "message": "Select the pig size."
        },
        {
          "field": "penningRunningMetresPerRoom",
          "validWhen": "non_negative_number",
          "missingWhen": "nullish",
          "message": "Enter the running metres for one room."
        }
      ],
      "allMissingMessage": "Select the pig size and enter the running metres for one room."
    },
    "historic": {
      "quantityPerRoom": 244.87,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 'G Posts (2)' rows 41–47: 244.87 m of panel for 20 pens (the historic quote sold it as one package, qty 1)"
    },
    "evidence": "CONFIRMED (Sean, final feedback): penning sells at R1,300 (small), R1,500 (medium) and R2,200 (large) per RUNNING METRE ex VAT. Inputs are the pig size and the running metres per room; the commercial line is project running metres × rate. A SKU mapping is a future production concern — not needed for the POC commercial result.",
    "confidence": "high",
    "seanQuestion": "Post-POC: SKU mapping per pig size and any tier breaks."
  },
  {
    "id": "GROWER-LIGHT-001",
    "itemKey": "led_light",
    "label": "FORTIS 1.2 5000K LED light (incl. clips & cable)",
    "sourceInputs": [
      "lengthM",
      "widthM",
      "selectedLightingType"
    ],
    "classification": "verified",
    "mode": "default",
    "treatment": "default_with_override",
    "overrideAllowed": true,
    "default": {
      "kind": "ceil_ratio",
      "of": {
        "kind": "area",
        "fields": [
          "lengthM",
          "widthM"
        ]
      },
      "divisor": 25
    },
    "historic": {
      "quantityPerRoom": 38,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 97: E97 typed 38 — a CUSTOMER-SPECIFIC override (the farmer wanted more lights)"
    },
    "evidence": "CONFIRMED (Sean, final feedback): minimum lights = ceil(room floor area / 25). This is a DEFAULT / SUGGESTED minimum because the customer may request more: the calculated minimum is always retained and visible, an upward override is allowed, and an override reason is required. (Topigs' 38 was such a customer request.)",
    "confidence": "high",
    "seanQuestion": "None — confirmed. (Product SKU for FORTIS 1.2 is a separate mapping item.)"
  },
  {
    "id": "GROWER-DOOR-001",
    "itemKey": "pvc_door",
    "label": "PVC SST door (incl. frame)",
    "sourceInputs": [],
    "classification": "manual",
    "mode": "manual",
    "treatment": "estimator_input",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "historic": {
      "quantityPerRoom": 4,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 98: qty 4 (not in the engineering brief's output list)"
    },
    "evidence": "CONFIRMED (Sean Round 2 #11): selection is ALWAYS MANUAL — the size is in the Cin7 product description, so there is no automatic door-sizing formula. Quantity depends on the client's specification.",
    "confidence": "high",
    "seanQuestion": "None for the rule (manual by design). Candidate SKUs: NQ2114 / NQ2113 / NQ2112 / NQ2161 / NQ2281 — the estimator chooses by description."
  },
  {
    "id": "GROWER-OPT-001",
    "itemKey": "controller",
    "label": "Thomas-CL1 controller (incl. temperature sensors)",
    "optionalKey": "controller",
    "sourceInputs": [
      "optionalEquipment"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "engineering_review",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "suggested": {
      "kind": "fixed",
      "qty": 1
    },
    "historic": {
      "quantityPerRoom": 0,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 89: typed 0 (excluded in the Topigs quote)"
    },
    "evidence": "Optional line, excluded (0) in the historic Grower quote.",
    "confidence": "none",
    "seanQuestion": "If selected: engineering review, then the estimator enters the thomas-cl1 controller (incl. temperature sensors) quantity (AS.03 not yet ingested)."
  },
  {
    "id": "GROWER-OPT-002",
    "itemKey": "silo_weighing",
    "label": "THOMAS-BF silo weighing (4 load cells, IO board…)",
    "optionalKey": "silo_weighing",
    "sourceInputs": [
      "optionalEquipment"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "engineering_review",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "suggested": {
      "kind": "fixed",
      "qty": 1
    },
    "historic": {
      "quantityPerRoom": 0,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 90: typed 0 (excluded in the Topigs quote)"
    },
    "evidence": "Optional line, excluded (0) in the historic Grower quote.",
    "confidence": "none",
    "seanQuestion": "If selected: engineering review, then the estimator enters the thomas-bf silo weighing (4 load cells, io board…) quantity (AS.03 not yet ingested)."
  },
  {
    "id": "GROWER-OPT-003",
    "itemKey": "control_panel",
    "label": "Control panel for CL1 & BF",
    "optionalKey": "control_panel",
    "sourceInputs": [
      "optionalEquipment"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "engineering_review",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "historic": {
      "quantityPerRoom": 0,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 91: typed 0 (excluded in the Topigs quote)"
    },
    "evidence": "Optional line, excluded (0) in the historic Grower quote. Workbook: =E89 (follows the controller).",
    "confidence": "none",
    "seanQuestion": "If selected: engineering review, then the estimator enters the control panel for cl1 & bf quantity (AS.03 not yet ingested)."
  },
  {
    "id": "GROWER-OPT-004",
    "itemKey": "emergency_windows",
    "label": "Emergency windows (24v RLD winches, power supplies)",
    "optionalKey": "emergency_windows",
    "sourceInputs": [
      "optionalEquipment"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "engineering_review",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "suggested": {
      "kind": "fixed",
      "qty": 1
    },
    "historic": {
      "quantityPerRoom": 0,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 92: typed 0 (excluded in the Topigs quote)"
    },
    "evidence": "Optional line, excluded (0) in the historic Grower quote. Guide default 6 in D92.",
    "confidence": "none",
    "seanQuestion": "If selected: engineering review, then the estimator enters the emergency windows (24v rld winches, power supplies) quantity (AS.03 not yet ingested)."
  },
  {
    "id": "GROWER-OPT-005",
    "itemKey": "pad_cooling",
    "label": "Sumpless pad cooling (plastic pads, gutters, pumps)",
    "optionalKey": "pad_cooling",
    "sourceInputs": [
      "optionalEquipment"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "engineering_review",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "historic": {
      "quantityPerRoom": 0,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 93: typed 0 (excluded in the Topigs quote)"
    },
    "evidence": "Optional line, excluded (0) in the historic Grower quote. Guide size 18m × 1.5m × 0.15m in D93. VENTILATION: ENGINEERING REVIEW.",
    "confidence": "none",
    "seanQuestion": "If selected: engineering review, then the estimator enters the sumpless pad cooling (plastic pads, gutters, pumps) quantity (AS.03 not yet ingested)."
  },
  {
    "id": "GROWER-OPT-006",
    "itemKey": "cone_fans",
    "label": "57\" fibreglass cone fans (380v)",
    "optionalKey": "cone_fans",
    "sourceInputs": [
      "optionalEquipment"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "engineering_review",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "historic": {
      "quantityPerRoom": 0,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 94: typed 0 (excluded in the Topigs quote)"
    },
    "evidence": "Optional line, excluded (0) in the historic Grower quote. Guide default 6 in D94. VENTILATION: ENGINEERING REVIEW — AS.03 (fan-inclusive example) is not in the POC source set.",
    "confidence": "none",
    "seanQuestion": "If selected: engineering review, then the estimator enters the 57\" fibreglass cone fans (380v) quantity (AS.03 not yet ingested)."
  },
  {
    "id": "GROWER-OPT-007",
    "itemKey": "manure_plug",
    "label": "250mm manure plug (tube, seal, plug w/ breather)",
    "optionalKey": "manure_plug",
    "sourceInputs": [
      "optionalEquipment"
    ],
    "classification": "manual",
    "mode": "manual",
    "treatment": "engineering_review",
    "overrideAllowed": true,
    "estimatorEntry": true,
    "historic": {
      "quantityPerRoom": 0,
      "source": "AS.23.4015.07 - Topigs Warden (Update 2026).xlsm, sheet AS.23.4015.07 row 96: typed 0 (excluded in the Topigs quote)"
    },
    "evidence": "Optional line, excluded (0) in the historic Grower quote.",
    "confidence": "none",
    "seanQuestion": "If selected: engineering review, then the estimator enters the 250mm manure plug (tube, seal, plug w/ breather) quantity (AS.03 not yet ingested)."
  }
];

