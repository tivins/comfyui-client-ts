import {basename, dirname, join} from "node:path";

import {type GenerateSettings} from "../client";
import {concatVideos} from "../ffmpeg";
import {minimaxH3FrameCount} from "./minimax-h3";
import {MINIMAX_H3_CONTEXT_FRAMES, runMiniMaxH3Reference, type MiniMaxH3ReferenceOptions} from "./minimax-h3-reference";

/** Un segment du plan : son prompt (six sections) et sa durée en secondes, images reprises comprises. */
export type MiniMaxH3LongtakeSegment = {
    /**
     * Prompt du segment, comme `MiniMaxH3ReferenceOptions.prompt`. À partir du 2e segment, il
     * part de l'état où le segment précédent finit (places, poses, objets en main, cadrage) et
     * garde `[Shot 1]` seul : c'est le même plan. Les répliques après ~1,8 s (le début est repris).
     */
    prompt: string;
    /**
     * Secondes sur la grille 17k + 5. À partir du 2e segment, les `MINIMAX_H3_CONTEXT_FRAMES`
     * premières images (0,92 s) sont reprises puis coupées : un segment de 7 s en ajoute 6,4.
     */
    duration: number;
};

export type MiniMaxH3LongtakeOptions = Omit<MiniMaxH3ReferenceOptions, "prompt" | "duration" | "continueFrom" | "pose"> & {
    segments: MiniMaxH3LongtakeSegment[];
};

/** Préfixe des segments : `<préfixe>_seg<n>` ; la vidéo recollée s'appelle `<horodatage>-MiniMax_H3_longtake.mp4`. */
export const MINIMAX_H3_LONGTAKE_PREFIX = "video/MiniMax_H3_longtake";

export type MiniMaxH3Longtake = {
    /** Tous les segments recollés (le seul segment s'il n'y en a qu'un). */
    video: string;
    /** Chaque segment, sans ses images reprises, dans l'ordre. */
    segments: string[];
    /** Dernière image du dernier segment, avec `saveLastFrame`. */
    lastFrame: string | null;
};

export type MiniMaxH3LongtakeDeps = {
    generate: typeof runMiniMaxH3Reference;
    concat: typeof concatVideos;
};

const DEPS: MiniMaxH3LongtakeDeps = {generate: runMiniMaxH3Reference, concat: concatVideos};

/**
 * Longtake par segments (workflow « Longtake Segment » de DENO, avec les seuls nœuds du cœur) :
 * un plan sans coupe plus long qu'une génération. Chaque segment est un rendu ref2va dont le
 * début reprend la fin du précédent (`continueFrom`), mouvement et son compris ; les segments,
 * coupés de leurs images reprises, sont recollés bout à bout par ffmpeg.
 *
 * Le segment n prend la graine `seed + n - 1` ; les autres réglages valent pour tous. Essayé sur
 * 3 × 7 s (20 s, 960 × 544, `pika`) : un seul plan, identités tenues, répliques exactes, raccords
 * presque invisibles (un petit saut de la queue du chien) ; environ 6 min par segment sur 16 Go.
 * Refaire un segment oblige à refaire tous ceux d'après. Pas de `pose`.
 */
export async function generateMiniMaxH3Longtake(
    options: MiniMaxH3LongtakeOptions,
    settings: GenerateSettings = {},
    deps: MiniMaxH3LongtakeDeps = DEPS,
): Promise<MiniMaxH3Longtake> {
    if (options.segments.length === 0) throw new Error("MiniMax H3 longtake : aucun segment");
    if ((options as {pose?: unknown}).pose != null) {
        throw new Error("MiniMax H3 longtake : `pose` n'est pas pris en charge");
    }
    // Vérifié avant le premier rendu, pour ne pas perdre des minutes de GPU.
    for (const [i, segment] of options.segments.entries()) {
        const frames = minimaxH3FrameCount(segment.duration);
        if (i > 0 && frames < 2 * MINIMAX_H3_CONTEXT_FRAMES) {
            throw new Error(`MiniMax H3 longtake : le segment ${i + 1} dure ${frames} images, il en faut au moins ${2 * MINIMAX_H3_CONTEXT_FRAMES}`);
        }
    }
    const segments: string[] = [];
    let lastFrame: string | null = null;
    for (const [i, segment] of options.segments.entries()) {
        const last = i === options.segments.length - 1;
        settings.logger?.log(`[comfyui] longtake : segment ${i + 1} / ${options.segments.length}`);
        const files = await deps.generate({
            ...options,
            prompt: segment.prompt,
            duration: segment.duration,
            seed: options.seed + i,
            pose: null,
            continueFrom: segments.at(-1) ?? null,
            saveLastFrame: options.saveLastFrame && last,
        }, settings, `${MINIMAX_H3_LONGTAKE_PREFIX}_seg${i + 1}`);
        const video = files[0];
        if (video === undefined) throw new Error(`MiniMax H3 longtake : aucune vidéo pour le segment ${i + 1}`);
        segments.push(video);
        if (last) lastFrame = files[1] ?? null;
    }
    if (segments.length === 1) return {video: segments[0]!, segments, lastFrame};
    const video = join(dirname(segments[0]!), `${Date.now()}-${basename(MINIMAX_H3_LONGTAKE_PREFIX)}.mp4`);
    await deps.concat(segments, video);
    settings.logger?.log(`[comfyui] longtake recollé`, video);
    return {video, segments, lastFrame};
}
