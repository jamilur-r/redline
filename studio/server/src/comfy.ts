import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.ts";

const COMFY = config.COMFY_URL.replace(/\/$/, "");
const CLIENT_ID = "redline-studio";
const WIDTH = 1024;
const HEIGHT = 576;

interface ComfyImage {
  filename: string;
  subfolder?: string;
  type?: string;
}

function graph(prompt: string, seed: number) {
  return {
    "1": {
      class_type: "UNETLoader",
      inputs: {
        unet_name: "z_image_turbo_int8_convrot.safetensors",
        weight_dtype: "default",
      },
    },
    "2": {
      class_type: "ModelSamplingAuraFlow",
      inputs: { shift: 3, model: ["1", 0] },
    },
    "3": {
      class_type: "CLIPLoader",
      inputs: { clip_name: "qwen_3_4b.safetensors", type: "lumina2", device: "default" },
    },
    "4": {
      class_type: "CLIPTextEncode",
      inputs: { text: prompt, clip: ["3", 0] },
    },
    "5": {
      class_type: "ConditioningZeroOut",
      inputs: { conditioning: ["4", 0] },
    },
    "6": {
      class_type: "EmptySD3LatentImage",
      inputs: { width: WIDTH, height: HEIGHT, batch_size: 1 },
    },
    "7": {
      class_type: "KSampler",
      inputs: {
        seed,
        steps: 8,
        cfg: 1,
        sampler_name: "res_multistep",
        scheduler: "simple",
        denoise: 1,
        model: ["2", 0],
        positive: ["4", 0],
        negative: ["5", 0],
        latent_image: ["6", 0],
      },
    },
    "8": {
      class_type: "VAEDecode",
      inputs: { samples: ["7", 0], vae: ["9", 0] },
    },
    "9": {
      class_type: "VAELoader",
      inputs: { vae_name: "ae.safetensors" },
    },
    "10": {
      class_type: "SaveImage",
      inputs: { images: ["8", 0], filename_prefix: "redline-scene" },
    },
  };
}

async function submit(prompt: string, seed: number): Promise<string> {
  const response = await fetch(`${COMFY}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: graph(prompt, seed), client_id: CLIENT_ID }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1200);
    throw new Error(`ComfyUI rejected the scene: ${detail || response.status}`);
  }
  const data = (await response.json()) as { prompt_id?: string };
  if (!data.prompt_id) throw new Error("ComfyUI did not return a prompt id.");
  return data.prompt_id;
}

async function waitForImage(promptId: string): Promise<ComfyImage> {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const response = await fetch(`${COMFY}/history/${promptId}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) continue;
    const history = (await response.json()) as Record<
      string,
      {
        status?: { status_str?: string; messages?: unknown };
        outputs?: Record<string, { images?: ComfyImage[] }>;
      }
    >;
    const entry = history[promptId];
    if (!entry) continue;
    if (entry.status?.status_str === "error") {
      throw new Error("ComfyUI could not render this scene.");
    }
    for (const output of Object.values(entry.outputs ?? {})) {
      const image = output.images?.[0];
      if (image) return image;
    }
  }
  throw new Error("ComfyUI timed out while rendering the scene.");
}

export async function generateImage(
  prompt: string,
  seed: number,
  destDir: string,
  fileName?: string,
): Promise<string> {
  const promptId = await submit(prompt, seed);
  const image = await waitForImage(promptId);
  const query = new URLSearchParams({
    filename: image.filename,
    subfolder: image.subfolder ?? "",
    type: image.type ?? "output",
  });
  const response = await fetch(`${COMFY}/view?${query}`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error("ComfyUI did not return the image.");
  const bytes = Buffer.from(await response.arrayBuffer());
  await mkdir(destDir, { recursive: true });
  const name = fileName ?? `${randomUUID()}.png`;
  await writeFile(path.join(destDir, name), bytes);
  return name;
}
