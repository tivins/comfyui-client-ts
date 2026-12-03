import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";

import { concatVideos, run } from "./ffmpeg.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("concatVideos", () => {
  test("recolle deux vraies vidéos avec leur son, bout à bout", async () => {
    const directory = await mkdtemp(join(tmpdir(), "concat-"));
    directories.push(directory);
    const inputs = [join(directory, "a.mp4"), join(directory, "b.mp4")];
    for (const [i, input] of inputs.entries()) {
      await run([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", `testsrc=size=64x64:rate=24:duration=${i + 1}`,
        "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=32000:duration=${i + 1}`,
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", input,
      ]);
    }
    const output = join(directory, "out.mp4");

    await concatVideos(inputs, output);

    const frames = await run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", output]);
    expect(Number(frames.trim())).toBe(72);
    const audio = await run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=duration", "-of", "csv=p=0", output]);
    expect(Math.abs(Number(audio.trim()) - 3)).toBeLessThan(0.1);
  });

  test("refuse une liste vide", async () => {
    await expect(concatVideos([], "/tmp/x.mp4")).rejects.toThrow("aucune vidéo");
  });
});
