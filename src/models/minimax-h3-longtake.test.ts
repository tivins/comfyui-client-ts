import { describe, expect, test } from "bun:test";

import {
  generateMiniMaxH3Longtake,
  MINIMAX_H3_LONGTAKE_PREFIX,
  type MiniMaxH3LongtakeDeps,
  type MiniMaxH3LongtakeOptions,
} from "./minimax-h3-longtake.ts";
import { MINIMAX_H3_REFERENCE_DEFAULTS, type MiniMaxH3ReferenceOptions } from "./minimax-h3-reference.ts";

const { prompt: _p, duration: _d, continueFrom: _c, pose: _pose, ...base } = { ...MINIMAX_H3_REFERENCE_DEFAULTS, prompt: "" };

const options: MiniMaxH3LongtakeOptions = {
  ...base,
  referenceImages: ["/refs/man.png"],
  seed: 10,
  pika: true,
  segments: [
    { prompt: "seg 1", duration: 7 },
    { prompt: "seg 2", duration: 7 },
    { prompt: "seg 3", duration: 5 },
  ],
};

function fakeDeps() {
  const calls: { options: MiniMaxH3ReferenceOptions; prefix: string }[] = [];
  const joined: { inputs: string[]; output: string }[] = [];
  const deps: MiniMaxH3LongtakeDeps = {
    generate: async (opts, _settings, prefix) => {
      calls.push({ options: opts, prefix });
      const n = calls.length;
      return opts.saveLastFrame ? [`/out/seg${n}.mp4`, `/out/seg${n}_last.png`] : [`/out/seg${n}.mp4`];
    },
    concat: async (inputs, output) => {
      joined.push({ inputs, output });
    },
  };
  return { calls, joined, deps };
}

describe("generateMiniMaxH3Longtake", () => {
  test("chaque segment continue le précédent, graine + n, puis tout est recollé", async () => {
    const { calls, joined, deps } = fakeDeps();

    const result = await generateMiniMaxH3Longtake(options, {}, deps);

    expect(calls.map((c) => c.options.prompt)).toEqual(["seg 1", "seg 2", "seg 3"]);
    expect(calls.map((c) => c.options.duration)).toEqual([7, 7, 5]);
    expect(calls.map((c) => c.options.seed)).toEqual([10, 11, 12]);
    expect(calls.map((c) => c.options.continueFrom)).toEqual([null, "/out/seg1.mp4", "/out/seg2.mp4"]);
    expect(calls.map((c) => c.prefix)).toEqual([1, 2, 3].map((n) => `${MINIMAX_H3_LONGTAKE_PREFIX}_seg${n}`));
    expect(calls.map((c) => c.options.saveLastFrame)).toEqual([false, false, true]);
    expect(calls.every((c) => c.options.pika && c.options.pose === null && c.options.referenceImages[0] === "/refs/man.png")).toBe(true);
    expect(joined).toHaveLength(1);
    expect(joined[0]!.inputs).toEqual(["/out/seg1.mp4", "/out/seg2.mp4", "/out/seg3.mp4"]);
    expect(joined[0]!.output).toMatch(/^\/out\/\d+-MiniMax_H3_longtake\.mp4$/);
    expect(result).toEqual({ video: joined[0]!.output, segments: ["/out/seg1.mp4", "/out/seg2.mp4", "/out/seg3.mp4"], lastFrame: "/out/seg3_last.png" });
  });

  test("un seul segment : pas de recollage", async () => {
    const { joined, deps } = fakeDeps();

    const result = await generateMiniMaxH3Longtake({ ...options, saveLastFrame: false, segments: [{ prompt: "seul", duration: 5 }] }, {}, deps);

    expect(joined).toHaveLength(0);
    expect(result).toEqual({ video: "/out/seg1.mp4", segments: ["/out/seg1.mp4"], lastFrame: null });
  });

  test("refuse avant tout rendu : aucun segment, pose, suite trop courte", async () => {
    const { calls, deps } = fakeDeps();

    await expect(generateMiniMaxH3Longtake({ ...options, segments: [] }, {}, deps)).rejects.toThrow("aucun segment");
    await expect(generateMiniMaxH3Longtake({ ...options, pose: { video: "a.mp4", strength: 1, maxPeople: 1, drawn: false } } as MiniMaxH3LongtakeOptions, {}, deps))
      .rejects.toThrow("`pose`");
    await expect(generateMiniMaxH3Longtake({ ...options, segments: [{ prompt: "a", duration: 7 }, { prompt: "b", duration: 1 }] }, {}, deps))
      .rejects.toThrow("le segment 2 dure 39 images");
    expect(calls).toHaveLength(0);
  });
});
