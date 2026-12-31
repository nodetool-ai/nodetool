import sample0 from "../../assets/drum-samples/808/808SD_SD5050.WAV?inline";
import sample1 from "../../assets/drum-samples/808/808CP_CP.WAV?inline";
import sample2 from "../../assets/drum-samples/808/808CH_CH.WAV?inline";
import sample3 from "../../assets/drum-samples/808/808OH_OH50.WAV?inline";
import sample4 from "../../assets/drum-samples/808/808CY_CY5050.WAV?inline";
import sample5 from "../../assets/drum-samples/808/808BD_BD5050.WAV?inline";
import sample6 from "../../assets/drum-samples/808/808RS_RS.WAV?inline";
import sample7 from "../../assets/drum-samples/808/808CB_CB.WAV?inline";
import sample8 from "../../assets/drum-samples/808/808MA_MA.WAV?inline";
import sample9 from "../../assets/drum-samples/808/808CL_CL.WAV?inline";
import sample10 from "../../assets/drum-samples/808/808LC_LC50.WAV?inline";
import sample11 from "../../assets/drum-samples/808/808MC_MC50.WAV?inline";
import sample12 from "../../assets/drum-samples/808/808HC_HC50.WAV?inline";
import sample13 from "../../assets/drum-samples/808/808LT_LT50.WAV?inline";
import sample14 from "../../assets/drum-samples/808/808MT_MT50.WAV?inline";
import sample15 from "../../assets/drum-samples/808/808HT_HT50.WAV?inline";
import sample16 from "../../assets/drum-samples/uzu/UZU_BD1.wav?inline";
import sample17 from "../../assets/drum-samples/uzu/UZU_BD2.wav?inline";
import sample18 from "../../assets/drum-samples/uzu/UZU_SD.wav?inline";
import sample19 from "../../assets/drum-samples/uzu/UZU_CP.wav?inline";
import sample20 from "../../assets/drum-samples/uzu/UZU_RIM.wav?inline";
import sample21 from "../../assets/drum-samples/uzu/UZU_HH.wav?inline";
import sample22 from "../../assets/drum-samples/uzu/UZU_OH.wav?inline";
import sample23 from "../../assets/drum-samples/uzu/UZU_RD.wav?inline";
import sample24 from "../../assets/drum-samples/uzu/UZU_LT.wav?inline";
import sample25 from "../../assets/drum-samples/uzu/UZU_MT.wav?inline";
import sample26 from "../../assets/drum-samples/uzu/UZU_HT.wav?inline";
import sample27 from "../../assets/drum-samples/uzu/UZU_CR.wav?inline";
import sample28 from "../../assets/drum-samples/uzu/UZU_PERC.wav?inline";
import sample29 from "../../assets/drum-samples/uzu/UZU_SH.wav?inline";
import sample30 from "../../assets/drum-samples/uzu/UZU_TB.wav?inline";
import sample31 from "../../assets/drum-samples/uzu/UZU_MOD.wav?inline";
import sample32 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_KICK.wav?inline";
import sample33 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_BASS.wav?inline";
import sample34 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_SNARE.wav?inline";
import sample35 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_CLAP.wav?inline";
import sample36 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_RIM.wav?inline";
import sample37 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_CH.wav?inline";
import sample38 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_OH.wav?inline";
import sample39 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_TOM.wav?inline";
import sample40 from "../../assets/drum-samples/cc0-impact/CC0_IMPACT_CY.wav?inline";
import sample41 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_KICK_1.wav?inline";
import sample42 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_KICK_2.wav?inline";
import sample43 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_KICK_3.wav?inline";
import sample44 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_BASS.wav?inline";
import sample45 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_SNARE_1.wav?inline";
import sample46 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_SNARE_2.wav?inline";
import sample47 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_CLAP.wav?inline";
import sample48 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_CH.wav?inline";
import sample49 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_OH.wav?inline";
import sample50 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_TOM.wav?inline";
import sample51 from "../../assets/drum-samples/cc0-impact/CC0_BOUNCE_CY.wav?inline";

/**
 * Served URLs of DR-1's one-shot samples, in DRUM_SAMPLE_NAMES order. Kept
 * in its own module and loaded with `import()`, so Jest never parses
 * `import.meta`. Source: FableSynth `src/drum/engine/oneshots.gen.ts`.
 */

export const DRUM_ONESHOT_URLS: ReadonlyArray<{ name: string; url: string }> = [
  { name: "808SD", url: sample0 },
  { name: "808CP", url: sample1 },
  { name: "808CH", url: sample2 },
  { name: "808OH", url: sample3 },
  { name: "808CY", url: sample4 },
  { name: "808BD", url: sample5 },
  { name: "808RS", url: sample6 },
  { name: "808CB", url: sample7 },
  { name: "808MA", url: sample8 },
  { name: "808CL", url: sample9 },
  { name: "808LC", url: sample10 },
  { name: "808MC", url: sample11 },
  { name: "808HC", url: sample12 },
  { name: "808LT", url: sample13 },
  { name: "808MT", url: sample14 },
  { name: "808HT", url: sample15 },
  { name: "UZU BD1", url: sample16 },
  { name: "UZU BD2", url: sample17 },
  { name: "UZU SD", url: sample18 },
  { name: "UZU CP", url: sample19 },
  { name: "UZU RIM", url: sample20 },
  { name: "UZU HH", url: sample21 },
  { name: "UZU OH", url: sample22 },
  { name: "UZU RD", url: sample23 },
  { name: "UZU LT", url: sample24 },
  { name: "UZU MT", url: sample25 },
  { name: "UZU HT", url: sample26 },
  { name: "UZU CR", url: sample27 },
  { name: "UZU PERC", url: sample28 },
  { name: "UZU SH", url: sample29 },
  { name: "UZU TB", url: sample30 },
  { name: "UZU MOD", url: sample31 },
  { name: "CC0 IMPACT KICK", url: sample32 },
  { name: "CC0 IMPACT BASS", url: sample33 },
  { name: "CC0 IMPACT SNARE", url: sample34 },
  { name: "CC0 IMPACT CLAP", url: sample35 },
  { name: "CC0 IMPACT RIM", url: sample36 },
  { name: "CC0 IMPACT CH", url: sample37 },
  { name: "CC0 IMPACT OH", url: sample38 },
  { name: "CC0 IMPACT TOM", url: sample39 },
  { name: "CC0 IMPACT CY", url: sample40 },
  { name: "CC0 BOUNCE KICK 1", url: sample41 },
  { name: "CC0 BOUNCE KICK 2", url: sample42 },
  { name: "CC0 BOUNCE KICK 3", url: sample43 },
  { name: "CC0 BOUNCE BASS", url: sample44 },
  { name: "CC0 BOUNCE SNARE 1", url: sample45 },
  { name: "CC0 BOUNCE SNARE 2", url: sample46 },
  { name: "CC0 BOUNCE CLAP", url: sample47 },
  { name: "CC0 BOUNCE CH", url: sample48 },
  { name: "CC0 BOUNCE OH", url: sample49 },
  { name: "CC0 BOUNCE TOM", url: sample50 },
  { name: "CC0 BOUNCE CY", url: sample51 }
];
