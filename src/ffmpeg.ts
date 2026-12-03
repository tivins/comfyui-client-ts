/** Lance une commande (ffmpeg, ffprobe) ; renvoie stdout + stderr, ou lève une erreur avec la dernière ligne de stderr. */
export async function run(command: string[]): Promise<string> {
    const process = Bun.spawn(command, {stdout: "pipe", stderr: "pipe"});
    const [stdout, stderr, code] = await Promise.all([
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
        process.exited,
    ]);
    if (code !== 0) {
        throw new Error(`${command[0]} a échoué (${code}) : ${stderr.trim().split("\n").at(-1)}`);
    }
    return stdout + stderr;
}

/**
 * Recolle des vidéos avec leur son, bout à bout, sans transition (filtre `concat` de ffmpeg,
 * réencodé en H.264 CRF 16 et AAC 192 kb/s). Toutes doivent avoir la même taille et une piste son.
 */
export async function concatVideos(inputs: string[], output: string): Promise<void> {
    if (inputs.length === 0) throw new Error("concatVideos : aucune vidéo");
    const streams = inputs.map((_, i) => `[${i}:v][${i}:a]`).join("");
    await run([
        "ffmpeg", "-hide_banner", "-nostats", "-y",
        ...inputs.flatMap((input) => ["-i", input]),
        "-filter_complex", `${streams}concat=n=${inputs.length}:v=1:a=1[v][a]`,
        "-map", "[v]", "-map", "[a]",
        "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
        output,
    ]);
}
