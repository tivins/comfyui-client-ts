import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";

import {
  buildMiniMaxH3PoseSkeletonPrompt,
  buildMiniMaxH3ReferencePrompt,
  generateMiniMaxH3PoseSkeleton,
  generateMiniMaxH3Reference,
  MINIMAX_H3_CONTEXT_FRAMES,
  MINIMAX_H3_POSE_DEFAULTS,
  MINIMAX_H3_POSE_PREFIX,
  MINIMAX_H3_REF2VA_UNET,
  MINIMAX_H3_REFERENCE_DEFAULTS,
  MINIMAX_H3_REFERENCE_PREFIX,
  type MiniMaxH3ReferenceOptions,
} from "./minimax-h3-reference.ts";

const options: MiniMaxH3ReferenceOptions = {
  ...MINIMAX_H3_REFERENCE_DEFAULTS,
  referenceImages: ["man.png", "dog.png"],
  prompt: "<Picture 1> is the fisherman. <Picture 2> is the dog.",
  seed: 7,
};

const originalFetch = globalThis.fetch;
const directories: string[] = [];

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("buildMiniMaxH3ReferencePrompt", () => {
  test("branche les images dans l'ordre, la taille, la durée et la graine", () => {
    const graph = buildMiniMaxH3ReferencePrompt(options);
    const r2v = graph["8"]?.inputs;

    expect(graph["8"]?.class_type).toBe("MiniMaxH3ReferenceToVideo");
    expect(r2v?.prompt).toBe(options.prompt);
    expect([r2v?.width, r2v?.height, r2v?.length, r2v?.ref_image_size]).toEqual([1024, 576, 124, "match"]);
    expect(graph["20"]?.inputs.image).toBe("man.png");
    expect(graph["21"]?.inputs.image).toBe("dog.png");
    expect(r2v?.["ref_images.ref_image_0"]).toEqual(["20", 0]);
    expect(r2v?.["ref_images.ref_image_1"]).toEqual(["21", 0]);
    expect(r2v?.["ref_videos.ref_video_0"]).toBeUndefined();
    expect(graph["9"]?.inputs.noise_seed).toBe(7);
    expect(graph["3"]?.inputs.unet_name).toBe(MINIMAX_H3_REF2VA_UNET);
    expect(graph["11"]?.inputs.steps).toBe(20);
    expect(graph["11"]?.inputs.model).toEqual(["3", 0]);
    expect(graph["12"]?.inputs.model).toEqual(["3", 0]);
    expect(graph["17"]?.inputs.filename_prefix).toBe(MINIMAX_H3_REFERENCE_PREFIX);
    expect(graph["94"]?.class_type).toBe("SaveImage");
    expect(graph["4"]).toBeUndefined();
    expect(graph["61"]).toBeUndefined();
  });

  test("branche les vidéos de référence sans leur son", () => {
    const graph = buildMiniMaxH3ReferencePrompt({ ...options, referenceVideos: ["motion.mp4"] });

    expect(graph["40"]?.class_type).toBe("LoadVideo");
    expect(graph["40"]?.inputs.file).toBe("motion.mp4");
    expect(graph["50"]?.inputs.video).toEqual(["40", 0]);
    expect(graph["8"]?.inputs["ref_videos.ref_video_0"]).toEqual(["50", 0]);
    expect(graph["8"]?.inputs["ref_video_audios.ref_video_audio_0"]).toBeUndefined();
  });

  test("Turbo 4 pas, puis les LoRA, puis le ControlNet de pose", () => {
    const graph = buildMiniMaxH3ReferencePrompt({
      ...options,
      turbo: true,
      loras: [{ model: "style.safetensors", weight: 0.5 }],
      pose: { ...MINIMAX_H3_POSE_DEFAULTS, video: "dance.mp4", strength: 0.5 },
    });

    expect(graph["4"]?.inputs.lora_name).toBe("minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors");
    expect(graph["130"]?.inputs.model).toEqual(["4", 0]);
    expect(graph["61"]?.class_type).toBe("MiniMaxH3FunControlNetApply");
    expect(graph["61"]?.inputs.model).toEqual(["130", 0]);
    expect(graph["61"]?.inputs.strength).toBe(0.5);
    expect(graph["61"]?.inputs.control_video).toEqual(["36", 0]);
    expect(graph["30"]?.inputs.file).toBe("dance.mp4");
    expect(graph["33"]?.inputs.max_detections).toBe(2);
    expect(graph["11"]?.inputs.model).toEqual(["61", 0]);
    expect(graph["12"]?.inputs.model).toEqual(["61", 0]);
    expect(graph["11"]?.inputs.steps).toBe(4);
  });

  test("Pika 6 pas : LoRA, lcm, sigmas à la main, shift 12/3 après les LoRA et la pose", () => {
    const graph = buildMiniMaxH3ReferencePrompt({
      ...options,
      pika: true,
      steps: 30,
      loras: [{ model: "style.safetensors", weight: 0.5 }],
      pose: { ...MINIMAX_H3_POSE_DEFAULTS, video: "dance.mp4" },
    });

    expect(graph["4"]?.inputs.lora_name).toBe("pika_h3_flex_ref2va_v1_avg_rank_55_bf16.safetensors");
    expect(graph["130"]?.inputs.model).toEqual(["4", 0]);
    expect(graph["61"]?.inputs.model).toEqual(["130", 0]);
    expect(graph["62"]?.class_type).toBe("MiniMaxH3SigmaShift");
    expect(graph["62"]?.inputs).toEqual({ model: ["61", 0], shift_video: 12, shift_audio: 3 });
    expect(graph["12"]?.inputs.model).toEqual(["62", 0]);
    expect(graph["10"]?.inputs.sampler_name).toBe("lcm");
    expect(graph["11"]?.class_type).toBe("ManualSigmas");
    expect(String(graph["11"]?.inputs.sigmas).split(",")).toHaveLength(7);
    expect(graph["13"]?.inputs.sigmas).toEqual(["11", 0]);
  });

  test("attention creuse : dernier patch avant le guide, après le shift Pika", () => {
    const graph = buildMiniMaxH3ReferencePrompt({ ...options, pika: true, sparseAttention: true });

    expect(graph["63"]?.class_type).toBe("BlockSparseAttention");
    expect(graph["63"]?.inputs).toMatchObject({
      model: ["62", 0],
      selection: "sol-attn",
      "selection.tau": 1.3,
      start_percent: 0.7,
      end_percent: 1,
      sink_conditioning: "exact_kv_and_rows",
    });
    expect(graph["12"]?.inputs.model).toEqual(["63", 0]);
  });

  test("attention creuse sans Pika : après les LoRA, le planificateur garde le modèle dense", () => {
    const graph = buildMiniMaxH3ReferencePrompt({ ...options, sparseAttention: true, loras: [{ model: "style.safetensors", weight: 0.5 }] });

    expect(graph["63"]?.inputs.model).toEqual(["130", 0]);
    expect(graph["12"]?.inputs.model).toEqual(["63", 0]);
    expect(graph["11"]?.inputs.model).toEqual(["130", 0]);
  });

  test("sans attention creuse : pas de nœud 63", () => {
    expect(buildMiniMaxH3ReferencePrompt(options)["63"]).toBeUndefined();
  });

  test("upscale : latent vidéo ×2, son figé, un pas DMD, vidéo décodée de la passe 2 et son de la passe 1", () => {
    const graph = buildMiniMaxH3ReferencePrompt({ ...options, width: 960, height: 544, pika: true, sparseAttention: true, upscale: true });

    expect(graph["8"]?.inputs).toMatchObject({ width: 960, height: 544 });
    expect(graph["70"]?.inputs.av_latent).toEqual(["13", 0]);
    expect(graph["71"]?.class_type).toBe("MinimaxH3LatentUpscalerNode2D");
    expect(graph["71"]?.inputs).toMatchObject({ latent: ["70", 0], mode: "scale by multiplier", "mode.scale": 2 });
    expect(graph["72"]?.inputs.value).toBe(0);
    expect(graph["73"]?.inputs).toEqual({ samples: ["70", 1], mask: ["72", 0] });
    expect(graph["74"]?.inputs).toEqual({ video_latent: ["71", 0], audio_latent: ["73", 0] });
    expect(graph["75"]?.inputs).toMatchObject({ model: ["3", 0], lora_name: "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors" });
    expect(graph["76"]?.inputs).toMatchObject({ model: ["75", 0], shift_video: 12, shift_audio: 3 });
    expect(graph["77"]?.inputs).toMatchObject({ model: ["76", 0], scheduler: "simple", steps: 8 });
    expect(graph["78"]?.inputs).toEqual({ sigmas: ["77", 0], step: 7 });
    expect(graph["79"]?.inputs).toMatchObject({ model: ["76", 0], start_percent: 0.2, "selection.tau": 1.3 });
    expect(graph["80"]?.inputs).toEqual({ model: ["79", 0], conditioning: ["8", 0] });
    expect(graph["81"]?.inputs.sampler_name).toBe("euler");
    expect(graph["82"]?.inputs).toEqual({ noise: ["9", 0], guider: ["80", 0], sampler: ["81", 0], sigmas: ["78", 1], latent_image: ["74", 0] });
    expect(graph["14"]?.inputs.samples).toEqual(["82", 0]);
    expect(graph["15"]?.inputs.samples).toEqual(["13", 0]);
    expect(graph["12"]?.inputs.model).toEqual(["63", 0]);
  });

  test("upscale : les LoRA de l'utilisateur passent aussi sous la LoRA DMD", () => {
    const graph = buildMiniMaxH3ReferencePrompt({ ...options, upscale: true, loras: [{ model: "style.safetensors", weight: 0.5 }] });

    expect(graph["130"]?.inputs.model).toEqual(["3", 0]);
    expect(graph["150"]?.inputs).toMatchObject({ model: ["75", 0], lora_name: "style.safetensors", strength_model: 0.5 });
    expect(graph["76"]?.inputs.model).toEqual(["150", 0]);
  });

  test("sans upscale : pas de passe 2", () => {
    const graph = buildMiniMaxH3ReferencePrompt(options);

    expect(graph["70"]).toBeUndefined();
    expect(graph["82"]).toBeUndefined();
    expect(graph["14"]?.inputs.samples).toEqual(["13", 0]);
  });

  test("refuse upscale avec pose", () => {
    const pose = { ...MINIMAX_H3_POSE_DEFAULTS, video: "dance.mp4" };
    expect(() => buildMiniMaxH3ReferencePrompt({ ...options, upscale: true, pose })).toThrow("`upscale` ne se combine pas avec `pose`");
  });

  test("refuse turbo et pika ensemble", () => {
    expect(() => buildMiniMaxH3ReferencePrompt({ ...options, turbo: true, pika: true })).toThrow("pas les deux");
  });

  test("sans référence ni pose : texte → vidéo sur la diffusion ref2va", () => {
    const graph = buildMiniMaxH3ReferencePrompt({ ...MINIMAX_H3_REFERENCE_DEFAULTS, prompt: "A cat.", saveLastFrame: false });

    expect(Object.keys(graph["8"]!.inputs).some((key) => key.includes("."))).toBe(false);
    expect(graph["93"]).toBeUndefined();
  });

  test("refuse plus de 9 images ou de 3 vidéos", () => {
    expect(() => buildMiniMaxH3ReferencePrompt({ ...options, referenceImages: Array(10).fill("a.png") })).toThrow("9 images");
    expect(() => buildMiniMaxH3ReferencePrompt({ ...options, referenceVideos: Array(4).fill("a.mp4") })).toThrow("3 vidéos");
  });

  test("continueFrom : 22 dernières images et leur son ancrés en frame 0, puis coupés de la sortie", () => {
    const graph = buildMiniMaxH3ReferencePrompt({ ...options, duration: 7, continueFrom: "prev.mp4" });

    expect(graph["100"]?.inputs.file).toBe("prev.mp4");
    expect(graph["101"]?.inputs.video).toEqual(["100", 0]);
    expect(graph["102"]?.inputs).toEqual({ image: ["101", 0], batch_index: -22, length: 22 });
    expect(graph["103"]?.inputs).toEqual({ audio: ["101", 1], start_index: -22 / 24, duration: 22 / 24 });
    expect(graph["104"]?.class_type).toBe("MiniMaxH3AddGuide");
    expect(graph["104"]?.inputs).toEqual({
      positive: ["8", 0], vae: ["6", 0], audio_vae: ["7", 0], latent: ["8", 1], image: ["102", 0], audio: ["103", 0], frame_idx: 0,
    });
    expect(graph["12"]?.inputs.conditioning).toEqual(["104", 0]);
    expect(graph["105"]?.inputs).toMatchObject({ image: ["14", 0], batch_index: 22 });
    expect(graph["106"]?.inputs).toMatchObject({ audio: ["15", 0], start_index: 22 / 24 });
    expect(graph["16"]?.inputs).toMatchObject({ images: ["105", 0], audio: ["106", 0] });
    expect(graph["93"]?.inputs.image).toEqual(["14", 0]);
    expect(MINIMAX_H3_CONTEXT_FRAMES).toBe(22);
  });

  test("continueFrom avec upscale : la passe 2 garde le conditionnement de 8 et la coupe lit la vidéo de 82", () => {
    const graph = buildMiniMaxH3ReferencePrompt({ ...options, upscale: true, continueFrom: "prev.mp4" });

    expect(graph["12"]?.inputs.conditioning).toEqual(["104", 0]);
    expect(graph["80"]?.inputs.conditioning).toEqual(["8", 0]);
    expect(graph["14"]?.inputs.samples).toEqual(["82", 0]);
    expect(graph["105"]?.inputs.image).toEqual(["14", 0]);
  });

  test("sans continueFrom : pas de nœud 100 à 106", () => {
    const graph = buildMiniMaxH3ReferencePrompt(options);

    for (const id of ["100", "101", "102", "103", "104", "105", "106"]) expect(graph[id]).toBeUndefined();
    expect(graph["12"]?.inputs.conditioning).toEqual(["8", 0]);
    expect(graph["16"]?.inputs.images).toEqual(["14", 0]);
  });

  test("refuse une suite trop courte pour garder autant d'images neuves que reprises", () => {
    expect(() => buildMiniMaxH3ReferencePrompt({ ...options, duration: 1.5, continueFrom: "prev.mp4" })).toThrow("au moins 44 images");
    expect(() => buildMiniMaxH3ReferencePrompt({ ...options, duration: 2.3, continueFrom: "prev.mp4" })).not.toThrow();
  });

  test("ajoute meta au nœud 8", () => {
    expect(buildMiniMaxH3ReferencePrompt(options, { run: "a" })["8"]?._meta.run).toBe("a");
  });
});

describe("pose dessinée et squelettes", () => {
  test("avec drawn, la vidéo va droit au ControlNet, sans RT-DETR ni SDPose", () => {
    const graph = buildMiniMaxH3ReferencePrompt({
      ...options,
      pose: { ...MINIMAX_H3_POSE_DEFAULTS, video: "bones.mp4", drawn: true },
    });

    expect(graph["30"]?.inputs.file).toBe("bones.mp4");
    expect(graph["61"]?.inputs.control_video).toEqual(["31", 0]);
    for (const id of ["32", "33", "34", "35", "36"]) expect(graph[id]).toBeUndefined();
  });

  test("le graphe des squelettes dessine et enregistre une vidéo muette à la cadence de la source", () => {
    const graph = buildMiniMaxH3PoseSkeletonPrompt({ video: "dance.mp4", maxPeople: 1 }, { source: "dance" });

    expect(graph["30"]?.inputs.file).toBe("dance.mp4");
    expect(graph["33"]?.inputs.max_detections).toBe(1);
    expect(graph["37"]?.inputs).toEqual({ images: ["36", 0], fps: ["31", 2] });
    expect(graph["38"]?.inputs.filename_prefix).toBe(MINIMAX_H3_POSE_PREFIX);
    expect(graph["38"]?._meta).toMatchObject({ source: "dance" });
    expect(Object.values(graph).some((node) => node.class_type === "MiniMaxH3FunControlNetApply")).toBe(false);
  });

  test("generateMiniMaxH3PoseSkeleton envoie la vidéo et renvoie la vidéo des os", async () => {
    const outputDir = await mkdtemp(join(tmpdir(), "minimax-h3-pose-"));
    directories.push(outputDir);
    const video = join(outputDir, "dance.mp4");
    await Bun.write(video, new Uint8Array([1]));
    let postedPrompt = "";

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/upload/image")) return Response.json({ name: "up1", subfolder: "" });
      if (url.endsWith("/prompt")) {
        postedPrompt = String(init?.body);
        return Response.json({ prompt_id: "abc" });
      }
      if (url.endsWith("/history/abc")) {
        return Response.json({
          abc: {
            status: { completed: true, status_str: "success" },
            outputs: { "38": { images: [{ filename: "bones.mp4", subfolder: "video", type: "output" }] } },
          },
        });
      }
      if (url.startsWith("http://127.0.0.1:9/view?")) return new Response(new Uint8Array([4, 5]));
      throw new Error(`requête inattendue : ${url}`);
    }) as typeof fetch;

    const path = await generateMiniMaxH3PoseSkeleton({ video, maxPeople: 2 }, { server: "http://127.0.0.1:9", outputDir });

    expect(JSON.parse(postedPrompt).prompt["30"].inputs.file).toBe("up1");
    expect(path).toEndWith("-bones.mp4");
  });
});

describe("generateMiniMaxH3Reference", () => {
  test("envoie images, vidéos, pose et continueFrom dans l'ordre, puis renvoie la vidéo d'abord", async () => {
    const outputDir = await mkdtemp(join(tmpdir(), "minimax-h3-ref-"));
    directories.push(outputDir);
    const files = ["man.png", "motion.mp4", "dance.mp4", "prev.mp4"].map((name) => join(outputDir, name));
    for (const file of files) await Bun.write(file, new Uint8Array([1]));
    let postedPrompt = "";
    let uploads = 0;

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/upload/image")) {
        uploads += 1;
        return Response.json({ name: `up${uploads}`, subfolder: "" });
      }
      if (url.endsWith("/prompt")) {
        postedPrompt = String(init?.body);
        return Response.json({ prompt_id: "abc" });
      }
      if (url.endsWith("/history/abc")) {
        return Response.json({
          abc: {
            status: { completed: true, status_str: "success" },
            outputs: {
              "94": { images: [{ filename: "clip_last.png", subfolder: "video", type: "output" }] },
              "17": { images: [{ filename: "clip.mp4", subfolder: "video", type: "output" }] },
            },
          },
        });
      }
      if (url.startsWith("http://127.0.0.1:9/view?")) {
        return new Response(new Uint8Array([4, 5]));
      }
      throw new Error(`requête inattendue : ${url}`);
    }) as typeof fetch;

    const paths = await generateMiniMaxH3Reference(
      {
        ...options,
        referenceImages: [files[0]!],
        referenceVideos: [files[1]!],
        pose: { ...MINIMAX_H3_POSE_DEFAULTS, video: files[2]! },
        duration: 7,
        continueFrom: files[3]!,
      },
      { server: "http://127.0.0.1:9", outputDir },
    );

    const graph = JSON.parse(postedPrompt).prompt as Record<string, { inputs: Record<string, unknown> }>;
    expect(graph["20"]?.inputs.image).toBe("up1");
    expect(graph["40"]?.inputs.file).toBe("up2");
    expect(graph["30"]?.inputs.file).toBe("up3");
    expect(graph["100"]?.inputs.file).toBe("up4");
    expect(graph["17"]?.inputs.filename_prefix).toBe(MINIMAX_H3_REFERENCE_PREFIX);
    expect(paths[0]).toEndWith("-clip.mp4");
    expect(paths[1]).toEndWith("-clip_last.png");
  });
});
