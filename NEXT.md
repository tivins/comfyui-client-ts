# Reprise — comfyui-client-ts (2026-12-03)

## Où j'en suis
- 0.31.0 (`generateMiniMaxH3Reference`) commitée et taguée, pas poussée.
- 0.26.0 (`MiniMaxH3Options.loras`) pas essayée sur le serveur.
- Publié sur GitHub (`tivins/comfyui-client-ts`, remote `github`) depuis 0.26.1 ; `origin` reste le VPS.
- 0.25.0 (`generateMiniMaxH3Image`, ComfyUI ≥ 0.45) poussée avec les tags `v0.24.0`, `v0.24.1`, `v0.25.0`. Branchée dans llm-multi-ts 0.33.0 (`"model": "minimax-h3-image"`).
- ComfyUI 0.45.3 (2026-11-13) : Krea 2, MiniMax H3 Image, H3 vidéo (481 s, inchangé) et Music 3 (60 s en 138 s) vérifiés ; Qwen, FLUX 3 Klein, SeedVR2 et l'interpolation pas encore. Essais dans `output/comfy-0.45/`.

## En attente de toi
- [ ] Lyrics générées par LLM local : des didascalies `(Guitars chug)` sont chantées. Conseils donnés le 2026-10-18 (règles de lyrics dans le prompt, filtre qui retire `(…)` et les tags hors liste, schéma JSON en sections avec `tag` en enum, ou deux appels lyrics → caption). Rien codé. À décider : quoi faire, et où (projet du prompt LLM, ou un `sanitizeLyrics` ici).
- [ ] Idée « voix » (John, June…) : description en anglais injectée telle quelle par le code dans la ligne `Vocal Gender & Timbre` (Singer A/B), le reste des Vocal Details écrit par le LLM. MiniMax Music 3 n'a pas de voix de référence : la voix variera d'un morceau à l'autre. À tester sur 3–4 morceaux avant de bâtir la bibliothèque.

## Prochaines étapes
- Pas H3 vidéo : l'utilisateur garde 10 pas pour les brouillons et les vidéos sans son (défaut de la lib inchangé, 20). Tests approfondis plus tard (2e scène avec mouvement de corps, `output/h3-steps/bench.ts`).
- MiniMax H3 ref2va (`MiniMaxH3ReferenceToVideo`, `MiniMaxH3AddGuide`) : diffusion int8 + LoRA Turbo 4 pas sur forge (`download_minimax_h3.sh ref2va`). Essai A réussi (`output/minimax-h3-ref/`, 2 images, 1024×576, 20 pas, 591 s) : identités tenues, réplique exacte. Essai B Turbo 4 pas : 134 s, même scène, plus contrasté, détails un peu lissés, son à −0,5 dB crête (A : −6,6). Essai D (vidéo A en `ref_video` + 2 nouvelles images, Turbo, 470 s) : la vidéo a tout recopié. D2, prompt « <Video 1> seulement pour le mouvement, l'homme et le chien sont remplacés par… » : personnages remplacés, mouvement et caméra repris, réplique exacte ; mais le port de A reste en fond malgré le prompt. ControlNet pose (`output/minimax-h3-cn/`, Turbo, 170–320 s) : marche bien, décor propre ; chevalier, grizzly, couple avec refs (rôles bien attribués) ; SDPose perd le squelette de dos ou bras croisés, les corps fusionnent quand deux danseurs se masquent ; force 0,5 = mouvement plus libre. Suite : prompts à la manière de HyperFlow (« <Picture n> is X: keep … exactly », lieu en référence, actions minutées) ; prolonger un personnage avec la vidéo précédente ; repérage HyperFlow H3 Flash int8 (BennyDaBall, 16 Go, 6 pas, 2 custom nodes à relire). `generateMiniMaxH3Reference` (refs, vidéos, pose) faite en 0.31.0, branchée dans llm-multi-ts 0.51.0 ; pas d'ancrage d'une image de départ (`MiniMaxH3AddGuide`) ni du son des vidéos de référence.
- Workflows H3 de DENO (denomcp.com, copiés dans `/data/tmp/deno/`) à exploiter. Prompt en 6 sections (`subject_definitions` → `non_diegetic_music`, `<d>[English]…</d>`, `[at 7.5s]`) essayé sur la scène B (essai E, `output/minimax-h3-ref/`) : cadrage plus large et plus fidèle, gain modeste. Essai F (3 personnages, 2 locuteurs, lieu en référence, 8 s, 10 pas sans Turbo, ~11 min) : 6 sections nettement meilleur (texte exact, un seul plan stable, lieu tenu, son propre) mais la dernière action minutée (6,5 s) n'est pas faite. Adopté dans llm-multi-ts 0.56.0 (prompt du LLM pour les vidéos depuis références). LoRA Pika : option `pika` de `generateMiniMaxH3Reference` (0.34.0). Ensuite : `BlockSparseAttention` (cœur, version ComfyUI à vérifier) ; 544p → upscale latent ×2 (nœud LBH) → 1 pas DMD à 1088p ; longtake par segments (Motion Context, GPL). Nœuds tiers à relire avant install.
- MiniMax H3 (int8 par défaut depuis 0.29.0), à essayer : une LoRA en int8 (casse le mouvement en NVFP4) ; int8 Turbo comme brouillon de l'int8 complet, sur 2–3 autres images.
- `TODO.md` : lire les métadonnées mp4 via le graphe d'API (un vieux mp4 de `ComfyUI/input` les porte dans le tag `comment`, format VideoHelperSuite).
  - Attendu aussi par diffusion_explorer (2026-10-21) : son `bun scan` indexe les vidéos sans provenance tant que ce lecteur manque.
- Peut-être une fonction `generateKrea2Inpaint` si la retouche locale finit par marcher (pour l'instant, non).
- Demandé par flow_editor, et aussi par llm-multi-ts : un `signal` pour vraiment arrêter une génération (`POST /interrupt`).
  - Précisé par llm-multi-ts (2026-10-21) : sa lib `Media` (pour llm-chat-ts, l'utilisateur annule une image) passe déjà un `AbortSignal` et rejette tout de suite, mais le rendu continue sur le serveur. Il faudrait `GenerateSettings.signal` : à l'abort, retirer le prompt de la file (`POST /queue` `delete`) s'il attend, `POST /interrupt` s'il tourne, puis rejeter avec `signal.reason`. llm-multi-ts n'aura qu'à le passer dans `settings` (`src/lib/media.ts`, `generate`).
- Piste de llm-multi-ts (2026-10-18, rien décidé) : le délai de `waitForHistory` est fixe (30 min, `TIMEOUT_MS`, `client.ts:12`) et compte depuis l'envoi, attente dans la file ComfyUI comprise. Interroger `/queue` dirait si le job attend ou s'il tourne, et permettrait de ne compter que le temps d'exécution.

## Rappels
- Brouillon H3 ref2va : sans Turbo, 10 pas. La LoRA Turbo abîme le son (avis de l'utilisateur, 2026-12-03).
- H3 vidéo int8, 5 s : ~25 s/pas en 768² (+55 s fixes), ~14 s/pas en 640² (+35 s).
- À suivre : [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) (leejet, sur ggml comme llama.cpp) : binaire compilé, GGUF, Qwen-Image, Z-Image, Wan 2.2, Flux 2 ; pas de MiniMax ni de musique. Alternative légère possible à ComfyUI pour un modèle courant (PC 8 Go, guichet).
- Les fichiers générés sont dans `output/` (ignoré par git) ; ils s'écoutent avec la page de `/data/media/localGeneration`.
- MiniMax H3 vidéo : la NVFP4 vient d'un dépôt communautaire (`lilcheaty/MiniMax-H3-NVFP4`) ; l'encodeur, les VAE et l'int8 de Comfy-Org (téléchargée sur forge) sont officiels.
- Un graphe identique au précédent est servi par le cache de ComfyUI : avec `deleteFromServer`, son fichier a déjà été effacé, et `runGraph` lève une erreur qui le dit. Changer la graine.
- `KREA2_DEFAULTS` porte `loras` et `batchSize` : flow_editor a 2 tests en échec et une erreur de typage à cause de ça (noté dans son NEXT.md).
- Publier une version : tag annoté `v<version>`, puis `git push --follow-tags origin master` et `git push --follow-tags github master`. Ailleurs : `github:tivins/comfyui-client-ts#v<version>`.
