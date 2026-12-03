import {type GenerateSettings} from "../client";
import {runGraphWithUploads} from "../upload";
import {applyMeta, chainLoras, type ApiInput, type ApiPrompt, type LoRA} from "../workflow";
import {MINIMAX_H3_LAST_FRAME_PREFIX, minimaxH3FrameCount, videoFirst} from "./minimax-h3";

/** Diffusion ref2va int8 de Comfy-Org (19,5 Go, `download_minimax_h3.sh ref2va`), autre que la fl2va. */
export const MINIMAX_H3_REF2VA_UNET = "minimax_h3_ref2va_pruned_int8_convrot.safetensors";

/** LoRA Turbo 4 pas de ref2va (`models/loras/`). */
const TURBO_LORA = "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors";
const TURBO_STEPS = 4;
/**
 * LoRA Pika « flex » ref2va de Kijai (`download_minimax_h3.sh pika`) et son échantillonnage :
 * `lcm`, 6 sigmas à la main, `MiniMaxH3SigmaShift` 12 / 3 (réglages des workflows H3 de DENO).
 */
const PIKA_LORA = "pika_h3_flex_ref2va_v1_avg_rank_55_bf16.safetensors";
const PIKA_SIGMAS = "1, 0.972972972973, 0.923076923077, 0.8, 0.571428571429, 0.333333333333, 0";
const PIKA_SHIFT = {video: 12, audio: 3};
/**
 * Attention creuse (`BlockSparseAttention`, sol-attn) : tau 1,3 comme les workflows de DENO,
 * mais dense jusqu'à 70 % du calcul. Plus tôt (20 %, défaut du nœud), les premiers pas en
 * creux dédoublent les personnages et font glisser le décor. Même dès 70 %, une action vers un
 * autre point du décor (monter dans un bateau) a donné des doublons : réglage de brouillon.
 */
const SPARSE_ATTENTION = {tau: 1.3, startPercent: 0.7};
/**
 * Passe 2 de `upscale` (workflows H3 de DENO, `download_minimax_h3.sh dmd`) : latent vidéo agrandi
 * ×2 par l'upscaler 2D de LBH (nœud tiers `MinimaxH3LatentUpscalerNode2D`), puis le dernier pas
 * d'un `simple` 8 pas de la LoRA DMD ref2va (`SplitSigmas` au 7e), `euler`, shift 12 / 3, en
 * attention creuse dès 20 % comme chez DENO (un seul pas, toujours dans la fenêtre).
 */
const UPSCALER = "minimax_h3_latent_upscaler_2d_conv_v1_bf16.safetensors";
const DMD_LORA = "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors";
const DMD_STEPS = 8;
const UPSCALE_SPARSE_START = 0.2;
const FPS = 24;
/**
 * Images de la fin de `continueFrom` reprises au début de la suite, son compris (Motion Context
 * des workflows de DENO). 22 = 17 + 5, une longueur de clip que `MiniMaxH3AddGuide` garde entière.
 */
export const MINIMAX_H3_CONTEXT_FRAMES = 22;

/** Limites du nœud `MiniMaxH3ReferenceToVideo`. */
export const MINIMAX_H3_MAX_REFERENCE_IMAGES = 9;
export const MINIMAX_H3_MAX_REFERENCE_VIDEOS = 3;

/** Pose de `pose` : SDPose sur les personnes trouvées par RT-DETR, puis ControlNet Fun Union. */
export type MiniMaxH3Pose = {
    /**
     * Vidéo dont les squelettes guident le mouvement. Pour `buildMiniMaxH3ReferencePrompt`, nom
     * dans `input` ; pour `generateMiniMaxH3Reference`, chemin local. Lue à sa cadence : la
     * donner à 24 images/s. Plus longue que la vidéo, sa fin est ignorée ; plus courte, sa
     * dernière pose est tenue.
     */
    video: string;
    /** Force du ControlNet : 1 copie la pose, 0,5 garde le rythme mais laisse inventer les gestes. */
    strength: number;
    /** Nombre maximal de personnes suivies dans la vidéo (ignoré avec `drawn`). */
    maxPeople: number;
    /**
     * `video` montre déjà les squelettes (sortie de `generateMiniMaxH3PoseSkeleton`, ou dessin
     * au même format) : elle va droit au ControlNet, sans RT-DETR ni SDPose.
     */
    drawn: boolean;
};

export const MINIMAX_H3_POSE_DEFAULTS = {strength: 1, maxPeople: 2, drawn: false} as const satisfies Omit<MiniMaxH3Pose, "video">;

/** Préfixe des vidéos de squelettes de `generateMiniMaxH3PoseSkeleton`. */
export const MINIMAX_H3_POSE_PREFIX = "video/MiniMax_H3_pose";

/** Fichiers de la pose : ControlNet, détecteur de personnes, SDPose. */
const CONTROLNET_PATCH = "minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors";
const RTDETR = "rt_detr_v4-x-hgnet_fp16.safetensors";
const SDPOSE = "sdpose_wholebody_fp16.safetensors";

/** 1024 × 576 (16:9, 0,59 Mpx), 5 s, 20 pas : la taille des essais sur une 5060 Ti 16 Go. */
export const MINIMAX_H3_REFERENCE_DEFAULTS = {
    referenceImages: [],
    referenceVideos: [],
    referenceSize: "match",
    pose: null,
    width: 1024,
    height: 576,
    seed: 42,
    duration: 5,
    steps: 20,
    turbo: false,
    pika: false,
    sparseAttention: false,
    upscale: false,
    continueFrom: null,
    loras: [],
    unetName: MINIMAX_H3_REF2VA_UNET,
    saveLastFrame: true,
} as const satisfies Omit<MiniMaxH3ReferenceOptions, "prompt">;

export type MiniMaxH3ReferenceOptions = {
    /**
     * Le modèle lit `<Picture n>` (n-ième de `referenceImages`) et `<Video n>`. Le format en six
     * sections (`subject_definitions:`, `summary:`, `retention_analysis:`,
     * `detailed_description:`, `overall_soundscape:`, `non_diegetic_music:`) tient le mieux une
     * scène à plusieurs personnages ; un prompt libre avec une ligne `Audio:` marche aussi. Dire
     * le rôle de chaque vidéo (« Use <Video 1> only for body motion and camera movement »).
     */
    prompt: string;
    /** 0 à 9 images (personnages, objets, lieu). Noms dans `input` ou chemins locaux, comme `pose.video`. */
    referenceImages: string[];
    /**
     * 0 à 3 vidéos (mouvement, caméra, rythme), 2 à 15 s à 24 images/s. Sans un prompt qui dit
     * ce qu'il faut en prendre, la vidéo est recopiée tout entière, décor compris.
     */
    referenceVideos: string[];
    /** `match` réduit les images à la taille de la vidéo ; `max` les garde jusqu'à 2048 px de petit côté (identité plus fidèle, plusieurs fois plus lent). */
    referenceSize: "match" | "max";
    /** Mouvement copié d'une vidéo par ses squelettes (ControlNet pose), `null` sans. */
    pose: MiniMaxH3Pose | null;
    /** Multiples de 32. */
    width: number;
    height: number;
    seed: number;
    /** Secondes à 24 images/s, sur la grille 17k + 5 ; voir `minimaxH3FrameCount`. */
    duration: number;
    /** Pas sans `turbo` ni `pika`. */
    steps: number;
    /** LoRA Turbo ref2va 4 pas : `steps` est ignoré, environ 4 fois plus rapide, plus contrasté, son plus fort. */
    turbo: boolean;
    /**
     * LoRA Pika ref2va, 6 pas (`lcm`, sigmas fixes, shift 12 / 3) : `steps` est ignoré. Environ
     * 1,6 fois plus rapide que 10 pas, même scène à graine égale, son plus fort (~4 LU) sans
     * changer de timbre. Pas avec `turbo`.
     */
    pika: boolean;
    /**
     * Attention creuse (sol-attn, tau 1,3) sur les derniers 30 % du calcul : avec `pika`, 3 pas
     * creux sur 6, 272 s au lieu de 434 s (8 s, 1024 × 576), même scène, son et répliques
     * intacts. Pour les brouillons : sur une scène où la randonneuse monte dans un bateau, elle a
     * fait apparaître des doubles de la randonneuse et du chien, absents sans elle. Demande le
     * nœud `BlockSparseAttention` (cœur de ComfyUI) et un GPU Nvidia ou AMD.
     */
    sparseAttention: boolean;
    /**
     * Seconde passe en double taille : la vidéo de `width` × `height` voit son latent agrandi ×2
     * (upscaler LBH), puis un pas DMD la finit en 2 × `width` × 2 × `height` ; le son de la
     * première passe est gardé tel quel. Essayé en 960 × 544 → 1920 × 1088, 8 s, avec `pika` :
     * passe 1 en 352 s, pas DMD en ~110 s sur 16 Go, détail net, mêmes identités et répliques. Pour
     * un rendu final, sans `sparseAttention` (doublons possibles, voir ce champ). Demande le
     * nœud tiers `MinimaxH3LatentUpscalerNode2D` (LBH) et `download_minimax_h3.sh dmd`, un GPU
     * Nvidia ou AMD. Pas avec `pose`.
     */
    upscale: boolean;
    /**
     * Vidéo dont celle-ci est la suite, dans le même plan (longtake par segments, voir
     * `generateMiniMaxH3Longtake`) : ses `MINIMAX_H3_CONTEXT_FRAMES` dernières images et leur son
     * sont ancrés au début (`MiniMaxH3AddGuide` en frame 0), puis coupés de la vidéo enregistrée,
     * qui se recolle donc bout à bout derrière `continueFrom`. Le prompt doit partir de l'état où
     * `continueFrom` finit (places, poses, cadrage). Nom dans `input` pour
     * `buildMiniMaxH3ReferencePrompt`, chemin local pour `generateMiniMaxH3Reference` ; `null` sans.
     * Nœuds du cœur de ComfyUI seulement.
     */
    continueFrom: string | null;
    /** LoRA MiniMax H3, après la Turbo ou la Pika ; aussi sous la LoRA DMD avec `upscale`. */
    loras: LoRA[];
    /** Nom de fichier dans `models/diffusion_models/` : une diffusion ref2va. */
    unetName: string;
    /** Enregistre aussi la dernière image en PNG, comme `MiniMaxH3Options.saveLastFrame`. */
    saveLastFrame: boolean;
};

/** Préfixe des vidéos ref2va ; la dernière image garde `MINIMAX_H3_LAST_FRAME_PREFIX`. */
export const MINIMAX_H3_REFERENCE_PREFIX = "video/MiniMax_H3_ref";

/** Lève une erreur si les références dépassent les limites du nœud. */
function checkReferences(options: Pick<MiniMaxH3ReferenceOptions, "referenceImages" | "referenceVideos">): void {
    if (options.referenceImages.length > MINIMAX_H3_MAX_REFERENCE_IMAGES) {
        throw new Error(`MiniMax H3 ref2va : ${MINIMAX_H3_MAX_REFERENCE_IMAGES} images de référence au plus, pas ${options.referenceImages.length}`);
    }
    if (options.referenceVideos.length > MINIMAX_H3_MAX_REFERENCE_VIDEOS) {
        throw new Error(`MiniMax H3 ref2va : ${MINIMAX_H3_MAX_REFERENCE_VIDEOS} vidéos de référence au plus, pas ${options.referenceVideos.length}`);
    }
}

/**
 * Lève une erreur si `turbo` et `pika`, ou `upscale` et `pose`, sont demandés ensemble, ou si une
 * suite (`continueFrom`) est trop courte pour garder autant d'images neuves que d'images reprises.
 */
function checkSampling(options: Pick<MiniMaxH3ReferenceOptions, "turbo" | "pika" | "upscale" | "pose" | "continueFrom" | "duration">): void {
    if (options.continueFrom !== null && minimaxH3FrameCount(options.duration) < 2 * MINIMAX_H3_CONTEXT_FRAMES) {
        throw new Error(`MiniMax H3 ref2va : une suite (\`continueFrom\`) dure au moins ${2 * MINIMAX_H3_CONTEXT_FRAMES} images, pas ${minimaxH3FrameCount(options.duration)} (${options.duration} s)`);
    }
    if (options.turbo && options.pika) {
        throw new Error("MiniMax H3 ref2va : `turbo` ou `pika`, pas les deux");
    }
    if (options.upscale && options.pose !== null) {
        throw new Error("MiniMax H3 ref2va : `upscale` ne se combine pas avec `pose`");
    }
}

/**
 * Graphe API des modèles de workflow « MiniMax H3 Reference to Video » (`video_minimax_h3_r2v`)
 * et, avec `pose`, « MiniMax H3 Fun ControlNet Union » (`video_minimax_h3_fun_controlnet_union`).
 *
 * `MiniMaxH3ReferenceToVideo` (8) encode le prompt et les références : les images (`LoadImage`
 * 20…28, entrées `ref_images.ref_image_<i>`) et les vidéos (`LoadVideo` 40… puis
 * `GetVideoComponents` 50…, entrées `ref_videos.ref_video_<i>`, sans leur son). Échantillonnage
 * comme l'i2v : `res_multistep` / `simple`, `BasicGuider` sans CFG. La LoRA Turbo ou Pika (4) puis
 * les `loras` (à partir de 130) suivent la diffusion (3). Avec `pika`, `KSamplerSelect` (10) passe
 * à `lcm`, 11 devient `ManualSigmas` et `MiniMaxH3SigmaShift` (62) se place avant le guide (12).
 * Avec `sparseAttention`, `BlockSparseAttention` (63) est le dernier patch avant le guide, après
 * le shift dont il lit les sigmas. Avec `upscale`, la passe 2 (70 à 82, LoRA de l'utilisateur à
 * partir de 150) reprend le latent de 13 : vidéo agrandie (70, 71), son figé par un masque nul
 * (72, 73), un pas DMD (82) ; 14 décode la vidéo de 82, 15 le son de 13. Avec `pose`, la vidéo (30, 31) passe par
 * RT-DETR (32, 33) et SDPose (34 à 36), ou va droit au ControlNet avec `pose.drawn` ; `MiniMaxH3FunControlNetApply` (61, patch 60) branche
 * les squelettes sur le modèle, après les LoRA. Avec `continueFrom`, 100 à 106 (voir
 * `addContinuation`). Avec `saveLastFrame`, 93 et 94 comme l'i2v.
 *
 * `meta` s'ajoute au `_meta` du nœud 8.
 */
export function buildMiniMaxH3ReferencePrompt(options: MiniMaxH3ReferenceOptions, meta: Record<string, ApiInput> | null = null): ApiPrompt {
    checkReferences(options);
    checkSampling(options);
    const graph: ApiPrompt = {
        "3": {inputs: {unet_name: options.unetName, weight_dtype: "default"}, class_type: "UNETLoader", _meta: {}},
        "5": {inputs: {clip_name: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", type: "minimax", device: "default"}, class_type: "CLIPLoader", _meta: {}},
        "6": {inputs: {vae_name: "minimax_h3_video_vae_int8_convrot.safetensors"}, class_type: "VAELoader", _meta: {}},
        "7": {inputs: {vae_name: "minimax_h3_audio_vae_fp32.safetensors"}, class_type: "VAELoader", _meta: {}},
        "8": {
            inputs: {
                clip: ["5", 0],
                vae: ["6", 0],
                audio_vae: ["7", 0],
                prompt: options.prompt,
                width: options.width,
                height: options.height,
                length: minimaxH3FrameCount(options.duration),
                ref_image_size: options.referenceSize,
            },
            class_type: "MiniMaxH3ReferenceToVideo",
            _meta: {},
        },
        "9": {inputs: {noise_seed: options.seed}, class_type: "RandomNoise", _meta: {}},
        "10": {inputs: {sampler_name: "res_multistep"}, class_type: "KSamplerSelect", _meta: {}},
        "11": {
            inputs: {model: ["3", 0], scheduler: "simple", steps: options.turbo ? TURBO_STEPS : options.steps, denoise: 1},
            class_type: "BasicScheduler",
            _meta: {},
        },
        "12": {inputs: {model: ["3", 0], conditioning: ["8", 0]}, class_type: "BasicGuider", _meta: {}},
        "13": {
            inputs: {noise: ["9", 0], guider: ["12", 0], sampler: ["10", 0], sigmas: ["11", 0], latent_image: ["8", 1]},
            class_type: "SamplerCustomAdvanced",
            _meta: {},
        },
        "14": {inputs: {samples: ["13", 0], vae: ["6", 0]}, class_type: "VAEDecode", _meta: {}},
        "15": {inputs: {samples: ["13", 0], vae: ["7", 0]}, class_type: "VAEDecodeAudio", _meta: {}},
        "16": {inputs: {images: ["14", 0], audio: ["15", 0], fps: FPS}, class_type: "CreateVideo", _meta: {}},
        "17": {
            inputs: {video: ["16", 0], filename_prefix: MINIMAX_H3_REFERENCE_PREFIX, format: "auto", codec: "auto"},
            class_type: "SaveVideo",
            _meta: {title: "Enregistrer la vidéo"},
        },
    };
    const conditioning = graph["8"]!.inputs;

    for (const [i, image] of options.referenceImages.entries()) {
        const id = String(20 + i);
        graph[id] = {inputs: {image}, class_type: "LoadImage", _meta: {title: `<Picture ${i + 1}>`}};
        conditioning[`ref_images.ref_image_${i}`] = [id, 0];
    }
    for (const [i, file] of options.referenceVideos.entries()) {
        const load = String(40 + i);
        const frames = String(50 + i);
        graph[load] = {inputs: {file}, class_type: "LoadVideo", _meta: {title: `<Video ${i + 1}>`}};
        graph[frames] = {inputs: {video: [load, 0]}, class_type: "GetVideoComponents", _meta: {}};
        conditioning[`ref_videos.ref_video_${i}`] = [frames, 0];
    }

    let model = "3";
    if (options.turbo || options.pika) {
        const lora = options.pika ? PIKA_LORA : TURBO_LORA;
        graph["4"] = {inputs: {model: ["3", 0], lora_name: lora, strength_model: 1}, class_type: "LoraLoaderModelOnly", _meta: {}};
        model = "4";
    }
    chainLoras(graph, options.loras, model, "12", 130);
    model = (graph["12"]!.inputs.model as [string, number])[0];

    if (options.pose !== null) {
        const pose = options.pose;
        const skeleton = pose.drawn ? loadPoseVideo(graph, pose.video, "Vidéo des squelettes") : addSkeleton(graph, pose.video, pose.maxPeople);
        graph["60"] = {inputs: {name: CONTROLNET_PATCH}, class_type: "ModelPatchLoader", _meta: {}};
        graph["61"] = {
            inputs: {
                model: [model, 0], model_patch: ["60", 0], vae: ["6", 0], strength: pose.strength,
                start_percent: 0, end_percent: 1, control_video: [skeleton, 0],
            },
            class_type: "MiniMaxH3FunControlNetApply",
            _meta: {},
        };
        model = "61";
    }
    if (options.pika) {
        graph["62"] = {
            inputs: {model: [model, 0], shift_video: PIKA_SHIFT.video, shift_audio: PIKA_SHIFT.audio},
            class_type: "MiniMaxH3SigmaShift",
            _meta: {},
        };
        model = "62";
        graph["10"]!.inputs.sampler_name = "lcm";
        graph["11"] = {inputs: {sigmas: PIKA_SIGMAS}, class_type: "ManualSigmas", _meta: {}};
    } else {
        graph["11"]!.inputs.model = [model, 0];
    }
    if (options.sparseAttention) {
        graph["63"] = {
            inputs: {
                model: [model, 0],
                selection: "sol-attn",
                "selection.tau": SPARSE_ATTENTION.tau,
                start_percent: SPARSE_ATTENTION.startPercent,
                end_percent: 1,
                dense_blocks: "",
                min_tokens: 12288,
                extra_tokens: 256,
                sink_conditioning: "exact_kv_and_rows",
                verbose: false,
            },
            class_type: "BlockSparseAttention",
            _meta: {},
        };
        model = "63";
    }
    graph["12"]!.inputs.model = [model, 0];

    if (options.continueFrom !== null) addContinuation(graph, options.continueFrom);
    if (options.upscale) addUpscalePass(graph, options.loras);

    if (options.saveLastFrame) {
        graph["93"] = {inputs: {image: ["14", 0], batch_index: -1, length: 1}, class_type: "ImageFromBatch", _meta: {title: "Dernière image"}};
        graph["94"] = {
            inputs: {images: ["93", 0], filename_prefix: MINIMAX_H3_LAST_FRAME_PREFIX},
            class_type: "SaveImage",
            _meta: {title: "Enregistrer la dernière image"},
        };
    }

    applyMeta(graph, "8", meta);
    return graph;
}

/**
 * Passe 2 de `upscale` (workflow « R2V 7+1 » de DENO) : sépare le latent AV de 13 (70), agrandit
 * la vidéo ×2 (71), fige le son par un masque nul (72, 73), recolle (74), puis un pas DMD (75 à
 * 82) sur la diffusion 3, la LoRA DMD et les `loras` (150…). Le décodage vidéo (14) lit 82, le
 * son (15) reste celui de 13.
 */
function addUpscalePass(graph: ApiPrompt, loras: LoRA[]): void {
    graph["70"] = {inputs: {av_latent: ["13", 0]}, class_type: "LTXVSeparateAVLatent", _meta: {}};
    graph["71"] = {
        inputs: {
            latent: ["70", 0],
            model_name: UPSCALER,
            mode: "scale by multiplier",
            "mode.scale": 2,
            sharpness: 1,
            align: 32,
            temporal_chunking: "chunked",
            "temporal_chunking.chunk_frames": 32,
            force_unload: true,
            device: "cuda",
            precision: "bf16",
        },
        class_type: "MinimaxH3LatentUpscalerNode2D",
        _meta: {},
    };
    graph["72"] = {inputs: {value: 0, width: 64, height: 64}, class_type: "SolidMask", _meta: {}};
    graph["73"] = {inputs: {samples: ["70", 1], mask: ["72", 0]}, class_type: "SetLatentNoiseMask", _meta: {}};
    graph["74"] = {inputs: {video_latent: ["71", 0], audio_latent: ["73", 0]}, class_type: "LTXVConcatAVLatent", _meta: {}};
    graph["75"] = {inputs: {model: ["3", 0], lora_name: DMD_LORA, strength_model: 1}, class_type: "LoraLoaderModelOnly", _meta: {}};
    graph["76"] = {inputs: {model: ["75", 0], shift_video: PIKA_SHIFT.video, shift_audio: PIKA_SHIFT.audio}, class_type: "MiniMaxH3SigmaShift", _meta: {}};
    chainLoras(graph, loras, "75", "76", 150);
    graph["77"] = {inputs: {model: ["76", 0], scheduler: "simple", steps: DMD_STEPS, denoise: 1}, class_type: "BasicScheduler", _meta: {}};
    graph["78"] = {inputs: {sigmas: ["77", 0], step: DMD_STEPS - 1}, class_type: "SplitSigmas", _meta: {}};
    graph["79"] = {
        inputs: {
            model: ["76", 0],
            selection: "sol-attn",
            "selection.tau": SPARSE_ATTENTION.tau,
            start_percent: UPSCALE_SPARSE_START,
            end_percent: 1,
            dense_blocks: "",
            min_tokens: 12288,
            extra_tokens: 256,
            sink_conditioning: "exact_kv_and_rows",
            verbose: false,
        },
        class_type: "BlockSparseAttention",
        _meta: {},
    };
    graph["80"] = {inputs: {model: ["79", 0], conditioning: ["8", 0]}, class_type: "BasicGuider", _meta: {}};
    graph["81"] = {inputs: {sampler_name: "euler"}, class_type: "KSamplerSelect", _meta: {}};
    graph["82"] = {
        inputs: {noise: ["9", 0], guider: ["80", 0], sampler: ["81", 0], sigmas: ["78", 1], latent_image: ["74", 0]},
        class_type: "SamplerCustomAdvanced",
        _meta: {},
    };
    graph["14"]!.inputs.samples = ["82", 0];
}

/**
 * Suite de `file` : sa vidéo (100, 101), ses `MINIMAX_H3_CONTEXT_FRAMES` dernières images (102)
 * et leur son (103) ancrés en frame 0 par `MiniMaxH3AddGuide` (104), qui alimente le guide (12) ;
 * puis ces images et leur son sont coupés de la sortie (105, 106) avant `CreateVideo` (16). La
 * passe 2 d'`upscale` garde le conditionnement de 8 : ses latents sont à l'autre taille.
 */
function addContinuation(graph: ApiPrompt, file: string): void {
    const seconds = MINIMAX_H3_CONTEXT_FRAMES / FPS;
    graph["100"] = {inputs: {file}, class_type: "LoadVideo", _meta: {title: "Vidéo continuée"}};
    graph["101"] = {inputs: {video: ["100", 0]}, class_type: "GetVideoComponents", _meta: {}};
    graph["102"] = {inputs: {image: ["101", 0], batch_index: -MINIMAX_H3_CONTEXT_FRAMES, length: MINIMAX_H3_CONTEXT_FRAMES}, class_type: "ImageFromBatch", _meta: {title: "Fin de la vidéo continuée"}};
    graph["103"] = {inputs: {audio: ["101", 1], start_index: -seconds, duration: seconds}, class_type: "TrimAudioDuration", _meta: {}};
    graph["104"] = {
        inputs: {positive: ["8", 0], vae: ["6", 0], audio_vae: ["7", 0], latent: ["8", 1], image: ["102", 0], audio: ["103", 0], frame_idx: 0},
        class_type: "MiniMaxH3AddGuide",
        _meta: {},
    };
    graph["12"]!.inputs.conditioning = ["104", 0];
    graph["105"] = {inputs: {image: ["14", 0], batch_index: MINIMAX_H3_CONTEXT_FRAMES, length: 4096}, class_type: "ImageFromBatch", _meta: {title: "Sans les images reprises"}};
    graph["106"] = {inputs: {audio: ["15", 0], start_index: seconds, duration: 3600}, class_type: "TrimAudioDuration", _meta: {}};
    graph["16"]!.inputs.images = ["105", 0];
    graph["16"]!.inputs.audio = ["106", 0];
}

/** `LoadVideo` (30) et ses images (31) ; renvoie le nœud des images. */
function loadPoseVideo(graph: ApiPrompt, file: string, title: string): string {
    graph["30"] = {inputs: {file}, class_type: "LoadVideo", _meta: {title}};
    graph["31"] = {inputs: {video: ["30", 0]}, class_type: "GetVideoComponents", _meta: {}};
    return "31";
}

/** Squelettes d'une vidéo : RT-DETR (32, 33) puis SDPose (34 à 36) ; renvoie le nœud du dessin. */
function addSkeleton(graph: ApiPrompt, file: string, maxPeople: number): string {
    loadPoseVideo(graph, file, "Vidéo de la pose");
    graph["32"] = {inputs: {unet_name: RTDETR, weight_dtype: "default"}, class_type: "UNETLoader", _meta: {}};
    graph["33"] = {
        inputs: {model: ["32", 0], image: ["31", 0], threshold: 0.5, class_name: "person", max_detections: maxPeople},
        class_type: "RTDETR_detect",
        _meta: {},
    };
    graph["34"] = {inputs: {ckpt_name: SDPOSE}, class_type: "CheckpointLoaderSimple", _meta: {}};
    graph["35"] = {
        inputs: {model: ["34", 0], vae: ["34", 2], image: ["31", 0], batch_size: 16, bboxes: ["33", 0]},
        class_type: "SDPoseKeypointExtractor",
        _meta: {},
    };
    graph["36"] = {
        inputs: {
            keypoints: ["35", 0], draw_body: true, draw_hands: true, draw_face: true, draw_feet: true,
            stick_width: 4, face_point_size: 2, score_threshold: 0.5, draw_head: true,
        },
        class_type: "SDPoseDrawKeypoints",
        _meta: {},
    };
    return "36";
}

export type MiniMaxH3PoseSkeletonOptions = {
    /** Vidéo source : nom dans `input` pour le graphe, chemin local pour `generateMiniMaxH3PoseSkeleton`. */
    video: string;
    /** Nombre maximal de personnes suivies. */
    maxPeople: number;
};

/**
 * Graphe qui dessine seulement les squelettes d'une vidéo (RT-DETR puis SDPose, comme `pose`)
 * et les enregistre en vidéo muette (37, 38), à la cadence de la source. `meta` va sur 38.
 */
export function buildMiniMaxH3PoseSkeletonPrompt(options: MiniMaxH3PoseSkeletonOptions, meta: Record<string, ApiInput> | null = null): ApiPrompt {
    const graph: ApiPrompt = {};
    const skeleton = addSkeleton(graph, options.video, options.maxPeople);
    graph["37"] = {inputs: {images: [skeleton, 0], fps: ["31", 2]}, class_type: "CreateVideo", _meta: {}};
    graph["38"] = {
        inputs: {video: ["37", 0], filename_prefix: MINIMAX_H3_POSE_PREFIX, format: "auto", codec: "auto"},
        class_type: "SaveVideo",
        _meta: {title: "Enregistrer les squelettes"},
    };
    applyMeta(graph, "38", meta);
    return graph;
}

/**
 * Envoie la vidéo (chemin local), en dessine les squelettes et enregistre la vidéo des os,
 * réutilisable ensuite en `pose` avec `drawn: true` sans refaire la détection.
 * Renvoie le chemin de la vidéo enregistrée.
 */
export async function generateMiniMaxH3PoseSkeleton(options: MiniMaxH3PoseSkeletonOptions, settings: GenerateSettings = {}): Promise<string> {
    const paths = await runGraphWithUploads([options.video], settings, ([video]) =>
        buildMiniMaxH3PoseSkeletonPrompt({...options, video: video!}, settings.meta ?? null));
    const saved = paths[0];
    if (saved === undefined) throw new Error("MiniMax H3 : aucune vidéo de squelettes renvoyée");
    return saved;
}

/**
 * Envoie les images, les vidéos de référence, la vidéo de la pose et `continueFrom` (chemins locaux), lance le
 * graphe ref2va, attend la fin et enregistre la vidéo avec son son. Renvoie la vidéo d'abord,
 * puis, avec `saveLastFrame`, le PNG de sa dernière image.
 */
export async function generateMiniMaxH3Reference(options: MiniMaxH3ReferenceOptions, settings: GenerateSettings = {}): Promise<string[]> {
    return runMiniMaxH3Reference(options, settings, MINIMAX_H3_REFERENCE_PREFIX);
}

/** `generateMiniMaxH3Reference` avec un autre préfixe de vidéo (`generateMiniMaxH3Longtake`). */
export async function runMiniMaxH3Reference(options: MiniMaxH3ReferenceOptions, settings: GenerateSettings, prefix: string): Promise<string[]> {
    checkReferences(options);
    checkSampling(options);
    const images = options.referenceImages.length;
    const videos = options.referenceVideos.length;
    const paths = [...options.referenceImages, ...options.referenceVideos, options.pose?.video ?? null, options.continueFrom];
    return videoFirst(await runGraphWithUploads(paths, settings, (names) => {
        const graph = buildMiniMaxH3ReferencePrompt({
            ...options,
            referenceImages: names.slice(0, images) as string[],
            referenceVideos: names.slice(images, images + videos) as string[],
            pose: options.pose === null ? null : {...options.pose, video: names[images + videos]!},
            continueFrom: names[images + videos + 1] ?? null,
        }, settings.meta ?? null);
        graph["17"]!.inputs.filename_prefix = prefix;
        return graph;
    }));
}
